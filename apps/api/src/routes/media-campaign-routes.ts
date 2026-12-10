import type { FastifyInstance, FastifyRequest } from "fastify";
import type { AuthService } from "../services/auth-service.js";
import { AuthError } from "../services/auth-service.js";
import {
  MediaCampaignError,
  type MediaCampaignService,
} from "../services/media-campaign-service.js";
import { GoogleAdsError, type GoogleAdsService } from "../services/google-ads-service.js";
function token(r: FastifyRequest) {
  const v = r.headers.authorization;
  if (!v?.startsWith("Bearer "))
    throw new AuthError("UNAUTHORIZED", 401, "Faça login para continuar.");
  return v.slice(7).trim();
}
export async function registerMediaCampaignRoutes(
  app: FastifyInstance,
  o: { auth: AuthService; campaigns: MediaCampaignService; googleAds?: GoogleAdsService },
) {
  const ctx = (r: FastifyRequest) => o.auth.authenticate(token(r));
  const fail = (e: unknown, reply: any) => {
    if (e instanceof MediaCampaignError)
      return reply.code(e.status).send({ error: e.code, message: e.message });
    if (e instanceof GoogleAdsError)
      return reply.code(e.status).send({ error: e.code, message: e.message, detail: e.detail });
    throw e;
  };
  app.get("/api/v1/media-campaigns/health", async () => ({
    status: "ok",
    storage: o.campaigns.storage,
    workflow: ["draft", "review", "ready"],
    // Honest by default: "external_provider_not_enabled" until the env gate
    // GOOGLE_ADS_ACTIVATION_ENABLED=true is set. Even then it reports
    // "test_gated", never an unconditional "enabled".
    activation: o.googleAds?.activationMode ?? "disabled",
    activationMonthlyCapBrl: o.googleAds?.activationMonthlyCapBrl ?? 500,
  }));
  app.get("/api/v1/media-campaigns", async (r) =>
    o.campaigns.list(await ctx(r), String((r.query as any)?.projectId || "") || undefined),
  );
  app.post(
    "/api/v1/media-campaigns",
    { config: { rateLimit: { max: 20, timeWindow: "10 minutes" } } },
    async (r, reply) => {
      try {
        return reply.code(201).send(await o.campaigns.create(await ctx(r), r.body));
      } catch (e) {
        return fail(e, reply);
      }
    },
  );
  app.post("/api/v1/media-campaigns/:id/review", async (r, reply) => {
    try {
      return await o.campaigns.submitReview(await ctx(r), (r.params as any).id);
    } catch (e) {
      return fail(e, reply);
    }
  });
  app.post("/api/v1/media-campaigns/:id/ready", async (r, reply) => {
    try {
      return await o.campaigns.markReady(await ctx(r), (r.params as any).id, r.body);
    } catch (e) {
      return fail(e, reply);
    }
  });
  // Activation v1: creates a PAUSED Search campaign in the OAuth-authorized
  // Google Ads account. Requires ready + recorded approval + explicit
  // confirmation + budget under the cap. Never enables the campaign.
  app.post("/api/v1/media-campaigns/:id/activate", async (r, reply) => {
    try {
      if (!o.googleAds)
        throw new GoogleAdsError(
          "GOOGLE_ADS_NOT_CONFIGURED",
          503,
          "Google Ads não configurado.",
        );
      const context = await ctx(r),
        id = (r.params as any).id;
      return await o.campaigns.activate(context, id, (r.body || {}) as any, {
        capBrl: o.googleAds.activationMonthlyCapBrl,
        executor: (campaign, adCopy) =>
          o.googleAds!.createPausedSearchCampaign(context, {
            campaignName: campaign.name,
            monthlyBudgetBrl: Number(campaign.monthlyBudget || 0),
            ...adCopy,
          }),
      });
    } catch (e) {
      return fail(e, reply);
    }
  });
}
