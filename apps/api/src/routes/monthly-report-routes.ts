import {
  BrandPartnerSchema,
  MonthlyClientReportListSchema,
  MonthlyClientReportSchema,
} from "@modo/contracts/marketplace";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AuthService } from "../services/auth-service.js";
import {
  currentPeriod,
  MonthlyReportError,
  MonthlyReportService,
} from "../services/monthly-report-service.js";

function bearerToken(request: FastifyRequest): string {
  const value = request.headers.authorization;
  if (!value?.startsWith("Bearer ")) return "";
  return value.slice(7).trim();
}

const PeriodQuerySchema = z.object({
  period: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Período inválido. Use o formato YYYY-MM.")
    .optional(),
});

interface Options {
  auth: AuthService;
  databaseUrl?: string;
  databaseSsl?: boolean;
}

/**
 * Rotas do relatório mensal (Fase C, especificação §5).
 *
 * GET /api/v1/brands/:brandId/reports/monthly?period=YYYY-MM
 *   — cliente (dono da marca). Gera o relatório se ainda não existir.
 * GET /api/v1/partners/me/reports/monthly?period=YYYY-MM
 *   — parceiro: espelho dos relatórios das marcas com vínculo ativo.
 * GET /api/v1/brands/:brandId/partner
 *   — leitura do parceiro vinculado, para o portal do cliente (§3.6).
 *   Leitura auxiliar até o módulo de vínculos da Fase A assumir as rotas
 *   de vínculo; devolve 404 quando ainda não há vínculo (ou tabela).
 */
export async function registerMonthlyReportRoutes(app: FastifyInstance, options: Options) {
  const service = new MonthlyReportService(options);
  await service.initialize();
  app.addHook("onClose", async () => service.close());

  function periodOf(request: FastifyRequest): string {
    return PeriodQuerySchema.parse(request.query).period ?? currentPeriod();
  }

  function handleError(error: unknown, reply: FastifyReply) {
    if (error instanceof MonthlyReportError) {
      return reply.code(error.statusCode).send({ code: error.code, message: error.message });
    }
    if (error instanceof Error && error.name === "ZodError") {
      return reply
        .code(400)
        .send({ code: "INVALID_REQUEST", message: "Período inválido. Use o formato YYYY-MM." });
    }
    throw error;
  }

  app.get("/api/v1/brands/:brandId/reports/monthly", async (request, reply) => {
    try {
      const context = await options.auth.authenticate(bearerToken(request));
      const brandId = (request.params as { brandId: string }).brandId;
      const period = periodOf(request);
      const brands = await options.auth.listBrands(context.organization.id);
      const brand = brands.find((item) => item.id === brandId);
      if (!brand) {
        return reply.code(404).send({
          code: "BRAND_NOT_FOUND",
          message: "Marca não encontrada nesta organização.",
        });
      }
      const report = await service.getOrGenerate(
        brandId,
        context.organization.id,
        period,
        brand.name,
      );
      return MonthlyClientReportSchema.parse(report);
    } catch (error) {
      return handleError(error, reply);
    }
  });

  app.get("/api/v1/partners/me/reports/monthly", async (request, reply) => {
    try {
      const context = await options.auth.authenticate(bearerToken(request));
      const period = periodOf(request);
      const partner = await service.findPartnerByUserId(context.user.id);
      if (!partner) {
        return reply.code(404).send({
          code: "PARTNER_NOT_FOUND",
          message: "Nenhum parceiro vinculado a esta conta.",
        });
      }
      const links = await service.listPartnerBrandIds(partner.id);
      const reports = await service.listForBrands(links, period);
      return MonthlyClientReportListSchema.parse({ reports });
    } catch (error) {
      return handleError(error, reply);
    }
  });

  app.get("/api/v1/brands/:brandId/partner", async (request, reply) => {
    try {
      const context = await options.auth.authenticate(bearerToken(request));
      const brandId = (request.params as { brandId: string }).brandId;
      const brands = await options.auth.listBrands(context.organization.id);
      if (!brands.some((item) => item.id === brandId)) {
        return reply.code(404).send({
          code: "BRAND_NOT_FOUND",
          message: "Marca não encontrada nesta organização.",
        });
      }
      const partner = await service.getBrandPartner(brandId);
      if (!partner) {
        return reply.code(404).send({
          code: "PARTNER_LINK_NOT_FOUND",
          message: "Nenhum parceiro vinculado a esta marca.",
        });
      }
      return BrandPartnerSchema.parse({
        partnerId: partner.partnerId,
        displayName: partner.displayName,
        companyName: partner.companyName,
        instagramUrl: partner.instagramUrl,
        role: partner.role,
        canCreate: partner.canCreate,
        canApprove: partner.canApprove,
        canPublish: partner.canPublish,
        canViewMetrics: partner.canViewMetrics,
        status: partner.status,
        acceptedAt: partner.acceptedAt,
      });
    } catch (error) {
      return handleError(error, reply);
    }
  });
}
