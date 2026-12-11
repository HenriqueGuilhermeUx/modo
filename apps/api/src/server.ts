import { createApp } from "./app.js";
import { config } from "./config.js";
import { DemoDiagnosticProvider } from "./providers/demo-diagnostic-provider.js";
import { N8nDiagnosticProvider } from "./providers/n8n-diagnostic-provider.js";
import { OpenAiDiagnosticProvider } from "./providers/openai-diagnostic-provider.js";
import { registerAgencyApprovalRoutes } from "./routes/agency-approval-routes.js";
import { registerDocWalletHiddenRoutes } from "./routes/docwallet-hidden-routes.js";
import { registerAvatarVideoRoutes } from "./routes/avatar-video-routes.js";
import { registerMetricoolRoutes } from "./routes/metricool-routes.js";
import { registerNativeLinkedInV2Routes } from "./routes/native-linkedin-v2-routes.js";
import { registerNativePublisherV2Routes } from "./routes/native-publisher-v2-routes.js";
import { registerMyDataMedMarketingRoutes } from "./routes/mydatamed-marketing-routes.js";
import { registerNexOfficeMarketingRoutes } from "./routes/nexoffice-marketing-routes.js";
import { registerNexOfficeRoutes } from "./routes/nexoffice-routes.js";
import { registerStrategyNetworkRoutes } from "./routes/strategy-network-routes.js";
import { registerVideoRoutes } from "./routes/video-routes.js";
import { registerWorkspaceAuthRoutes } from "./routes/workspace-auth-routes.js";
import { NativeSocialTokenLifecycleService } from "./services/native-social-token-lifecycle-service.js";
import { VideoApprovalPublisherGuard } from "./services/video-approval-publisher-guard.js";

const OFFICIAL_WEB_ORIGINS = [
  "https://trymodo.com.br",
  "https://www.trymodo.com.br",
  "https://modo1.netlify.app",
];

function createProvider() {
  if (config.DIAGNOSTIC_PROVIDER === "n8n") {
    if (!config.N8N_DIAGNOSTIC_WEBHOOK_URL) {
      throw new Error("N8N_DIAGNOSTIC_WEBHOOK_URL é obrigatório quando DIAGNOSTIC_PROVIDER=n8n.");
    }
    return new N8nDiagnosticProvider(config.N8N_DIAGNOSTIC_WEBHOOK_URL, config.N8N_WEBHOOK_SECRET);
  }
  if (config.DIAGNOSTIC_PROVIDER === "openai") {
    return new OpenAiDiagnosticProvider({
      apiKey: config.OPENAI_API_KEY,
      model: config.OPENAI_TEXT_MODEL,
    });
  }
  return new DemoDiagnosticProvider(config.DEMO_DIAGNOSTIC_DELAY_MS);
}

function looksLikeUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  );
}

if (config.NODE_ENV === "production" && !config.DATABASE_URL) {
  console.error("\n============================================================");
  console.error("[MODO_CRITICAL] PRODUÇÃO INICIADA SEM DATABASE_URL");
  console.error("Memória de marca, contas, campanhas e histórico ficarão indisponíveis.");
  console.error("Configure DATABASE_URL antes de aceitar tráfego de clientes.");
  console.error("============================================================\n");
}

