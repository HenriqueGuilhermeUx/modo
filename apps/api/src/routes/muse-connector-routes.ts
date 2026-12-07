import { CreativeFeedbackSchema } from "@modo/contracts/creative-intelligence";
import {
  MuseConnectorApiKeyCreateSchema,
  type MuseConnectorOperation,
} from "@modo/contracts/muse-connector";
import { PerformanceSignalCreateSchema } from "@modo/contracts/signal";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { AuthError, type AuthService } from "../services/auth-service.js";
import { ContentService } from "../services/content-service.js";
import { CreativeIntelligenceService } from "../services/creative-intelligence-service.js";
import {
  MuseConnectorError,
  MuseConnectorService,
} from "../services/muse-connector-service.js";
import { SignalService } from "../services/signal-service.js";

/**
 * Conector Modo ↔ Muse — rotas do agente externo.
 *
 * Esqueleto v1 (leitura primeiro):
 * - Gestão de chaves: sessão de usuário (Bearer), por organização.
 * - Operações do agente: header `x-modo-muse-key`, escopo por operação.
 * - Nenhuma rota aqui publica, agenda ou cria conteúdo. A única
 *   escrita é sinal/feedback de performance.
 * - Rate limit global da MODO (80 req/min) já se aplica; as rotas do
 *   agente têm ainda um limite próprio de 60 req/min por chave.
 */

interface Options {
  auth: AuthService;
  databaseUrl?: string;
  databaseSsl?: boolean;
}

function bearerToken(request: FastifyRequest): string {
  const value = request.headers.authorization;
  if (!value?.startsWith("Bearer ")) {
    throw new AuthError("UNAUTHORIZED", 401, "Faça login para continuar.");
  }
  return value.slice(7).trim();
}

function apiKey(request: FastifyRequest): string {
  const value = String(request.headers["x-modo-muse-key"] || "").trim();
  if (!value) {
    throw new MuseConnectorError(
      "MUSE_KEY_REQUIRED",
      401,
      "Informe a chave do conector no header x-modo-muse-key.",
    );
  }
  return value;
}

const BrandIdParamsSchema = z.object({ brandId: z.string().uuid() });
const ApprovedContentQuerySchema = z.object({ brandId: z.string().uuid() });

