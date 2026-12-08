import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  SupportRequestAssignSchema,
  SupportRequestProposalSchema,
} from "@modo/contracts/partner-marketplace";
import {
  PlatformAdminError,
  type PlatformAdminService,
} from "../services/platform-admin-service.js";
import {
  HumanOperationsError,
  HumanOperationsService,
} from "../services/human-operations-service.js";
import {
  SupportRequestError,
  type SupportRequestService,
} from "../services/support-request-service.js";

const SupportStatusSchema = z.enum([
  "requested",
  "triage",
  "proposal",
  "in_progress",
  "completed",
  "declined",
]);
const PricingStatusSchema = z.enum([
  "under_review",
  "proposal_required",
  "included",
  "not_available",
]);
const ApplicationStatusSchema = z.enum([
  "received",
  "under_review",
  "approved",
  "talent_pool",
  "declined",
]);
const PartnerApplicationStatusSchema = z.enum([
  "received",
  "under_review",
  "interview",
  "approved",
  "waitlist",
  "declined",
]);

function bearer(request: FastifyRequest) {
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
  admin: PlatformAdminService;
  supportRequests: SupportRequestService;
  databaseUrl?: string;
  databaseSsl?: boolean;
}

export async function registerHumanOperationsRoutes(app: FastifyInstance, options: Options) {
  const operations = new HumanOperationsService(options);
  await operations.initialize();
  app.addHook("onClose", async () => operations.close());

  await app.register(async (scope) => {
    scope.setErrorHandler((error, _request, reply) => {
      if (
        error instanceof HumanOperationsError ||
        error instanceof SupportRequestError ||
        error instanceof PlatformAdminError
      ) {
        return reply.code(error.statusCode).send({ code: error.code, message: error.message });
      }
      const validation = error instanceof Error && error.name === "ZodError";
      return reply.code(validation ? 400 : 500).send({
        code: validation ? "INVALID_REQUEST" : "HUMAN_OPERATIONS_INTERNAL_ERROR",
        message: validation ? error.message : "Não foi possível completar a operação humana.",
      });
    });

    async function authenticate(request: FastifyRequest) {
      await options.admin.authenticate(bearer(request));
    }

    function supportId(request: FastifyRequest) {
      return z
        .string()
        .uuid()
        .parse((request.params as { id: string }).id);
    }

    scope.get("/api/v1/admin/human-operations/overview", async (request) => {
      await authenticate(request);
      return operations.overview();
    });

    scope.get("/api/v1/admin/human-operations/support-requests", async (request) => {
      await authenticate(request);
      return { requests: await operations.listSupportRequests() };
    });

    scope.patch("/api/v1/admin/human-operations/support-requests/:id", async (request) => {
      await authenticate(request);
      const id = supportId(request);
      const input = z
        .object({
          status: SupportStatusSchema.optional(),
          pricingStatus: PricingStatusSchema.optional(),
          internalNotes: z.string().trim().max(5000).optional(),
          assignedApplicationId: z.string().uuid().nullable().optional(),
          // Concluir exige resumo; recusar exige motivo (validados na máquina
          // de estados do serviço).
          completionSummary: z.string().trim().min(20).max(5000).optional(),
          declinedReason: z.string().trim().min(10).max(2000).optional(),
        })
        .parse(request.body);
      return options.supportRequests.updateRequest(id, input);
    });

    // Atribuir executor: especialista (assigned_application_id já existente)
    // ou parceiro vinculado à marca (assigned_partner_id, novo). Atribuir um
    // pedido ainda em "requested" avança para "triage".
    scope.post(
      "/api/v1/admin/human-operations/support-requests/:id/assign",
      async (request, reply) => {
        await authenticate(request);
        const id = supportId(request);
        const input = SupportRequestAssignSchema.parse(request.body);
        const updated = await options.supportRequests.assignRequest(id, input);
        return reply.code(200).send(updated);
      },
    );

    // Enviar proposta de valor/prazo. O valor é a fee do transbordo, a decidir
    // após o piloto: o campo aceita o valor informado pelo admin, sem default.
    scope.post(
      "/api/v1/admin/human-operations/support-requests/:id/proposal",
      async (request, reply) => {
        await authenticate(request);
        const id = supportId(request);
        const input = SupportRequestProposalSchema.parse(request.body);
        const updated = await options.supportRequests.proposeRequest(id, input);
        return reply.code(200).send(updated);
      },
    );

    scope.get("/api/v1/admin/human-operations/applications", async (request) => {
      await authenticate(request);
      return { applications: await operations.listApplications() };
    });

    scope.patch("/api/v1/admin/human-operations/applications/:id", async (request) => {
      await authenticate(request);
      const id = z
        .string()
        .uuid()
        .parse((request.params as { id: string }).id);
      const input = z
        .object({
          status: ApplicationStatusSchema.optional(),
          internalNotes: z.string().trim().max(5000).optional(),
        })
        .parse(request.body);
      return operations.updateApplication(id, input);
    });

    scope.get("/api/v1/admin/human-operations/partner-applications", async (request) => {
      await authenticate(request);
      return { applications: await operations.listPartnerApplications() };
    });

    scope.patch("/api/v1/admin/human-operations/partner-applications/:id", async (request) => {
      await authenticate(request);
      const id = z
        .string()
        .uuid()
        .parse((request.params as { id: string }).id);
      const input = z
        .object({
          status: PartnerApplicationStatusSchema.optional(),
          internalNotes: z.string().trim().max(5000).optional(),
        })
        .parse(request.body);
      return operations.updatePartnerApplication(id, input);
    });
  });
}
