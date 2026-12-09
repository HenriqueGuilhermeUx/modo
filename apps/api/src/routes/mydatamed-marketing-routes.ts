// MyDataMed ↔ Modo: API interna do motor de marketing (draft).
//
// Molde: apps/api/src/routes/nexoffice-marketing-routes.ts — mesmo padrão de
// auth por service key (timingSafeEqual), mesmo ciclo de vida dos serviços
// (initialize/close) e os mesmos serviços (ContentService,
// ContentAutomationService, DemandService, MediaConnectionService).
//
// Autenticação: header x-mydatamed-key = MYDATAMED_SERVICE_KEY e
// x-mydatamed-professional-id = professional_user_id do MyDataMed.
// Sem MYDATAMED_SERVICE_KEY configurado, 503 — a ponte nasce desligada.
//
// Posicionamento: a Modo é creditada, não escondida ("powered by Modo").
// Faturamento: o MyDataMed fatura; a Modo não cobra o profissional duas
// vezes. Por isso billingMode é "mydatamed_entitlement" e
// modoCreditsCharged é sempre 0 — a cota (1 crédito = 1 peça) vive no plano
// MyDataMed e é medida no portal (mydatamed_usage_events, modo_credit).
// Nada publica sem aprovação do profissional (approve é obrigatório;
// publish direto continua travado pelo Meta App Review para terceiros).
//
// Rotas:
//   GET  /api/v1/internal/mydatamed/marketing/v1/health
//   POST /api/v1/internal/mydatamed/marketing/v1/brands/provision
//   POST /api/v1/internal/mydatamed/marketing/v1/brands/sync
//   GET  /api/v1/internal/mydatamed/marketing/v1/content/drafts
//   GET  /api/v1/internal/mydatamed/marketing/v1/content/drafts/:id
//   POST /api/v1/internal/mydatamed/marketing/v1/content/drafts
//   POST /api/v1/internal/mydatamed/marketing/v1/content/drafts/:id/approve
//   GET  /api/v1/internal/mydatamed/marketing/v1/insights
//
// PENDENTE antes de ligar em staging: registrar
// registerMyDataMedMarketingRoutes no servidor (onde o NexOffice já é
// registrado) e rodar o build de apps/api para validar os tipos. A rota de
// provisionamento só usa o perfil público do profissional — nunca dado de
// paciente (ver blueprint §5.2).

