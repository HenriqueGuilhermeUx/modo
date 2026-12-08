import {
  CreativeFeedbackSchema,
  CreativeProfileUpsertSchema,
  CreativeRecommendationStatusSchema,
} from "@modo/contracts/creative-intelligence";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { AuthError, type AuthService } from "../services/auth-service.js";
import { ContentService } from "../services/content-service.js";
import { CreativeIntelligenceService } from "../services/creative-intelligence-service.js";
import { CreativeEngineService } from "../services/creative-engine-service.js";
import { CreativeAssetService } from "../services/creative-asset-service.js";
import { HiggsfieldCreativeProvider } from "../services/higgsfield-creative-provider.js";
import { OpenAiImageCreativeProvider } from "../services/openai-image-creative-provider.js";
import { DemandService } from "../services/demand-service.js";
import { AdsCopilotService } from "../services/ads-copilot-service.js";
import { MediaConnectionService } from "../services/media-connection-service.js";
import { GoogleAdsService } from "../services/google-ads-service.js";
import { MediaCampaignService } from "../services/media-campaign-service.js";
import {
  ApifyProspectorProvider,
  ManualProspectorProvider,
} from "../services/prospector-provider.js";
import { ProspectorService } from "../services/prospector-service.js";
import { registerAdsCopilotRoutes } from "./ads-copilot-routes.js";
import { registerCreativeEngineRoutes } from "./creative-engine-routes.js";
import { registerDemandRoutes } from "./demand-routes.js";
import { registerMediaConnectionRoutes } from "./media-connection-routes.js";
import { registerMediaCampaignRoutes } from "./media-campaign-routes.js";
import { registerLinkedInRoutes } from "./linkedin-routes.js";
import { registerPostizRoutes } from "./postiz-routes.js";
import { registerProspectorRoutes } from "./prospector-routes.js";
import { registerSignalRoutes } from "./signal-routes.js";
interface Options {
  auth: AuthService;
  databaseUrl?: string;
  databaseSsl?: boolean;
}
function bearerToken(request: FastifyRequest) {
  const value = request.headers.authorization;
  if (!value?.startsWith("Bearer "))
    throw new AuthError("UNAUTHORIZED", 401, "Faça login para continuar.");
  return value.slice(7).trim();
}
async function requireBrand(auth: AuthService, request: FastifyRequest, brandId: string) {
  const context = await auth.authenticate(bearerToken(request));
  const brands = await auth.listBrands(context.organization.id);
  const brand = brands.find((item) => item.id === brandId);
  if (!brand)
    throw new AuthError("BRAND_NOT_FOUND", 404, "Marca não encontrada nesta organização.");
  return { context, brand };
}
export async function registerCreativeIntelligenceRoutes(app: FastifyInstance, options: Options) {
  const service = new CreativeIntelligenceService({
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  const auxiliaryContent = new ContentService({
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  const demand = new DemandService({
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  const ads = new AdsCopilotService({
    openAiApiKey: process.env.OPENAI_API_KEY,
    model: process.env.OPENAI_TEXT_MODEL,
  });
  const media = new MediaConnectionService({
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  const googleAds = new GoogleAdsService({
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
    clientId: process.env.GOOGLE_ADS_CLIENT_ID,
    clientSecret: process.env.GOOGLE_ADS_CLIENT_SECRET,
    redirectUri:
      process.env.GOOGLE_ADS_MODO_REDIRECT_URI ||
      "https://modo-api-3m10.onrender.com/api/v1/media-connections/google_ads/oauth/callback",
    encryptionSecret: process.env.GOOGLE_ADS_TOKEN_ENCRYPTION_SECRET,
    apiVersion: process.env.GOOGLE_ADS_API_VERSION || "v25",
    developerToken: process.env.GOOGLE_ADS_DEVELOPER_TOKEN,
  });
  const campaigns = new MediaCampaignService({
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  const creativeAssets = new CreativeAssetService({
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  const creativeEngine = new CreativeEngineService([
    new OpenAiImageCreativeProvider({
      apiKey: process.env.OPENAI_API_KEY,
      model: process.env.OPENAI_IMAGE_MODEL,
    }),
    new HiggsfieldCreativeProvider({
      apiKey: process.env.HIGGSFIELD_API_KEY,
      apiKeyId: process.env.HIGGSFIELD_API_KEY_ID,
      apiKeySecret: process.env.HIGGSFIELD_API_KEY_SECRET,
      baseUrl: process.env.HIGGSFIELD_BASE_URL,
      imageModel: process.env.HIGGSFIELD_IMAGE_MODEL,
      videoModel: process.env.HIGGSFIELD_VIDEO_MODEL,
    }),
  ]);
  const apify = new ApifyProspectorProvider({
    token:
      process.env.APIFY_PROSPECTOR_TOKEN || process.env.APIFY_API_TOKEN || process.env.APIFY_TOKEN,
    actorId: process.env.APIFY_PROSPECTOR_ACTOR_ID,
    taskId: process.env.APIFY_PROSPECTOR_TASK_ID || process.env.APIFY_B2B_PROSPECTING_TASK_ID,
    baseUrl:
      process.env.APIFY_PROSPECTOR_BASE_URL ||
      process.env.APIFY_API_BASE_URL ||
      process.env.APIFY_BASE_URL,
    inputTemplateJson: process.env.APIFY_PROSPECTOR_INPUT_TEMPLATE_JSON,
    timeoutSeconds: Number(process.env.APIFY_PROSPECTOR_TIMEOUT_SECONDS || 240),
    maxTotalChargeUsd: Number(process.env.APIFY_PROSPECTOR_MAX_CHARGE_USD || 0) || undefined,
  });
  const prospectorProvider = apify.configured ? apify : new ManualProspectorProvider();
  const prospector = new ProspectorService({
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
    provider: prospectorProvider,
    openAiApiKey: process.env.OPENAI_API_KEY,
    openAiTextModel: process.env.OPENAI_TEXT_MODEL,
  });
  await Promise.all([
    service.initialize(),
    auxiliaryContent.initialize(),
    prospector.initialize(),
    demand.initialize(),
    media.initialize(),
    creativeAssets.initialize(),
  ]);
  await googleAds.initialize();
  await campaigns.initialize();
  app.addHook("onClose", async () => {
    await Promise.all([
      service.close(),
      auxiliaryContent.close(),
      prospector.close(),
      demand.close(),
      media.close(),
      googleAds.close(),
      campaigns.close(),
      creativeAssets.close(),
    ]);
  });
  await registerLinkedInRoutes(app, {
    auth: options.auth,
    content: auxiliaryContent,
    clientId: process.env.LINKEDIN_CLIENT_ID,
    clientSecret: process.env.LINKEDIN_CLIENT_SECRET,
    redirectUri: process.env.LINKEDIN_REDIRECT_URI,
    scopes: process.env.LINKEDIN_SCOPES,
    encryptionSecret: process.env.LINKEDIN_TOKEN_ENCRYPTION_SECRET,
    apiVersion: process.env.LINKEDIN_API_VERSION,
    webUrl: process.env.PUBLIC_WEB_URL,
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  await registerSignalRoutes(app, {
    auth: options.auth,
    content: auxiliaryContent,
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  await registerPostizRoutes(app, {
    auth: options.auth,
    content: auxiliaryContent,
    apiKey: process.env.POSTIZ_API_KEY,
    baseUrl: process.env.POSTIZ_BASE_URL,
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  await registerProspectorRoutes(app, { auth: options.auth, prospector });
  await registerDemandRoutes(app, { auth: options.auth, demand });
  await registerAdsCopilotRoutes(app, { auth: options.auth, ads });
  await registerCreativeEngineRoutes(app, {
    auth: options.auth,
    engine: creativeEngine,
    assets: creativeAssets,
    creativeIntelligence: service,
  });
  await registerMediaConnectionRoutes(app, { auth: options.auth, media, googleAds });
  await registerMediaCampaignRoutes(app, { auth: options.auth, campaigns, googleAds });
  app.get("/api/v1/director/profile/:brandId", async (request) => {
    const brandId = z
      .string()
      .uuid()
      .parse((request.params as { brandId: string }).brandId);
    const { context } = await requireBrand(options.auth, request, brandId);
    return service.getProfile(context.organization.id, brandId);
  });
  app.put("/api/v1/director/profile/:brandId", async (request) => {
    const brandId = z
      .string()
      .uuid()
      .parse((request.params as { brandId: string }).brandId);
    const { context } = await requireBrand(options.auth, request, brandId);
    const input = CreativeProfileUpsertSchema.parse({
      ...(request.body as Record<string, unknown>),
      brandId,
    });
    return service.upsertProfile(context.organization.id, input);
  });
  app.get("/api/v1/director/recommendations/:brandId", async (request) => {
    const brandId = z
      .string()
      .uuid()
      .parse((request.params as { brandId: string }).brandId);
    const { context } = await requireBrand(options.auth, request, brandId);
    return { recommendations: await service.listRecommendations(context.organization.id, brandId) };
  });
  app.post(
    "/api/v1/director/plan/:brandId",
    { config: { rateLimit: { max: 12, timeWindow: "10 minutes" } } },
    async (request, reply) => {
      const brandId = z
        .string()
        .uuid()
        .parse((request.params as { brandId: string }).brandId);
      const { context, brand } = await requireBrand(options.auth, request, brandId);
      return reply.code(201).send(await service.generatePlan(context.organization.id, brand));
    },
  );
  app.post("/api/v1/director/recommendations/:id/status", async (request) => {
    const context = await options.auth.authenticate(bearerToken(request));
    const id = z
      .string()
      .uuid()
      .parse((request.params as { id: string }).id);
    const status = CreativeRecommendationStatusSchema.parse(
      (request.body as { status?: unknown })?.status,
    );
    return service.setRecommendationStatus(context.organization.id, id, status);
  });
  app.post("/api/v1/director/feedback/:brandId", async (request, reply) => {
    const brandId = z
      .string()
      .uuid()
      .parse((request.params as { brandId: string }).brandId);
    const { context } = await requireBrand(options.auth, request, brandId);
    const feedback = CreativeFeedbackSchema.parse(request.body);
    return reply
      .code(201)
      .send(await service.recordFeedback(context.organization.id, brandId, feedback));
  });
}
