/**
 * DocWallet "escondido" no Modo — cliente de servico
 * (frente D 11/12/2026; reconciliado rodada 2 com o contrato REAL da
 * PR docwallet-backend #41, dw_service_api.py, flag backend desligada).
 *
 * Contrato real (divergencias vs proposto da frente D em
 * docs/DOCWALLET-ESCONDIDO.md):
 * - Auth: Authorization: Bearer dwsk_<prefix>.<segredo> (escopos por chave).
 *   NAO existe header X-DocWallet-Product: o produto vem da conta da chave.
 * - Documento e assinatura sao chamadas SEPARADAS:
 *   POST /api/service/v1/documents  {title, content_text XOR pdf_base64,
 *     filename?, external_ref?} -> 201 {success, document:{id,title,
 *     filename,sha256,sizeBytes,externalRef}} (sem assinatura, sem status).
 *   POST /api/service/v1/signatures {title, content XOR pdf_base64,
 *     filename?, parties[{name,email?,phone?}], signature_mode}
 *     -> 201 {success, signature:{id,title,status,mode,source,parties}}.
 *   Campos do proposto kind/file_base64/workspace_ref/user_ref/plan_code
 *   sao IGNORADOS pelo backend — nao enviar. Quota e por CONTA de servico
 *   (agregada do produto) e mes, nao por workspace/plano do payload.
 * - GET /api/service/v1/documents/:id, GET .../signatures/:id,
 *   GET /api/service/v1/usage (sem query: periodo corrente da conta).
 * - Erros: 404 flag backend desligada, 401 chave invalida/expirada,
 *   403 escopo/conta inativa, 402 {code:"service_quota",limit:{kind,limit,
 *   used}}, 409 Idempotency-Key com outro payload, 400/413 validacao.
 * - Idempotencia: header Idempotency-Key (max 180, por conta, SEM separar
 *   por rota no backend) — por isso a chave aqui leva o namespace da
 *   operacao: "<produto>:document:<externalRef>" / ":signature:".
 * - Webhook: SOMENTE signature.completed; payload {eventId,type,product,
 *   signature:{id,title,status,finalHash,completedAt}} (sem external_ref);
 *   headers X-DocWallet-Signature: t=<unix>,v1=<hmac de "t.rawBody"> e
 *   X-DocWallet-Event-Id; janela 300s; dedupe do receptor por eventId.
 *
 * DESLIGADO por padrao: sem DOCWALLET_HIDDEN_ENABLED=true nenhuma rede.
 * Envs (server-only): DOCWALLET_HIDDEN_ENABLED, DOCWALLET_BASE_URL,
 * DOCWALLET_API_KEY (dwsk_...), DOCWALLET_WEBHOOK_SECRET.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const DOCWALLET_PRODUCT = "modo" as const;

/** Limites mensais PROPOSTOS por plano do produto (pre-checagem local/UI).
 *  O backend #41 impoe quota por conta de servico (quotas da conta no
 *  provisionamento), nao por workspace — ver docs. Custo Lacuna R$ 0,50/ICP. */
export const DOCWALLET_PLAN_LIMITS = {
  essencial: { documents: 100, electronicSignatures: 10, icpSignatures: 3 },
  presenca: { documents: 500, electronicSignatures: 30, icpSignatures: 10 },
  agencia: { documents: 2000, electronicSignatures: 100, icpSignatures: 30 },
} as const;

export type DocWalletPlanCode = keyof typeof DOCWALLET_PLAN_LIMITS;
export type DocWalletUsage = { documents: number; electronicSignatures: number; icpSignatures: number };

export class DocWalletHiddenError extends Error {
  code: string;
  status?: number;
  limit?: { kind: string; limit: number; used: number };
  constructor(code: string, message: string, extra?: { status?: number; limit?: { kind: string; limit: number; used: number } }) {
    super(message); this.name = "DocWalletHiddenError"; this.code = code;
    this.status = extra?.status; this.limit = extra?.limit;
  }
}

type Env = Record<string, string | undefined>;
type FetchFn = typeof fetch;

export function docWalletHiddenEnabled(env: Env = process.env): boolean {
  return env.DOCWALLET_HIDDEN_ENABLED === "true";
}
export function docWalletHiddenConfigured(env: Env = process.env): boolean {
  return Boolean(env.DOCWALLET_BASE_URL && env.DOCWALLET_API_KEY);
}

