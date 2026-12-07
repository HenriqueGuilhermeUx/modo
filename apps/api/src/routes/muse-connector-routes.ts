import {
  MuseConnectorApiKeyCreateSchema,
  type MuseConnectorOperation,
} from "@modo/contracts/muse-connector";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { AuthError, type AuthService } from "../services/auth-service.js";
import { MuseConnectorError } from "../services/muse-connector-service.js";
import { MuseConnectorOperations } from "../services/muse-connector-operations.js";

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
 *
 * A lógica das 6 operações vive em MuseConnectorOperations — o mesmo
 * módulo usado pelo servidor MCP — para não duplicar regra de negócio.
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

/** Chave crua do header — a falta dela é erro dentro de execute(), após o parse. */
function apiKey(request: FastifyRequest): string {
  return String(request.headers["x-modo-muse-key"] || "").trim();
}

export async function registerMuseConnectorRoutes(app: FastifyInstance, options: Options) {
  const operations = new MuseConnectorOperations({
    auth: options.auth,
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  // Gestão de chaves e auditoria usam a MESMA instância das operações
  // (em memória, as chaves vivem no serviço — outra instância não as veria).
  const connector = operations.connector;
  await operations.initialize();
  app.addHook("onClose", async () => {
    await operations.close();
  });

  await app.register(async (scope) => {
    scope.setErrorHandler((error, _request, reply) => {
      if (error instanceof MuseConnectorError || error instanceof AuthError) {
        return reply.code(error.statusCode).send({ code: error.code, message: error.message });
      }
      const validation = error instanceof Error && error.name === "ZodError";
      return reply.code(validation ? 400 : 500).send({
        code: validation ? "INVALID_REQUEST" : "MUSE_CONNECTOR_INTERNAL_ERROR",
        message: validation ? error.message : "Não foi possível completar a operação do conector.",
      });
    });

    // ---- Gestão de chaves (sessão de usuário, por organização) ----
    scope.post(
      "/api/v1/muse-connector/api-keys",
      { config: { rateLimit: { max: 10, timeWindow: "15 minutes" } } },
      async (request, reply) => {
        const context = await options.auth.authenticate(bearerToken(request));
        const input = MuseConnectorApiKeyCreateSchema.parse(request.body);
        try {
          const created = await connector.createApiKey(
            context.organization.id,
            input.name,
            input.scopes,
          );
          await connector.auditLog({
            organizationId: context.organization.id,
            keyId: created.id,
            operation: "createApiKey",
            brandId: null,
            status: "ok",
          });
          return reply.code(201).send({ apiKey: created });
        } catch (error) {
          await connector.auditLog({
            organizationId: context.organization.id,
            keyId: null,
            operation: "createApiKey",
            brandId: null,
            status: "error",
            detail: error instanceof Error ? error.message : null,
          });
          throw error;
        }
      },
    );

    scope.get("/api/v1/muse-connector/api-keys", async (request) => {
      const context = await options.auth.authenticate(bearerToken(request));
      return { apiKeys: await connector.listApiKeys(context.organization.id) };
    });

    scope.post("/api/v1/muse-connector/api-keys/:id/revoke", async (request) => {
      const context = await options.auth.authenticate(bearerToken(request));
      const id = z
        .string()
        .uuid()
        .parse((request.params as { id: string }).id);
      try {
        const revoked = await connector.revokeApiKey(context.organization.id, id);
        await connector.auditLog({
          organizationId: context.organization.id,
          keyId: revoked.id,
          operation: "revokeApiKey",
          brandId: null,
          status: "ok",
        });
        return revoked;
      } catch (error) {
        await connector.auditLog({
          organizationId: context.organization.id,
          keyId: id,
          operation: "revokeApiKey",
          brandId: null,
          status: "error",
          detail: error instanceof Error ? error.message : null,
        });
        throw error;
      }
    });

    const AuditQuerySchema = z.object({
      limit: z.coerce.number().int().min(1).max(200).optional(),
    });

    scope.get("/api/v1/muse-connector/audit", async (request) => {
      const context = await options.auth.authenticate(bearerToken(request));
      const query = AuditQuerySchema.parse(request.query);
      return {
        audit: await connector.listAuditLog(context.organization.id, query.limit),
      };
    });

    scope.get("/api/v1/muse-connector/status", async () => ({
      connector: "muse",
      version: "v1",
      storage: operations.storage,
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
    const agentRateLimit = { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } };

    async function run(operation: MuseConnectorOperation, request: FastifyRequest, input: unknown) {
      return operations.execute(operation, apiKey(request), input);
    }

    scope.get("/api/v1/muse/brand-profile/:brandId", agentRateLimit, async (request) =>
      run("getBrandProfile", request, request.params),
    );

    scope.get("/api/v1/muse/weekly-plan/:brandId", agentRateLimit, async (request) =>
      run("getWeeklyPlan", request, request.params),
    );

    scope.get("/api/v1/muse/approved-content", agentRateLimit, async (request) =>
      run("listApprovedContent", request, request.query),
    );

    scope.get("/api/v1/muse/analytics/:brandId", agentRateLimit, async (request) =>
      run("getPublicationAnalytics", request, request.params),
    );

    scope.post("/api/v1/muse/signal", agentRateLimit, async (request, reply) =>
      reply.code(201).send(await run("submitSignal", request, request.body)),
    );

    scope.post("/api/v1/muse/feedback", agentRateLimit, async (request, reply) =>
      reply.code(201).send(await run("submitFeedback", request, request.body)),
    );
  });
}
