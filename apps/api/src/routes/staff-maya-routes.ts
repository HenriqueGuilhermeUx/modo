import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { AuthError, type AuthService } from "../services/auth-service.js";
import type { BillingService } from "../services/billing-service.js";
import type { ContentService } from "../services/content-service.js";

/**
 * Maya dentro da Modo — rotas da API (Fase 1 do ecossistema).
 *
 * GET  /api/v1/staff/maya/context — contexto operacional só-leitura da
 *      organização logada (marcas, saldo de créditos, peças pendentes).
 * POST /api/v1/staff/maya/chat    — repasse autenticado para a
 *      modo-assistant.mts do Staff (service key + x-modo-workspace-id).
 * GET  /api/v1/staff/maya/health  — sessão + se o bridge está configurado.
 *
 * Autoridade Nível 1 (maya-o-que-mais-pode-fazer.md §8.2): a Maya prepara
 * (briefs, pautas, resumos) para aprovação em 1 toque. Ela NUNCA cria,
 * aprova, revisa, publica ou agenda peça por aqui — criação e aprovação
 * continuam no fluxo normal de /api/v1/content-requests, pelo usuário.
 * Nenhum dado de pagamento, credencial ou token atravessa para o Staff.
 */

type Options = {
  auth: AuthService;
  billing: BillingService;
  content: ContentService;
  staffAssistantUrl?: string;
  staffModoServiceKey?: string;
};

type BrandLike = {
  id?: unknown;
  name?: unknown;
  niche?: unknown;
  instagramHandle?: unknown;
  websiteUrl?: unknown;
};

type RequestLike = {
  id?: unknown;
  brandId?: unknown;
  contentType?: unknown;
  objective?: unknown;
  channel?: unknown;
  status?: unknown;
  brief?: unknown;
  createdAt?: unknown;
};

type UsageLike = {
  status?: unknown;
  creditsRemaining?: unknown;
};

const PENDING_STATUSES = new Set(["queued", "processing", "ready", "revision_requested", "failed"]);

function asString(value: unknown, max = 200): string | undefined {
  return typeof value === "string" && value ? value.slice(0, max) : undefined;
}

export function summarizeMayaContext(input: {
  organizationId: string;
  brands: BrandLike[];
  usage: UsageLike;
  requests: RequestLike[];
}) {
  const brands = input.brands.map((brand) => ({
    id: asString(brand.id, 80),
    name: asString(brand.name, 160),
    niche: asString(brand.niche, 120),
    instagramHandle: asString(brand.instagramHandle, 80),
    websiteUrl: asString(brand.websiteUrl, 500),
  }));
  const pendingRequests = input.requests
    .filter((item) => PENDING_STATUSES.has(String(item.status || "")))
    .slice(0, 12)
    .map((item) => ({
      id: asString(item.id, 80),
      brandId: asString(item.brandId, 80),
      contentType: asString(item.contentType, 60),
      objective: asString(item.objective, 60),
      channel: asString(item.channel, 60),
      status: asString(item.status, 40),
      brief: asString(item.brief, 300),
      createdAt: asString(item.createdAt, 40),
    }));
  const counts = {
    awaitingApproval: input.requests.filter((item) => item.status === "ready").length,
    inProduction: input.requests.filter(
      (item) => item.status === "queued" || item.status === "processing",
    ).length,
    needsRevision: input.requests.filter((item) => item.status === "revision_requested").length,
    failed: input.requests.filter((item) => item.status === "failed").length,
  };
  return {
    organization: { id: input.organizationId },
    brands,
    plan: {
      status: asString(input.usage.status, 40),
      creditsRemaining:
        typeof input.usage.creditsRemaining === "number" ? input.usage.creditsRemaining : undefined,
    },
    pendingRequests,
    counts,
    maya: {
      authorityLevel: 1,
      authorityNote: "Prepara para aprovação em 1 toque; nunca publica, aprova ou cria peça sozinha.",
    },
  };
}

