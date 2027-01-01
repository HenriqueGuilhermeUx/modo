import { describe, expect, it } from "vitest";
import { FunnelService, funnelDedupeHash } from "./funnel-service.js";

describe("FunnelService (memoria)", () => {
  it("conta o funil e deduplica por chave sem guardar dado pessoal", async () => {
    const funnel = new FunnelService();
    await funnel.record({ name: "scan_completed", dedupeKey: funnelDedupeHash("job-1"), metadata: { provider: "demo" } });
    await funnel.record({ name: "scan_completed", dedupeKey: funnelDedupeHash("job-1"), metadata: { provider: "demo" } });
    await funnel.record({ name: "signup", organizationId: "org-1", metadata: { workspace: "business" } });
    await funnel.record({ name: "trial_started", organizationId: "org-1" });
    await funnel.record({ name: "pix_paid", organizationId: "org-1", dedupeKey: funnelDedupeHash("evt-1"), metadata: { plan: "start" } });
    const summary = await funnel.summary(30);
    expect(summary.totals.scan_completed).toBe(1);
    expect(summary.totals.signup).toBe(1);
    expect(summary.totals.trial_started).toBe(1);
    expect(summary.totals.pix_paid).toBe(1);
    expect(summary.conversionPct.scanToSignup).toBe(100);
  });

  it("descarta metadata fora da allowlist", async () => {
    const funnel = new FunnelService();
    await funnel.record({
      name: "checkout_started",
      organizationId: "org-1",
      // @ts-expect-error campo pessoal nao pode entrar
      metadata: { plan: "pro", email: "alguem@exemplo.com" },
    });
    const summary = await funnel.summary(30);
    expect(summary.totals.checkout_started).toBe(1);
    expect(JSON.stringify(summary)).not.toContain("alguem@exemplo.com");
  });
});