export async function registerMuseConnectorRoutes(app: FastifyInstance, options: Options) {
  const connector = new MuseConnectorService({
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  const creative = new CreativeIntelligenceService({
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  const content = new ContentService({
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  const signal = new SignalService({
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  await connector.initialize();
  await creative.initialize();
  await content.initialize();
  await signal.initialize();
  app.addHook("onClose", async () => {
    await Promise.all([
      connector.close(),
      creative.close(),
      content.close(),
      signal.close(),
    ]);
  });

  await app.register(async (scope) => {
    scope.setErrorHandler((error, _request, reply) => {
      if (error instanceof MuseConnectorError || error instanceof AuthError) {
        return reply.code(error.statusCode).send({ code: error.code, message: error.message });
      }
      const validation = error instanceof Error && error.name === "ZodError";
      return reply.code(validation ? 400 : 500).send({
        code: validation ? "INVALID_REQUEST" : "MUSE_CONNECTOR_INTERNAL_ERROR",
        message: validation
          ? error.message
          : "Não foi possível completar a operação do conector.",
      });
    });

    // ---- Gestão de chaves (sessão de usuário, por organização) ----
    scope.post(
      "/api/v1/muse-connector/api-keys",
      { config: { rateLimit: { max: 10, timeWindow: "15 minutes" } } },
      async (request, reply) => {
        const context = await options.auth.authenticate(bearerToken(request));
        const input = MuseConnectorApiKeyCreateSchema.parse(request.body);
        const created = await connector.createApiKey(
          context.organization.id,
          input.name,
          input.scopes,
        );
        return reply.code(201).send({ apiKey: created });
      },
    );

    scope.get("/api/v1/muse-connector/api-keys", async (request) => {
      const context = await options.auth.authenticate(bearerToken(request));
      return { apiKeys: await connector.listApiKeys(context.organization.id) };
    });

    scope.post("/api/v1/muse-connector/api-keys/:id/revoke", async (request) => {
      const context = await options.auth.authenticate(bearerToken(request));
      const id = z.string().uuid().parse((request.params as { id: string }).id);
      return connector.revokeApiKey(context.organization.id, id);
    });

    scope.get("/api/v1/muse-connector/audit", async (request) => {
      const context = await options.auth.authenticate(bearerToken(request));
      return { audit: await connector.listAuditLog(context.organization.id) };
    });

    scope.get("/api/v1/muse-connector/status", async () => ({
      connector: "muse",
      version: "v1",
      storage: connector.storage,
      operations: [
        "getBrandProfile",
        "getWeeklyPlan",
        "listApprovedContent",
        "getPublicationAnalytics",
        "submitSignal",
        "submitFeedback",
      ],
      publishing: "not_supported",
      note: "Leitura primeiro. Publicação continua pelo conector Instagram do Muse.",
    }));

    // ---- Operações do agente (API key + escopo por operação) ----
    async function requireKey(
      request: FastifyRequest,
      operation: MuseConnectorOperation,
      brandId: string | null,
    ) {
      const verified = await connector.verifyApiKey(apiKey(request), operation);
      if (!verified) {
        await connector.auditLog({
          organizationId: "unknown",
          keyId: null,
          operation,
          brandId,
          status: "denied",
          detail: "Chave inválida, revogada ou sem o escopo da operação.",
        });
        throw new MuseConnectorError(
          "MUSE_KEY_UNAUTHORIZED",
          401,
          "Chave inválida, revogada ou sem o escopo desta operação.",
        );
      }
      return verified;
    }

    async function requireBrand(organizationId: string, brandId: string) {
      const brands = await options.auth.listBrands(organizationId);
      const brand = brands.find((item) => item.id === brandId);
      if (!brand) {
        throw new AuthError("BRAND_NOT_FOUND", 404, "Marca não encontrada nesta organização.");
      }
      return brand;
    }

    scope.get(
      "/api/v1/muse/brand-profile/:brandId",
      { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
      async (request) => {
        const { brandId } = BrandIdParamsSchema.parse(request.params);
        const verified = await requireKey(request, "getBrandProfile", brandId);
        await requireBrand(verified.organizationId, brandId);
        const profile = await creative.getProfile(verified.organizationId, brandId);
        await connector.auditLog({
          organizationId: verified.organizationId,
          keyId: verified.keyId,
          operation: "getBrandProfile",
          brandId,
          status: "ok",
        });
        return { profile };
      },
    );

    scope.get(
      "/api/v1/muse/weekly-plan/:brandId",
      { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
      async (request) => {
        const { brandId } = BrandIdParamsSchema.parse(request.params);
        const verified = await requireKey(request, "getWeeklyPlan", brandId);
        await requireBrand(verified.organizationId, brandId);
        const recommendations = await creative.listRecommendations(
          verified.organizationId,
          brandId,
        );
        await connector.auditLog({
          organizationId: verified.organizationId,
          keyId: verified.keyId,
          operation: "getWeeklyPlan",
          brandId,
          status: "ok",
        });
        return { brandId, recommendations };
      },
    );

    scope.get(
      "/api/v1/muse/approved-content",
      { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
      async (request) => {
        const { brandId } = ApprovedContentQuerySchema.parse(request.query);
        const verified = await requireKey(request, "listApprovedContent", brandId);
        await requireBrand(verified.organizationId, brandId);
        const all = await content.list(verified.organizationId);
        const approved = all.filter(
          (item) => item.brandId === brandId && item.status === "approved",
        );
        await connector.auditLog({
          organizationId: verified.organizationId,
          keyId: verified.keyId,
          operation: "listApprovedContent",
          brandId,
          status: "ok",
        });
        return { brandId, approved };
      },
    );

    scope.get(
      "/api/v1/muse/analytics/:brandId",
      { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
      async (request) => {
        const { brandId } = BrandIdParamsSchema.parse(request.params);
        const verified = await requireKey(request, "getPublicationAnalytics", brandId);
        await requireBrand(verified.organizationId, brandId);
        const summary = await signal.summary(verified.organizationId, brandId);
        await connector.auditLog({
          organizationId: verified.organizationId,
          keyId: verified.keyId,
          operation: "getPublicationAnalytics",
          brandId,
          status: "ok",
        });
        return { analytics: summary };
      },
    );

    scope.post(
      "/api/v1/muse/signal",
      { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
      async (request, reply) => {
        const input = PerformanceSignalCreateSchema.parse(request.body);
        const verified = await requireKey(request, "submitSignal", input.brandId);
        const item = await content.getForOrganization(
          input.contentRequestId,
          verified.organizationId,
        );
        if (item.brandId !== input.brandId) {
          throw new MuseConnectorError(
            "MUSE_SIGNAL_BRAND_MISMATCH",
            400,
            "O conteúdo não pertence à marca informada.",
          );
        }
        const recorded = await signal.record(verified.organizationId, input);
        await connector.auditLog({
          organizationId: verified.organizationId,
          keyId: verified.keyId,
          operation: "submitSignal",
          brandId: input.brandId,
          status: "ok",
        });
        return reply.code(201).send(recorded);
      },
    );

    scope.post(
      "/api/v1/muse/feedback",
      { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
      async (request, reply) => {
        const body = z
          .object({ brandId: z.string().uuid(), feedback: CreativeFeedbackSchema })
          .parse(request.body);
        const verified = await requireKey(request, "submitFeedback", body.brandId);
        await requireBrand(verified.organizationId, body.brandId);
        const recorded = await creative.recordFeedback(
          verified.organizationId,
          body.brandId,
          body.feedback,
        );
        await connector.auditLog({
          organizationId: verified.organizationId,
          keyId: verified.keyId,
          operation: "submitFeedback",
          brandId: body.brandId,
          status: "ok",
        });
        return reply.code(201).send(recorded);
      },
    );
  });
}