import { ContentUnitTypeSchema, NicheSchema } from "@modo/contracts";
import { ContentObjectiveSchema } from "@modo/contracts/content";
import { randomUUID, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { ContentAutomationService } from "../services/content-automation-service.js";
import { ContentAssetService } from "../services/content-asset-service.js";
import { ContentError, ContentService } from "../services/content-service.js";
import { DemandService } from "../services/demand-service.js";
import { MediaConnectionService } from "../services/media-connection-service.js";
import { MyDataMedContentWorkspaceStore } from "../services/mydatamed-content-workspace-store.js";

type Options = {
  serviceKey?: string;
  databaseUrl?: string;
  databaseSsl?: boolean;
  openAiApiKey?: string;
  openAiTextModel?: string;
  openAiImageModel?: string;
  publicApiUrl?: string;
};

const ProvisionInput = z.object({
  brandName: z.string().trim().min(2).max(120),
  niche: NicheSchema.default("outro"),
  websiteUrl: z.union([z.literal(""), z.string().url().max(500)]).optional().default(""),
  instagramHandle: z.string().trim().max(80).optional().default(""),
  // Só perfil público — nunca dado de paciente.
  specialty: z.string().trim().max(160).optional().default(""),
  city: z.string().trim().max(120).optional().default(""),
  bookingUrl: z.union([z.literal(""), z.string().url().max(500)]).optional().default(""),
  regulatedProfession: z.enum(["medicina", "odontologia", "nutricao", "psicologia", "fisioterapia"]).default("medicina"),
});

const SyncInput = ProvisionInput;

const ContentDraftInput = z.object({
  brandName: z.string().trim().min(2).max(120),
  niche: NicheSchema.default("outro"),
  websiteUrl: z.union([z.literal(""), z.string().url().max(500)]).optional().default(""),
  instagramHandle: z.string().trim().max(80).optional().default(""),
  contentType: ContentUnitTypeSchema,
  objective: ContentObjectiveSchema,
  brief: z.string().trim().min(1).max(4000),
  channel: z.string().trim().min(1).max(80),
});

function safeEqual(received: string, expected: string) {
  if (!received || !expected) return false;
  const a = Buffer.from(received),
    b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function access(request: FastifyRequest, expected: string) {
  const key = String(request.headers["x-mydatamed-key"] || ""),
    professionalId = String(request.headers["x-mydatamed-professional-id"] || "").trim();
  if (!expected) return { ok: false as const, status: 503, error: "bridge_not_configured" };
  if (!safeEqual(key, expected)) return { ok: false as const, status: 401, error: "unauthorized" };
  if (!professionalId) return { ok: false as const, status: 400, error: "professional_required" };
  return { ok: true as const, professionalId };
}

function governance(extra: Record<string, unknown> = {}) {
  return {
    workspaceScoped: true,
    billingMode: "mydatamed_entitlement",
    modoCreditsCharged: 0,
    publishing: false,
    externalPublication: false,
    creditUnit: "1_credito_1_peca",
    brandLabel: "powered by Modo",
    ...extra,
  };
}

function contentFail(reply: any, e: unknown) {
  if (e instanceof ContentError)
    return reply.code(e.statusCode).send({ error: e.code, message: e.message });
  throw e;
}

export async function registerMyDataMedMarketingRoutes(
  app: FastifyInstance,
  options: Options = {},
) {
  const expectedKey = options.serviceKey || process.env.MYDATAMED_SERVICE_KEY || "";
  const demand = new DemandService({
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  const media = new MediaConnectionService({
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  const content = new ContentService({
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  const contentAssets = new ContentAssetService({
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
    publicApiUrl: options.publicApiUrl,
  });
  const contentWorkspaces = new MyDataMedContentWorkspaceStore({
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  const contentAutomation = new ContentAutomationService({
    provider: options.openAiApiKey ? "openai" : "native",
    content,
    assets: contentAssets,
    openAiApiKey: options.openAiApiKey,
    openAiTextModel: options.openAiTextModel,
    openAiImageModel: options.openAiImageModel,
  });
  await demand.initialize();
  await media.initialize();
  await content.initialize();
  await contentAssets.initialize();
  app.addHook("onClose", async () => {
    await Promise.all([
      demand.close(),
      media.close(),
      content.close(),
      contentAssets.close(),
      contentWorkspaces.close(),
    ]);
  });

  app.get("/api/v1/internal/mydatamed/marketing/v1/health", async (request, reply) => {
    const a = access(request, expectedKey);
    if (!a.ok) return reply.code(a.status).send({ status: "error", error: a.error });
    return {
      status: "ok",
      bridge: "mydatamed-marketing-v1",
      storage: contentWorkspaces.storage,
      organizationId: contentWorkspaces.organizationId(a.professionalId),
      governance: governance(),
    };
  });

  // Provisionamento: 1 organização Modo por profissional + 1 marca.
  // Recebe só o perfil público (nome, especialidade, cidade, site,
  // Instagram, link de agendamento). A profissão regulamentada liga o
  // guarda ético da Modo (CFM 2.336/2023 etc.) na geração.
  app.post("/api/v1/internal/mydatamed/marketing/v1/brands/provision", async (request, reply) => {
    const a = access(request, expectedKey);
    if (!a.ok) return reply.code(a.status).send({ error: a.error });
    const input = ProvisionInput.parse(request.body);
    try {
      const brand = await contentWorkspaces.ensureBrand(a.professionalId, {
        name: input.brandName,
        niche: input.niche,
        websiteUrl: input.websiteUrl,
        instagramHandle: input.instagramHandle,
      });
      return reply.code(201).send({
        brand,
        organizationId: brand.organizationId,
        regulatedProfession: input.regulatedProfession,
        governance: governance(),
      });
    } catch (e) {
      return contentFail(reply, e);
    }
  });

  // Sync de marca: atualiza a marca com o perfil público atual do portal.
  app.post("/api/v1/internal/mydatamed/marketing/v1/brands/sync", async (request, reply) => {
    const a = access(request, expectedKey);
    if (!a.ok) return reply.code(a.status).send({ error: a.error });
    const input = SyncInput.parse(request.body);
    try {
      const brand = await contentWorkspaces.ensureBrand(a.professionalId, {
        name: input.brandName,
        niche: input.niche,
        websiteUrl: input.websiteUrl,
        instagramHandle: input.instagramHandle,
      });
      return { brand, governance: governance() };
    } catch (e) {
      return contentFail(reply, e);
    }
  });

  app.get("/api/v1/internal/mydatamed/marketing/v1/content/drafts", async (request, reply) => {
    const a = access(request, expectedKey);
    if (!a.ok) return reply.code(a.status).send({ error: a.error });
    try {
      return {
        requests: await content.list(contentWorkspaces.organizationId(a.professionalId)),
        governance: governance(),
      };
    } catch (e) {
      return contentFail(reply, e);
    }
  });

  app.get("/api/v1/internal/mydatamed/marketing/v1/content/drafts/:id", async (request, reply) => {
    const a = access(request, expectedKey);
    if (!a.ok) return reply.code(a.status).send({ error: a.error });
    try {
      const id = z.string().uuid().parse((request.params as any).id);
      return {
        request: await content.getForOrganization(
          id,
          contentWorkspaces.organizationId(a.professionalId),
        ),
        governance: governance(),
      };
    } catch (e) {
      return contentFail(reply, e);
    }
  });

  // Criar peça (rascunho). Não publica, não agenda publicação externa:
  // a publicação só acontece após approve, e o download/postagem manual
  // continua sendo o fluxo real até o Meta App Review.
  app.post("/api/v1/internal/mydatamed/marketing/v1/content/drafts", async (request, reply) => {
    const a = access(request, expectedKey);
    if (!a.ok) return reply.code(a.status).send({ error: a.error });
    const input = ContentDraftInput.parse(request.body);
    try {
      const brand = await contentWorkspaces.ensureBrand(a.professionalId, {
          name: input.brandName,
          niche: input.niche,
          websiteUrl: input.websiteUrl,
          instagramHandle: input.instagramHandle,
        }),
        id = randomUUID(),
        created = await content.create(
          id,
          brand.organizationId,
          {
            brandId: brand.id,
            contentType: input.contentType,
            objective: input.objective,
            brief: input.brief,
            channel: input.channel,
          },
          0,
          1,
        );
      void contentAutomation
        .dispatch(created, brand)
        .catch((error) =>
          request.log.error(
            { error, contentRequestId: id, professionalId: a.professionalId },
            "Falha ao gerar draft MyDataMed",
          ),
        );
      return reply.code(201).send({
        request: created,
        governance: governance(),
      });
    } catch (e) {
      return contentFail(reply, e);
    }
  });

  // Aprovação obrigatória: sem approve, nada segue para publicação.
  app.post(
    "/api/v1/internal/mydatamed/marketing/v1/content/drafts/:id/approve",
    async (request, reply) => {
      const a = access(request, expectedKey);
      if (!a.ok) return reply.code(a.status).send({ error: a.error });
      try {
        const id = z.string().uuid().parse((request.params as any).id),
          approved = await content.approve(id, contentWorkspaces.organizationId(a.professionalId));
        return {
          request: approved,
          governance: governance({ explicitApproval: true }),
        };
      } catch (e) {
        return contentFail(reply, e);
      }
    },
  );

  // Métricas: funis de captação da marca (landing + leads). Sem dado de paciente.
  app.get("/api/v1/internal/mydatamed/marketing/v1/insights", async (request, reply) => {
    const a = access(request, expectedKey);
    if (!a.ok) return reply.code(a.status).send({ error: a.error });
    try {
      const ctx = { organization: { id: contentWorkspaces.organizationId(a.professionalId) } },
        projects = await demand.list(ctx),
        funnels = await Promise.all(
          projects
            .slice(0, 50)
            .map(async (p: any) => ({ name: p.name, ...(await demand.funnel(ctx, p.id)) })),
        );
      const totals = funnels.reduce(
        (s: any, f: any) => ({
          pageViews: s.pageViews + Number(f.pageViews || 0),
          ctaClicks: s.ctaClicks + Number(f.ctaClicks || 0),
          leads: s.leads + Number(f.leads || 0),
          qualifiedLeads: s.qualifiedLeads + Number(f.qualifiedLeads || 0),
          customers: s.customers + Number(f.customers || 0),
        }),
        { pageViews: 0, ctaClicks: 0, leads: 0, qualifiedLeads: 0, customers: 0 },
      );
      return {
        periodDays: Math.min(90, Math.max(1, Number((request.query as any)?.days || 30))),
        projects: projects.length,
        funnels,
        totals,
        governance: governance(),
      };
    } catch (e) {
      return contentFail(reply, e);
    }
  });
}
