import {
  PartnerAdminUpdateSchema,
  PartnerInviteAcceptSchema,
  PartnerInviteCreateSchema,
  PartnerLinkPermissionsUpdateSchema,
  PartnerPasswordSetupSchema,
  PartnerProfileUpdateSchema,
} from "@modo/contracts/partner-marketplace";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { AuthError, type AuthService } from "../services/auth-service.js";
import {
  PartnerMarketplaceError,
  PartnerMarketplaceService,
} from "../services/partner-marketplace-service.js";
import type { PartnerService } from "../services/partner-service.js";
import {
  PlatformAdminError,
  type PlatformAdminService,
} from "../services/platform-admin-service.js";

/**
 * Marketplace de parceiros MODO — Fase A (especificação §5).
 *
 * - Parceiro: conta/perfil, marcas vinculadas, convites.
 * - Cliente: prévia, aceite e recusa do convite; revogação do vínculo.
 * - Admin: listar parceiros, pausar/suspender, aprovar candidatura.
 *
 * Autenticação: sessão do usuário MODO (Bearer). O parceiro entra com o
 * papel `partner`; o aceite do convite exige login do cliente; o admin
 * usa a sessão administrativa da plataforma. Nenhuma rota de parceiro
 * lista clientes de outros parceiros: o parceiro só vê as marcas com
 * vínculo `active` com ele.
 */

interface Options {
  auth: AuthService;
  admin: PlatformAdminService;
  partnerService: PartnerService;
  databaseUrl?: string;
  databaseSsl?: boolean;
  payoutEncryptionSecret?: string;
  publicWebUrl?: string;
}

function bearerToken(request: FastifyRequest): string {
  const value = request.headers.authorization;
  if (!value?.startsWith("Bearer ")) {
    throw new AuthError("UNAUTHORIZED", 401, "Faça login para continuar.");
  }
  return value.slice(7).trim();
}

const UuidParamSchema = z.string().uuid();

