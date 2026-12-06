import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { AuthError, type AuthContext } from "../services/auth-service.js";
import { buildModoNexOfficeIdentity, registerNexOfficeLaunchRoutes } from "./nexoffice-launch-routes.js";

const context = (role: "owner" | "admin" | "member"): AuthContext => ({
  user: { id: "8f0a2c3e-1111-4222-8333-944455556666", name: "Ana Social", email: "Ana@Agencia.com", createdAt: new Date().toISOString() },
  organization: { id: "org-123", name: "Agência Ana", role, createdAt: new Date().toISOString() },
} as AuthContext);

const authFor = (role: "owner" | "admin" | "member") => ({
  async authenticate(token: string) {
    if (token !== "valid") throw new AuthError("UNAUTHORIZED", 401, "no");
    return context(role);
  },
});

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

function fakeNexOffice() {
  const calls: Array<{ url: string; body: any; key: string }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push({ url, body, key: String((init.headers as Record<string, string>)["x-nexoffice-key"]) });
    if (url.endsWith("/v1/platform/provision")) {
      return new Response(JSON.stringify({ created: true, workspace: { vertical: "agency" }, nicheOnboarding: { packId: "agency", tasksCreated: 6 } }), { status: 200 });
    }
    return new Response(JSON.stringify({ url: "https://nexoffices.com.br/#handoff=abc", expiresAt: "2026-12-04T17:00:00Z" }), { status: 200 });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

describe("Abrir NexOffice a partir do MODO Agency", () => {
  it("monta identidade estável por organização", () => {
    const identity = buildModoNexOfficeIdentity(context("owner"));
    expect(identity.externalWorkspaceRef).toBe("modo:org:org-123");
    expect(identity.email).toBe("ana@agencia.com");
    expect(identity.memberRole).toBe("owner");
  });

  it("provisiona sem vertical (pack agency padrão) e devolve handoff", async () => {
    const nex = fakeNexOffice();
    app = Fastify();
    await registerNexOfficeLaunchRoutes(app, { nexofficeApiBaseUrl: "https://api.nex.test/", nexofficeInternalKey: "k", fetchImpl: nex.fetchImpl, authService: authFor("owner") });
    const res = await app.inject({ method: "POST", url: "/api/v1/nexoffice/launch", headers: { authorization: "Bearer valid" } });
    expect(res.statusCode).toBe(200);
    expect(res.json().url).toContain("#handoff=");
    expect(res.json().pack).toBe("agency");
    expect(nex.calls.map((c) => c.url)).toEqual(["https://api.nex.test/v1/platform/provision", "https://api.nex.test/v1/platform/handoff"]);
    expect(nex.calls[0].body.vertical).toBeUndefined();
    expect(nex.calls[0].body.sourceProduct).toBe("modo");
    expect(nex.calls[0].key).toBe("k");
  });

  it("bloqueia membros, sessões inválidas e ambiente não configurado", async () => {
    const nex = fakeNexOffice();
    app = Fastify();
    await registerNexOfficeLaunchRoutes(app, { nexofficeApiBaseUrl: "https://api.nex.test", nexofficeInternalKey: "k", fetchImpl: nex.fetchImpl, authService: authFor("member") });
    expect((await app.inject({ method: "POST", url: "/api/v1/nexoffice/launch", headers: { authorization: "Bearer valid" } })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/v1/nexoffice/launch", headers: { authorization: "Bearer nope" } })).statusCode).toBe(401);
    expect(nex.calls).toHaveLength(0);
    await app.close();

    app = Fastify();
    await registerNexOfficeLaunchRoutes(app, { fetchImpl: nex.fetchImpl, authService: authFor("owner") });
    expect((await app.inject({ method: "POST", url: "/api/v1/nexoffice/launch", headers: { authorization: "Bearer valid" } })).statusCode).toBe(503);
    expect((await app.inject({ method: "GET", url: "/api/v1/nexoffice/launch/status" })).json().configured).toBe(false);
  });
});
