/**
 * Rotas DocWallet escondido do Modo (frente D; rodada 2: registradas no
 * server.ts, auth de sessao real, contrato real docwallet-backend #41).
 *
 * Seguranca/risco: flag DOCWALLET_HIDDEN_ENABLED != "true" => 503 imediato,
 * sem auth, sem banco, sem rede (servicos de auth/billing so sao criados e
 * inicializados no primeiro request com a flag ligada). Workspace
 * (organizacao) e plano vem SEMPRE da sessao autenticada
 * (AuthService.authenticate + BillingService.getUsage), nunca do corpo:
 * campos workspaceRef/userRef/planCode do corpo sao ignorados.
 * O externalRef do cliente e prefixado com o id da organizacao para a
 * Idempotency-Key ser unica por workspace (backend deduplica por conta).
 *
 * Webhook: corpo bruto via request.rawBody (parser JSON do app.ts ja
 * guarda), HMAC X-DocWallet-Signature, evento real signature.completed.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { AuthError, AuthService } from "../services/auth-service.js";
import { BillingService } from "../services/billing-service.js";
import {
  createDocWalletSignature, docWalletHiddenEnabled, docWalletPlanForModoPlan,
  DocWalletHiddenError, getDocWalletUsage, parseDocWalletWebhookEvent,
  processDocWalletWebhookOnce, verifyDocWalletWebhook,
  DOCWALLET_PLAN_LIMITS, type CreateSignatureInput,
} from "../services/docwallet-hidden.js";
import { createDocWalletWebhookStore } from "../services/docwallet-webhook-store.js";

interface Options {
  databaseUrl?: string;
  databaseSsl?: boolean;
  sessionDays?: number;
}

function bearerToken(request: FastifyRequest): string {
  const value = request.headers.authorization;
  if (!value?.startsWith("Bearer "))
    throw new AuthError("UNAUTHORIZED", 401, "Faca login para continuar.");
  return value.slice(7).trim();
}

export async function registerDocWalletHiddenRoutes(app: FastifyInstance, options: Options = {}) {
  // Lazy: nada de pool/tabela enquanto a flag estiver desligada.
  let services: { auth: AuthService; billing: BillingService } | null = null;
  async function getServices() {
    if (!services) {
      const auth = new AuthService({
        databaseUrl: options.databaseUrl, databaseSsl: options.databaseSsl,
        sessionDays: options.sessionDays,
      });
      const billing = new BillingService({
        databaseUrl: options.databaseUrl, databaseSsl: options.databaseSsl,
      });
      await Promise.all([auth.initialize(), billing.initialize()]);
      services = { auth, billing };
      app.addHook("onClose", async () => {
        await Promise.all([auth.close(), billing.close()]);
      });
    }
    return services;
  }

  app.post("/api/v1/documents/signatures", async (req, reply) => {
    if (!docWalletHiddenEnabled())
      return reply.code(503).send({ ok: false, error: "disabled" });
    try {
      const { auth, billing } = await getServices();
      const context = await auth.authenticate(bearerToken(req));
      const usage = await billing.getUsage(context.organization.id);
      if (!["active", "retrying"].includes(usage.status))
        return reply.code(403).send({ ok: false, error: "subscription_inactive" });
      const planCode = docWalletPlanForModoPlan(usage.plan);
      if (!planCode)
        return reply.code(403).send({ ok: false, error: "plan_not_eligible" });

      const body = (req.body ?? {}) as Record<string, unknown>;
      // workspace/plano/usuario: da sessao. Corpo so traz o documento.
      const clientRef = String(body.externalRef ?? "").trim();
      if (!clientRef)
        return reply.code(400).send({ ok: false, error: "externalRef obrigatorio" });
      if (body.signatureMode === "icp" && typeof body.pdfBase64 !== "string")
        return reply.code(400).send({ ok: false, error: "icp_requires_pdf",
          message: "Assinatura ICP-Brasil exige o PDF original." });
      const input: CreateSignatureInput = {
        externalRef: `${context.organization.id}:${clientRef}`,
        // workspace_ref/limites: derivados no cliente de servico a partir
        // da organizacao da sessao + plano do billing. Corpo nunca manda.
        workspaceRef: String(context.organization.id), planCode,
        title: String(body.title ?? "Contrato"),
        contentText: typeof body.contentText === "string" ? body.contentText : undefined,
        pdfBase64: typeof body.pdfBase64 === "string" ? body.pdfBase64 : undefined,
        filename: typeof body.filename === "string" ? body.filename : undefined,
        parties: Array.isArray(body.parties) ? (body.parties as CreateSignatureInput["parties"]) : [],
        signatureMode: body.signatureMode === "icp" ? "icp" : "electronic",
      };
      const out = await createDocWalletSignature(input);
      return reply.code(201).send({
        ok: true, ...out, planCode, limits: DOCWALLET_PLAN_LIMITS[planCode],
      });
    } catch (e) {
      if (e instanceof AuthError)
        return reply.code(e.statusCode).send({ ok: false, error: e.code, message: e.message });
      if (e instanceof DocWalletHiddenError)
        return reply.code(
          e.code === "quota_exceeded" ? 402
          : e.code === "invalid_input" ? 400
          : e.code === "disabled" || e.code === "not_configured" ? 503 : 502,
        ).send({ ok: false, error: e.code, message: e.message, limit: e.limit, quota: e.quota ?? null });
      req.log.error(e);
      return reply.code(502).send({ ok: false, error: "upstream" });
    }
  });

  app.get("/api/v1/documents/status", async (req, reply) => {
    if (!docWalletHiddenEnabled())
      return reply.code(503).send({ ok: false, error: "disabled" });
    try {
      const { auth, billing } = await getServices();
      const context = await auth.authenticate(bearerToken(req));
      const usage = await billing.getUsage(context.organization.id);
      if (!["active", "retrying"].includes(usage.status))
        return reply.code(403).send({ ok: false, error: "subscription_inactive" });
      const planCode = docWalletPlanForModoPlan(usage.plan);
      if (!planCode)
        return reply.code(403).send({ ok: false, error: "plan_not_eligible" });
      const backendUsage = await getDocWalletUsage({
        workspaceRef: String(context.organization.id),
      }).catch(() => null);
      return reply.send({ ok: true, planCode,
        limits: DOCWALLET_PLAN_LIMITS[planCode], backendUsage });
    } catch (e) {
      if (e instanceof AuthError)
        return reply.code(e.statusCode).send({ ok: false, error: e.code, message: e.message });
      req.log.error(e);
      return reply.code(502).send({ ok: false, error: "upstream" });
    }
  });

  app.post("/api/v1/documents/webhook", async (req, reply) => {
    if (!docWalletHiddenEnabled())
      return reply.code(503).send({ ok: false, error: "disabled" });
    const raw = (req as unknown as { rawBody?: string }).rawBody
      ?? (typeof req.body === "string" ? req.body : JSON.stringify(req.body ?? {}));
    const ok = verifyDocWalletWebhook(
      raw, req.headers["x-docwallet-signature"] as string | undefined,
      process.env.DOCWALLET_WEBHOOK_SECRET);
    if (!ok) return reply.code(401).send({ ok: false, error: "invalid_signature" });
    const event = parseDocWalletWebhookEvent(raw);
    if (!event || event.type !== "signature.completed")
      return reply.code(400).send({ ok: false, error: "invalid_event" });
    const headerEventId = req.headers["x-docwallet-event-id"];
    if (headerEventId && headerEventId !== event.eventId)
      return reply.code(400).send({ ok: false, error: "event_id_mismatch" });
    try {
      // Dedupe persistente por eventId (tabela SQL_DOCWALLET_WEBHOOK_EVENTS.sql,
      // nao aplicada): replay = 200 sem reprocessar.
      const store = createDocWalletWebhookStore({
        databaseUrl: options.databaseUrl, databaseSsl: options.databaseSsl });
      const { duplicate } = await processDocWalletWebhookOnce(event.eventId, store, async () => {
        req.log.info({ eventId: event.eventId, signatureId: event.signature?.id },
          "DocWallet signature.completed");
        // TODO pos-tabela: atualizar contrato local pelo signature.id.
      });
      return reply.send({ ok: true, accepted: event.type, eventId: event.eventId, duplicate });
    } catch (e) {
      req.log.error(e);
      return reply.code(503).send({ ok: false, error: "dedupe_store_unavailable" });
    }
  });
}
