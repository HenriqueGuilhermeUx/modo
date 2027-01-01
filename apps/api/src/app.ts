import cors from "@fastify/cors";
import formbody from "@fastify/formbody";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import {
  BrandCreateRequestSchema,
  DiagnosticCreateRequestSchema,
  LeadCreateRequestSchema,
  LoginRequestSchema,
  RegisterRequestSchema,
  contentCreditCost,
  planEntitlements,
} from "@modo/contracts";
import {
  ContentGenerationCallbackSchema,
  ContentRequestCreateSchema,
  ContentRevisionRequestSchema,
} from "@modo/contracts/content";
import { WooviCheckoutRequestSchema } from "@modo/contracts/payment";
import { StripeCheckoutRequestSchema, StripeCheckoutResponseSchema } from "@modo/contracts/payment";
import Fastify, { type FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import type { DiagnosticProvider } from "./providers/diagnostic-provider.js";
import { registerActivationRoutes } from "./routes/activation-routes.js";
import { registerCanvaRoutes } from "./routes/canva-routes.js";
import { registerCreativeIntelligenceRoutes } from "./routes/creative-intelligence-routes.js";
import { registerHumanOperationsRoutes } from "./routes/human-operations-routes.js";
import { registerInstagramRoutes } from "./routes/instagram-routes.js";
import { registerMarketIntelligenceRoutes } from "./routes/market-intelligence-routes.js";
import { registerMuseConnectorRoutes } from "./routes/muse-connector-routes.js";
import { registerMonthlyReportRoutes } from "./routes/monthly-report-routes.js";
import { registerPartnerPayoutRoutes } from "./routes/partner-payout-routes.js";
import { registerSupportRequestRoutes } from "./routes/support-request-routes.js";
import { registerOpenAiAdsRoutes } from "./routes/openai-ads-routes.js";
import { registerPartnerMarketplaceRoutes } from "./routes/partner-marketplace-routes.js";
import { registerPartnerRoutes } from "./routes/partner-routes.js";
import { registerPlatformAdminRoutes } from "./routes/platform-admin-routes.js";
import { registerSourceRoutes } from "./routes/source-routes.js";
import { registerStaffMayaRoutes } from "./routes/staff-maya-routes.js";
import { registerStudioRoutes } from "./routes/studio-routes.js";
import { assertPublicHttpUrl } from "./security/public-url.js";
import { ActivationService } from "./services/activation-service.js";
import { FunnelService, funnelDedupeHash } from "./services/funnel-service.js";
import { AuthError, AuthService } from "./services/auth-service.js";
import { BillingError, BillingService } from "./services/billing-service.js";
import { CanvaService } from "./services/canva-service.js";
import {
  ContentAutomationError,
  ContentAutomationService,
} from "./services/content-automation-service.js";
import { ContentAssetService } from "./services/content-asset-service.js";
import { ContentError, ContentService } from "./services/content-service.js";
import { CreativeIntelligenceError } from "./services/creative-intelligence-service.js";
import { HumanOperationsError } from "./services/human-operations-service.js";
import { DiagnosticService } from "./services/diagnostic-service.js";
import { InstagramService } from "./services/instagram-service.js";
import { LeadService } from "./services/lead-service.js";
import { MarketIntelligenceService } from "./services/market-intelligence-service.js";
import { PartnerPayoutError, PartnerPayoutService } from "./services/partner-payout-service.js";
import { PaymentError, PaymentService } from "./services/payment-service.js";
import { PartnerMarketplaceError } from "./services/partner-marketplace-service.js";
import { PlatformAdminError, PlatformAdminService } from "./services/platform-admin-service.js";
import { PartnerService } from "./services/partner-service.js";
import { StripePaymentError, StripePaymentService } from "./services/stripe-payment-service.js";
import { SupportRequestError, SupportRequestService } from "./services/support-request-service.js";

export interface CreateAppOptions {
  provider: DiagnosticProvider;
  diagnosticProviderName?: "demo" | "n8n" | "openai";
  allowedOrigins?: string[];
  logger?: boolean;
  databaseUrl?: string;
  databaseSsl?: boolean;
  sessionDays?: number;
  enableDemoBilling?: boolean;
  paymentsProvider?: "disabled" | "woovi";
  wooviAppId?: string;
  wooviWebhookAuthorization?: string;
  stripeSecretKey?: string;
  stripeWebhookSecret?: string;
  stripePriceIdsJson?: string;
  stripeTrialDays?: number;
  contentProvider?: "native" | "openai" | "demo" | "n8n";
  contentWebhookUrl?: string;
  contentSecret?: string;
  publicApiUrl?: string;
  contentDemoDelayMs?: number;
  openAiApiKey?: string;
  openAiAdsApiKey?: string;
  changeDetectionBaseUrl?: string;
  changeDetectionApiKey?: string;
  scraplingBaseUrl?: string;
  scraplingApiKey?: string;
  openAiTextModel?: string;
  openAiImageModel?: string;
  canvaClientId?: string;
  canvaClientSecret?: string;
  canvaRedirectUri?: string;
  canvaEncryptionSecret?: string;
  canvaScopes?: string;
  instagramClientId?: string;
  instagramClientSecret?: string;
  instagramRedirectUri?: string;
  instagramEncryptionSecret?: string;
  instagramScopes?: string;
  instagramApiVersion?: string;
  instagramGraphBaseUrl?: string;
  publicWebUrl?: string;
  resendApiKey?: string;
  humanSupportEmailFrom?: string;
  humanSupportEmailTo?: string;
  emailFrom?: string;
  emailTo?: string;
  partnerPayoutEncryptionSecret?: string;
  // Costura de teste (Frente B): permite injetar instâncias já semeadas
  // dos serviços do marketplace. Em produção, nada é passado.
  supportRequests?: SupportRequestService;
  partnerPayouts?: PartnerPayoutService;
  staffAssistantUrl?: string;
  staffModoServiceKey?: string;
}

function bearerToken(request: FastifyRequest) {
  const value = request.headers.authorization;
  if (!value?.startsWith("Bearer ")) {
    throw new AuthError("UNAUTHORIZED", 401, "Faça login para continuar.");
  }
  return value.slice(7).trim();
}

function callbackSecret(request: FastifyRequest) {
  return String(
    request.headers["x-modo-content-secret"] || request.headers.authorization || "",
  ).replace(/^Bearer\s+/i, "");
}

export async function createApp(options: CreateAppOptions) {
  const app = Fastify({ logger: options.logger ?? false });
  // O app às vezes manda POST/PUT sem corpo com content-type JSON (ex.: gerar o plano
  // da semana). O parser padrão do Fastify recusa com 400; aqui, corpo vazio vira {}.
  // Mantém o parser padrão do Fastify (mesmas opções de proteção contra __proto__).
  const defaultJsonParser = app.getDefaultJsonParser("error", "ignore");
  app.addContentTypeParser("application/json", { parseAs: "string" }, (request, body, done) => {
    const text = typeof body === "string" ? body : body.toString("utf8");
    // Corpo bruto guardado para verificar a assinatura HMAC do webhook Stripe.
    // Os outros webhooks não usam rawBody e seguem intactos.
    (request as unknown as { rawBody?: string }).rawBody = text;
    if (!text.trim()) return done(null, {});
    return defaultJsonParser(request, text, (error, value) => {
      if (error) {
        (error as Error & { statusCode?: number }).statusCode ??= 400;
        return done(error, undefined);
      }
      return done(null, value);
    });
  });
  const diagnostics = new DiagnosticService(options.provider);
  const leads = new LeadService();
  const marketIntelligence = new MarketIntelligenceService({
    changeDetectionBaseUrl: options.changeDetectionBaseUrl,
    changeDetectionApiKey: options.changeDetectionApiKey,
    scraplingBaseUrl: options.scraplingBaseUrl,
    scraplingApiKey: options.scraplingApiKey,
  });
  const billing = new BillingService({
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  const auth = new AuthService({
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
    sessionDays: options.sessionDays,
  });
  const content = new ContentService({
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  const assets = new ContentAssetService({
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
    publicApiUrl: options.publicApiUrl,
  });
  const activation = new ActivationService({
    auth,
    content,
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  const funnel = new FunnelService({
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  const canva = new CanvaService({
    clientId: options.canvaClientId,
    clientSecret: options.canvaClientSecret,
    redirectUri: options.canvaRedirectUri,
    encryptionSecret: options.canvaEncryptionSecret,
    scopes: options.canvaScopes,
    webUrl: options.publicWebUrl,
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  const instagram = new InstagramService({
    clientId: options.instagramClientId,
    clientSecret: options.instagramClientSecret,
    redirectUri: options.instagramRedirectUri,
    encryptionSecret: options.instagramEncryptionSecret,
    scopes: options.instagramScopes,
    apiVersion: options.instagramApiVersion,
    graphBaseUrl: options.instagramGraphBaseUrl,
    webUrl: options.publicWebUrl,
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  const admin = new PlatformAdminService({
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
    email: process.env.PLATFORM_ADMIN_EMAIL,
    password: process.env.PLATFORM_ADMIN_PASSWORD,
    name: process.env.PLATFORM_ADMIN_NAME,
    sessionHours: Number(process.env.PLATFORM_ADMIN_SESSION_HOURS || 12),
    publicWebUrl: process.env.PUBLIC_WEB_URL,
  });
  const automation = new ContentAutomationService({
    provider: options.contentProvider === "openai" ? "openai" : "native",
    secret: options.contentSecret,
    content,
    assets,
    openAiApiKey: options.openAiApiKey,
    openAiTextModel: options.openAiTextModel,
    openAiImageModel: options.openAiImageModel,
  });
  const payments = new PaymentService({
    appId: options.paymentsProvider === "woovi" ? options.wooviAppId : undefined,
    webhookAuthorization:
      options.paymentsProvider === "woovi" ? options.wooviWebhookAuthorization : undefined,
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
    discounts: admin,
  });
  // Stripe é aditivo ao Pix/Woovi: habilitado só por STRIPE_SECRET_KEY, sem
  // mudar PAYMENTS_PROVIDER. Sem Postgres, o lookup abaixo impede duplicar
  // Pix + cartão no modo memória (com Postgres a tabela já é compartilhada).
  const stripePayments = new StripePaymentService({
    secretKey: options.stripeSecretKey,
    webhookSecret: options.stripeWebhookSecret,
    priceIdsJson: options.stripePriceIdsJson,
    trialDays: options.stripeTrialDays,
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
    publicWebUrl: options.publicWebUrl,
    openSubscriptionLookup: (accountId) => payments.findOpenSubscriptionInfo(accountId),
  });

  await billing.initialize();
  await auth.initialize();
  await content.initialize();
  await assets.initialize();
  await activation.initialize();
  await funnel.initialize();
  await canva.initialize();
  await instagram.initialize();
  await payments.initialize();
  await stripePayments.initialize();
  await admin.initialize();
  app.addHook("onClose", async () => {
    await Promise.all([
      billing.close(),
      auth.close(),
      content.close(),
      assets.close(),
      activation.close(),
      funnel.close(),
      canva.close(),
      instagram.close(),
      payments.close(),
      stripePayments.close(),
      admin.close(),
    ]);
  });

  const allowed = options.allowedOrigins ?? ["http://localhost:5173"];
  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(cors, {
    // O @fastify/cors 10+ só libera GET, HEAD e POST por padrão. Sem esta lista,
    // o navegador bloqueia PUT/PATCH/DELETE (ex.: salvar a Base) com "Failed to fetch".
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    origin(origin, callback) {
      if (!origin || allowed.includes("*") || allowed.includes(origin)) {
        return callback(null, true);
      }
      callback(new Error("Origem não permitida."), false);
    },
  });
  await app.register(formbody);
  await app.register(rateLimit, { max: 80, timeWindow: "1 minute" });
  app.get("/api/v1/public/content-assets/:token", async (request, reply) => {
    const token = (request.params as { token: string }).token;
    const asset = await assets.getPublic(token);
    if (!asset) return reply.code(404).send({ message: "Imagem não encontrada." });
    return reply
      .header("content-type", asset.mimeType)
      .header("cache-control", "public, max-age=31536000, immutable")
      .header("cross-origin-resource-policy", "cross-origin")
      .send(asset.data);
  });
  await registerActivationRoutes(app, { auth, activation, funnel });
  await registerCreativeIntelligenceRoutes(app, {
    auth,
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  await registerMuseConnectorRoutes(app, {
    auth,
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  await registerPlatformAdminRoutes(app, {
    auth,
    billing,
    admin,
    funnel,
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  await registerSourceRoutes(app, auth);
  await registerStudioRoutes(app, {
    auth,
    content,
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  await registerCanvaRoutes(app, { auth, content, assets, canva });
  await registerInstagramRoutes(app, { auth, content, assets, instagram });
  await registerOpenAiAdsRoutes(app, { auth, apiKey: options.openAiAdsApiKey });
  await registerMarketIntelligenceRoutes(app, { auth, service: marketIntelligence });
  // Candidaturas de parceiro e operações humanas viviam só em server.ts;
  // sem registro aqui, os testes que sobem só o app não as veem — e o
  // marketplace precisa da mesma instância do PartnerService (no modo
  // memória, as candidaturas vivem nela). Registrar duas vezes daria
  // rota duplicada: server.ts não as registra mais (createApp já o faz).
  const partnerApplications = new PartnerService({
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  await registerPartnerRoutes(app, {
    service: partnerApplications,
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
    resendApiKey: options.resendApiKey,
    emailFrom: options.emailFrom ?? options.humanSupportEmailFrom,
    emailTo: options.emailTo ?? options.humanSupportEmailTo,
    publicWebUrl: options.publicWebUrl,
  });
  // Marketplace — Fase B (transbordo) e repasse (Fase D): uma única
  // instância de cada serviço é compartilhada entre as rotas, para o modo
  // memória (sem Postgres) não divergir entre módulos.
  const supportRequests =
    options.supportRequests ??
    new SupportRequestService({
      databaseUrl: options.databaseUrl,
      databaseSsl: options.databaseSsl,
    });
  const partnerPayouts =
    options.partnerPayouts ??
    new PartnerPayoutService({
      databaseUrl: options.databaseUrl,
      databaseSsl: options.databaseSsl,
      supportRequests,
    });
  await supportRequests.initialize();
  app.addHook("onClose", async () => {
    await Promise.all([supportRequests.close(), partnerPayouts.close()]);
  });
  await registerHumanOperationsRoutes(app, {
    admin,
    supportRequests,
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  await registerSupportRequestRoutes(app, { auth, supportRequests });
  await registerPartnerPayoutRoutes(app, {
    auth,
    admin,
    supportRequests,
    payouts: partnerPayouts,
  });
  await registerMonthlyReportRoutes(app, {
    auth,
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  await registerStaffMayaRoutes(app, {
    auth,
    billing,
    content,
    staffAssistantUrl: options.staffAssistantUrl,
    staffModoServiceKey: options.staffModoServiceKey,
  });
  await registerPartnerMarketplaceRoutes(app, {
    auth,
    admin,
    partnerService: partnerApplications,
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
    payoutEncryptionSecret:
      options.partnerPayoutEncryptionSecret ?? process.env.PARTNER_PAYOUT_ENCRYPTION_SECRET,
    publicWebUrl: options.publicWebUrl,
  });
  // O DDL de repasses referencia modo_partners(id), criado pelo initialize()
  // do marketplace acima — por isso ele roda aqui, e não junto com o
  // supportRequests.initialize() lá em cima. Sem isso, num banco novo o
  // CREATE TABLE falhava e derrubava o boot da API.
  await partnerPayouts.initialize();

  app.get("/health", async () => ({
    status: "ok",
    service: "modo-api",
    version: "0.16.0",
    buildCommit: (process.env.RENDER_GIT_COMMIT || "local").slice(0, 12),
    gitBranch: process.env.RENDER_GIT_BRANCH || "local",
    diagnosticProvider: options.diagnosticProviderName || "unknown",
    billingStorage: billing.storage,
    accountStorage: auth.storage,
    contentStorage: content.storage,
    assetStorage: assets.storage,
    activationTracking: "enabled",
    activationStorage: activation.storage,
    funnelStorage: funnel.storage,
    contentProvider: automation.mode,
    imageGeneration: automation.imageMode,
    canvaIntegration: canva.configured ? "configured" : "not_configured",
    canvaStorage: canva.storage,
    instagramIntegration: instagram.configured ? "configured" : "not_configured",
    instagramStorage: instagram.storage,
    openAiAdsIntegration: options.openAiAdsApiKey ? "configured" : "not_configured",
    creativeIntelligence: "enabled",
    marketIntelligence: marketIntelligence.capabilities,
    quickStart: "enabled",
    studio: "enabled",
    weeklyAgenda: "enabled",
    platformAdmin: admin.enabled ? "enabled" : "disabled",
    paymentsProvider: payments.enabled ? "woovi" : "disabled",
    stripePayments: stripePayments.enabled ? "configured" : "not_configured",
    // Modelo efetivo (nome, nunca chave): prova em producao que nenhum
    // override de env voltou para a familia GPT-4 que aposenta.
    openAiTextModel: options.openAiTextModel || "gpt-5-mini",
    mayaAssistant:
      options.staffAssistantUrl && options.staffModoServiceKey
        ? "configured"
        : "not_configured",
  }));

  // Video Lab BFF: sessions, subscription and credits are enforced by MODO.
  // Lab itself never receives an end-user session, account ID or billing data.
  app.post(
    "/api/v1/video-lab/render",
    {
      config: { rateLimit: { max: 3, timeWindow: "5 minutes" } },
      bodyLimit: 2048,
    },
    async (request, reply) => {
      const current = await auth.authenticate(bearerToken(request));
      if (
        process.env.MODO_VIDEO_LAB_COMMERCIAL_ENABLED !== "true" ||
        !process.env.MODO_VIDEO_LAB_SERVICE_KEY
      ) {
        return reply.code(503).send({ message: "O Video Lab está temporariamente indisponível." });
      }
      const input = (await import("zod")).z
        .object({
          title: (await import("zod")).z.string().min(1).max(64),
          subtitle: (await import("zod")).z.string().max(80),
          scene2: (await import("zod")).z.string().max(80),
          scene3: (await import("zod")).z.string().max(64),
          theme: (await import("zod")).z.enum(["purple", "blue", "dark", "green"]),
          style: (await import("zod")).z.enum(["clean", "frame", "spotlight"]),
        })
        .strict()
        .parse(request.body);
      const usage = await billing.getUsage(current.organization.id);
      if (
        !["active", "retrying"].includes(usage.status) ||
        usage.creditsRemaining < contentCreditCost.short_video_script ||
        usage.usageByType.short_video_script >= usage.entitlements.maxShortVideoScriptsPerMonth
      ) {
        return reply.code(402).send({
          message: "Limite de vídeos ou créditos do plano atingido. Consulte seu plano MODO.",
        });
      }
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 85000);
      let video: Buffer;
      try {
        const rendered = await fetch("https://modo-video-lab.onrender.com/api/render", {
          method: "POST",
          signal: controller.signal,
          headers: {
            "content-type": "application/json",
            "x-modo-service-key": process.env.MODO_VIDEO_LAB_SERVICE_KEY,
          },
          body: JSON.stringify(input),
        });
        if (!rendered.ok)
          return reply
            .code(503)
            .send({ message: "Motor de vídeo ocupado. Nenhum crédito foi consumido." });
        const bytes = Buffer.from(await rendered.arrayBuffer());
        if (
          bytes.length < 3000 ||
          bytes.length > 12000000 ||
          bytes.toString("ascii", 4, 8) !== "ftyp"
        ) {
          return reply
            .code(502)
            .send({ message: "Exportação inválida. Nenhum crédito foi consumido." });
        }
        video = bytes;
      } catch {
        return reply
          .code(503)
          .send({ message: "Falha na renderização. Nenhum crédito foi consumido." });
      } finally {
        clearTimeout(timeout);
      }
      // Existing transaction-safe billing ledger serializes charges per organization.
      await billing.consume(current.organization.id, {
        contentType: "short_video_script",
        referenceId: "video_lab:" + randomUUID(),
        metadata: { source: "video_lab", output: "mp4", durationSeconds: 5 },
      });
      return reply
        .header("content-type", "video/mp4")
        .header("cache-control", "private, no-store")
        .header("content-disposition", 'attachment; filename="modo-video.mp4"')
        .send(video);
    },
  );

  app.get("/api/v1/plans", async () => ({
    plans: {
      start: planEntitlements.start,
      presenca: planEntitlements.presenca,
      pro: planEntitlements.pro,
      business: planEntitlements.business,
    },
  }));

  app.post(
    "/api/v1/auth/register",
    { config: { rateLimit: { max: 8, timeWindow: "15 minutes" } } },
    async (request, reply) => {
      const session = await auth.register(RegisterRequestSchema.parse(request.body));
      await billing.createOrUpdateDemoSubscription(session.organization.id, "trial");
      await funnel.record({ name: "signup", organizationId: session.organization.id, metadata: { workspace: "business", source: "legacy" } });
      await funnel.record({ name: "trial_started", organizationId: session.organization.id, metadata: { workspace: "business", source: "legacy" } });
      return reply.code(201).send(session);
    },
  );
  app.post(
    "/api/v1/auth/login",
    { config: { rateLimit: { max: 12, timeWindow: "15 minutes" } } },
    async (request) => auth.login(LoginRequestSchema.parse(request.body)),
  );
  app.get("/api/v1/auth/me", async (request) => auth.authenticate(bearerToken(request)));
  app.post("/api/v1/auth/logout", async (request, reply) => {
    await auth.logout(bearerToken(request));
    return reply.code(204).send();
  });

  app.get("/api/v1/dashboard", async (request) => {
    const context = await auth.authenticate(bearerToken(request));
    const [usage, brands] = await Promise.all([
      billing.getUsage(context.organization.id),
      auth.listBrands(context.organization.id),
    ]);
    return { ...context, usage, brands };
  });

  app.get("/api/v1/brands", async (request) => {
    const context = await auth.authenticate(bearerToken(request));
    return { brands: await auth.listBrands(context.organization.id) };
  });
  app.post("/api/v1/brands", async (request, reply) => {
    const context = await auth.authenticate(bearerToken(request));
    const input = BrandCreateRequestSchema.parse(request.body);
    if (input.websiteUrl) assertPublicHttpUrl(input.websiteUrl);
    const [brands, usage] = await Promise.all([
      auth.listBrands(context.organization.id),
      billing.getUsage(context.organization.id),
    ]);
    if (brands.length >= usage.entitlements.maxBrands) {
      throw new BillingError(
        "BRAND_LIMIT_REACHED",
        409,
        "O limite de marcas do seu plano foi atingido.",
      );
    }
    return reply.code(201).send(await auth.createBrand(context.organization.id, input));
  });

  app.get("/api/v1/content-requests", async (request) => {
    const context = await auth.authenticate(bearerToken(request));
    return { requests: await content.list(context.organization.id) };
  });

  app.get("/api/v1/content-requests/:id", async (request) => {
    const context = await auth.authenticate(bearerToken(request));
    return content.getForOrganization(
      (request.params as { id: string }).id,
      context.organization.id,
    );
  });

  app.post(
    "/api/v1/content-requests",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const context = await auth.authenticate(bearerToken(request));
      const input = ContentRequestCreateSchema.parse(request.body);
      const brands = await auth.listBrands(context.organization.id);
      const brand = brands.find((item) => item.id === input.brandId);
      if (!brand) {
        throw new AuthError("BRAND_NOT_FOUND", 404, "Marca não encontrada nesta organização.");
      }

      const id = randomUUID();
      const credits = contentCreditCost[input.contentType];
      const usage = await billing.consume(context.organization.id, {
        contentType: input.contentType,
        referenceId: `content_request:${id}`,
        metadata: {
          brandId: input.brandId,
          objective: input.objective,
          channel: input.channel,
        },
      });
      const isFirstPiece = (await content.list(context.organization.id)).length === 0;
      const created = await content.create(
        id,
        context.organization.id,
        input,
        credits,
        usage.entitlements.includedRevisionCycles,
      );
      if (isFirstPiece) {
        await funnel.record({
          name: "first_piece",
          organizationId: context.organization.id,
          dedupeKey: funnelDedupeHash(`first_piece:${context.organization.id}`),
          metadata: { contentType: input.contentType },
        });
      }
      void automation.dispatch(created, brand).catch((error) => {
        request.log.error({ error, contentRequestId: id }, "Falha no disparo de conteúdo");
      });
      return reply.code(201).send({ request: created, usage });
    },
  );

  app.post("/api/v1/content-requests/:id/approve", async (request) => {
    const context = await auth.authenticate(bearerToken(request));
    return content.approve((request.params as { id: string }).id, context.organization.id);
  });

  app.post("/api/v1/content-requests/:id/revisions", async (request, reply) => {
    const context = await auth.authenticate(bearerToken(request));
    const id = (request.params as { id: string }).id;
    const input = ContentRevisionRequestSchema.parse(request.body);
    const revised = await content.requestRevision(id, context.organization.id, input.instructions);
    const brands = await auth.listBrands(context.organization.id);
    const brand = brands.find((item) => item.id === revised.brandId);
    if (!brand) throw new AuthError("BRAND_NOT_FOUND", 404, "Marca não encontrada.");
    void automation.dispatch(revised, brand).catch((error) => {
      request.log.error({ error, contentRequestId: id }, "Falha no disparo da revisão");
    });
    return reply.code(202).send(revised);
  });

  app.post("/api/v1/content-requests/:id/retry", async (request, reply) => {
    const context = await auth.authenticate(bearerToken(request));
    const id = (request.params as { id: string }).id;
    const queued = await content.retry(id, context.organization.id);
    const brands = await auth.listBrands(context.organization.id);
    const brand = brands.find((item) => item.id === queued.brandId);
    if (!brand) throw new AuthError("BRAND_NOT_FOUND", 404, "Marca não encontrada.");
    void automation.dispatch(queued, brand).catch((error) => {
      request.log.error({ error, contentRequestId: id }, "Falha no reenvio de conteúdo");
    });
    return reply.code(202).send(queued);
  });

  app.post(
    "/api/v1/internal/content-requests/:id/result",
    { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } },
    async (request, reply) => {
      automation.validateCallbackSecret(callbackSecret(request));
      const id = (request.params as { id: string }).id;
      const callback = ContentGenerationCallbackSchema.parse(request.body);
      if (callback.status === "completed") {
        await content.complete(id, callback.output, callback.providerRunId);
      } else {
        await content.fail(id, callback.error, callback.providerRunId);
      }
      return reply.code(200).send({ received: true });
    },
  );

  app.post(
    "/api/v1/payments/checkout",
    { config: { rateLimit: { max: 6, timeWindow: "15 minutes" } } },
    async (request, reply) => {
      const context = await auth.authenticate(bearerToken(request));
      const input = WooviCheckoutRequestSchema.parse(request.body);
      if (input.customer.email.toLowerCase() !== context.user.email.toLowerCase()) {
        throw new PaymentError(
          "PAYER_EMAIL_MISMATCH",
          400,
          "Use o mesmo e-mail da sua conta MODO.",
        );
      }
      const checkout = await payments.createCheckout(context.organization.id, input);
      await funnel.record({
        name: "checkout_started",
        organizationId: context.organization.id,
        metadata: { plan: input.plan, provider: "woovi" },
      });
      return reply.code(201).send(checkout);
    },
  );

  app.post(
    "/api/v1/payments/stripe/checkout",
    { config: { rateLimit: { max: 6, timeWindow: "15 minutes" } } },
    async (request, reply) => {
      const context = await auth.authenticate(bearerToken(request));
      const input = StripeCheckoutRequestSchema.parse(request.body);
      const result = await stripePayments.createCheckout(
        context.organization.id,
        input.plan,
        context.user.email,
      );
      return reply.code(201).send(StripeCheckoutResponseSchema.parse(result));
    },
  );

  app.post("/api/v1/payments/cancel", async (request) => {
    const context = await auth.authenticate(bearerToken(request));
    // Despacha por provider: a assinatura aberta manda (Woovi ou Stripe).
    // latestPaymentProvider não enxerga assinaturas Stripe no modo memória
    // (cada serviço tem seu mapa), então consulta o Stripe como fallback.
    const provider =
      (await payments.latestPaymentProvider(context.organization.id)) ??
      ((await stripePayments.findOpenSubscription(context.organization.id)) ? "stripe" : null);
    if (provider === "stripe") {
      const result = await stripePayments.cancelLatest(context.organization.id);
      const usage = await billing.setStatus(context.organization.id, "canceled");
      return { ...result, usage };
    }
    const result = await payments.cancelLatest(context.organization.id);
    const usage = await billing.setStatus(context.organization.id, "canceled");
    return { ...result, usage };
  });

  app.post("/api/v1/payments/stripe/webhook", async (request, reply) => {
    const rawBody = (request as unknown as { rawBody?: string }).rawBody ?? "";
    const signature = String(request.headers["stripe-signature"] || "");
    stripePayments.verifyWebhookSignature(rawBody, signature);
    const lifecycle = await stripePayments.processWebhookEvent(
      request.body as Record<string, unknown>,
    );

    try {
      if (lifecycle?.action === "paid") {
        await billing.applyPaidCycle(lifecycle.accountId, lifecycle.plan, lifecycle.eventKey);
      } else if (lifecycle?.action === "retrying") {
        await billing.setStatus(lifecycle.accountId, "retrying");
      } else if (lifecycle?.action === "suspend") {
        await billing.setStatus(lifecycle.accountId, "suspended");
      } else if (lifecycle?.action === "cancel") {
        await billing.setStatus(lifecycle.accountId, "canceled");
      }
    } catch (error) {
      if (lifecycle) await stripePayments.releaseEvent(lifecycle.eventKey);
      throw error;
    }

    if (lifecycle) {
      request.log.info(
        {
          accountId: lifecycle.accountId,
          plan: lifecycle.plan,
          action: lifecycle.action,
        },
        "Ciclo de assinatura MODO atualizado via Stripe",
      );
    }
    return reply.code(200).send();
  });

  app.post("/api/v1/payments/woovi/webhook", async (request, reply) => {
    const body = request.body as Record<string, unknown>;
    const isRegistrationTest = Boolean(
      body.event && body.data_criacao && !body.globalID && !body.paymentSubscriptionGlobalID,
    );

    if (isRegistrationTest) return reply.code(200).send();

    const authorization = String(
      request.headers["x-openpix-authorization"] || request.headers.authorization || "",
    );
    payments.validateWebhookAuthorization(authorization);
    const lifecycle = await payments.processWebhook(body);

    try {
      if (lifecycle?.action === "paid") {
        await billing.applyPaidCycle(lifecycle.accountId, lifecycle.plan, lifecycle.eventKey);
        await funnel.record({
          name: "pix_paid",
          organizationId: lifecycle.accountId,
          dedupeKey: funnelDedupeHash(`pix_paid:${lifecycle.eventKey}`),
          metadata: { plan: lifecycle.plan, provider: "woovi" },
        });
      } else if (lifecycle?.action === "retrying") {
        await billing.setStatus(lifecycle.accountId, "retrying");
      } else if (lifecycle?.action === "suspend") {
        await billing.setStatus(lifecycle.accountId, "suspended");
      } else if (lifecycle?.action === "cancel") {
        await billing.setStatus(lifecycle.accountId, "canceled");
      }
    } catch (error) {
      if (lifecycle) await payments.releaseEvent(lifecycle.eventKey);
      throw error;
    }

    if (lifecycle) {
      request.log.info(
        {
          accountId: lifecycle.accountId,
          plan: lifecycle.plan,
          action: lifecycle.action,
        },
        "Ciclo de assinatura MODO atualizado via Woovi",
      );
    }
    return reply.code(200).send();
  });

  app.post(
    "/api/v1/diagnostics",
    { config: { rateLimit: { max: 8, timeWindow: "10 minutes" } } },
    async (request, reply) => {
      const input = DiagnosticCreateRequestSchema.parse(request.body);
      assertPublicHttpUrl(input.websiteUrl);
      const job = diagnostics.create(input);
      return reply.code(202).send({
        id: job.id,
        status: job.status,
        pollUrl: `/api/v1/diagnostics/${job.id}`,
      });
    },
  );
  app.get("/api/v1/diagnostics/:id", async (request, reply) => {
    const job = diagnostics.get((request.params as { id: string }).id);
    if (!job) {
      return reply.code(404).send({
        code: "DIAGNOSTIC_NOT_FOUND",
        message: "Diagnóstico não encontrado.",
      });
    }
    if (job.status === "completed") {
      await funnel.record({
        name: "scan_completed",
        dedupeKey: funnelDedupeHash(`scan:${job.id}`),
        metadata: { provider: options.diagnosticProviderName ?? "demo" },
      });
    }
    return job;
  });
  app.post(
    "/api/v1/leads",
    { config: { rateLimit: { max: 10, timeWindow: "10 minutes" } } },
    async (request, reply) => {
      const input = LeadCreateRequestSchema.parse(request.body);
      if (!diagnostics.get(input.diagnosticId)) {
        return reply.code(404).send({
          code: "DIAGNOSTIC_NOT_FOUND",
          message: "Diagnóstico não encontrado.",
        });
      }
      const lead = leads.create(input);
      request.log.info({ leadId: lead.id }, "Lead capturado");
      return reply.code(201).send({ id: lead.id, status: "captured" });
    },
  );

  app.setErrorHandler((error, _request, reply) => {
    if (
      error instanceof BillingError ||
      error instanceof AuthError ||
      error instanceof PaymentError ||
      error instanceof StripePaymentError ||
      error instanceof ContentError ||
      error instanceof ContentAutomationError ||
      error instanceof CreativeIntelligenceError ||
      error instanceof PartnerMarketplaceError ||
      error instanceof HumanOperationsError ||
      error instanceof SupportRequestError ||
      error instanceof PartnerPayoutError ||
      error instanceof PlatformAdminError
    ) {
      return reply.code(error.statusCode).send({ code: error.code, message: error.message });
    }
    // Erros do próprio Fastify com status 4xx (JSON inválido, corpo grande demais...)
    // mantêm o status em vez de virar 500.
    const clientStatus = (error as { statusCode?: unknown }).statusCode;
    if (typeof clientStatus === "number" && clientStatus >= 400 && clientStatus < 500) {
      return reply.code(clientStatus).send({
        code: "INVALID_REQUEST",
        message: "Não foi possível ler os dados enviados.",
      });
    }
    const message = error instanceof Error ? error.message : "Ocorreu um erro inesperado.";
    const name = error instanceof Error ? error.name : "UnknownError";
    const validation =
      name === "ZodError" || message.includes("URL") || message.includes("Endereços");
    return reply.code(validation ? 400 : 500).send({
      code: validation ? "INVALID_REQUEST" : "INTERNAL_ERROR",
      message: validation ? message : "Ocorreu um erro inesperado.",
    });
  });

  return app;
}
