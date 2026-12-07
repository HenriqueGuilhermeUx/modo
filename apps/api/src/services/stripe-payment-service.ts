import { planEntitlements, type PublicPlanSlug } from "@modo/contracts";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import pg, { type Pool } from "pg";

const { Pool: PgPool } = pg;
const STRIPE_API = "https://api.stripe.com/v1";
const STRIPE_API_VERSION = "2024-06-20";
const REQUEST_TIMEOUT_MS = 20_000;
const SIGNATURE_TOLERANCE_SECONDS = 300;

const planNames: Record<PublicPlanSlug, string> = {
  start: "MODO Essencial",
  presenca: "MODO Presença",
  pro: "MODO Crescer",
  business: "MODO Business",
  agency_professional: "MODO Agência",
  agency_studio: "MODO Agency Studio",
  agency: "MODO Agency",
};

const agencyPlans = new Set<PublicPlanSlug>(["agency_professional", "agency_studio", "agency"]);

export type StripeLifecycleAction = "paid" | "retrying" | "suspend" | "cancel";

export interface StripeLifecycleEvent {
  accountId: string;
  plan: PublicPlanSlug;
  providerId: string;
  event: string;
  eventKey: string;
  action: StripeLifecycleAction;
}

export interface StripeCheckoutResult {
  provider: "stripe";
  checkoutSessionId: string;
  checkoutUrl: string;
  status: string;
  trialDays: number;
}

/** Assinatura aberta, sem payload bruto — usada para checagem entre providers. */
export interface OpenSubscriptionInfo {
  provider: "woovi" | "stripe";
  plan: PublicPlanSlug;
  globalId: string;
  paymentLinkUrl?: string;
}

interface StripePaymentServiceOptions {
  secretKey?: string;
  webhookSecret?: string;
  priceIdsJson?: string;
  trialDays?: number;
  databaseUrl?: string;
  databaseSsl?: boolean;
  publicWebUrl?: string;
  /**
   * Consulta opcional a assinaturas abertas de outros providers (ex.:
   * PaymentService Woovi) quando não há Postgres — sem ela, o modo memória
   * só enxerga as assinaturas Stripe desta instância. Com Postgres, a tabela
   * modo_payment_subscriptions já é compartilhada e o lookup é redundante.
   */
  openSubscriptionLookup?: (accountId: string) => Promise<OpenSubscriptionInfo | null>;
}

interface StripeSubscriptionRecord {
  provider: "stripe";
  plan: PublicPlanSlug;
  globalId: string;
  correlationId: string;
  checkoutUrl?: string;
  status: string;
  customerEmail?: string;
  /** Id da assinatura Stripe (sub_...) quando o checkout já foi concluído. */
  subscriptionId?: string;
  raw: Record<string, unknown>;
}

interface StripeSession {
  id: string;
  url?: string;
  status?: string;
  client_reference_id?: string;
  customer_email?: string;
  subscription?: string;
  metadata?: Record<string, string>;
}

interface StripeSubscription {
  id: string;
  status?: string;
  metadata?: Record<string, string>;
}

export class StripePaymentError extends Error {
  constructor(
    public readonly code: string,
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "StripePaymentError";
  }
}

export class StripePaymentService {
  private readonly secretKey?: string;
  private readonly webhookSecret?: string;
  private readonly priceIdsJson?: string;
  private readonly trialDays: number;
  private readonly publicWebUrl: string;
  private readonly pool?: Pool;
  private readonly openSubscriptionLookup?: StripePaymentServiceOptions["openSubscriptionLookup"];
  private readonly memorySubscriptions = new Map<string, StripeSubscriptionRecord>();
  private readonly memoryEvents = new Set<string>();

