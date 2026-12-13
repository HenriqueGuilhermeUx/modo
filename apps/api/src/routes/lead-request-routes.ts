import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { AuthError, type AuthService } from "../services/auth-service.js";
import type { BillingService } from "../services/billing-service.js";
import {
  LEAD_QUANTITY_OPTIONS,
  LeadRequestError,
  type LeadRequestService,
} from "../services/lead-request-service.js";
import type { LeadRequestNotifier } from "../services/lead-request-notifier.js";

const LeadRequestCreateSchema = z.object({
  segment: z.string().trim().min(2).max(120),
  city: z.string().trim().min(2).max(120),
  decisionRole: z.string().trim().min(2).max(120),
  quantity: z
    .number()
    .int()
    .refine(
      (value) => (LEAD_QUANTITY_OPTIONS as readonly number[]).includes(value),
      `Quantidade deve ser uma das opções: ${LEAD_QUANTITY_OPTIONS.join(", ")}.`,
    ),
  offer: z.string().trim().min(3).max(500),
  contactName: z.string().trim().min(2).max(120),
  contactEmail: z.string().trim().email().max(200),
  contactWhatsapp: z
    .string()
    .trim()
    .min(8)
    .max(30)
    .refine(
      (value) => value.replace(/\D/g, "").length >= 10,
      "Informe um WhatsApp válido com DDD.",
    ),
  useFreeTest: z.boolean().optional().default(false),
});

interface Options {
  auth: AuthService;
  billing: BillingService;
  leadRequests: LeadRequestService;
  notifier: LeadRequestNotifier;
}

function optionalBearerToken(request: FastifyRequest): string | null {
  const value = request.headers.authorization;
  if (!value?.startsWith("Bearer ")) return null;
  return value.slice(7).trim() || null;
}

export async function registerLeadRequestRoutes(app: FastifyInstance, options: Options) {
  const { auth, billing, leadRequests, notifier } = options;

  async function resolveAccount(request: FastifyRequest) {
    const token = optionalBearerToken(request);
    if (!token) {
      return { organizationId: null, userId: null, isPaidSubscriber: false };
    }
    const context = await auth.authenticate(token);
    const usage = await billing.getUsage(context.organization.id);
    const isPaidSubscriber =
      usage.plan !== "trial" && ["active", "retrying"].includes(usage.status);
    return {
      organizationId: context.organization.id,
      userId: context.user.id,
      isPaidSubscriber,
    };
  }

  await app.register(async (scope) => {
    scope.setErrorHandler((error, _request, reply) => {
      if (error instanceof LeadRequestError || error instanceof AuthError) {
        return reply.code(error.statusCode).send({ code: error.code, message: error.message });
      }
      const validation = error instanceof Error && error.name === "ZodError";
      return reply.code(validation ? 400 : 500).send({
        code: validation ? "INVALID_REQUEST" : "LEAD_REQUEST_INTERNAL_ERROR",
        message: validation
          ? "Confira os campos do pedido e tente de novo."
          : "Não foi possível registrar o pedido de leads.",
      });
    });

    // O front usa isto para mostrar se a geração de teste grátis está
    // disponível, já foi usada ou se o pedido é sob consulta.
    scope.get("/api/v1/lead-requests/eligibility", async (request) => {
      const account = await resolveAccount(request);
      return leadRequests.eligibility(account.organizationId, account.isPaidSubscriber);
    });

    scope.post(
      "/api/v1/lead-requests",
      { config: { rateLimit: { max: 5, timeWindow: "1 hour" } } },
      async (request, reply) => {
        const body = LeadRequestCreateSchema.parse(request.body);
        const account = await resolveAccount(request);
        const created = await leadRequests.create({
          request: body,
          organizationId: account.organizationId,
          userId: account.userId,
          isPaidSubscriber: account.isPaidSubscriber,
        });
        const notified = await notifier.notifyNewRequest(created).catch(() => false);
        return reply.code(201).send({
          id: created.id,
          kind: created.kind,
          quantity: created.quantity,
          status: created.status,
          notified,
          deliveryEstimateBusinessDays: 1,
          message:
            created.kind === "free_test"
              ? "Pedido recebido! Sua geração de teste gratuita entra na fila e entregamos a lista qualificada, com abordagem pronta, em até 1 dia útil."
              : "Pedido recebido! Enviamos a cotação por e-mail e WhatsApp. Com o Pix avulso confirmado, entregamos a lista qualificada, com abordagem pronta, em até 1 dia útil.",
        });
      },
    );
  });
}
