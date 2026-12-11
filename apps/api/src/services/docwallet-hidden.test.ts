import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  checkDocWalletQuota, createDocWalletDocument, createDocWalletSignature,
  docWalletHiddenEnabled, docWalletPlanForModoPlan, getDocWalletUsage,
  parseDocWalletWebhookEvent, processDocWalletWebhookOnce,
  verifyDocWalletWebhook, DOCWALLET_PLAN_LIMITS,
} from "./docwallet-hidden.js";

// Contrato REAL docwallet-backend PR #41 (rodada 2 reconciliacao A x D).
const env = { DOCWALLET_HIDDEN_ENABLED: "true", DOCWALLET_BASE_URL: "https://dw.example", DOCWALLET_API_KEY: "dwsk_abc.segredo" };
const sigInput = { externalRef: "doc-1", title: "Contrato", contentText: "texto",
  workspaceRef: "org-9", planCode: "agencia" as const,
  parties: [{ name: "Ana", email: "ana@example.com" }], signatureMode: "electronic" as const };

describe("DocWallet escondido Modo (contrato real #41, flag off por padrao)", () => {
  it("desligado: nao chama a rede", async () => {
    const fetchFn = vi.fn();
    expect(docWalletHiddenEnabled({})).toBe(false);
    await expect(createDocWalletSignature(sigInput, { env: {}, fetchFn: fetchFn as any }))
      .rejects.toMatchObject({ code: "disabled" });
    expect(fetchFn).not.toHaveBeenCalled();
  });
  it("ligado sem chave: fail-closed not_configured", async () => {
    await expect(createDocWalletSignature(sigInput, { env: { DOCWALLET_HIDDEN_ENABLED: "true" } }))
      .rejects.toMatchObject({ code: "not_configured" });
  });
  it("assinatura: workspace_ref/limites derivados da sessao+plano (rodada 3)", async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ success: true,
      signature: { id: "s1", status: "pending", mode: "electronic",
        source: { kind: "text_fallback" }, parties: [] } }),
      { status: 201, headers: { "content-type": "application/json" } }));
    const out = await createDocWalletSignature(sigInput, { env, fetchFn: fetchFn as any });
    expect(out.signatureId).toBe("s1");
    const [url, init]: any[] = fetchFn.mock.calls[0] as any;
    expect(url).toBe("https://dw.example/api/service/v1/signatures");
    expect(init.headers["idempotency-key"]).toBe("modo:signature:doc-1");
    expect(init.headers["x-docwallet-product"]).toBeUndefined();
    const payload = JSON.parse(init.body);
    expect(payload.content).toBe("texto");
    expect(payload.workspace_ref).toBe("modo:org-9");
    expect(payload.workspace_limits).toEqual(
      { documents: 2000, electronic_signatures: 100, icp_signatures: 30 });
    expect(payload.plan_code).toBeUndefined();
    expect(payload.file_base64).toBeUndefined();
  });
  it("documento separado: POST /documents com pdf_base64", async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ success: true,
      document: { id: "d1", title: "Contrato", filename: "c.pdf", sha256: "abc",
        sizeBytes: 10, externalRef: "doc-1" } }), { status: 201 }));
    const out = await createDocWalletDocument(
      { externalRef: "doc-1", title: "Contrato", pdfBase64: "JVBERi0=", filename: "c.pdf",
        workspaceRef: "org-9", planCode: "presenca" },
      { env, fetchFn: fetchFn as any });
    expect(out.documentId).toBe("d1");
    const [url, init]: any[] = fetchFn.mock.calls[0] as any;
    expect(url).toBe("https://dw.example/api/service/v1/documents");
    expect(JSON.parse(init.body).pdf_base64).toBe("JVBERi0=");
  });
  it("402 service_quota mapeado com limit", async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ success: false,
      error: "Quota", code: "service_quota", scope: "workspace",
      metric: "electronic_signatures", limit: 100, used: 100,
      workspace_ref: "modo:org-9", period: "2026-12" }),
      { status: 402 }));
    await expect(createDocWalletSignature(sigInput, { env, fetchFn: fetchFn as any }))
      .rejects.toMatchObject({ code: "quota_exceeded",
        quota: { scope: "workspace", metric: "electronic_signatures", limit: 100, used: 100 } });
  });
  it("usage por workspace/periodo", async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ success: true,
      product: "modo", originPlan: "pro", period: "2026-12",
      usage: { documents: 0, signatures: 1, icp: 0, whatsapp: 0 }, quotas: {} }), { status: 200 }));
    await getDocWalletUsage({ env, fetchFn: fetchFn as any, workspaceRef: "org-9", period: "2026-12" });
    expect((fetchFn.mock.calls[0] as any)[0])
      .toBe("https://dw.example/api/service/v1/usage?workspace_ref=modo%3Aorg-9&period=2026-12");
  });
  it("quota local: bloqueia no teto e avisa em 80%", () => {
    const limit = DOCWALLET_PLAN_LIMITS.agencia.icpSignatures;
    const usage = { documents: 0, electronicSignatures: 0, icpSignatures: limit };
    expect(checkDocWalletQuota("agencia", usage, "icp").allowed).toBe(false);
    expect(checkDocWalletQuota("agencia", { ...usage, icpSignatures: Math.ceil(limit * 0.8) }, "icp").warn80).toBe(true);
  });
  it("webhook real: HMAC valido, replay velho rejeitado, eventId parseado", () => {
    const secret = "s3cr3t";
    const body = JSON.stringify({ eventId: "signature.completed:s1", type: "signature.completed",
      product: "modo", signature: { id: "s1", status: "completed" } });
    const t = 1_800_000_000;
    const sig = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
    expect(verifyDocWalletWebhook(body, `t=${t},v1=${sig}`, secret, t)).toBe(true);
    expect(verifyDocWalletWebhook(body + " ", `t=${t},v1=${sig}`, secret, t)).toBe(false);
    expect(verifyDocWalletWebhook(body, `t=${t},v1=${sig}`, secret, t + 3600)).toBe(false);
    expect(parseDocWalletWebhookEvent(body)?.eventId).toBe("signature.completed:s1");
  });
  it("mapeamento planos Modo: start/presenca/agency_professional; trial sem franquia", () => {
    expect(docWalletPlanForModoPlan("start")).toBe("essencial");
    expect(docWalletPlanForModoPlan("presenca")).toBe("presenca");
    expect(docWalletPlanForModoPlan("agency_professional")).toBe("agencia");
    expect(docWalletPlanForModoPlan("pro")).toBe("agencia");
    expect(docWalletPlanForModoPlan("trial")).toBeNull();
  });
  it("ICP sem PDF recusado sem rede; dedupe replay nao reprocessa", async () => {
    const fetchFn = vi.fn();
    await expect(createDocWalletSignature(
      { ...sigInput, signatureMode: "icp" }, { env, fetchFn: fetchFn as any }))
      .rejects.toMatchObject({ code: "invalid_input" });
    expect(fetchFn).not.toHaveBeenCalled();
    const seen = new Set<string>(); let processed = 0;
    const store = { claim: async (id: string) => !seen.has(id) && (seen.add(id), true) };
    await processDocWalletWebhookOnce("e1", store, async () => { processed++; });
    const replay = await processDocWalletWebhookOnce("e1", store, async () => { processed++; });
    expect(replay.duplicate).toBe(true); expect(processed).toBe(1);
  });
});
