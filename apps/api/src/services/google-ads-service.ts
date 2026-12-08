import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import pg from "pg";

export class GoogleAdsError extends Error {
  constructor(
    public code: string,
    public status: number,
    message: string,
    public detail?: unknown,
  ) {
    super(message);
  }
}
export type GoogleAdsActivationResources = {
  customerId: string;
  budgetResourceName: string;
  campaignResourceName: string;
  adGroupResourceName: string;
  adResourceName: string;
  keywordResourceNames: string[];
  dailyBudgetMicros: number;
  status: "PAUSED";
  keywordsError?: string;
};
export type GoogleAdsActivationInput = {
  campaignName: string;
  monthlyBudgetBrl: number;
  headlines: string[];
  descriptions: string[];
  finalUrl: string;
  keywords?: string[];
  cpcBrl?: number;
  adGroupName?: string;
};
export type GoogleAdsConnection = {
  customerId: string;
  refreshToken: string;
  connectionId?: string;
};
type Options = {
  databaseUrl?: string;
  databaseSsl?: boolean;
  clientId?: string;
  clientSecret?: string;
  redirectUri?: string;
  encryptionSecret?: string;
  apiVersion?: string;
  developerToken?: string;
  /** MCC / manager account id (digits only) sent as `login-customer-id`. Optional. */
  loginCustomerId?: string;
  /** Activation gate. Default false: code exists, but nothing can activate. */
  activationEnabled?: boolean;
  /** Monthly spend cap (BRL) enforced on every activation. Default 500. */
  activationMonthlyCapBrl?: number;
  /** Test seam: resolve the connected account without a database. */
  connectionResolver?: (ownerId: string) => Promise<GoogleAdsConnection | null>;
};
type OAuthState = {
  id: string;
  ownerId: string;
  connectionId: string;
  stateHash: string;
  expiresAt: string;
  usedAt?: string | null;
};

