import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  BrandSupportRequestCreateSchema,
  SupportRequestDeclineSchema,
} from "@modo/contracts/partner-marketplace";
import { AuthError, type AuthService } from "../services/auth-service.js";
import {
  SupportRequestError,
  type SupportRequestService,
} from "../services/support-request-service.js";

function bearerToken(request: FastifyRequest) {
  const value = request.headers.authorization;
  if (!value?.startsWith("Bearer ")) {
    throw new AuthError("UNAUTHORIZED", 401, "Faça login para continuar.");
  }
  return value.slice(7).trim();
}

interface Options {
  auth: AuthService;
  supportRequests: SupportRequestService;
}

type BrandAccess =
  | { kind: "client"; organizationId: string }
  | { kind: "partner"; organizationId: string; partnerId: string };

export async function registerSupportRequestRoutes(app: FastifyInstance, options: Options) {
  const { auth, supportRequests } = options;

  await app.register(async (scope) => {
    scope.setErrorHandler((error, _request, reply) => {
      if (error instanceof SupportRequestError || error instanceof AuthError) {
        return reply.code(error.statusCode).send({ code: error.code, message: error.message });
      }
      const validation = error instanceof Error && error.name === "ZodError";
      return reply.code(validation ? 400 : 500).send({
        code: validation ? "INVALID_REQUEST" : "SUPPORT_REQUEST_INTERNAL_ERROR",
        message: validation
          ? error.message
          : "Não foi possível completar a operação do pedido de apoio.",
      });
    });

    async function resolveBrandAccess(request: FastifyRequest, brandId: string) {
      const context = await auth.authenticate(bearerToken(request));
      const brands = await auth.listBrands(context.organization.id);
      if (brands.some((brand) => brand.id === brandId)) {
        const access: BrandAccess = { kind: "client", organizationId: context.organization.id };
        return { context, access };
      }
      // Parceiro vinculado à marca: vê e abre pedidos só dessa marca.
      const partner = await supportRequests.findPartnerByUserId(context.user.id);
      if (partner) {
        const link = await supportRequests.findActiveLink(partner.id, brandId);
        if (link) {
          const access: BrandAccess = {
            kind: "partner",
            organizationId: link.organizationId,
            partnerId: partner.id,
          };
          return { context, access };
        }
      }
      throw new AuthError("BRAND_NOT_FOUND", 404, "Marca não encontrada.");
    }

    function requestId(request: FastifyRequest) {
      return z
        .string()
        .uuid()
        .parse((request.params as { id: string }).id);
    }

    scope.post(
      "/api/v1/brands/:brandId/support-requests",
      { config: { rateLimit: { max: 8, timeWindow: "30 minutes" } } },
      async (request, reply) => {
        const brandId = z
          .string()
          .uuid()
          .parse((request.params as { brandId: string }).brandId);
        const { context, access } = await resolveBrandAccess(request, brandId);
        const body = BrandSupportRequestCreateSchema.parse(request.body);
        const created = await supportRequests.createRequest({
          // O pedido pertence à organização da marca (a do cliente), mesmo
          // quando quem abre é o parceiro vinculado.
          organizationId: access.organizationId,
          userId: context.user.id,
          brandId,
          body,
        });
        return reply.code(201).send(created);
      },
    );

    scope.get("/api/v1/brands/:brandId/support-requests", async (request) => {
      const brandId = z
        .string()
        .uuid()
        .parse((request.params as { brandId: string }).brandId);
      const { access } = await resolveBrandAccess(request, brandId);
      const requests =
        access.kind === "client"
          ? await supportRequests.listBrandRequests(access.organizationId, brandId)
          : await supportRequests.listPartnerBrandRequests(access.partnerId, brandId);
      return { requests };
    });

    // O cliente confirma a conclusão; o resumo alimenta o histórico da marca.
    scope.post("/api/v1/support-requests/:id/confirm", async (request) => {
      const context = await auth.authenticate(bearerToken(request));
      const id = requestId(request);
      return supportRequests.confirmRequest(id, context.organization.id);
    });

    // O cliente recusa (uma proposta, ou o pedido antes da execução), com
    // motivo obrigatório.
    scope.post("/api/v1/support-requests/:id/decline", async (request) => {
      const context = await auth.authenticate(bearerToken(request));
      const id = requestId(request);
      const input = SupportRequestDeclineSchema.parse(request.body);
      return supportRequests.declineRequest(id, {
        organizationId: context.organization.id,
        reason: input.reason,
      });
    });
  });
}