/** Pre-checagem local. Fonte da verdade: quota da conta no backend (402). */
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

function assertEnabledConfigured(env: Env) {
  if (!docWalletHiddenEnabled(env))
    throw new DocWalletHiddenError("disabled", "Documentos/assinaturas ainda nao habilitados neste produto.");
  if (!docWalletHiddenConfigured(env))
    throw new DocWalletHiddenError("not_configured", "Integracao de documentos nao configurada.");
}

function idempotencyKey(operation: "document" | "signature", externalRef: string): string {
  const key = `${DOCWALLET_PRODUCT}:${operation}:${externalRef}`;
  if (!externalRef || key.length > 180)
    throw new DocWalletHiddenError("invalid_input", "externalRef vazio ou longo demais para Idempotency-Key (max 180).");
  return key;
}

async function serviceRequest(
  path: string, init: { method: string; body?: unknown; idempotencyKey?: string },
  opts: { env?: Env; fetchFn?: FetchFn },
): Promise<any> {
  const env = opts.env ?? process.env;
  assertEnabledConfigured(env);
  const fetchFn = opts.fetchFn ?? fetch;
  const base = String(env.DOCWALLET_BASE_URL).replace(/\/$/, "");
  const headers: Record<string, string> = {
    "content-type": "application/json",
    authorization: `Bearer ${env.DOCWALLET_API_KEY}`,
  };
  if (init.idempotencyKey) headers["idempotency-key"] = init.idempotencyKey;
  const res = await fetchFn(`${base}${path}`, {
    method: init.method, headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(15_000),
  });
  const body: any = await res.json().catch(() => ({}));
  if (res.ok) return body;
  const message = typeof body?.error === "string" ? body.error : `DocWallet respondeu ${res.status}.`;
  if (res.status === 402 && body?.code === "service_quota")
    throw new DocWalletHiddenError("quota_exceeded",
      "Franquia mensal de documentos/assinaturas acabou.", { status: 402, limit: body.limit });
  if (res.status === 409)
    throw new DocWalletHiddenError("idempotency_conflict", message, { status: 409 });
  if (res.status === 401 || res.status === 403)
    throw new DocWalletHiddenError("upstream_auth", message, { status: res.status });
  if (res.status === 404)
    throw new DocWalletHiddenError("upstream_not_found_or_disabled", message, { status: 404 });
  throw new DocWalletHiddenError("upstream", message, { status: res.status });
}

function contentFields(input: { contentText?: string; pdfBase64?: string; filename?: string }) {
  const hasText = Boolean(input.contentText?.trim());
  const hasPdf = Boolean(input.pdfBase64);
  if (hasText === hasPdf)
    throw new DocWalletHiddenError("invalid_input", "Informe exatamente um de contentText ou pdfBase64.");
  return hasPdf
    ? { pdf_base64: input.pdfBase64, filename: input.filename ?? "documento.pdf" }
    : { content_text: input.contentText, ...(input.filename ? { filename: input.filename } : {}) };
}

export type CreateDocumentInput = {
  externalRef: string; title: string;
  contentText?: string; pdfBase64?: string; filename?: string;
};

/** POST /api/service/v1/documents — SO guarda o documento (nao assina). */
export async function createDocWalletDocument(
  input: CreateDocumentInput, opts: { env?: Env; fetchFn?: FetchFn } = {},
): Promise<{ documentId: string; title: string; filename: string; sha256: string; sizeBytes: number; externalRef: string | null }> {
  const fields = contentFields(input);
  const body = await serviceRequest("/api/service/v1/documents", {
    method: "POST",
    idempotencyKey: idempotencyKey("document", input.externalRef),
    body: { title: input.title, external_ref: input.externalRef, ...fields },
  }, opts);
  const d = body.document ?? {};
  return { documentId: String(d.id ?? ""), title: String(d.title ?? input.title),
    filename: String(d.filename ?? ""), sha256: String(d.sha256 ?? ""),
    sizeBytes: Number(d.sizeBytes ?? 0), externalRef: d.externalRef ?? null };
}

