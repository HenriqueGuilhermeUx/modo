import { ContentUnitTypeSchema, NicheSchema } from "@modo/contracts";
import { ContentObjectiveSchema } from "@modo/contracts/content";
import { randomUUID, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { ContentAssetService } from "../services/content-asset-service.js";
import { ContentAutomationService } from "../services/content-automation-service.js";
import { ContentError, ContentService } from "../services/content-service.js";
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
const ContentDraftInput = z.object({
  brandName: z.string().trim().min(2).max(120),
  niche: NicheSchema.default("outro"),
  websiteUrl: z
    .union([z.literal(""), z.string().url().max(500)])
    .optional()
    .default(""),
  instagramHandle: z.string().trim().max(80).optional().default(""),
  contentType: ContentUnitTypeSchema,
  objective: ContentObjectiveSchema,
  brief: z.string().trim().min(10).max(2000),
  channel: z.string().trim().min(2).max(60).default("Instagram"),
});
function safeEqual(received: string, expected: string) {
  if (!received || !expected) return false;
  const a = Buffer.from(received),
    b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
function access(request: FastifyRequest, expected: string) {
  const key = String(request.headers["x-mydatamed-key"] || ""),
    workspaceId = String(request.headers["x-mydatamed-workspace-id"] || "").trim();
  if (!expected) return { ok: false as const, status: 503, error: "bridge_not_configured" };
  if (!safeEqual(key, expected)) return { ok: false as const, status: 401, error: "unauthorized" };
  if (!workspaceId) return { ok: false as const, status: 400, error: "workspace_required" };
  return { ok: true as const, workspaceId };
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
  await content.initialize();
  await contentAssets.initialize();
  app.addHook("onClose", async () => {
    await Promise.all([content.close(), contentAssets.close(), contentWorkspaces.close()]);
  });
  app.get("/api/v1/internal/mydatamed/marketing/v1/health", async (request, reply) => {
    const a = access(request, expectedKey);
    if (!a.ok) return reply.code(a.status).send({ status: "error", error: a.error });
    return {
      status: "ok",
      contract: "mydatamed-marketing-v1",
      workspaceId: a.workspaceId,
      storage: {
        content: content.storage,
        contentAssets: contentAssets.storage,
        contentWorkspaces: contentWorkspaces.storage,
      },
      capabilities: ["content.drafts.read", "content.drafts.create"],
      workflow: ["draft", "review", "ready"],
      content: {
        provider: contentAutomation.mode,
        imageGeneration: contentAutomation.imageMode,
        draftCreation: true,
        billingMode: "mydatamed_entitlement",
        modoCreditsCharged: 0,
        publishing: false,
        externalPublication: false,
      },
      externalCampaignActivation: false,
      externalProspectingOutreach: false,
      readyRequirements: ["explicit_client_approval", "authorized_media_account"],
    };
  });
  app.get("/api/v1/internal/mydatamed/marketing/v1/content/drafts", async (request, reply) => {
    const a = access(request, expectedKey);
    if (!a.ok) return reply.code(a.status).send({ error: a.error });
    try {
      return {
        requests: await content.list(contentWorkspaces.organizationId(a.workspaceId)),
        governance: {
          workspaceScoped: true,
          billingMode: "mydatamed_entitlement",
          modoCreditsCharged: 0,
          publishing: false,
          externalPublication: false,
        },
      };
    } catch (e) {
      return contentFail(reply, e);
    }
  });
  app.get("/api/v1/internal/mydatamed/marketing/v1/content/drafts/:id", async (request, reply) => {
    const a = access(request, expectedKey);
    if (!a.ok) return reply.code(a.status).send({ error: a.error });
    try {
      const id = z
        .string()
        .uuid()
        .parse((request.params as any).id);
      return {
        request: await content.getForOrganization(
          id,
          contentWorkspaces.organizationId(a.workspaceId),
        ),
        governance: {
          workspaceScoped: true,
          billingMode: "mydatamed_entitlement",
          modoCreditsCharged: 0,
          publishing: false,
          externalPublication: false,
        },
      };
    } catch (e) {
      return contentFail(reply, e);
    }
  });
  app.post("/api/v1/internal/mydatamed/marketing/v1/content/drafts", async (request, reply) => {
    const a = access(request, expectedKey);
    if (!a.ok) return reply.code(a.status).send({ error: a.error });
    const input = ContentDraftInput.parse(request.body);
    try {
      const brand = await contentWorkspaces.ensureBrand(a.workspaceId, {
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
            { error, contentRequestId: id, workspaceId: a.workspaceId },
            "Falha ao gerar draft MyDataMed",
          ),
        );
      return reply.code(201).send({
        request: created,
        governance: {
          workspaceScoped: true,
          billingMode: "mydatamed_entitlement",
          modoCreditsCharged: 0,
          publishing: false,
          externalPublication: false,
        },
      });
    } catch (e) {
      return contentFail(reply, e);
    }
  });
  app.post(
    "/api/v1/internal/mydatamed/marketing/v1/content/drafts/:id/approve",
    async (request, reply) => {
      const a = access(request, expectedKey);
      if (!a.ok) return reply.code(a.status).send({ error: a.error });
      try {
        const id = z
            .string()
            .uuid()
            .parse((request.params as any).id),
          approved = await content.approve(id, contentWorkspaces.organizationId(a.workspaceId));
        return {
          request: approved,
          governance: {
            workspaceScoped: true,
            explicitApproval: true,
            billingMode: "mydatamed_entitlement",
            modoCreditsCharged: 0,
            publishing: false,
            externalPublication: false,
          },
        };
      } catch (e) {
        return contentFail(reply, e);
      }
    },
  );
}
