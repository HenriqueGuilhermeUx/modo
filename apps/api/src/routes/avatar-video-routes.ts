import {
  AVATAR_EXTRA_RERENDER_PRICE_CENTS,
  AVATAR_EXTRA_VIDEO_PRICE_CENTS,
  AVATAR_PACKS,
  AvatarVideoCreateSchema,
} from "@modo/contracts/avatar-video";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createHeyGenAvatarProvider } from "../providers/heygen-avatar-provider.js";
import { AuthError, AuthService } from "../services/auth-service.js";
import { AvatarVideoError, AvatarVideoService } from "../services/avatar-video-service.js";
import { BillingService } from "../services/billing-service.js";

interface Options {
  databaseUrl?: string;
  databaseSsl?: boolean;
  heygenApiKey?: string;
  heygenAvatarIds?: Record<string, string>;
}

function bearerToken(request: FastifyRequest) {
  const value = request.headers.authorization;
  if (!value?.startsWith("Bearer ")) {
    throw new AuthError("UNAUTHORIZED", 401, "Faça login para continuar.");
  }
  return value.slice(7).trim();
}

type RouteHandler = (request: FastifyRequest) => Promise<unknown>;

function wrap(fn: RouteHandler) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      return await fn(request);
    } catch (error) {
      if (error instanceof AvatarVideoError) {
        return reply.code(error.statusCode).send({ code: error.code, message: error.message });
      }
      throw error;
    }
  };
}

export async function registerAvatarVideoRoutes(app: FastifyInstance, options: Options) {
  const auth = new AuthService({
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  const billing = new BillingService({
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
  });
  const avatar = new AvatarVideoService({
    databaseUrl: options.databaseUrl,
    databaseSsl: options.databaseSsl,
    provider: createHeyGenAvatarProvider({ apiKey: options.heygenApiKey }),
    avatarIds: options.heygenAvatarIds,
  });

  await Promise.all([auth.initialize(), avatar.initialize()]);
  app.addHook("onClose", async () => {
    await avatar.close();
  });

  app.get(
    "/api/v1/avatar-videos/presenters",
    wrap(async (request) => {
      await auth.authenticate(bearerToken(request));
      return { presenters: avatar.listPresenters(), configured: avatar.configured };
    }),
  );

  app.get(
    "/api/v1/avatar-videos/packs",
    wrap(async (request) => {
      const context = await auth.authenticate(bearerToken(request));
      return {
        packs: AVATAR_PACKS,
        extraVideoPriceCents: AVATAR_EXTRA_VIDEO_PRICE_CENTS,
        extraRerenderPriceCents: AVATAR_EXTRA_RERENDER_PRICE_CENTS,
        grants: await avatar.listPacks(context.organization.id),
      };
    }),
  );

  app.get(
    "/api/v1/avatar-videos",
    wrap(async (request) => {
      const context = await auth.authenticate(bearerToken(request));
      const brandId = (request.query as { brandId?: string }).brandId;
      const usage = await billing.getUsage(context.organization.id);
      return {
        videos: await avatar.list(context.organization.id, brandId),
        quota: brandId
          ? await avatar.quotaUsage({
              organizationId: context.organization.id,
              brandId,
              plan: usage.plan,
            })
          : null,
        configured: avatar.configured,
      };
    }),
  );

  app.post(
    "/api/v1/avatar-videos",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    wrap(async (request) => {
      const context = await auth.authenticate(bearerToken(request));
      const input = AvatarVideoCreateSchema.parse(request.body);
      return avatar.createScript({ organizationId: context.organization.id, ...input });
    }),
  );

  app.get(
    "/api/v1/avatar-videos/:id",
    wrap(async (request) => {
      const context = await auth.authenticate(bearerToken(request));
      return avatar.getForOrganization(
        (request.params as { id: string }).id,
        context.organization.id,
      );
    }),
  );

  app.post(
    "/api/v1/avatar-videos/:id/approve-script",
    wrap(async (request) => {
      const context = await auth.authenticate(bearerToken(request));
      return avatar.approveScript((request.params as { id: string }).id, context.organization.id);
    }),
  );

  app.post(
    "/api/v1/avatar-videos/:id/render",
    { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } },
    wrap(async (request) => {
      const context = await auth.authenticate(bearerToken(request));
      const usage = await billing.getUsage(context.organization.id);
      return avatar.render((request.params as { id: string }).id, context.organization.id, {
        plan: usage.plan,
        status: usage.status,
      });
    }),
  );

  app.post(
    "/api/v1/avatar-videos/:id/rerender",
    { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } },
    wrap(async (request) => {
      const context = await auth.authenticate(bearerToken(request));
      return avatar.rerender((request.params as { id: string }).id, context.organization.id);
    }),
  );

  app.post(
    "/api/v1/avatar-videos/:id/approve-video",
    wrap(async (request) => {
      const context = await auth.authenticate(bearerToken(request));
      return avatar.approveVideo((request.params as { id: string }).id, context.organization.id);
    }),
  );

  app.post(
    "/api/v1/avatar-videos/:id/deliver",
    wrap(async (request) => {
      const context = await auth.authenticate(bearerToken(request));
      return avatar.deliver((request.params as { id: string }).id, context.organization.id);
    }),
  );

  app.post(
    "/api/v1/avatar-videos/:id/cancel",
    wrap(async (request) => {
      const context = await auth.authenticate(bearerToken(request));
      return avatar.cancel((request.params as { id: string }).id, context.organization.id);
    }),
  );
}
