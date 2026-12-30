import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createApp } from "../app.js";
import { DemoDiagnosticProvider } from "../providers/demo-diagnostic-provider.js";
import { summarizeMayaContext } from "./staff-maya-routes.js";

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function boot() {
  app = await createApp({
    provider: new DemoDiagnosticProvider(0),
    diagnosticProviderName: "demo",
    logger: false,
    allowedOrigins: ["http://localhost:5173"],
  });
  await app.ready();
  return app;
}

describe("Maya dentro da Modo — rotas Staff", () => {
  it("registra contexto, chat e health", async () => {
    const current = await boot();
    expect(current.hasRoute({ method: "GET", url: "/api/v1/staff/maya/context" })).toBe(true);
    expect(current.hasRoute({ method: "POST", url: "/api/v1/staff/maya/chat" })).toBe(true);
    expect(current.hasRoute({ method: "GET", url: "/api/v1/staff/maya/health" })).toBe(true);
  });

  it("responde 401 sem sessão", async () => {
    const current = await boot();
    const contextResponse = await current.inject({
      method: "GET",
      url: "/api/v1/staff/maya/context",
    });
    expect(contextResponse.statusCode).toBe(401);
    const chatResponse = await current.inject({
      method: "POST",
      url: "/api/v1/staff/maya/chat",
      payload: { message: "O que tenho pendente?" },
    });
    expect(chatResponse.statusCode).toBe(401);
    const healthResponse = await current.inject({
      method: "GET",
      url: "/api/v1/staff/maya/health",
    });
    expect(healthResponse.statusCode).toBe(401);
  });

  it("POST /chat com sessão válida responde 503 sem o bridge configurado", async () => {
    const current = await boot();
    const register = await current.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: {
        name: "Maya",
        email: "maya@exemplo.com",
        password: "Senha123",
        organizationName: "Org Maya",
      },
    });
    expect(register.statusCode).toBe(201);
    const token = JSON.parse(register.body).token as string;
    const response = await current.inject({
      method: "POST",
      url: "/api/v1/staff/maya/chat",
      headers: { authorization: `Bearer ${token}` },
      payload: { message: "O que tenho pendente?" },
    });
    expect(response.statusCode).toBe(503);
    expect(JSON.parse(response.body).error).toBe("staff_modo_bridge_not_configured");
  });
});

describe("summarizeMayaContext — só contexto operacional, sem pagamento", () => {
  it("resume marcas, saldo e peças pendentes com contagens", () => {
    const summary = summarizeMayaContext({
      organizationId: "org-1",
      brands: [{ id: "b1", name: "Studio Ana", niche: "saude_estetica" }],
      usage: { status: "active", creditsRemaining: 7 },
      requests: [
        { id: "r1", brandId: "b1", contentType: "carousel", objective: "demanda", channel: "Instagram", status: "ready", brief: "Lançamento do mês", createdAt: "2026-12-10T10:00:00.000Z" },
        { id: "r2", brandId: "b1", contentType: "static_post", objective: "autoridade", channel: "Instagram", status: "queued", brief: "Dica da semana", createdAt: "2026-12-10T11:00:00.000Z" },
        { id: "r3", brandId: "b1", contentType: "static_post", objective: "educacao", channel: "Instagram", status: "approved", brief: "Já aprovada", createdAt: "2026-12-09T10:00:00.000Z" },
        { id: "r4", brandId: "b1", contentType: "static_post", objective: "educacao", channel: "Instagram", status: "revision_requested", brief: "Ajustar tom", createdAt: "2026-12-09T11:00:00.000Z" },
        { id: "r5", brandId: "b1", contentType: "static_post", objective: "educacao", channel: "Instagram", status: "failed", brief: "Falhou", createdAt: "2026-12-09T12:00:00.000Z" },
      ],
    });
    expect(summary.organization.id).toBe("org-1");
    expect(summary.plan.creditsRemaining).toBe(7);
    expect(summary.counts).toEqual({
      awaitingApproval: 1,
      inProduction: 1,
      needsRevision: 1,
      failed: 1,
    });
    // Aprovada não é pendente; as demais entram, com brief truncado.
    expect(summary.pendingRequests.map((item) => item.id)).toEqual(["r1", "r2", "r4", "r5"]);
    expect(summary.maya.authorityLevel).toBe(1);
    expect(JSON.stringify(summary)).not.toMatch(/card|pix|stripe|woovi|senha|token/i);
  });

  it("trunca brief longo e ignora status desconhecido", () => {
    const summary = summarizeMayaContext({
      organizationId: "org-1",
      brands: [],
      usage: { status: "trial", creditsRemaining: 3 },
      requests: [
        { id: "r1", status: "ready", brief: "x".repeat(900) },
        { id: "r2", status: "inventado", brief: "não entra" },
      ],
    });
    expect(summary.pendingRequests).toHaveLength(1);
    expect(summary.pendingRequests[0]?.brief?.length).toBeLessThanOrEqual(300);
    expect(summary.counts.awaitingApproval).toBe(1);
  });
});