const app = await createApp({
  provider: createProvider(),
  diagnosticProviderName: config.DIAGNOSTIC_PROVIDER,
  // Os domínios públicos da MODO entram sempre, mesmo que ALLOWED_ORIGINS no Render
  // não os liste: sem isso, o login (e o admin) falham com "Failed to fetch".
  allowedOrigins: Array.from(
    new Set([
      ...config.allowedOrigins,
      ...OFFICIAL_WEB_ORIGINS,
      ...(config.PUBLIC_WEB_URL ? [new URL(config.PUBLIC_WEB_URL).origin] : []),
    ]),
  ),
  logger: true,
  databaseUrl: config.DATABASE_URL,
  databaseSsl: config.DATABASE_SSL,
  sessionDays: config.AUTH_SESSION_DAYS,
  enableDemoBilling: config.ENABLE_DEMO_BILLING,
  paymentsProvider: config.PAYMENTS_PROVIDER,
  wooviAppId: config.WOOVI_APP_ID,
  wooviWebhookAuthorization: config.WOOVI_WEBHOOK_AUTHORIZATION,
  stripeSecretKey: config.STRIPE_SECRET_KEY,
  stripeWebhookSecret: config.STRIPE_WEBHOOK_SECRET,
  stripePriceIdsJson: config.STRIPE_PRICE_IDS_JSON,
  stripeTrialDays: config.STRIPE_TRIAL_DAYS,
  contentProvider: config.OPENAI_API_KEY ? "openai" : "native",
  contentSecret: config.N8N_CONTENT_SECRET,
  publicApiUrl: config.PUBLIC_API_URL,
  openAiApiKey: config.OPENAI_API_KEY,
  openAiAdsApiKey: config.OPENAI_ADS_API_KEY,
  changeDetectionBaseUrl: config.CHANGEDETECTION_BASE_URL,
  changeDetectionApiKey: config.CHANGEDETECTION_API_KEY,
  scraplingBaseUrl: config.SCRAPLING_BASE_URL,
  scraplingApiKey: config.SCRAPLING_API_KEY,
  openAiTextModel: config.OPENAI_TEXT_MODEL,
  openAiImageModel: config.OPENAI_IMAGE_MODEL,
  canvaClientId: config.CANVA_CLIENT_ID,
  canvaClientSecret: config.CANVA_CLIENT_SECRET,
  canvaRedirectUri: config.CANVA_REDIRECT_URI,
  canvaEncryptionSecret: config.CANVA_TOKEN_ENCRYPTION_SECRET,
  canvaScopes: config.CANVA_SCOPES,
  instagramClientId: config.INSTAGRAM_CLIENT_ID,
  instagramClientSecret: config.INSTAGRAM_CLIENT_SECRET,
  instagramRedirectUri: config.INSTAGRAM_REDIRECT_URI,
  instagramEncryptionSecret: config.INSTAGRAM_TOKEN_ENCRYPTION_SECRET,
  instagramScopes: config.INSTAGRAM_SCOPES,
  instagramApiVersion: config.INSTAGRAM_API_VERSION,
  instagramGraphBaseUrl: config.INSTAGRAM_GRAPH_BASE_URL,
  publicWebUrl: config.PUBLIC_WEB_URL,
  resendApiKey: config.RESEND_API_KEY,
  humanSupportEmailFrom: config.HUMAN_SUPPORT_EMAIL_FROM,
  humanSupportEmailTo: config.HUMAN_SUPPORT_EMAIL_TO,
  emailFrom: config.HUMAN_SUPPORT_EMAIL_FROM,
  emailTo: config.HUMAN_SUPPORT_EMAIL_TO,
  partnerPayoutEncryptionSecret: process.env.PARTNER_PAYOUT_ENCRYPTION_SECRET,
});

await app.register(async (scope) => {
  await registerWorkspaceAuthRoutes(scope, {
    databaseUrl: config.DATABASE_URL,
    databaseSsl: config.DATABASE_SSL,
    sessionDays: config.AUTH_SESSION_DAYS,
  });
});

const videoApprovalPublisherGuard = new VideoApprovalPublisherGuard({
  databaseUrl: config.DATABASE_URL,
  databaseSsl: config.DATABASE_SSL,
});
app.addHook("preHandler", async (request, reply) => {
  if (request.method !== "POST" || request.routeOptions.url !== "/api/v2/publisher/publications")
    return;
  const videoProjectId = (request.body as { videoProjectId?: unknown } | null)?.videoProjectId;
  if (!looksLikeUuid(videoProjectId)) return;
  if (await videoApprovalPublisherGuard.canPublish(videoProjectId)) return;
  return reply.code(409).send({
    code: "VIDEO_APPROVAL_REQUIRED",
    message: "Aprove as cenas e o vídeo final antes de publicar ou agendar este MP4.",
  });
});
app.addHook("onClose", async () => videoApprovalPublisherGuard.close());

// LinkedIn e Postiz V1 são registrados uma única vez pelo core em
// registerCreativeIntelligenceRoutes(). O Publisher V2 é encapsulado em plugin próprio.
app.get("/api/v1/native-publisher/health", async () => ({
  status: "ok",
  provider: "modo_native",
  requiresLocalInfrastructure: false,
  instagram: {
    configured: Boolean(
      config.INSTAGRAM_CLIENT_ID &&
      config.INSTAGRAM_CLIENT_SECRET &&
      config.INSTAGRAM_REDIRECT_URI &&
      config.INSTAGRAM_TOKEN_ENCRYPTION_SECRET,
    ),
    redirectUri: config.INSTAGRAM_REDIRECT_URI,
  },
  linkedin: {
    configured: Boolean(
      config.LINKEDIN_CLIENT_ID &&
      config.LINKEDIN_CLIENT_SECRET &&
      config.LINKEDIN_REDIRECT_URI &&
      config.LINKEDIN_TOKEN_ENCRYPTION_SECRET,
    ),
    redirectUri: config.LINKEDIN_REDIRECT_URI || null,
  },
  postiz: {
    optional: true,
    configured: Boolean(config.POSTIZ_API_KEY),
  },
}));

