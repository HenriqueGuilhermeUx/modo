import type { FastifyInstance, FastifyRequest } from "fastify";
import { AuthError, AuthService, type AuthContext } from "../services/auth-service.js";

/**
 * "Abrir NexOffice" for MODO Agency.
 *
 * The agency keeps creating and planning content in MODO; NexOffice (pack `agency`) runs the back-office:
 * clients, retainers, content approvals, monthly reports and recurring billing.
 *
 * Flow: authenticated MODO owner/admin → provision (idempotent) → one-time handoff URL (2 min).
 * No content, credentials or client data cross the bridge — only the organization name and the user identity.
 */

type FetchLike = typeof fetch;

type Options = {
  databaseUrl?: string;
  databaseSsl?: boolean;
  nexofficeApiBaseUrl?: string;
  nexofficeInternalKey?: string;
  fetchImpl?: FetchLike;
  authService?: Pick<AuthService, "authenticate">;
  timeoutMs?: number;
};

export const MODO_NEXOFFICE_LAUNCH_CONTRACT = Object.freeze({
  sourceProduct: "modo",
  pack: "agency (padrão do NexOffice para a origem modo)",
  entitlement: "addon.modo",
  calls: ["/v1/platform/provision", "/v1/platform/handoff"],
  contentSync: false,
  socialCredentialsShared: false,
  allowedRoles: ["owner", "admin"],
});

function bearerToken(request: FastifyRequest) {
  const value = request.headers.authorization;
  if (!value?.startsWith("Bearer ")) throw new AuthError("UNAUTHORIZED", 401, "Faça login para continuar.");
  return value.slice(7).trim();
}

export function buildModoNexOfficeIdentity(context: AuthContext) {
  const organizationId = String(context.organization.id);
  const userId = String(context.user.id);
  return {
    externalWorkspaceRef: `modo:org:${organizationId}`,
    externalUserSubject: `modo:user:${userId}`,
    email: context.user.email.trim().toLowerCase(),
    ownerName: context.user.name.trim().slice(0, 160) || "MODO",
    businessName: (context.organization.name || `Agência ${context.user.name}`).trim().slice(0, 180),
    memberRole: context.organization.role === "owner" ? ("owner" as const) : ("admin" as const),
  };
}

export async function registerNexOfficeLaunchRoutes(app: FastifyInstance, options: Options) {
  const auth = options.authService ?? new AuthService({ databaseUrl: options.databaseUrl, databaseSsl: options.databaseSsl });
  const baseUrl = String(options.nexofficeApiBaseUrl || "").trim().replace(/\/$/, "");
  const internalKey = String(options.nexofficeInternalKey || "").trim();
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 12_000;
  const configured = Boolean(baseUrl && internalKey);

  async function nexoffice(path: string, body: Record<string, unknown>) {
    const response = await fetchImpl(`${baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", "x-nexoffice-key": internalKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      const error = new Error(String(payload.message || payload.error || `NexOffice HTTP ${response.status}`)) as Error & { status?: number };
      error.status = response.status;
      throw error;
    }
    return payload;
  }

  app.get("/api/v1/nexoffice/launch/status", async () => ({
    configured,
    contract: MODO_NEXOFFICE_LAUNCH_CONTRACT,
  }));

  app.post("/api/v1/nexoffice/launch", async (request, reply) => {
    let context: AuthContext;
    try {
      context = await auth.authenticate(bearerToken(request));
    } catch (error) {
      const status = error instanceof AuthError ? error.statusCode ?? 401 : 401;
      return reply.code(status).send({ error: "unauthorized", message: "Faça login para continuar." });
    }
    if (!configured) {
      return reply.code(503).send({ error: "nexoffice_not_configured", message: "A gestão NexOffice ainda não foi ativada neste ambiente." });
    }
    if (!["owner", "admin"].includes(context.organization.role)) {
      return reply.code(403).send({ error: "forbidden", message: "Peça ao responsável pela agência para ativar a gestão NexOffice." });
    }

    const identity = buildModoNexOfficeIdentity(context);
    try {
      // No `vertical`: NexOffice applies the default pack for MODO (agency) and its starter kit.
      const provision = await nexoffice("/v1/platform/provision", {
        sourceProduct: "modo",
        externalWorkspaceRef: identity.externalWorkspaceRef,
        businessName: identity.businessName,
        ownerEmail: identity.email,
        ownerName: identity.ownerName,
        memberRole: identity.memberRole,
        externalUserSubject: identity.externalUserSubject,
        entitlements: ["addon.modo"],
      });
      const handoff = await nexoffice("/v1/platform/handoff", {
        sourceProduct: "modo",
        externalWorkspaceRef: identity.externalWorkspaceRef,
        externalUserSubject: identity.externalUserSubject,
        email: identity.email,
      });
      if (!handoff.url) {
        return reply.code(502).send({ error: "handoff_url_missing", message: "O NexOffice não devolveu o endereço de acesso." });
      }
      return {
        url: handoff.url,
        expiresAt: handoff.expiresAt,
        created: Boolean(provision.created),
        pack: (provision.workspace as { vertical?: string } | undefined)?.vertical ?? null,
        nicheOnboarding: provision.nicheOnboarding ?? null,
      };
    } catch (error) {
      request.log.warn({ err: (error as Error).message }, "nexoffice launch failed");
      const status = (error as { status?: number }).status;
      return reply.code(status && status < 500 ? 409 : 502).send({
        error: "nexoffice_unavailable",
        message: "Não foi possível abrir a gestão NexOffice agora. Tente novamente em instantes.",
      });
    }
  });
}
