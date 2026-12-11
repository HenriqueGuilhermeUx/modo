import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  checkDocWalletQuota, createDocWalletDocument, createDocWalletSignature,
  docWalletHiddenEnabled, getDocWalletUsage, parseDocWalletWebhookEvent,
  verifyDocWalletWebhook, DOCWALLET_PLAN_LIMITS,
} from "./docwallet-hidden.js";

// Contrato REAL docwallet-backend PR #41 (rodada 2 reconciliacao A x D).
const env = { DOCWALLET_HIDDEN_ENABLED: "true", DOCWALLET_BASE_URL: "https://dw.example", DOCWALLET_API_KEY: "dwsk_abc.segredo" };
const sigInput = { externalRef: "doc-1", title: "Contrato", contentText: "texto",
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
  it("assinatura: POST /signatures, sem X-DocWallet-Product/workspace/plan no payload", async () => {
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
    expect(payload.workspace_ref).toBeUndefined();
    expect(payload.plan_code).toBeUndefined();
    expect(payload.file_base64).toBeUndefined();
  });
  it("documento separado: POST /documents com pdf_base64", async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ success: true,
      document: { id: "d1", title: "Contrato", filename: "c.pdf", sha256: "abc",
        sizeBytes: 10, externalRef: "doc-1" } }), { status: 201 }));
    const out = await createDocWalletDocument(
      { externalRef: "doc-1", title: "Contrato", pdfBase64: "JVBERi0=", filename: "c.pdf" },
      { env, fetchFn: fetchFn as any });
    expect(out.documentId).toBe("d1");
    const [url, init]: any[] = fetchFn.mock.calls[0] as any;
    expect(url).toBe("https://dw.example/api/service/v1/documents");
    expect(JSON.parse(init.body).pdf_base64).toBe("JVBERi0=");
  });
  it("402 service_quota mapeado com limit", async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ success: false,
      error: "Quota", code: "service_quota", limit: { kind: "signatures", limit: 30, used: 30 } }),
      { status: 402 }));
    await expect(createDocWalletSignature(sigInput, { env, fetchFn: fetchFn as any }))
      .rejects.toMatchObject({ code: "quota_exceeded", limit: { kind: "signatures" } });
  });
  it("usage sem query", async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ success: true,
      product: "modo", originPlan: "pro", period: "2026-12",
      usage: { documents: 0, signatures: 1, icp: 0, whatsapp: 0 }, quotas: {} }), { status: 200 }));
    await getDocWalletUsage({ env, fetchFn: fetchFn as any });
    expect((fetchFn.mock.calls[0] as any)[0]).toBe("https://dw.example/api/service/v1/usage");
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
});
