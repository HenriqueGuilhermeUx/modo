import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createApp } from "../app.js";
import { DemoDiagnosticProvider } from "../providers/demo-diagnostic-provider.js";

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe("registro das rotas da API", () => {
  it("inicializa sem rotas duplicadas", async () => {
    app = await createApp({
      provider: new DemoDiagnosticProvider(0),
      diagnosticProviderName: "demo",
      logger: false,
      allowedOrigins: ["http://localhost:5173"],
    });

    await app.ready();
    expect(app.hasRoute({ method: "GET", url: "/api/v1/intelligence/playbooks" })).toBe(true);
    expect(app.hasRoute({ method: "GET", url: "/api/v1/instagram/status" })).toBe(true);
    expect(app.hasRoute({ method: "POST", url: "/api/v1/instagram/connect" })).toBe(true);
    expect(app.hasRoute({ method: "GET", url: "/api/v1/instagram/callback" })).toBe(true);
    expect(app.hasRoute({ method: "POST", url: "/api/v1/instagram/deauthorize" })).toBe(true);
    expect(app.hasRoute({ method: "POST", url: "/api/v1/instagram/data-deletion" })).toBe(true);
    expect(app.hasRoute({ method: "GET", url: "/health" })).toBe(true);
    // Marketplace — relatório mensal (Fase C) e parceiro/operações humanas
    // registrados em createApp (especificação §2), não só no server.ts.
    expect(app.hasRoute({ method: "GET", url: "/api/v1/brands/:brandId/reports/monthly" })).toBe(
      true,
    );
    expect(app.hasRoute({ method: "GET", url: "/api/v1/partners/me/reports/monthly" })).toBe(true);
    expect(app.hasRoute({ method: "GET", url: "/api/v1/brands/:brandId/partner" })).toBe(true);
    expect(app.hasRoute({ method: "GET", url: "/api/v1/partners/health" })).toBe(true);
    expect(app.hasRoute({ method: "POST", url: "/api/v1/public/partner-applications" })).toBe(true);
    expect(app.hasRoute({ method: "GET", url: "/api/v1/admin/human-operations/overview" })).toBe(
      true,
    );
    // Maya dentro da Modo (Fase 1 do ecossistema).
    expect(app.hasRoute({ method: "GET", url: "/api/v1/staff/maya/context" })).toBe(true);
    expect(app.hasRoute({ method: "POST", url: "/api/v1/staff/maya/chat" })).toBe(true);
    expect(app.hasRoute({ method: "GET", url: "/api/v1/staff/maya/health" })).toBe(true);
  });

  it("responde 401 no relatório mensal sem sessão", async () => {
    app = await createApp({
      provider: new DemoDiagnosticProvider(0),
      diagnosticProviderName: "demo",
      logger: false,
      allowedOrigins: ["http://localhost:5173"],
    });
    await app.ready();
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/brands/00000000-0000-0000-0000-000000000000/reports/monthly?period=2026-12",
    });
    expect(response.statusCode).toBe(401);
    const partnerResponse = await app.inject({
      method: "GET",
      url: "/api/v1/partners/me/reports/monthly?period=2026-12",
    });
    expect(partnerResponse.statusCode).toBe(401);
  });
});
