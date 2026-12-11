/**
 * Rotas DocWallet escondido do Modo (frente D). NAO registradas no server.ts
 * nesta PR (evitar conflito com PRs abertas e manter tudo desligado): apos o
 * review, registrar com 2 linhas em server.ts —
 *   import { registerDocWalletHiddenRoutes } from "./routes/docwallet-hidden-routes.js";
 *   await registerDocWalletHiddenRoutes(app);
 * Mesmo registradas, sem DOCWALLET_HIDDEN_ENABLED=true respondem 503.
 * TODO antes de ligar: auth de sessao do Modo + resolver workspace/plano do
 * usuario autenticado (nunca confiar em workspaceRef vindo do corpo).
 */
import type { FastifyInstance } from "fastify";
import {
  createDocWalletDocument, docWalletHiddenEnabled, DocWalletHiddenError,
  verifyDocWalletWebhook, type CreateDocumentInput,
} from "../services/docwallet-hidden.js";

export async function registerDocWalletHiddenRoutes(app: FastifyInstance) {
  app.post("/api/v1/documents/signatures", async (req, reply) => {
    if (!docWalletHiddenEnabled())
      return reply.code(503).send({ ok: false, error: "disabled" });
    try {
      const out = await createDocWalletDocument(req.body as CreateDocumentInput);
      return reply.code(201).send({ ok: true, ...out });
    } catch (e) {
      if (e instanceof DocWalletHiddenError)
        return reply.code(e.code === "quota_exceeded" ? 402 : 502)
          .send({ ok: false, error: e.code, message: e.message });
      return reply.code(502).send({ ok: false, error: "upstream" });
    }
  });

  app.post("/api/v1/documents/webhook", async (req, reply) => {
    if (!docWalletHiddenEnabled())
      return reply.code(503).send({ ok: false, error: "disabled" });
    const raw = typeof req.body === "string" ? req.body : JSON.stringify(req.body ?? {});
    const ok = verifyDocWalletWebhook(
      raw, req.headers["x-docwallet-signature"] as string | undefined,
      process.env.DOCWALLET_WEBHOOK_SECRET);
    if (!ok) return reply.code(401).send({ ok: false, error: "invalid_signature" });
    // TODO: persistir evento com idempotencia (external_ref + event).
    return reply.send({ ok: true });
  });
}
