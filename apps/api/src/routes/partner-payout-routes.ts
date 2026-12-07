import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  PartnerPayoutCreateSchema,
  PartnerPayoutPaySchema,
} from "@modo/contracts/partner-marketplace";
import { AuthError, type AuthService } from "../services/auth-service.js";
import {
  PartnerPayoutError,
  type PartnerPayoutService,
} from "../services/partner-payout-service.js";
import {
  PlatformAdminError,
  type PlatformAdminService,
} from "../services/platform-admin-service.js";
import type { SupportRequestService } from "../services/support-request-service.js";

function userToken(request: FastifyRequest) {
  const value = request.headers.authorization;
  if (!value?.startsWith("Bearer ")) {
    throw new AuthError("UNAUTHORIZED", 401, "Faça login para continuar.");
  }
  return value.slice(7).trim();
}

function adminToken(request: FastifyRequest) {
  const value = request.headers.authorization;
  if (!value?.startsWith("Bearer ")) {
    throw new PlatformAdminError(
      "ADMIN_UNAUTHORIZED",
      401,
      "Acesso administrativo não autorizado.",
    );
  }
  return value.slice(7).trim();
}

interface Options {
  auth: AuthService;
  admin: PlatformAdminService;
  supportRequests: SupportRequestService;
  payouts: PartnerPayoutService;
}

export async function registerPartnerPayoutRoutes(app: FastifyInstance, options: Options) {
  const { auth, admin, supportRequests, payouts } = options;

  await app.register(async (scope) => {
    scope.setErrorHandler((error, _request, reply) => {
      if (
        error instanceof PartnerPayoutError ||
        error instanceof AuthError ||
        error instanceof PlatformAdminError
      ) {
        return reply.code(error.statusCode).send({ code: error.code, message: error.message });
      }
      const validation = error instanceof Error && error.name === "ZodError";
      return reply.code(validation ? 400 : 500).send({
        code: validation ? "INVALID_REQUEST" : "PARTNER_PAYOUT_INTERNAL_ERROR",
        message: validation ? error.message : "Não foi possível completar a operação do repasse.",
      });
    });

    async function authenticateAdmin(request: FastifyRequest) {
      await admin.authenticate(adminToken(request));
    }

    function partnerId(request: FastifyRequest) {
      return z
        .string()
        .uuid()
        .parse((request.params as { id: string }).id);
    }

    scope.get("/api/v1/partners/me/payouts", async (request) => {
      const context = await auth.authenticate(userToken(request));
      return { payouts: await payouts.listForUser(context.user.id) };
    });

    scope.get("/api/v1/admin/partners/:id/payouts", async (request) => {
      await authenticateAdmin(request);
      const id = partnerId(request);
      const partner = await supportRequests.findPartnerById(id);
      if (!partner) {
        throw new PartnerPayoutError("PARTNER_NOT_FOUND", 404, "Parceiro não encontrado.");
      }
      return { payouts: await payouts.listForPartner(id) };
    });

    // Registra um repasse pendente. O valor é informado explicitamente pelo
    // admin — não há fee, comissão ou taxa padrão. A liberação acontece no
    // pagamento (regra anti-fraude no serviço).
    scope.post("/api/v1/admin/partners/:id/payouts", async (request, reply) => {
      await authenticateAdmin(request);
      const id = partnerId(request);
      const input = PartnerPayoutCreateSchema.parse(request.body);
      const created = await payouts.createPayout({ partnerId: id, ...input });
      return reply.code(201).send(created);
    });

    // Registra o pagamento manual com comprovante. Meio de repasse não
    // assumido: sem Stripe Connect, sem Pix automático — só o registro.
    scope.post("/api/v1/admin/partners/:id/payouts/:payoutId/pay", async (request) => {
      await authenticateAdmin(request);
      const id = partnerId(request);
      const payoutId = z
        .string()
        .uuid()
        .parse((request.params as { payoutId: string }).payoutId);
      const input = PartnerPayoutPaySchema.parse(request.body);
      return payouts.payPayout({ partnerId: id, payoutId, receiptRef: input.receiptRef });
    });
  });
}