export async function registerPartnerMarketplaceRoutes(app: FastifyInstance, options: Options) {
  const service = new PartnerMarketplaceService({
    auth: options.auth,
    partnerService: options.partnerService,
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
    payoutEncryptionSecret: options.payoutEncryptionSecret,
    publicWebUrl: options.publicWebUrl,
  });
  await service.initialize();
  app.addHook("onClose", async () => service.close());

  await app.register(async (scope) => {
    scope.setErrorHandler((error, _request, reply) => {
      if (
        error instanceof PartnerMarketplaceError ||
        error instanceof AuthError ||
        error instanceof PlatformAdminError
      ) {
        return reply.code(error.statusCode).send({ code: error.code, message: error.message });
      }
      const message = error instanceof Error ? error.message : "Ocorreu um erro inesperado.";
      const validation = error instanceof Error && error.name === "ZodError";
      return reply.code(validation ? 400 : 500).send({
        code: validation ? "INVALID_REQUEST" : "INTERNAL_ERROR",
        message: validation ? message : "Ocorreu um erro inesperado.",
      });
    });

    async function requirePartner(request: FastifyRequest) {
      const context = await options.auth.authenticate(bearerToken(request));
      const partner = await service.getPartnerByUserId(context.user.id);
      if (!partner) {
        throw new PartnerMarketplaceError(
          "PARTNER_NOT_FOUND",
          403,
          "Esta conta não é uma conta de parceiro.",
        );
      }
      return { context, partner };
    }

    async function requireClient(request: FastifyRequest) {
      const context = await options.auth.authenticate(bearerToken(request));
      if (context.organization.role === "partner") {
        throw new PartnerMarketplaceError(
          "PARTNER_CANNOT_ACCEPT_AS_CLIENT",
          403,
          "Contas de parceiro não aceitam convites como cliente. Entre com a conta do cliente.",
        );
      }
      return context;
    }

    async function requireAdmin(request: FastifyRequest) {
      await options.admin.authenticate(bearerToken(request));
    }

    // Parceiro — conta e perfil
    scope.get("/api/v1/partners/me", async (request) => {
      const { partner } = await requirePartner(request);
      const [brands, invites] = await Promise.all([
        service.listLinkedBrands(partner.id),
        service.listInvites(partner.id),
      ]);
      return { partner, activeLinks: brands.length, invites: invites.funnel };
    });

    scope.post("/api/v1/partners/me/profile", async (request) => {
      const { partner } = await requirePartner(request);
      const input = PartnerProfileUpdateSchema.parse(request.body);
      return service.updateProfile(partner.id, input);
    });

    scope.get("/api/v1/partners/me/brands", async (request) => {
      const { partner } = await requirePartner(request);
      return { brands: await service.listLinkedBrands(partner.id) };
    });

    // Parceiro — convites
    scope.get("/api/v1/partners/me/invites", async (request) => {
      const { partner } = await requirePartner(request);
      return service.listInvites(partner.id);
    });

    scope.post(
      "/api/v1/partners/me/invites",
      { config: { rateLimit: { max: 10, timeWindow: "1 day" } } },
      async (request, reply) => {
        const { partner } = await requirePartner(request);
        const input = PartnerInviteCreateSchema.parse(request.body);
        const created = await service.createInvite(partner.id, input);
        return reply.code(201).send(created);
      },
    );

    scope.post("/api/v1/partners/me/invites/:id/resend", async (request) => {
      const { partner } = await requirePartner(request);
      const id = UuidParamSchema.parse((request.params as { id: string }).id);
      return service.resendInvite(partner.id, id);
    });

    // Convite — lado do cliente (link público)
    scope.get("/api/v1/public/invites/:token", async (request) => {
      const token = (request.params as { token: string }).token;
      return service.previewInvite(token);
    });

    scope.post("/api/v1/public/invites/:token/accept", async (request, reply) => {
      const client = await requireClient(request);
      const token = (request.params as { token: string }).token;
      const input = PartnerInviteAcceptSchema.parse(request.body);
      const result = await service.acceptInvite(token, client, input);
      return reply.code(201).send(result);
    });

    scope.post("/api/v1/public/invites/:token/decline", async (request) => {
      const client = await requireClient(request);
      const token = (request.params as { token: string }).token;
      return service.declineInvite(token, client);
    });

    // Definição de senha do parceiro (token de 72h, uso único, público).
    scope.post("/api/v1/public/partners/set-password", async (request) => {
      const input = PartnerPasswordSetupSchema.parse(request.body);
      return service.setPartnerPassword(input.token, input.password);
    });

    // Vínculo — revogação (cliente ou parceiro) e permissões (só cliente)
    scope.delete("/api/v1/partners/me/brands/:brandId/link", async (request) => {
      const context = await options.auth.authenticate(bearerToken(request));
      const brandId = UuidParamSchema.parse((request.params as { brandId: string }).brandId);
      const partner = await service.getPartnerByUserId(context.user.id);
      if (partner && context.organization.role === "partner") {
        const revoked = await service.revokeOwnLink(partner.id, brandId);
        return { links: [revoked] };
      }
      const revoked = await service.revokeBrandLinks(context.organization.id, brandId);
      return { links: revoked };
    });

    scope.patch("/api/v1/partners/me/brands/:brandId/link", async (request) => {
      const context = await options.auth.authenticate(bearerToken(request));
      if (context.organization.role === "partner") {
        throw new PartnerMarketplaceError(
          "PARTNER_CANNOT_CHANGE_PERMISSIONS",
          403,
          "Só o cliente pode ajustar as permissões do vínculo.",
        );
      }
      const brandId = UuidParamSchema.parse((request.params as { brandId: string }).brandId);
      const input = PartnerLinkPermissionsUpdateSchema.parse(request.body);
      return service.updateLinkPermissions(context.organization.id, brandId, input);
    });

    // Admin
    scope.get("/api/v1/admin/partners", async (request) => {
      await requireAdmin(request);
      return { partners: await service.listPartners() };
    });

    scope.patch("/api/v1/admin/partners/:id", async (request) => {
      await requireAdmin(request);
      const id = UuidParamSchema.parse((request.params as { id: string }).id);
      const input = PartnerAdminUpdateSchema.parse(request.body);
      return service.updatePartnerAdmin(id, input);
    });

    scope.post("/api/v1/admin/partners/:id/approve-application", async (request, reply) => {
      await requireAdmin(request);
      const id = UuidParamSchema.parse((request.params as { id: string }).id);
      const result = await service.approveApplication(id);
      return reply.code(201).send(result);
    });
  });
}