const ChatInput = z.object({
  message: z.string().trim().min(1).max(10000),
  brandId: z.string().uuid().optional(),
  conversationHistory: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(6000) }))
    .max(12)
    .default([]),
  brandMemory: z
    .object({
      productsOrServices: z.array(z.string().max(300)).max(12).optional(),
      priorities: z.array(z.string().max(300)).max(12).optional(),
      recurringQuestions: z.array(z.string().max(300)).max(12).optional(),
      proof: z.array(z.string().max(300)).max(12).optional(),
      notes: z.string().max(2000).optional(),
    })
    .optional(),
});

function bearerToken(request: FastifyRequest): string {
  const value = request.headers.authorization;
  if (!value?.startsWith("Bearer ")) {
    throw new AuthError("UNAUTHORIZED", 401, "Faça login para continuar.");
  }
  return value.slice(7).trim();
}

export async function registerStaffMayaRoutes(app: FastifyInstance, options: Options) {
  const { auth, billing, content } = options;
  const staffAssistantUrl =
    options.staffAssistantUrl || process.env.STAFF_MODO_ASSISTANT_URL || "";
  const staffModoServiceKey =
    options.staffModoServiceKey || process.env.STAFF_MODO_SERVICE_KEY || "";

  async function buildContext(organizationId: string) {
    const [usage, brands, requests] = await Promise.all([
      billing.getUsage(organizationId),
      auth.listBrands(organizationId),
      content.list(organizationId),
    ]);
    return summarizeMayaContext({ organizationId, brands, usage, requests });
  }

  app.get("/api/v1/staff/maya/health", async (request) => {
    const current = await auth.authenticate(bearerToken(request));
    return {
      status: "ok",
      service: "modo-staff-maya",
      organizationId: current.organization.id,
      bridgeConfigured: Boolean(staffAssistantUrl && staffModoServiceKey),
      authorityLevel: 1,
    };
  });

  app.get("/api/v1/staff/maya/context", async (request) => {
    const current = await auth.authenticate(bearerToken(request));
    return buildContext(current.organization.id);
  });

  app.post(
    "/api/v1/staff/maya/chat",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const current = await auth.authenticate(bearerToken(request));
      const input = ChatInput.parse(request.body);
      const organizationId = current.organization.id;

      if (!staffAssistantUrl || !staffModoServiceKey) {
        return reply.code(503).send({
          error: "staff_modo_bridge_not_configured",
          message:
            "A Maya ainda não está ligada para esta conta. Configure STAFF_MODO_ASSISTANT_URL e STAFF_MODO_SERVICE_KEY na API.",
        });
      }

      const context = await buildContext(organizationId);
      const brand = input.brandId
        ? context.brands.find((item) => item.id === input.brandId)
        : context.brands[0];

      let assistant: { response?: unknown };
      try {
        const response = await fetch(staffAssistantUrl, {
          method: "POST",
          headers: {
            authorization: `Bearer ${staffModoServiceKey}`,
            "x-modo-workspace-id": organizationId,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            message: input.message,
            conversationHistory: input.conversationHistory,
            context: { ...context, brand, brandMemory: input.brandMemory },
          }),
          signal: AbortSignal.timeout(30000),
        });
        assistant = (await response.json().catch(() => ({}))) as { response?: unknown };
        if (!response.ok || typeof assistant.response !== "string" || !assistant.response.trim()) {
          request.log.error(
            { status: response.status, organizationId },
            "Falha no repasse para a modo-assistant",
          );
          return reply.code(502).send({
            error: "assistant_provider_failed",
            message: "A Maya não respondeu agora. Tente de novo em instantes.",
          });
        }
      } catch (error) {
        request.log.error({ error, organizationId }, "Falha ao chamar a modo-assistant");
        return reply.code(502).send({
          error: "assistant_unavailable",
          message: "A Maya está indisponível no momento. Tente de novo em instantes.",
        });
      }

      return {
        response: String(assistant.response),
        organizationId,
        brandId: brand?.id ?? null,
        pendingRequests: context.pendingRequests,
        counts: context.counts,
        plan: context.plan,
        maya: context.maya,
      };
    },
  );
}