await app.register(async (scope) => {
  await registerNativePublisherV2Routes(scope, {
    databaseUrl: config.DATABASE_URL,
    databaseSsl: config.DATABASE_SSL,
    publicApiUrl: config.PUBLIC_API_URL,
    publicWebUrl: config.PUBLIC_WEB_URL,
    instagramClientId: config.INSTAGRAM_CLIENT_ID,
    instagramClientSecret: config.INSTAGRAM_CLIENT_SECRET,
    instagramRedirectUri:
      process.env.INSTAGRAM_PUBLISHER_REDIRECT_URI ||
      "https://modo-api-3m10.onrender.com/api/v2/publisher/oauth/instagram/callback",
    instagramScopes: config.INSTAGRAM_SCOPES,
    instagramEncryptionSecret: config.INSTAGRAM_TOKEN_ENCRYPTION_SECRET,
    instagramGraphBaseUrl: config.INSTAGRAM_GRAPH_BASE_URL,
    instagramApiVersion: config.INSTAGRAM_API_VERSION,
    facebookAppId: process.env.FACEBOOK_APP_ID,
    facebookAppSecret: process.env.FACEBOOK_APP_SECRET,
    facebookRedirectUri:
      process.env.FACEBOOK_REDIRECT_URI ||
      "https://modo-api-3m10.onrender.com/api/v2/publisher/oauth/facebook/callback",
    facebookApiVersion: process.env.FACEBOOK_API_VERSION || "v25.0",
    threadsAppId: process.env.THREADS_APP_ID,
    threadsAppSecret: process.env.THREADS_APP_SECRET,
    threadsRedirectUri:
      process.env.THREADS_REDIRECT_URI ||
      "https://modo-api-3m10.onrender.com/api/v2/publisher/oauth/threads/callback",
    threadsScopes:
      process.env.THREADS_SCOPES || "threads_basic,threads_content_publish,threads_manage_insights",
    linkedinEncryptionSecret: config.LINKEDIN_TOKEN_ENCRYPTION_SECRET,
    linkedinApiVersion: config.LINKEDIN_API_VERSION,
  });
});

await app.register(async (scope) => {
  await registerNativeLinkedInV2Routes(scope, {
    databaseUrl: config.DATABASE_URL,
    databaseSsl: config.DATABASE_SSL,
    publicWebUrl: config.PUBLIC_WEB_URL,
    clientId: config.LINKEDIN_CLIENT_ID,
    clientSecret: config.LINKEDIN_CLIENT_SECRET,
    redirectUri:
      process.env.LINKEDIN_PUBLISHER_REDIRECT_URI ||
      "https://modo-api-3m10.onrender.com/api/v2/publisher/oauth/linkedin/callback",
    scopes: config.LINKEDIN_SCOPES,
    encryptionSecret: config.LINKEDIN_TOKEN_ENCRYPTION_SECRET,
  });
});

const socialTokenLifecycle = new NativeSocialTokenLifecycleService({
  databaseUrl: config.DATABASE_URL,
  databaseSsl: config.DATABASE_SSL,
  instagramEncryptionSecret: config.INSTAGRAM_TOKEN_ENCRYPTION_SECRET,
  instagramGraphBaseUrl: config.INSTAGRAM_GRAPH_BASE_URL,
  threadsAppSecret: process.env.THREADS_APP_SECRET,
});
await socialTokenLifecycle.initialize();
app.addHook("onClose", async () => socialTokenLifecycle.close());

await app.register(async (scope) => {
  await registerMetricoolRoutes(scope, {
    databaseUrl: config.DATABASE_URL,
    databaseSsl: config.DATABASE_SSL,
    userToken: process.env.METRICOOL_USER_TOKEN,
    userId: process.env.METRICOOL_USER_ID,
    baseUrl: process.env.METRICOOL_BASE_URL || "https://app.metricool.com",
  });
});

// DocWallet escondido (contratos): registrado, mas flag
// DOCWALLET_HIDDEN_ENABLED desligada = 503 sem auth/banco/rede.
await registerDocWalletHiddenRoutes(app, {
  databaseUrl: config.DATABASE_URL,
  databaseSsl: config.DATABASE_SSL,
  sessionDays: config.AUTH_SESSION_DAYS,
});

await registerNexOfficeRoutes(app, {
  serviceKey: process.env.NEXOFFICE_SERVICE_KEY,
});

