/**
 * DocWallet "escondido" no Modo — cliente de servico (frente D, 11/12/2026).
 *
 * CONTRATO PROPOSTO (frente A, docwallet-backend): API key por produto +
 * webhook HMAC + quotas/mediacao. Na data desta PR esse contrato ainda NAO
 * esta no main do docwallet-backend (so existem os bridges NexOffice e o
 * login de conta de usuario). Este cliente e escrito contra o contrato
 * documentado em docs/DOCWALLET-ESCONDIDO.md e fica DESLIGADO por padrao:
 * sem DOCWALLET_HIDDEN_ENABLED=true ele nao faz nenhuma chamada de rede e
 * nao altera nenhum fluxo atual do produto.
 *
 * Envs (server-only, nunca expor ao browser):
 *   DOCWALLET_HIDDEN_ENABLED  "true" liga; qualquer outro valor = desligado
 *   DOCWALLET_BASE_URL        ex.: https://docwallet-backend.onrender.com
 *   DOCWALLET_API_KEY         chave do produto modo (emitida pela frente A)
 *   DOCWALLET_WEBHOOK_SECRET  segredo HMAC do webhook de conclusao
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const DOCWALLET_PRODUCT = "modo" as const;

/** Limites mensais por plano de origem: [documentos ativos, assin. eletronicas, assin. ICP].
 *  Custo Lacuna R$ 0,50/ICP: teto de custo ICP fica entre ~1,5% e ~5% do preco do plano. */
export const DOCWALLET_PLAN_LIMITS = {
  essencial: { documents: 100, electronicSignatures: 10, icpSignatures: 3 },
  presenca: { documents: 500, electronicSignatures: 30, icpSignatures: 10 },
  agencia: { documents: 2000, electronicSignatures: 100, icpSignatures: 30 },
} as const;

export type DocWalletPlanCode = keyof typeof DOCWALLET_PLAN_LIMITS;
export type DocWalletUsage = { documents: number; electronicSignatures: number; icpSignatures: number };

export class DocWalletHiddenError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message); this.name = "DocWalletHiddenError"; this.code = code;
  }
}

type Env = Record<string, string | undefined>;

export function docWalletHiddenEnabled(env: Env = process.env): boolean {
  return env.DOCWALLET_HIDDEN_ENABLED === "true";
}

export function docWalletHiddenConfigured(env: Env = process.env): boolean {
  return Boolean(env.DOCWALLET_BASE_URL && env.DOCWALLET_API_KEY);
}

/** Pre-checagem local de quota. A fonte da verdade e o backend DocWallet
 *  (frente A); isto so evita chamar a API quando ja sabemos que estourou. */
export function checkDocWalletQuota(
  plan: DocWalletPlanCode, usage: DocWalletUsage,
  kind: "document" | "electronic" | "icp",
): { allowed: boolean; limit: number; used: number; warn80: boolean } {
  const limits = DOCWALLET_PLAN_LIMITS[plan];
  const limit = kind === "document" ? limits.documents
    : kind === "electronic" ? limits.electronicSignatures : limits.icpSignatures;
  const used = kind === "document" ? usage.documents
    : kind === "electronic" ? usage.electronicSignatures : usage.icpSignatures;
  return { allowed: used < limit, limit, used, warn80: limit > 0 && used / limit >= 0.8 };
}

export type CreateDocumentInput = {
  externalRef: string;            // id do documento no produto de origem (idempotencia)
  title: string;
  kind: string;                   // ex.: contrato de cliente/freelancer/termo de uso de imagem
  contentText?: string;           // caminho atual do backend: assina texto canonico
  fileBase64?: string;            // PDF real: depende da frente A/B entregar
  parties: Array<{ name: string; email: string; role?: string }>;
  signatureMode: "electronic" | "icp";
  workspaceRef: string;           // workspace/tenant no produto de origem
  userRef: string;
  planCode: DocWalletPlanCode;
};

type FetchFn = typeof fetch;

/** Cria documento + pedido de assinatura no DocWallet. Fail-closed:
 *  desligado -> erro "disabled" sem rede; ligado sem chave -> "not_configured". */
export async function createDocWalletDocument(
  input: CreateDocumentInput,
  opts: { env?: Env; fetchFn?: FetchFn } = {},
): Promise<{ documentId: string; signatureId: string | null; status: string }> {
  const env = opts.env ?? process.env;
  if (!docWalletHiddenEnabled(env))
    throw new DocWalletHiddenError("disabled", "Documentos/assinaturas ainda nao habilitados neste produto.");
  if (!docWalletHiddenConfigured(env))
    throw new DocWalletHiddenError("not_configured", "Integracao de documentos nao configurada.");
  const fetchFn = opts.fetchFn ?? fetch;
  const base = String(env.DOCWALLET_BASE_URL).replace(/\/$/, "");
  const res = await fetchFn(`${base}/api/service/v1/documents`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${env.DOCWALLET_API_KEY}`,
      "x-docwallet-product": DOCWALLET_PRODUCT,
      "idempotency-key": `${DOCWALLET_PRODUCT}:${input.externalRef}`,
    },
    body: JSON.stringify({
      external_ref: input.externalRef, title: input.title, kind: input.kind,
      content_text: input.contentText ?? null, file_base64: input.fileBase64 ?? null,
      parties: input.parties, signature_mode: input.signatureMode,
      workspace_ref: input.workspaceRef, user_ref: input.userRef, plan_code: input.planCode,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const body: any = await res.json().catch(() => ({}));
  if (res.status === 402 || body?.error === "quota_exceeded")
    throw new DocWalletHiddenError("quota_exceeded", "Franquia mensal de documentos/assinaturas do seu plano acabou.");
  if (!res.ok)
    throw new DocWalletHiddenError("upstream", `DocWallet respondeu ${res.status}.`);
  return {
    documentId: String(body.document?.id ?? body.document_id ?? ""),
    signatureId: body.signature?.id ? String(body.signature.id) : null,
    status: String(body.signature?.status ?? body.document?.status ?? "pending"),
  };
}

/** Verifica webhook de conclusao: header `x-docwallet-signature: t=<unix>,v1=<hmac-sha256 hex>`
 *  sobre `${t}.${rawBody}`, janela de 5 min contra replay. */
export function verifyDocWalletWebhook(
  rawBody: string, header: string | null | undefined, secret: string | undefined,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(header.split(",").map((s) => s.trim().split("=", 2)));
  const t = Number(parts.t); const v1 = parts.v1 ?? "";
  if (!Number.isFinite(t) || Math.abs(nowSeconds - t) > 300 || !/^[0-9a-f]{64}$/.test(v1)) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
  return timingSafeEqual(Buffer.from(expected), Buffer.from(v1));
}