export type CreateSignatureInput = {
  externalRef: string; title: string;
  contentText?: string; pdfBase64?: string; filename?: string;
  parties: Array<{ name: string; email?: string; phone?: string }>;
  signatureMode: "electronic" | "icp";
};

/** POST /api/service/v1/signatures — pedido de assinatura (texto ou PDF real). */
export async function createDocWalletSignature(
  input: CreateSignatureInput, opts: { env?: Env; fetchFn?: FetchFn } = {},
): Promise<{ signatureId: string; status: string; mode: string; source: unknown; parties: unknown[] }> {
  if (!input.parties?.length || input.parties.some((p) => !p.name?.trim()))
    throw new DocWalletHiddenError("invalid_input", "Informe ao menos uma parte com nome.");
  const fields = contentFields(input);
  const { content_text, ...rest } = fields as any;
  const body = await serviceRequest("/api/service/v1/signatures", {
    method: "POST",
    idempotencyKey: idempotencyKey("signature", input.externalRef),
    body: { title: input.title, signature_mode: input.signatureMode,
      parties: input.parties, ...(content_text ? { content: content_text } : rest) },
  }, opts);
  const s = body.signature ?? {};
  return { signatureId: String(s.id ?? ""), status: String(s.status ?? "pending"),
    mode: String(s.mode ?? input.signatureMode), source: s.source ?? null,
    parties: Array.isArray(s.parties) ? s.parties : [] };
}

export async function getDocWalletDocument(id: string, opts: { env?: Env; fetchFn?: FetchFn } = {}) {
  const body = await serviceRequest(`/api/service/v1/documents/${encodeURIComponent(id)}`, { method: "GET" }, opts);
  return body.document;
}
export async function getDocWalletSignature(id: string, opts: { env?: Env; fetchFn?: FetchFn } = {}) {
  const body = await serviceRequest(`/api/service/v1/signatures/${encodeURIComponent(id)}`, { method: "GET" }, opts);
  return body.signature;
}
/** Uso da CONTA de servico no periodo corrente (sem filtro workspace/plano). */
export async function getDocWalletUsage(opts: { env?: Env; fetchFn?: FetchFn } = {}) {
  const body = await serviceRequest("/api/service/v1/usage", { method: "GET" }, opts);
  return { product: body.product, originPlan: body.originPlan, period: body.period,
    usage: body.usage, quotas: body.quotas };
}

/** Webhook real: X-DocWallet-Signature t=<unix>,v1=<HMAC-SHA256 de "t.rawBody">, janela 300s. */
export function verifyDocWalletWebhook(
  rawBody: string, header: string | null | undefined, secret: string | undefined,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(header.split(",").map((s) => {
    const i = s.indexOf("="); return [s.slice(0, i).trim(), s.slice(i + 1).trim()];
  }));
  const t = Number(parts.t); const v1 = parts.v1 ?? "";
  if (!Number.isFinite(t) || Math.abs(nowSeconds - t) > 300 || !/^[0-9a-f]{64}$/.test(v1)) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
  return timingSafeEqual(Buffer.from(expected), Buffer.from(v1));
}

export type DocWalletWebhookEvent = {
  eventId: string; type: string; product?: string;
  signature?: { id: string; title?: string; status?: string; finalHash?: string; completedAt?: string | null };
};

/** Payload real do #41 (so signature.completed hoje). Dedupe por eventId. */
export function parseDocWalletWebhookEvent(rawBody: string): DocWalletWebhookEvent | null {
  try {
    const e = JSON.parse(rawBody);
    if (!e || typeof e.eventId !== "string" || typeof e.type !== "string") return null;
    return e as DocWalletWebhookEvent;
  } catch { return null; }
}

/** Planos reais do Modo (PlanSlug do billing) -> franquia DocWallet proposta.
 *  trial/start = Essencial, presenca = Presenca, pro/business = Agencia.
 *  Mapeamento a confirmar pelo Henrique antes de ligar (precos/nomes do
 *  billing divergem da copy comercial Essencial/Presenca/Agencia). */
export function docWalletPlanForModoPlan(plan: string): DocWalletPlanCode | null {
  if (plan === "trial" || plan === "start") return "essencial";
  if (plan === "presenca") return "presenca";
  if (plan === "pro" || plan === "business") return "agencia";
  return null;
}
