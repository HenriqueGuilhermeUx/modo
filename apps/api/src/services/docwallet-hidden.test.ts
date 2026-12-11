import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  checkDocWalletQuota, createDocWalletDocument, docWalletHiddenEnabled,
  verifyDocWalletWebhook, DOCWALLET_PLAN_LIMITS,
} from "./docwallet-hidden.js";

const plan = Object.keys(DOCWALLET_PLAN_LIMITS).at(-1) as keyof typeof DOCWALLET_PLAN_LIMITS;
const input = {
  externalRef: "doc-1", title: "Contrato", kind: "contract", contentText: "texto",
  parties: [{ name: "Ana", email: "ana@example.com" }],
  signatureMode: "electronic" as const, workspaceRef: "ws-1", userRef: "u-1", planCode: plan,
};

describe("DocWallet escondido (flag desligada por padrao)", () => {
  it("desligado: nao chama a rede", async () => {
    const fetchFn = vi.fn();
    expect(docWalletHiddenEnabled({})).toBe(false);
    await expect(createDocWalletDocument(input, { env: {}, fetchFn: fetchFn as any }))
      .rejects.toMatchObject({ code: "disabled" });
    expect(fetchFn).not.toHaveBeenCalled();
  });
  it("ligado sem chave: fail-closed not_configured", async () => {
    await expect(createDocWalletDocument(input, { env: { DOCWALLET_HIDDEN_ENABLED: "true" } }))
      .rejects.toMatchObject({ code: "not_configured" });
  });
  it("ligado e configurado: chama o contrato proposto com idempotencia", async () => {
    const fetchFn = vi.fn(async () => new Response(
      JSON.stringify({ document: { id: "d1" }, signature: { id: "s1", status: "pending" } }),
      { status: 201, headers: { "content-type": "application/json" } }));
    const out = await createDocWalletDocument(input, {
      env: { DOCWALLET_HIDDEN_ENABLED: "true", DOCWALLET_BASE_URL: "https://dw.example", DOCWALLET_API_KEY: "k" },
      fetchFn: fetchFn as any,
    });
    expect(out).toEqual({ documentId: "d1", signatureId: "s1", status: "pending" });
    const [url, init]: any[] = fetchFn.mock.calls[0] as any;
    expect(url).toBe("https://dw.example/api/service/v1/documents");
    expect(init.headers["idempotency-key"]).toMatch(/:doc-1$/);
  });
  it("quota: bloqueia no teto e avisa em 80%", () => {
    const limit = DOCWALLET_PLAN_LIMITS[plan].icpSignatures;
    const usage = { documents: 0, electronicSignatures: 0, icpSignatures: limit };
    expect(checkDocWalletQuota(plan, usage, "icp").allowed).toBe(false);
    expect(checkDocWalletQuota(plan, { ...usage, icpSignatures: Math.ceil(limit * 0.8) }, "icp").warn80).toBe(true);
  });
  it("webhook HMAC: aceita valido, rejeita adulterado e replay velho", () => {
    const secret = "s3cr3t"; const body = JSON.stringify({ event: "signature.completed" });
    const t = 1_800_000_000;
    const sig = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
    expect(verifyDocWalletWebhook(body, `t=${t},v1=${sig}`, secret, t)).toBe(true);
    expect(verifyDocWalletWebhook(body + " ", `t=${t},v1=${sig}`, secret, t)).toBe(false);
    expect(verifyDocWalletWebhook(body, `t=${t},v1=${sig}`, secret, t + 3600)).toBe(false);
    expect(verifyDocWalletWebhook(body, null, secret, t)).toBe(false);
  });
});