export class GoogleAdsService {
  private pool?: pg.Pool;
  private states: OAuthState[] = [];
  public readonly apiVersion: string;
  private options: Options;
  constructor(options: Options = {}) {
    this.options = {
      databaseUrl: options.databaseUrl,
      databaseSsl: options.databaseSsl,
      clientId: options.clientId || process.env.GOOGLE_ADS_CLIENT_ID,
      clientSecret: options.clientSecret || process.env.GOOGLE_ADS_CLIENT_SECRET,
      redirectUri: options.redirectUri || process.env.GOOGLE_ADS_REDIRECT_URI,
      encryptionSecret: options.encryptionSecret || process.env.GOOGLE_ADS_TOKEN_ENCRYPTION_SECRET,
      apiVersion: options.apiVersion || process.env.GOOGLE_ADS_API_VERSION || "v25",
      developerToken: options.developerToken || process.env.GOOGLE_ADS_DEVELOPER_TOKEN,
      loginCustomerId:
        options.loginCustomerId || process.env.GOOGLE_ADS_LOGIN_CUSTOMER_ID || undefined,
      activationEnabled:
        options.activationEnabled ?? process.env.GOOGLE_ADS_ACTIVATION_ENABLED === "true",
      activationMonthlyCapBrl:
        options.activationMonthlyCapBrl ??
        Number(process.env.GOOGLE_ADS_ACTIVATION_MONTHLY_CAP_BRL || 500),
      connectionResolver: options.connectionResolver,
    };
    if (this.options.databaseUrl)
      this.pool = new pg.Pool({
        connectionString: this.options.databaseUrl,
        ssl: this.options.databaseSsl ? { rejectUnauthorized: false } : undefined,
      });
    this.apiVersion = this.options.apiVersion || "v25";
  }
  get configured() {
    return Boolean(
      this.options.clientId &&
      this.options.clientSecret &&
      this.options.redirectUri &&
      this.options.encryptionSecret,
    );
  }
  /**
   * Activation gate. The code path exists, but it is OFF unless
   * GOOGLE_ADS_ACTIVATION_ENABLED=true. Even when on, the mode stays
   * "test_gated": every activation still needs a ready + approved campaign,
   * an explicit confirmation, a connected account and a budget under the cap.
   * This getter never flips the public `externalCampaignActivation` flag on
   * its own — health endpoints report this mode explicitly.
   */
  get activationEnabled() {
    return this.options.activationEnabled === true;
  }
  get activationMode(): "test_gated" | "disabled" {
    return this.activationEnabled ? "test_gated" : "disabled";
  }
  get activationMonthlyCapBrl() {
    const cap = Number(this.options.activationMonthlyCapBrl);
    return Number.isFinite(cap) && cap > 0 ? cap : 500;
  }
  get loginCustomerId() {
    return this.normalizeCustomerId(this.options.loginCustomerId) || undefined;
  }
  async initialize() {
    if (!this.pool) return;
    await this.pool.query(
      `create table if not exists media_connections(id uuid primary key,owner_id text not null,provider text not null,external_account_id text,account_name text,status text not null default 'pending',scopes jsonb not null default '[]'::jsonb,metadata jsonb not null default '{}'::jsonb,created_at timestamptz not null default now(),updated_at timestamptz not null default now(),unique(owner_id,provider,external_account_id))`,
    );
    await this.pool.query(
      `alter table media_connections add column if not exists credential_ciphertext text`,
    );
    await this.pool.query(
      `create table if not exists media_oauth_states(id uuid primary key,owner_id text not null,connection_id uuid not null,state_hash text not null unique,provider text not null,expires_at timestamptz not null,used_at timestamptz,created_at timestamptz not null default now())`,
    );
    await this.pool.query(
      `create index if not exists idx_media_oauth_state_expiry on media_oauth_states(provider,expires_at)`,
    );
  }
  async close() {
    await this.pool?.end();
  }
  private owner(c: any) {
    const id = c?.organization?.id || c?.organizationId || c?.user?.id || c?.id;
    if (!id) throw new GoogleAdsError("OWNER_REQUIRED", 401, "Sessão inválida.");
    return String(id);
  }
  private key() {
    if (!this.options.encryptionSecret)
      throw new GoogleAdsError(
        "GOOGLE_ADS_NOT_CONFIGURED",
        503,
        "Configure a criptografia OAuth do Google Ads.",
      );
    return createHash("sha256").update(this.options.encryptionSecret).digest();
  }
  private encrypt(value: string) {
    const iv = randomBytes(12),
      cipher = createCipheriv("aes-256-gcm", this.key(), iv),
      body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]),
      tag = cipher.getAuthTag();
    return `v1.${iv.toString("base64url")}.${tag.toString("base64url")}.${body.toString("base64url")}`;
  }
  private decrypt(value: string) {
    const [version, iv, tag, body] = String(value || "").split(".");
    if (version !== "v1" || !iv || !tag || !body)
      throw new GoogleAdsError("INVALID_OAUTH_CREDENTIAL", 500, "Credencial OAuth inválida.");
    const decipher = createDecipheriv("aes-256-gcm", this.key(), Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(body, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  }
  private hash(v: string) {
    return createHash("sha256").update(v).digest("hex");
  }
  private normalizeCustomerId(v: unknown) {
    return String(v || "").replace(/\D/g, "");
  }
  private async storeState(row: OAuthState) {
    if (this.pool)
      await this.pool.query(
        `insert into media_oauth_states(id,owner_id,connection_id,state_hash,provider,expires_at) values($1,$2,$3,$4,'google_ads',$5)`,
        [row.id, row.ownerId, row.connectionId, row.stateHash, row.expiresAt],
      );
    else this.states.push(row);
  }
  async prepare(context: any, connectionId: string) {
    if (!this.configured)
      return {
        ready: false,
        reason: "google_oauth_configuration_required",
        required: [
          "GOOGLE_ADS_CLIENT_ID",
          "GOOGLE_ADS_CLIENT_SECRET",
          "GOOGLE_ADS_REDIRECT_URI",
          "GOOGLE_ADS_TOKEN_ENCRYPTION_SECRET",
        ],
      };
    const owner = this.owner(context);
    if (this.pool) {
      const r = await this.pool.query(
        `select id from media_connections where id=$1 and owner_id=$2 and provider='google_ads'`,
        [connectionId, owner],
      );
      if (!r.rowCount)
        throw new GoogleAdsError("CONNECTION_NOT_FOUND", 404, "Conexão Google Ads não encontrada.");
    }
    const state = randomBytes(32).toString("base64url"),
      expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
    await this.storeState({
      id: randomUUID(),
      ownerId: owner,
      connectionId,
      stateHash: this.hash(state),
      expiresAt,
    });
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.searchParams.set("client_id", this.options.clientId!);
    url.searchParams.set("redirect_uri", this.options.redirectUri!);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", "https://www.googleapis.com/auth/adwords");
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent");
    url.searchParams.set("include_granted_scopes", "true");
    url.searchParams.set("state", state);
    return {
      ready: true,
      authorizationUrl: url.toString(),
      expiresAt,
      scope: "https://www.googleapis.com/auth/adwords",
      offlineAccess: true,
    };
  }
  private async consumeState(state: string) {
    const hash = this.hash(state);
    let row: any;
    if (this.pool) {
      const { rows } = await this.pool.query(
        `select id,owner_id as "ownerId",connection_id as "connectionId",expires_at as "expiresAt",used_at as "usedAt" from media_oauth_states where state_hash=$1 and provider='google_ads'`,
        [hash],
      );
      row = rows[0];
    } else row = this.states.find((x) => x.stateHash === hash);
    if (!row) throw new GoogleAdsError("INVALID_OAUTH_STATE", 400, "Estado OAuth inválido.");
    if (row.usedAt)
      throw new GoogleAdsError("OAUTH_STATE_USED", 409, "Esta autorização já foi concluída.");
    if (new Date(row.expiresAt).getTime() < Date.now())
      throw new GoogleAdsError(
        "OAUTH_STATE_EXPIRED",
        400,
        "A autorização expirou. Inicie novamente.",
      );
    if (this.pool)
      await this.pool.query(`update media_oauth_states set used_at=now() where id=$1`, [row.id]);
    else row.usedAt = new Date().toISOString();
    return row;
  }
  private async exchangeCode(code: string) {
    const body = new URLSearchParams({
      code,
      client_id: this.options.clientId!,
      client_secret: this.options.clientSecret!,
      redirect_uri: this.options.redirectUri!,
      grant_type: "authorization_code",
    });
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(20_000),
    });
    const payload: any = await r.json().catch(() => ({}));
    if (!r.ok)
      throw new GoogleAdsError(
        "OAUTH_EXCHANGE_FAILED",
        502,
        "O Google não concluiu a autorização.",
        payload,
      );
    if (!payload.access_token)
      throw new GoogleAdsError(
        "OAUTH_ACCESS_TOKEN_MISSING",
        502,
        "O Google não retornou access token.",
      );
    if (!payload.refresh_token)
      throw new GoogleAdsError(
        "OAUTH_REFRESH_TOKEN_MISSING",
        409,
        "O Google não retornou refresh token. Revogue o consentimento anterior e autorize novamente.",
      );
    return payload;
  }
  private headers(accessToken: string, includeLoginCustomerId = true) {
    const h: Record<string, string> = {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
    };
    // Developer token is still mandatory on every Google Ads API v25 call
    // (Authorization + developer-token headers). It is NOT a substitute for
    // OAuth: the access token comes from the user's own OAuth refresh token.
    if (this.options.developerToken) h["developer-token"] = this.options.developerToken;
    // Required when acting through a manager (MCC) account. The customer id
    // in the URL is always the client account selected via OAuth; the login
    // id only says *who* is operating on it.
    if (includeLoginCustomerId && this.loginCustomerId)
      h["login-customer-id"] = this.loginCustomerId;
    return h;
  }
  private async accessibleCustomers(accessToken: string) {
    const r = await fetch(
      `https://googleads.googleapis.com/${this.apiVersion}/customers:listAccessibleCustomers`,
      { headers: this.headers(accessToken, false), signal: AbortSignal.timeout(20_000) },
    );
    const payload: any = await r.json().catch(() => ({}));
    if (!r.ok)
      throw new GoogleAdsError(
        "GOOGLE_ADS_ACCOUNTS_FAILED",
        502,
        "Não foi possível consultar as contas Google Ads autorizadas.",
        payload,
      );
    return (Array.isArray(payload.resourceNames) ? payload.resourceNames : [])
      .map((x: string) => this.normalizeCustomerId(x))
      .filter(Boolean);
  }
  async callback(state: string, code: string) {
    if (!this.configured)
      throw new GoogleAdsError(
        "GOOGLE_ADS_NOT_CONFIGURED",
        503,
        "OAuth Google Ads não configurado.",
      );
    const s = await this.consumeState(state),
      token = await this.exchangeCode(code),
      customerIds = await this.accessibleCustomers(token.access_token);
    if (!customerIds.length)
      throw new GoogleAdsError(
        "NO_GOOGLE_ADS_ACCOUNTS",
        409,
        "A conta Google autorizada não possui uma conta Google Ads acessível.",
      );
    const metadata = {
      authorizationSource: "google_oauth_callback",
      authorizedAt: new Date().toISOString(),
      accessibleCustomerIds: customerIds,
      apiVersion: this.apiVersion,
      accountSelectionRequired: true,
    };
    if (this.pool)
      await this.pool.query(
        `update media_connections set status='oauth_authorized',scopes=$1::jsonb,metadata=$2::jsonb,credential_ciphertext=$3,updated_at=now() where id=$4 and owner_id=$5 and provider='google_ads'`,
        [
          JSON.stringify(["https://www.googleapis.com/auth/adwords"]),
          JSON.stringify(metadata),
          this.encrypt(token.refresh_token),
          s.connectionId,
          s.ownerId,
        ],
      );
    return {
      connectionId: s.connectionId,
      workspaceOwner: s.ownerId,
      status: "oauth_authorized",
      accessibleCustomerIds: customerIds,
      accountSelectionRequired: true,
    };
  }
  async selectAccount(context: any, connectionId: string, input: any) {
    const owner = this.owner(context),
      customerId = this.normalizeCustomerId(input?.customerId),
      accountName = String(input?.accountName || `Google Ads ${customerId}`).slice(0, 160);
    if (!customerId)
      throw new GoogleAdsError("CUSTOMER_REQUIRED", 400, "Selecione uma conta Google Ads.");
    if (!this.pool)
      throw new GoogleAdsError(
        "PERSISTENCE_REQUIRED",
        503,
        "Conexão Google Ads requer persistência segura.",
      );
    const { rows } = await this.pool.query(
      `select id,status,metadata,credential_ciphertext from media_connections where id=$1 and owner_id=$2 and provider='google_ads'`,
      [connectionId, owner],
    );
    const row = rows[0];
    if (!row?.credential_ciphertext || row.status !== "oauth_authorized")
      throw new GoogleAdsError(
        "OAUTH_REQUIRED",
        409,
        "Conclua o OAuth oficial do Google Ads antes de escolher a conta.",
      );
    const allowed = (
      Array.isArray(row.metadata?.accessibleCustomerIds) ? row.metadata.accessibleCustomerIds : []
    ).map((x: any) => this.normalizeCustomerId(x));
    if (!allowed.includes(customerId))
      throw new GoogleAdsError(
        "CUSTOMER_NOT_AUTHORIZED",
        403,
        "Essa conta não foi retornada pelo OAuth Google Ads.",
      );
    const metadata = {
      ...row.metadata,
      selectedCustomerId: customerId,
      accountSelectionRequired: false,
      connectedAt: new Date().toISOString(),
    };
    const updated = await this.pool.query(
      `update media_connections set external_account_id=$1,account_name=$2,status='connected',metadata=$3::jsonb,updated_at=now() where id=$4 and owner_id=$5 returning id,provider,external_account_id as "externalAccountId",account_name as "accountName",status,scopes,metadata,created_at as "createdAt",updated_at as "updatedAt"`,
      [customerId, accountName, JSON.stringify(metadata), connectionId, owner],
    );
    return updated.rows[0];
  }
  private async refreshAccessToken(refreshToken: string) {
    const body = new URLSearchParams({
      client_id: this.options.clientId!,
      client_secret: this.options.clientSecret!,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    });
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(20_000),
    });
    const payload: any = await r.json().catch(() => ({}));
    if (!r.ok || !payload.access_token)
      throw new GoogleAdsError(
        "TOKEN_REFRESH_FAILED",
        502,
        "Não foi possível renovar o acesso ao Google Ads.",
        payload,
      );
    return payload.access_token as string;
  }
  async metrics(context: any, days = 30) {
    const owner = this.owner(context);
    if (!this.pool)
      throw new GoogleAdsError(
        "PERSISTENCE_REQUIRED",
        503,
        "Métricas Google Ads requerem persistência segura.",
      );
    const { rows } = await this.pool.query(
      `select id,external_account_id as "customerId",account_name as "accountName",credential_ciphertext from media_connections where owner_id=$1 and provider='google_ads' and status='connected' order by updated_at desc limit 1`,
      [owner],
    );
    const row = rows[0];
    if (!row?.credential_ciphertext || !row.customerId)
      throw new GoogleAdsError(
        "GOOGLE_ADS_NOT_CONNECTED",
        409,
        "Conecte uma conta Google Ads para consultar métricas reais.",
      );
    const accessToken = await this.refreshAccessToken(this.decrypt(row.credential_ciphertext)),
      safeDays = Math.min(90, Math.max(1, Math.floor(days))),
      end = new Date(),
      start = new Date(Date.now() - (safeDays - 1) * 86400000),
      iso = (d: Date) => d.toISOString().slice(0, 10);
    const query = `SELECT metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.conversions_value FROM campaign WHERE segments.date BETWEEN '${iso(start)}' AND '${iso(end)}'`;
    const r = await fetch(
      `https://googleads.googleapis.com/${this.apiVersion}/customers/${row.customerId}/googleAds:searchStream`,
      {
        method: "POST",
        headers: this.headers(accessToken),
        body: JSON.stringify({ query }),
        signal: AbortSignal.timeout(30_000),
      },
    );
    const payload: any = await r.json().catch(() => ({}));
    if (!r.ok)
      throw new GoogleAdsError(
        "GOOGLE_ADS_METRICS_FAILED",
        502,
        "Não foi possível consultar as métricas da conta Google Ads.",
        payload,
      );
    const batches = Array.isArray(payload) ? payload : [payload],
      results = batches.flatMap((b: any) => (Array.isArray(b?.results) ? b.results : []));
    let impressions = 0,
      clicks = 0,
      costMicros = 0,
      conversions = 0,
      conversionValue = 0;
    for (const item of results) {
      const m = item?.metrics || {};
      impressions += Number(m.impressions || 0);
      clicks += Number(m.clicks || 0);
      costMicros += Number(m.costMicros || m.cost_micros || 0);
      conversions += Number(m.conversions || 0);
      conversionValue += Number(m.conversionsValue || m.conversions_value || 0);
    }
    const costMinor = Math.round(costMicros / 10_000),
      conversionValueMinor = Math.round(conversionValue * 100);
    return {
      source: "google_ads_api",
      actual: true,
      apiVersion: this.apiVersion,
      connectionId: row.id,
      customerId: row.customerId,
      accountName: row.accountName,
      period: { days: safeDays, start: iso(start), end: iso(end) },
      impressions,
      clicks,
      costMinor,
      conversions,
      conversionValueMinor,
      cpcMinor: clicks ? Math.round(costMinor / clicks) : null,
      costPerConversionMinor: conversions ? Math.round(costMinor / conversions) : null,
      roas: costMinor ? Math.round((conversionValueMinor / costMinor) * 100) / 100 : null,
    };
  }

  // ---------------------------------------------------------------------------
  // Campaign activation (v1) — Google Ads API v25, REST mutate endpoints.
  //
  // Safety contract, enforced here and in MediaCampaignService.activate():
  //  - the gate GOOGLE_ADS_ACTIVATION_ENABLED must be true, otherwise 503;
  //  - everything is created PAUSED (budget -> campaign -> ad group -> ad);
  //    there is NO enable/unpause call anywhere in this file;
  //  - only the OAuth-authorized, selected customer id is ever used;
  //  - the monthly budget is capped (default R$500) and converted to a DAILY
  //    budget (monthly / 30) in micros — Google Ads budgets are daily;
  //  - no keywords are invented: keywords only come from the campaign plan.
  //    A Search campaign without keywords will not serve until keywords are
  //    added; that is intentional — activation only *creates* the paused
  //    structure, it never promises traffic.
  // ---------------------------------------------------------------------------
  private async connectedAccount(context: any): Promise<GoogleAdsConnection> {
    const owner = this.owner(context);
    if (this.options.connectionResolver) {
      const resolved = await this.options.connectionResolver(owner);
      if (!resolved)
        throw new GoogleAdsError(
          "GOOGLE_ADS_NOT_CONNECTED",
          409,
          "Conecte uma conta Google Ads para ativar a campanha.",
        );
      return resolved;
    }
    if (!this.pool)
      throw new GoogleAdsError(
        "PERSISTENCE_REQUIRED",
        503,
        "Ativação Google Ads requer persistência segura.",
      );
    const { rows } = await this.pool.query(
      `select id,external_account_id as "customerId",metadata,credential_ciphertext from media_connections where owner_id=$1 and provider='google_ads' and status='connected' order by updated_at desc limit 1`,
      [owner],
    );
    const row = rows[0];
    const customerId = this.normalizeCustomerId(
      row?.metadata?.selectedCustomerId || row?.customerId,
    );
    if (!row?.credential_ciphertext || !customerId)
      throw new GoogleAdsError(
        "GOOGLE_ADS_NOT_CONNECTED",
        409,
        "Conecte uma conta Google Ads para ativar a campanha.",
      );
    return {
      customerId,
      refreshToken: this.decrypt(row.credential_ciphertext),
      connectionId: row.id,
    };
  }

  private async mutate(
    customerId: string,
    service: string,
    operations: unknown[],
    accessToken: string,
  ): Promise<any[]> {
    if (!this.options.developerToken)
      throw new GoogleAdsError(
        "GOOGLE_ADS_DEVELOPER_TOKEN_REQUIRED",
        503,
        "Configure GOOGLE_ADS_DEVELOPER_TOKEN: o developer token continua obrigatório em todas as chamadas da API v25.",
      );
    const r = await fetch(
      `https://googleads.googleapis.com/${this.apiVersion}/customers/${customerId}/${service}:mutate`,
      {
        method: "POST",
        headers: this.headers(accessToken),
        body: JSON.stringify({ operations }),
        signal: AbortSignal.timeout(30_000),
      },
    );
    const payload: any = await r.json().catch(() => ({}));
    if (!r.ok)
      throw new GoogleAdsError(
        "GOOGLE_ADS_MUTATE_FAILED",
        502,
        `O Google Ads não concluiu a operação ${service}.`,
        payload,
      );
    const results = Array.isArray(payload?.results) ? payload.results : [];
    if (!results.length)
      throw new GoogleAdsError(
        "GOOGLE_ADS_MUTATE_EMPTY",
        502,
        `O Google Ads não retornou o recurso criado (${service}).`,
        payload,
      );
    return results;
  }

  private static textAsset(text: string) {
    return { text };
  }

  async createPausedSearchCampaign(
    context: any,
    input: GoogleAdsActivationInput,
  ): Promise<GoogleAdsActivationResources> {
    if (!this.activationEnabled)
      throw new GoogleAdsError(
        "GOOGLE_ADS_ACTIVATION_NOT_ENABLED",
        503,
        "Ativação Google Ads desligada. Habilite GOOGLE_ADS_ACTIVATION_ENABLED=true para testar com uma conta de teste.",
      );
    if (!this.configured)
      throw new GoogleAdsError(
        "GOOGLE_ADS_NOT_CONFIGURED",
        503,
        "OAuth Google Ads não configurado.",
      );
    const monthly = Number(input.monthlyBudgetBrl);
    if (!Number.isFinite(monthly) || monthly <= 0 || monthly > this.activationMonthlyCapBrl)
      throw new GoogleAdsError(
        "GOOGLE_ADS_ACTIVATION_OVER_CAP",
        400,
        `Orçamento mensal inválido para ativação (limite R$${this.activationMonthlyCapBrl}).`,
      );
    const headlines = [...new Set((input.headlines || []).map((h) => h.trim()).filter(Boolean))]
      .map((h) => h.slice(0, 30))
      .filter(Boolean);
    const descriptions = [
      ...new Set((input.descriptions || []).map((d) => d.trim()).filter(Boolean)),
    ]
      .map((d) => d.slice(0, 90))
      .filter(Boolean);
    if (headlines.length < 3)
      throw new GoogleAdsError(
        "GOOGLE_ADS_RSA_HEADLINES_REQUIRED",
        400,
        "O anúncio responsivo precisa de ao menos 3 títulos distintos (até 30 caracteres).",
      );
    if (descriptions.length < 2)
      throw new GoogleAdsError(
        "GOOGLE_ADS_RSA_DESCRIPTIONS_REQUIRED",
        400,
        "O anúncio responsivo precisa de ao menos 2 descrições distintas (até 90 caracteres).",
      );
    let finalUrl: string;
    try {
      const u = new URL(input.finalUrl);
      if (u.protocol !== "https:" && u.protocol !== "http:")
        throw new Error("protocol");
      finalUrl = u.toString();
    } catch {
      throw new GoogleAdsError(
        "GOOGLE_ADS_FINAL_URL_REQUIRED",
        400,
        "Informe uma URL final válida (landing) para o anúncio.",
      );
    }
    const account = await this.connectedAccount(context),
      accessToken = await this.refreshAccessToken(account.refreshToken),
      customerId = account.customerId,
      // Google Ads budgets are DAILY amounts in micros (1 BRL = 1.000.000 micros).
      dailyBudgetMicros = Math.round((monthly * 1_000_000) / 30),
      today = new Date().toISOString().slice(0, 10).replace(/-/g, ""),
      campaignName = String(input.campaignName || "Campanha MODO").slice(0, 160),
      adGroupName = String(input.adGroupName || `${campaignName} | Grupo 1`).slice(0, 160);

    const [budgetResult] = await this.mutate(
      customerId,
      "campaignBudgets",
      [
        {
          create: {
            name: `${campaignName} | Orçamento`,
            deliveryMethod: "STANDARD",
            amountMicros: String(dailyBudgetMicros),
            explicitlyShared: false,
          },
        },
      ],
      accessToken,
    );
    const budgetResourceName = String(budgetResult?.resourceName || "");
    if (!budgetResourceName)
      throw new GoogleAdsError(
        "GOOGLE_ADS_MUTATE_EMPTY",
        502,
        "O Google Ads não retornou o orçamento criado.",
      );

    const [campaignResult] = await this.mutate(
      customerId,
      "campaigns",
      [
        {
          create: {
            name: campaignName,
            // NEVER ENABLED on creation. A human enables it in Google Ads
            // after reviewing the paused campaign. No unpause endpoint exists.
            status: "PAUSED",
            advertisingChannelType: "SEARCH",
            campaignBudget: budgetResourceName,
            manualCpc: {},
            networkSettings: {
              targetGoogleSearch: true,
              targetSearchNetwork: true,
              targetContentNetwork: false,
              targetPartnerSearchNetwork: false,
            },
            // Required in v25 (Add Campaigns sample). Brazil is out of scope
            // of EU political ads; the declaration is still mandatory.
            containsEuPoliticalAdvertising: "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING",
            startDate: today,
          },
        },
      ],
      accessToken,
    );
    const campaignResourceName = String(campaignResult?.resourceName || "");
    if (!campaignResourceName)
      throw new GoogleAdsError(
        "GOOGLE_ADS_MUTATE_EMPTY",
        502,
        "O Google Ads não retornou a campanha criada.",
      );

    const cpcBidMicros = Math.round(
      (Number.isFinite(Number(input.cpcBrl)) && Number(input.cpcBrl) > 0
        ? Number(input.cpcBrl)
        : 0.5) * 1_000_000,
    );
    const [adGroupResult] = await this.mutate(
      customerId,
      "adGroups",
      [
        {
          create: {
            name: adGroupName,
            status: "PAUSED",
            campaign: campaignResourceName,
            type: "SEARCH_STANDARD",
            cpcBidMicros: String(cpcBidMicros),
          },
        },
      ],
      accessToken,
    );
    const adGroupResourceName = String(adGroupResult?.resourceName || "");
    if (!adGroupResourceName)
      throw new GoogleAdsError(
        "GOOGLE_ADS_MUTATE_EMPTY",
        502,
        "O Google Ads não retornou o grupo de anúncios criado.",
      );

    const [adResult] = await this.mutate(
      customerId,
      "adGroupAds",
      [
        {
          create: {
            adGroup: adGroupResourceName,
            status: "PAUSED",
            ad: {
              finalUrls: [finalUrl],
              responsiveSearchAd: {
                headlines: headlines.map(GoogleAdsService.textAsset),
                descriptions: descriptions.map(GoogleAdsService.textAsset),
              },
            },
          },
        },
      ],
      accessToken,
    );
    const adResourceName = String(adResult?.resourceName || "");
    if (!adResourceName)
      throw new GoogleAdsError(
        "GOOGLE_ADS_MUTATE_EMPTY",
        502,
        "O Google Ads não retornou o anúncio criado.",
      );

    // Keywords are optional and never invented. If they fail, the paused
    // campaign/ad already exist and are returned — the caller persists the
    // partial result and reports keywordsError instead of failing silently.
    const keywords = [...new Set((input.keywords || []).map((k) => k.trim()).filter(Boolean))].slice(
      0,
      20,
    );
    let keywordResourceNames: string[] = [];
    let keywordsError: string | undefined;
    if (keywords.length) {
      try {
        const results = await this.mutate(
          customerId,
          "adGroupCriteria",
          keywords.map((text) => ({
            create: {
              adGroup: adGroupResourceName,
              status: "ENABLED",
              keyword: { text, matchType: "BROAD" },
            },
          })),
          accessToken,
        );
        keywordResourceNames = results.map((r: any) => String(r?.resourceName || "")).filter(Boolean);
      } catch (e) {
        keywordsError = e instanceof Error ? e.message : "Falha ao criar palavras-chave.";
      }
    }

    return {
      customerId,
      budgetResourceName,
      campaignResourceName,
      adGroupResourceName,
      adResourceName,
      keywordResourceNames,
      dailyBudgetMicros,
      status: "PAUSED",
      ...(keywordsError ? { keywordsError } : {}),
    };
  }
}