  constructor(options: StripePaymentServiceOptions) {
    this.secretKey = options.secretKey;
    this.webhookSecret = options.webhookSecret;
    this.priceIdsJson = options.priceIdsJson;
    this.trialDays = options.trialDays ?? 7;
    this.publicWebUrl = (options.publicWebUrl || "http://localhost:5173").replace(/\/$/, "");
    this.openSubscriptionLookup = options.openSubscriptionLookup;
    if (options.databaseUrl) {
      this.pool = new PgPool({
        connectionString: options.databaseUrl,
        ssl: options.databaseSsl ? { rejectUnauthorized: false } : undefined,
        max: 3,
      });
    }
  }

  get enabled() {
    return Boolean(this.secretKey);
  }

  async initialize() {
    if (!this.pool) return;
    // Mesmo DDL do PaymentService: as tabelas são compartilhadas entre
    // Woovi e Stripe (provider distingue as linhas). CREATE TABLE IF NOT
    // EXISTS torna a inicialização idempotente mesmo com os dois serviços.
    await this.pool.query(`
      ALTER TABLE modo_organizations
        ADD COLUMN IF NOT EXISTS workspace_type TEXT NOT NULL DEFAULT 'business';

      CREATE TABLE IF NOT EXISTS modo_payment_subscriptions (
        global_id TEXT PRIMARY KEY,
        correlation_id TEXT NOT NULL UNIQUE,
        account_id TEXT NOT NULL REFERENCES modo_organizations(id) ON DELETE CASCADE,
        plan_slug TEXT NOT NULL,
        provider TEXT NOT NULL DEFAULT 'woovi',
        status TEXT NOT NULL,
        pix_recurring_status TEXT,
        payment_link_url TEXT,
        emv TEXT,
        customer_email TEXT,
        activated_at TIMESTAMPTZ,
        last_payment_at TIMESTAMPTZ,
        raw JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS modo_payment_subscriptions_account_idx
        ON modo_payment_subscriptions(account_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS modo_payment_events (
        event_key TEXT PRIMARY KEY,
        event_type TEXT NOT NULL,
        provider_id TEXT,
        payload JSONB NOT NULL,
        received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
  }

  async close() {
    await this.pool?.end();
  }

  /** Mapa plano -> price_id do Stripe, vindo de STRIPE_PRICE_IDS_JSON. */
  parsePriceIds(): Record<string, string> {
    if (!this.priceIdsJson) {
      throw new StripePaymentError(
        "STRIPE_PRICE_NOT_CONFIGURED",
        503,
        "Preço do plano não configurado no Stripe.",
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(this.priceIdsJson);
    } catch {
      throw new StripePaymentError(
        "STRIPE_PRICE_NOT_CONFIGURED",
        503,
        "STRIPE_PRICE_IDS_JSON inválido.",
      );
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new StripePaymentError(
        "STRIPE_PRICE_NOT_CONFIGURED",
        503,
        "STRIPE_PRICE_IDS_JSON inválido.",
      );
    }
    return parsed as Record<string, string>;
  }

  async createCheckout(
    accountId: string,
    plan: PublicPlanSlug,
    email: string,
  ): Promise<StripeCheckoutResult> {
    await this.assertPlanMatchesWorkspace(accountId, plan);
    const priceId = this.parsePriceIds()[plan];
    if (!priceId || typeof priceId !== "string") {
      throw new StripePaymentError(
        "STRIPE_PRICE_NOT_CONFIGURED",
        503,
        `Preço do plano ${planNames[plan]} não configurado no Stripe.`,
      );
    }

    // Uma só assinatura aberta por conta, de QUALQUER provider: impede
    // duplicar Pix + cartão. Sessão Stripe aberta do mesmo plano é reutilizada.
    const open = await this.findOpenSubscription(accountId);
    if (open) return this.reuseOrBlock(open, plan);
    const external = await this.openSubscriptionLookup?.(accountId);
    if (external) {
      if (
        external.provider === "stripe" &&
        external.plan === plan &&
        external.paymentLinkUrl
      ) {
        return {
          provider: "stripe",
          checkoutSessionId: external.globalId,
          checkoutUrl: external.paymentLinkUrl,
          status: "open",
          trialDays: this.trialDays,
        };
      }
      throw new StripePaymentError(
        "SUBSCRIPTION_ALREADY_EXISTS",
        409,
        "Já existe uma assinatura ativa ou aguardando autorização para esta conta. Cancele ou conclua o fluxo atual antes de escolher outro plano.",
      );
    }

    const clientReferenceId = `modo:${accountId}:${plan}:${randomUUID()}`;
    const body = new URLSearchParams();
    body.set("mode", "subscription");
    body.set("line_items[0][price]", priceId);
    body.set("line_items[0][quantity]", "1");
    body.set("client_reference_id", clientReferenceId);
    body.set("subscription_data[trial_period_days]", String(this.trialDays));
    body.set("subscription_data[metadata][account_id]", accountId);
    body.set("subscription_data[metadata][plan]", plan);
    body.set("metadata[account_id]", accountId);
    body.set("metadata[plan]", plan);
    body.set("customer_email", email);
    // Trial sem cartão: o cartão só é pedido quando o trial termina.
    body.set("payment_method_collection", "if_required");
    body.set(
      "success_url",
      `${this.publicWebUrl}/billing?payment=stripe_success&session_id={CHECKOUT_SESSION_ID}`,
    );
    body.set("cancel_url", `${this.publicWebUrl}/billing?payment=stripe_canceled`);

    let session: StripeSession;
    try {
      const response = await fetch(`${STRIPE_API}/checkout/sessions`, {
        method: "POST",
        headers: this.stripeHeaders(),
        body: body.toString(),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const payload = (await response.json().catch(() => ({}))) as Partial<StripeSession> & {
        error?: { message?: string };
      };
      if (!response.ok || !payload.id || !payload.url) {
        throw new StripePaymentError(
          "CHECKOUT_CREATION_FAILED",
          502,
          payload.error?.message || "Não foi possível iniciar o checkout por cartão.",
        );
      }
      session = payload as StripeSession;
    } catch (error) {
      if (error instanceof StripePaymentError) throw error;
      throw new StripePaymentError(
        "STRIPE_UNAVAILABLE",
        502,
        error instanceof Error && error.name === "TimeoutError"
          ? "O Stripe demorou para responder. Tente novamente sem criar outro pagamento."
          : "Não foi possível acessar o Stripe neste momento.",
      );
    }

    const record: StripeSubscriptionRecord = {
      provider: "stripe",
      plan,
      globalId: session.id,
      correlationId: clientReferenceId,
      checkoutUrl: session.url,
      status: session.status || "open",
      customerEmail: email,
      raw: session as unknown as Record<string, unknown>,
    };
    await this.persist(accountId, record);
    return {
      provider: "stripe",
      checkoutSessionId: session.id,
      checkoutUrl: session.url!,
      status: session.status || "open",
      trialDays: this.trialDays,
    };
  }

  /**
   * Verifica a assinatura HMAC do webhook Stripe (Stripe-Signature:
   * t=<timestamp>,v1=<hmac hex>). O HMAC é sobre `${t}.${rawBody}` com o
   * webhook secret; tolerância de 300s contra replay.
   */
  verifyWebhookSignature(rawBody: string, signatureHeader: string) {
    if (!this.webhookSecret) {
      throw new StripePaymentError(
        "STRIPE_WEBHOOK_NOT_CONFIGURED",
        503,
        "Webhook Stripe não configurado.",
      );
    }
    const parts = String(signatureHeader || "")
      .split(",")
      .map((part) => part.trim().split("="));
    const timestamp = parts.find(([key]) => key === "t")?.[1];
    const signatures = parts.filter(([key]) => key === "v1").map(([, value]) => value || "");
    const timestampSeconds = timestamp ? Number(timestamp) : Number.NaN;
    if (!timestamp || !Number.isFinite(timestampSeconds) || signatures.length === 0) {
      throw new StripePaymentError(
        "INVALID_STRIPE_SIGNATURE",
        401,
        "Assinatura do webhook Stripe inválida.",
      );
    }
    if (Math.abs(Date.now() / 1000 - timestampSeconds) > SIGNATURE_TOLERANCE_SECONDS) {
      throw new StripePaymentError(
        "INVALID_STRIPE_SIGNATURE",
        401,
        "Assinatura do webhook Stripe expirada.",
      );
    }
    const expected = createHmac("sha256", this.webhookSecret)
      .update(`${timestamp}.${rawBody}`, "utf8")
      .digest("hex");
    const expectedBuffer = Buffer.from(expected, "utf8");
    const valid = signatures.some((signature) => {
      const received = Buffer.from(signature, "utf8");
      return (
        received.length === expectedBuffer.length && timingSafeEqual(received, expectedBuffer)
      );
    });
    if (!valid) {
      throw new StripePaymentError(
        "INVALID_STRIPE_SIGNATURE",
        401,
        "Assinatura do webhook Stripe inválida.",
      );
    }
  }

  async processWebhookEvent(event: Record<string, unknown>): Promise<StripeLifecycleEvent | null> {
    const eventId = String(event.id || "");
    const type = String(event.type || "");
    if (!eventId || !type) {
      throw new StripePaymentError(
        "INVALID_WEBHOOK_PAYLOAD",
        400,
        "Evento Stripe sem id ou tipo.",
      );
    }
    const eventKey = `stripe:${eventId}`;
    const object = ((event.data as Record<string, unknown> | undefined)?.object ?? {}) as Record<
      string,
      unknown
    >;
    const providerIdForEvent = String(
      object.subscription || object.id || "",
    );
    if (!(await this.registerEvent(eventKey, type, providerIdForEvent, event))) return null;

    try {
      switch (type) {
        case "checkout.session.completed": {
          const subscriptionId = String(object.subscription || "");
          if (!subscriptionId) {
            throw new StripePaymentError(
              "INVALID_WEBHOOK_PAYLOAD",
              400,
              "Sessão Stripe sem assinatura.",
            );
          }
          const subscription = await this.fetchSubscription(subscriptionId);
          const parsed = this.parseAccountPlan(
            subscription.metadata,
            String(object.client_reference_id || ""),
          );
          await this.assertPlanMatchesWorkspace(parsed.accountId, parsed.plan);
          await this.upsertSubscriptionRow({
            globalId: subscription.id,
            correlationId: String(object.client_reference_id || "") || this.correlationIdFor(parsed),
            accountId: parsed.accountId,
            plan: parsed.plan,
            status: subscription.status || "trialing",
            customerEmail: String(object.customer_email || "") || undefined,
            raw: { session: object, subscription },
          });
          await this.markPayment(subscription.id);
          // Trial conta como ciclo pago: o checkout.session.completed chega
          // quando o trial começa (sem cobrança), e o applyPaidCycle abre o
          // ciclo com os créditos cheios do plano — igual ao Pix pago.
          return {
            ...parsed,
            providerId: subscription.id,
            event: type,
            eventKey,
            action: "paid",
          };
        }
        case "invoice.paid": {
          const parsed = await this.parseFromStoredSubscription(
            String(object.subscription || ""),
            object,
          );
          await this.assertPlanMatchesWorkspace(parsed.accountId, parsed.plan);
          await this.upsertSubscriptionRow({
            globalId: parsed.providerId,
            correlationId: this.correlationIdFor(parsed),
            accountId: parsed.accountId,
            plan: parsed.plan,
            status: "active",
            raw: { invoice: object },
          });
          await this.markPayment(parsed.providerId);
          return { ...parsed, event: type, eventKey, action: "paid" };
        }
        case "invoice.payment_failed": {
          const parsed = await this.parseFromStoredSubscription(
            String(object.subscription || ""),
            object,
          );
          await this.assertPlanMatchesWorkspace(parsed.accountId, parsed.plan);
          await this.upsertSubscriptionRow({
            globalId: parsed.providerId,
            correlationId: this.correlationIdFor(parsed),
            accountId: parsed.accountId,
            plan: parsed.plan,
            status: "retrying",
            raw: { invoice: object },
          });
          return { ...parsed, event: type, eventKey, action: "retrying" };
        }
        case "customer.subscription.deleted": {
          const parsed = await this.parseFromStoredSubscription(String(object.id || ""), object);
          await this.assertPlanMatchesWorkspace(parsed.accountId, parsed.plan);
          await this.upsertSubscriptionRow({
            globalId: parsed.providerId,
            correlationId: this.correlationIdFor(parsed),
            accountId: parsed.accountId,
            plan: parsed.plan,
            status: "canceled",
            raw: { subscription: object },
          });
          return { ...parsed, event: type, eventKey, action: "cancel" };
        }
        case "customer.subscription.updated": {
          const status = String(object.status || "").toLowerCase();
          const parsed = await this.parseFromStoredSubscription(String(object.id || ""), object);
          await this.assertPlanMatchesWorkspace(parsed.accountId, parsed.plan);
          await this.upsertSubscriptionRow({
            globalId: parsed.providerId,
            correlationId: this.correlationIdFor(parsed),
            accountId: parsed.accountId,
            plan: parsed.plan,
            status: status || "active",
            raw: { subscription: object },
          });
          if (status === "past_due" || status === "unpaid") {
            return { ...parsed, event: type, eventKey, action: "suspend" };
          }
          return null;
        }
        default:
          return null;
      }
    } catch (error) {
      await this.releaseEvent(eventKey);
      throw error;
    }
  }

  async releaseEvent(eventKey: string) {
    if (!this.pool) {
      this.memoryEvents.delete(eventKey);
      return;
    }
    await this.pool.query("DELETE FROM modo_payment_events WHERE event_key=$1", [eventKey]);
  }

  async cancelLatest(accountId: string) {
    const open = await this.findOpenSubscription(accountId);
    if (!open || open.provider !== "stripe") {
      throw new StripePaymentError(
        "SUBSCRIPTION_NOT_FOUND",
        404,
        "Assinatura Stripe não encontrada.",
      );
    }
    // Id da assinatura: linkado pelo webhook, ou o próprio globalId quando a
    // linha já é a assinatura (sub_...). Uma sessão de checkout aberta
    // (cs_...) ainda não tem assinatura: expira a sessão em vez de tentar
    // DELETE num id que não é assinatura.
    const subscriptionId =
      open.subscriptionId ?? (open.globalId.startsWith("sub_") ? open.globalId : undefined);
    if (!subscriptionId) {
      const response = await fetch(
        `${STRIPE_API}/checkout/sessions/${encodeURIComponent(open.globalId)}/expire`,
        {
          method: "POST",
          headers: this.stripeHeaders(),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        },
      );
      const payload = (await response.json().catch(() => ({}))) as {
        error?: { message?: string };
      };
      if (!response.ok) {
        throw new StripePaymentError(
          "SUBSCRIPTION_CANCEL_FAILED",
          502,
          payload.error?.message || "Não foi possível cancelar a assinatura no Stripe.",
        );
      }
      await this.markAllCanceled(accountId);
      return { providerId: open.globalId, canceled: true, provider: "stripe" as const };
    }

    const response = await fetch(
      `${STRIPE_API}/subscriptions/${encodeURIComponent(subscriptionId)}`,
      {
        method: "DELETE",
        headers: this.stripeHeaders(),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
    const payload = (await response.json().catch(() => ({}))) as {
      error?: { message?: string };
    };
    if (!response.ok) {
      throw new StripePaymentError(
        "SUBSCRIPTION_CANCEL_FAILED",
        502,
        payload.error?.message || "Não foi possível cancelar a assinatura no Stripe.",
      );
    }

    await this.markAllCanceled(accountId);
    return { providerId: subscriptionId, canceled: true, provider: "stripe" as const };
  }

  /** Marca como CANCELED todas as linhas Stripe abertas da conta. */
  private async markAllCanceled(accountId: string) {
    if (this.pool) {
      await this.pool.query(
        `UPDATE modo_payment_subscriptions
         SET status='CANCELED', updated_at=NOW()
         WHERE account_id=$1 AND provider='stripe'
           AND UPPER(status) NOT IN ('CANCELED','CANCELLED','REJECTED')`,
        [accountId],
      );
      return;
    }
    for (const record of this.memorySubscriptions.values()) {
      try {
        if (
          this.parseCorrelationID(record.correlationId).accountId === accountId &&
          !/CANCELED|CANCELLED|REJECTED/i.test(record.status)
        ) {
          record.status = "CANCELED";
        }
      } catch {
        // Linha sem correlação válida: não pertence a nenhuma conta conhecida.
      }
    }
  }

  /** Última assinatura Stripe aberta da conta (ou null). */
  async findOpenSubscription(accountId: string): Promise<StripeSubscriptionRecord | null> {
    if (this.pool) {
      const result = await this.pool.query<{
        global_id: string;
        correlation_id: string;
        plan_slug: string;
        payment_link_url: string | null;
        status: string;
        customer_email: string | null;
        raw: Record<string, unknown>;
      }>(
        `SELECT global_id, correlation_id, plan_slug, payment_link_url, status,
                customer_email, raw
         FROM modo_payment_subscriptions
         WHERE account_id=$1 AND provider='stripe'
           AND UPPER(status) NOT IN ('CANCELED','CANCELLED','REJECTED')
         ORDER BY updated_at DESC LIMIT 1`,
        [accountId],
      );
      const row = result.rows[0];
      if (!row) return null;
      return {
        provider: "stripe",
        plan: row.plan_slug as PublicPlanSlug,
        globalId: row.global_id,
        correlationId: row.correlation_id,
        checkoutUrl: row.payment_link_url ?? undefined,
        status: row.status,
        customerEmail: row.customer_email ?? undefined,
        raw: row.raw || {},
      };
    }

    return (
      [...this.memorySubscriptions.values()].reverse().find((record) => {
        try {
          const sameAccount =
            this.parseCorrelationID(record.correlationId).accountId === accountId;
          return sameAccount && !/CANCELED|CANCELLED|REJECTED/i.test(record.status);
        } catch {
          return false;
        }
      }) || null
    );
  }

  private reuseOrBlock(
    open: StripeSubscriptionRecord,
    plan: PublicPlanSlug,
  ): StripeCheckoutResult {
    if (open.plan === plan && open.checkoutUrl) {
      return {
        provider: "stripe",
        checkoutSessionId: open.globalId,
        checkoutUrl: open.checkoutUrl,
        status: open.status,
        trialDays: this.trialDays,
      };
    }
    throw new StripePaymentError(
      "SUBSCRIPTION_ALREADY_EXISTS",
      409,
      "Já existe uma assinatura ativa ou aguardando autorização para esta conta. Cancele ou conclua o fluxo atual antes de escolher outro plano.",
    );
  }

  private async fetchSubscription(subscriptionId: string): Promise<StripeSubscription> {
    const response = await fetch(
      `${STRIPE_API}/subscriptions/${encodeURIComponent(subscriptionId)}`,
      {
        headers: this.stripeHeaders(),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
    const payload = (await response.json().catch(() => ({}))) as Partial<StripeSubscription> & {
      error?: { message?: string };
    };
    if (!response.ok || !payload.id) {
      throw new StripePaymentError(
        "SUBSCRIPTION_LOOKUP_FAILED",
        502,
        payload.error?.message || "Não foi possível consultar a assinatura no Stripe.",
      );
    }
    return payload as StripeSubscription;
  }

  private stripeHeaders(): Record<string, string> {
    if (!this.secretKey) {
      throw new StripePaymentError(
        "STRIPE_NOT_CONFIGURED",
        503,
        "Stripe ainda não está configurado.",
      );
    }
    return {
      Authorization: `Basic ${Buffer.from(`${this.secretKey}:`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "Stripe-Version": STRIPE_API_VERSION,
    };
  }

  private parseAccountPlan(
    metadata: Record<string, string> | undefined,
    clientReferenceId: string,
  ): { accountId: string; plan: PublicPlanSlug } {
    const accountId = metadata?.account_id;
    const plan = metadata?.plan as PublicPlanSlug | undefined;
    if (accountId && plan && planEntitlements[plan]) return { accountId, plan };
    if (clientReferenceId) return this.parseCorrelationID(clientReferenceId);
    throw new StripePaymentError(
      "INVALID_CORRELATION_ID",
      400,
      "Assinatura Stripe sem conta ou plano.",
    );
  }

  private async parseFromStoredSubscription(
    providerId: string,
    object: Record<string, unknown>,
  ): Promise<{ accountId: string; plan: PublicPlanSlug; providerId: string }> {
    if (!providerId) {
      throw new StripePaymentError(
        "INVALID_WEBHOOK_PAYLOAD",
        400,
        "Assinatura Stripe não identificada.",
      );
    }
    const stored = await this.findStoredSubscription(providerId);
    if (stored) return { accountId: stored.accountId, plan: stored.plan, providerId };
    const metadata = (object.metadata as Record<string, string> | undefined) || undefined;
    const parsed = this.parseAccountPlan(metadata, "");
    return { ...parsed, providerId };
  }

  private async findStoredSubscription(
    providerId: string,
  ): Promise<{ accountId: string; plan: PublicPlanSlug } | null> {
    if (this.pool) {
      const result = await this.pool.query<{ account_id: string; plan_slug: string }>(
        `SELECT account_id, plan_slug FROM modo_payment_subscriptions WHERE global_id=$1 LIMIT 1`,
        [providerId],
      );
      const row = result.rows[0];
      return row ? { accountId: row.account_id, plan: row.plan_slug as PublicPlanSlug } : null;
    }
    const record = this.memorySubscriptions.get(providerId);
    if (!record) return null;
    try {
      const parsed = this.parseCorrelationID(record.correlationId);
      return { accountId: parsed.accountId, plan: parsed.plan };
    } catch {
      return null;
    }
  }

  private correlationIdFor(parsed: { accountId: string; plan: PublicPlanSlug }) {
    return `modo:${parsed.accountId}:${parsed.plan}:${randomUUID()}`;
  }

  private parseCorrelationID(value: string) {
    const match =
      /^modo:([0-9a-f-]{36}):(start|presenca|pro|business|agency_professional|agency_studio|agency):([0-9a-f-]{36})$/i.exec(
        value,
      );
    if (!match) {
      throw new StripePaymentError("INVALID_CORRELATION_ID", 400, "Correlação Stripe inválida.");
    }
    return { accountId: match[1], plan: match[2] as PublicPlanSlug };
  }

  private async assertPlanMatchesWorkspace(accountId: string, plan: PublicPlanSlug) {
    if (!this.pool) return;

    const result = await this.pool.query<{ workspace_type: string }>(
      `SELECT workspace_type FROM modo_organizations WHERE id=$1 LIMIT 1`,
      [accountId],
    );
    const workspaceType = result.rows[0]?.workspace_type;
    if (!workspaceType) {
      throw new StripePaymentError(
        "PAYMENT_ACCOUNT_NOT_FOUND",
        404,
        "Conta MODO não encontrada para cobrança.",
      );
    }

    const isAgencyWorkspace = workspaceType === "agency";
    const isAgencyPlan = agencyPlans.has(plan);
    if (isAgencyWorkspace === isAgencyPlan) return;

    throw new StripePaymentError(
      "PLAN_WORKSPACE_MISMATCH",
      409,
      isAgencyWorkspace
        ? "Este workspace MODO Agency aceita somente planos Agency."
        : "Esta conta MODO Business aceita somente planos MODO para empresas.",
    );
  }

  private async persist(accountId: string, record: StripeSubscriptionRecord) {
    if (!this.pool) {
      this.memorySubscriptions.set(record.globalId, record);
      return;
    }
    await this.pool.query(
      `INSERT INTO modo_payment_subscriptions(
        global_id, correlation_id, account_id, plan_slug, provider, status,
        payment_link_url, customer_email, raw
      ) VALUES ($1,$2,$3,$4,'stripe',$5,$6,$7,$8::jsonb)
      ON CONFLICT (global_id) DO UPDATE SET
        status=EXCLUDED.status,
        payment_link_url=COALESCE(EXCLUDED.payment_link_url,modo_payment_subscriptions.payment_link_url),
        customer_email=COALESCE(EXCLUDED.customer_email,modo_payment_subscriptions.customer_email),
        raw=EXCLUDED.raw,
        updated_at=NOW()`,
      [
        record.globalId,
        record.correlationId,
        accountId,
        record.plan,
        record.status,
        record.checkoutUrl || null,
        record.customerEmail || null,
        JSON.stringify(record.raw),
      ],
    );
  }

  private async upsertSubscriptionRow(input: {
    globalId: string;
    correlationId: string;
    accountId: string;
    plan: PublicPlanSlug;
    status: string;
    customerEmail?: string;
    raw: Record<string, unknown>;
  }) {
    if (!this.pool) {
      const existing = this.memorySubscriptions.get(input.globalId);
      this.memorySubscriptions.set(input.globalId, {
        provider: "stripe",
        plan: input.plan,
        globalId: input.globalId,
        correlationId: existing?.correlationId || input.correlationId,
        checkoutUrl: existing?.checkoutUrl,
        status: input.status,
        customerEmail: input.customerEmail || existing?.customerEmail,
        raw: input.raw,
      });
      // Liga a sessão de checkout à assinatura criada, para o cancelamento
      // saber o sub_... mesmo quando a linha aberta é a da sessão.
      for (const record of this.memorySubscriptions.values()) {
        if (
          record.globalId !== input.globalId &&
          record.correlationId === (existing?.correlationId || input.correlationId)
        ) {
          record.subscriptionId = input.globalId;
          record.status = input.status;
        }
      }
      return;
    }
    await this.pool.query(
      `INSERT INTO modo_payment_subscriptions(
        global_id, correlation_id, account_id, plan_slug, provider, status,
        customer_email, raw
      ) VALUES ($1,$2,$3,$4,'stripe',$5,$6,$7::jsonb)
      ON CONFLICT (global_id) DO UPDATE SET
        status=EXCLUDED.status,
        customer_email=COALESCE(EXCLUDED.customer_email,modo_payment_subscriptions.customer_email),
        raw=EXCLUDED.raw,
        updated_at=NOW()`,
      [
        input.globalId,
        input.correlationId,
        input.accountId,
        input.plan,
        input.status,
        input.customerEmail || null,
        JSON.stringify(input.raw),
      ],
    );
  }

  private async registerEvent(
    eventKey: string,
    event: string,
    providerId: string,
    body: Record<string, unknown>,
  ) {
    if (!this.pool) {
      if (this.memoryEvents.has(eventKey)) return false;
      this.memoryEvents.add(eventKey);
      return true;
    }
    const result = await this.pool.query(
      `INSERT INTO modo_payment_events(event_key,event_type,provider_id,payload)
       VALUES($1,$2,$3,$4::jsonb) ON CONFLICT(event_key) DO NOTHING RETURNING event_key`,
      [eventKey, event, providerId, JSON.stringify(body)],
    );
    return Boolean(result.rowCount);
  }

  private async markPayment(providerId: string) {
    if (!this.pool) return;
    await this.pool.query(
      `UPDATE modo_payment_subscriptions
       SET activated_at=COALESCE(activated_at,NOW()),last_payment_at=NOW(),updated_at=NOW()
       WHERE global_id=$1`,
      [providerId],
    );
  }
}
