import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerMediaCampaignRoutes } from "../routes/media-campaign-routes.js";
import { GoogleAdsService } from "./google-ads-service.js";
import { MediaCampaignService } from "./media-campaign-service.js";

afterEach(() => vi.unstubAllGlobals());

function googleAdsService(overrides: Record<string, unknown> = {}) {
  return new GoogleAdsService({
    clientId: "test-client",
    clientSecret: "test-secret",
    redirectUri: "https://example.com/callback",
    encryptionSecret: "test-encryption-secret",
    developerToken: "test-developer-token",
    activationEnabled: true,
    activationMonthlyCapBrl: 500,
    connectionResolver: async () => ({
      customerId: "1234567890",
      refreshToken: "refresh-token",
    }),
    ...overrides,
  });
}

/** Mocked Google: token refresh + one resourceName per mutate service. */
function stubGoogleAdsFetch(requests: any[] = []) {
  const fetchMock = vi.fn(async (url: string, init: any = {}) => {
    requests.push({ url, init });
    if (String(url).includes("oauth2.googleapis.com/token"))
      return new Response(JSON.stringify({ access_token: "access-token" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    const match = String(url).match(/customers\/(\d+)\/([^:]+):mutate/);
    const service = match?.[2] || "unknown";
    return new Response(
      JSON.stringify({ results: [{ resourceName: `customers/1234567890/${service}/111` }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const baseInput = {
  campaignName: "Campanha Teste",
  monthlyBudgetBrl: 300,
  headlines: ["Gestão sem planilha", "Sua empresa organizada", "Fale com a gente"],
  descriptions: ["Conheça a oferta e fale com a nossa equipe.", "Atendimento e proposta sem compromisso."],
  finalUrl: "https://example.com/landing",
};

describe("GoogleAdsService.createPausedSearchCampaign", () => {
  it("creates budget, campaign, ad group and RSA all PAUSED, with developer-token", async () => {
    const requests: any[] = [];
    stubGoogleAdsFetch(requests);
    const service = googleAdsService();
    const result = await service.createPausedSearchCampaign({ organization: { id: "org-1" } }, baseInput);
    expect(result.status).toBe("PAUSED");
    expect(result.customerId).toBe("1234567890");
    expect(result.budgetResourceName).toContain("campaignBudgets");
    expect(result.campaignResourceName).toContain("campaigns");
    expect(result.adGroupResourceName).toContain("adGroups");
    expect(result.adResourceName).toContain("adGroupAds");
    // Daily budget in micros: R$300 / 30 days.
    expect(result.dailyBudgetMicros).toBe(Math.round((300 * 1_000_000) / 30));

    const mutates = requests.filter((r) => r.url.includes(":mutate"));
    expect(mutates.map((r) => r.url)).toEqual([
      expect.stringContaining("campaignBudgets:mutate"),
      expect.stringContaining("campaigns:mutate"),
      expect.stringContaining("adGroups:mutate"),
      expect.stringContaining("adGroupAds:mutate"),
    ]);
    for (const call of mutates) {
      expect(call.init.headers["developer-token"]).toBe("test-developer-token");
      expect(call.init.headers.authorization).toBe("Bearer access-token");
    }
    const campaignBody = JSON.parse(mutates[1].init.body);
    expect(campaignBody.operations[0].create.status).toBe("PAUSED");
    expect(campaignBody.operations[0].create.advertisingChannelType).toBe("SEARCH");
    expect(campaignBody.operations[0].create.manualCpc).toEqual({});
    const adBody = JSON.parse(mutates[3].init.body);
    expect(adBody.operations[0].create.status).toBe("PAUSED");
    expect(adBody.operations[0].create.ad.responsiveSearchAd.headlines).toHaveLength(3);
    expect(adBody.operations[0].create.ad.finalUrls).toEqual(["https://example.com/landing"]);
    // No unpause/enable call anywhere.
    expect(JSON.stringify(requests)).not.toMatch(/ENABLED/);
    await service.close();
  });

  it("sends login-customer-id when an MCC id is configured", async () => {
    const requests: any[] = [];
    stubGoogleAdsFetch(requests);
    const service = googleAdsService({ loginCustomerId: "999888777" });
    await service.createPausedSearchCampaign({ organization: { id: "org-1" } }, baseInput);
    const mutates = requests.filter((r) => r.url.includes(":mutate"));
    for (const call of mutates)
      expect(call.init.headers["login-customer-id"]).toBe("999888777");
    await service.close();
  });

  it("rejects activation when the env gate is off", async () => {
    stubGoogleAdsFetch();
    const service = googleAdsService({ activationEnabled: false });
    await expect(
      service.createPausedSearchCampaign({ organization: { id: "org-1" } }, baseInput),
    ).rejects.toThrow(/desligada/);
    await service.close();
  });

  it("rejects budgets over the cap and RSAs with too few headlines", async () => {
    stubGoogleAdsFetch();
    const service = googleAdsService();
    await expect(
      service.createPausedSearchCampaign(
        { organization: { id: "org-1" } },
        { ...baseInput, monthlyBudgetBrl: 501 },
      ),
    ).rejects.toThrow(/limite/);
    await expect(
      service.createPausedSearchCampaign(
        { organization: { id: "org-1" } },
        { ...baseInput, headlines: ["Só um"] },
      ),
    ).rejects.toThrow(/3 títulos/);
    await service.close();
  });
});

describe("MediaCampaignService.activate", () => {
  const ctx = { organization: { id: "org-1" } };
  async function readyCampaign(service: MediaCampaignService, overrides: any = {}) {
    const campaign = await service.create(ctx, {
      projectId: "00000000-0000-0000-0000-000000000001",
      provider: "google_ads",
      name: "Campanha Teste",
      monthlyBudget: 300,
      plan: { finalUrl: "https://example.com/landing" },
      ...overrides,
    });
    const row = (service as any).items.get(campaign.id);
    row.status = "ready";
    row.review = { approved: true, approvedAt: "2026-12-08T10:00:00.000Z" };
    return campaign;
  }
  const fakeExecutor = vi.fn(async () => ({
    customerId: "1234567890",
    budgetResourceName: "customers/1234567890/campaignBudgets/1",
    campaignResourceName: "customers/1234567890/campaigns/2",
    adGroupResourceName: "customers/1234567890/adGroups/3",
    adResourceName: "customers/1234567890/adGroupAds/4",
    keywordResourceNames: [],
    dailyBudgetMicros: 10_000_000,
  }));

  it("rejects activation when not ready, not approved, unconfirmed or over cap", async () => {
    const service = new MediaCampaignService({});
    const draft = await service.create(ctx, {
      projectId: "00000000-0000-0000-0000-000000000001",
      provider: "google_ads",
      name: "Rascunho",
      monthlyBudget: 300,
      plan: { finalUrl: "https://example.com/landing" },
    });
    await expect(
      service.activate(ctx, draft.id, { confirmActivation: true }, { executor: fakeExecutor }),
    ).rejects.toThrow(/pronta/);

    const ready = await readyCampaign(service);
    await expect(
      service.activate(ctx, ready.id, {}, { executor: fakeExecutor }),
    ).rejects.toThrow(/Confirme explicitamente/);
    const row = (service as any).items.get(ready.id);
    row.review = {};
    await expect(
      service.activate(ctx, ready.id, { confirmActivation: true }, { executor: fakeExecutor }),
    ).rejects.toThrow(/aprovação registrada/);
    row.review = { approved: true, approvedAt: "2026-12-08T10:00:00.000Z" };

    const expensive = await readyCampaign(service, { monthlyBudget: 600 });
    await expect(
      service.activate(ctx, expensive.id, { confirmActivation: true }, { executor: fakeExecutor }),
    ).rejects.toThrow(/limite de ativação/);
    expect(fakeExecutor).not.toHaveBeenCalled();
    await service.close();
  });

  it("persists Google resource names, is idempotent per approval and audits", async () => {
    const service = new MediaCampaignService({});
    const campaign = await readyCampaign(service);
    const input = { confirmActivation: true, approvalId: "approval-1" };
    const activated = await service.activate(ctx, campaign.id, input, { executor: fakeExecutor });
    expect(activated.activation.status).toBe("activated");
    expect(activated.activation.campaignResourceName).toContain("campaigns/2");
    expect(activated.activation.approvalId).toBe("approval-1");
    expect(fakeExecutor).toHaveBeenCalledTimes(1);

    // Same approval id: no duplicate Google creation, returns stored names.
    const again = await service.activate(ctx, campaign.id, input, { executor: fakeExecutor });
    expect(again.activation.alreadyActivated).toBe(true);
    expect(again.activation.campaignResourceName).toContain("campaigns/2");
    expect(fakeExecutor).toHaveBeenCalledTimes(1);

    // Different approval id on an activated campaign: rejected, not duplicated.
    await expect(
      service.activate(
        ctx,
        campaign.id,
        { confirmActivation: true, approvalId: "approval-2" },
        { executor: fakeExecutor },
      ),
    ).rejects.toThrow(/já foi ativada/);
    expect(fakeExecutor).toHaveBeenCalledTimes(1);

    const log = service.listActivationLog(ctx, campaign.id);
    expect(log.map((x: any) => x.status)).toEqual(["activated", "duplicate"]);
    await service.close();
  });
});

describe("POST /api/v1/media-campaigns/:id/activate (direct route)", () => {
  const auth = { authenticate: async () => ({ organization: { id: "org-1" } }) } as any;
  it("rejects a draft campaign before any Google call, and requires confirmation", async () => {
    const app = Fastify();
    const campaigns = new MediaCampaignService({});
    const googleAds = googleAdsService();
    await registerMediaCampaignRoutes(app, { auth, campaigns, googleAds });
    const ctx = { organization: { id: "org-1" } };
    const campaign = await campaigns.create(ctx, {
      projectId: "00000000-0000-0000-0000-000000000001",
      provider: "google_ads",
      name: "Campanha Teste",
      monthlyBudget: 300,
      plan: { finalUrl: "https://example.com/landing" },
    });
    const draft = await app.inject({
      method: "POST",
      url: `/api/v1/media-campaigns/${campaign.id}/activate`,
      headers: { authorization: "Bearer test", "content-type": "application/json" },
      payload: { confirmActivation: true },
    });
    expect(draft.statusCode).toBe(409);
    expect(draft.json().error).toBe("ACTIVATION_NOT_READY");

    const row = (campaigns as any).items.get(campaign.id);
    row.status = "ready";
    row.review = { approved: true, approvedAt: "2026-12-08T10:00:00.000Z" };
    const unconfirmed = await app.inject({
      method: "POST",
      url: `/api/v1/media-campaigns/${campaign.id}/activate`,
      headers: { authorization: "Bearer test", "content-type": "application/json" },
      payload: {},
    });
    expect(unconfirmed.statusCode).toBe(400);
    expect(unconfirmed.json().error).toBe("ACTIVATION_CONFIRMATION_REQUIRED");

    const health = await app.inject({ method: "GET", url: "/api/v1/media-campaigns/health" });
    expect(health.json().activation).toBe("test_gated");
    expect(health.json().activationMonthlyCapBrl).toBe(500);
    await app.close();
    await campaigns.close();
    await googleAds.close();
  });
});