await registerNexOfficeMarketingRoutes(app, {
  serviceKey: process.env.NEXOFFICE_SERVICE_KEY,
  databaseUrl: config.DATABASE_URL,
  databaseSsl: config.DATABASE_SSL,
  openAiApiKey: config.OPENAI_API_KEY,
  openAiTextModel: config.OPENAI_TEXT_MODEL,
  openAiImageModel: config.OPENAI_IMAGE_MODEL,
  apifyApiToken: config.APIFY_API_TOKEN,
  apifyApiBaseUrl: config.APIFY_API_BASE_URL,
  apifyB2bProspectingTaskId: config.APIFY_B2B_PROSPECTING_TASK_ID,
  intelligenceProvider: config.INTELLIGENCE_PROVIDER,
  apifyMarketRadarTaskId: config.APIFY_MARKET_RADAR_TASK_ID,
  n8nIntelligenceWebhookUrl: config.N8N_INTELLIGENCE_WEBHOOK_URL,
  n8nIntelligenceSecret: config.N8N_INTELLIGENCE_SECRET,
  intelligenceCallbackSecret: config.INTELLIGENCE_CALLBACK_SECRET,
  publicApiUrl: config.PUBLIC_API_URL,
  intelligenceRequestTimeoutMs: config.INTELLIGENCE_REQUEST_TIMEOUT_MS,
});

await registerMyDataMedMarketingRoutes(app, {
  serviceKey: process.env.MYDATAMED_SERVICE_KEY,
  databaseUrl: config.DATABASE_URL,
  databaseSsl: config.DATABASE_SSL,
  openAiApiKey: config.OPENAI_API_KEY,
  openAiTextModel: config.OPENAI_TEXT_MODEL,
  openAiImageModel: config.OPENAI_IMAGE_MODEL,
  publicApiUrl: config.PUBLIC_API_URL,
});

await registerStrategyNetworkRoutes(app, {
  databaseUrl: config.DATABASE_URL,
  databaseSsl: config.DATABASE_SSL,
  resendApiKey: config.RESEND_API_KEY,
  humanSupportEmailFrom: config.HUMAN_SUPPORT_EMAIL_FROM,
  humanSupportEmailTo: config.HUMAN_SUPPORT_EMAIL_TO,
  humanSupportNotificationWebhookUrl: config.HUMAN_SUPPORT_NOTIFICATION_WEBHOOK_URL,
  publicWebUrl: config.PUBLIC_WEB_URL,
});

// As rotas de parceiros, operações humanas e relatório mensal são registradas
// dentro de createApp (app.ts) — o server as recebe por ali. Registrar de
// novo aqui duplicaria as rotas e derrubaria o boot do Fastify.

await app.register(async (scope) => {
  await registerAgencyApprovalRoutes(scope, {
    databaseUrl: config.DATABASE_URL,
    databaseSsl: config.DATABASE_SSL,
    publicApiUrl: config.PUBLIC_API_URL,
    publicWebUrl: config.PUBLIC_WEB_URL,
    openAiApiKey: config.OPENAI_API_KEY,
    openAiTextModel: config.OPENAI_TEXT_MODEL,
    openAiImageModel: config.OPENAI_IMAGE_MODEL,
  });
});

await app.register(async (scope) => {
  await registerVideoRoutes(scope, {
    databaseUrl: config.DATABASE_URL,
    databaseSsl: config.DATABASE_SSL,
    publicApiUrl: config.PUBLIC_API_URL,
    openAiApiKey: config.OPENAI_API_KEY,
    videoImageModel: config.VIDEO_IMAGE_MODEL,
    videoImageQuality: config.VIDEO_IMAGE_QUALITY,
    pexelsApiKey: config.PEXELS_API_KEY,
  });
});

await app.register(async (scope) => {
  let heygenAvatarIds: Record<string, string> | undefined;
  try {
    heygenAvatarIds = config.HEYGEN_AVATAR_IDS_JSON
      ? (JSON.parse(config.HEYGEN_AVATAR_IDS_JSON) as Record<string, string>)
      : undefined;
  } catch {
    scope.log.warn("HEYGEN_AVATAR_IDS_JSON inválido — apresentadores de avatar sem mapeamento.");
  }
  await registerAvatarVideoRoutes(scope, {
    databaseUrl: config.DATABASE_URL,
    databaseSsl: config.DATABASE_SSL,
    heygenApiKey: config.HEYGEN_API_KEY || undefined,
    heygenAvatarIds,
  });
});

try {
  await app.listen({ host: "0.0.0.0", port: config.PORT });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
