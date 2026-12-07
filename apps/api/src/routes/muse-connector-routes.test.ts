import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { DemoDiagnosticProvider } from "../providers/demo-diagnostic-provider.js";

describe("rotas do conector Muse", () => {
  let app: FastifyInstance;
  let sessionToken: string;
  let brandId: string;
  let apiKey: string;

  beforeEach(async () => {
    app = await createApp({
      provider: new DemoDiagnosticProvider(0),
      diagnosticProviderName: "demo",
      logger: false,
      allowedOrigins: ["http://localhost:5173"],
      publicApiUrl: "https://api.example.com",
      publicWebUrl: "https://modo.example.com",
    });
    await app.ready();

    const register = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: {
        name: "Piloto Muse",
        email: "piloto@muse.example.com",
        password: "Senha12345",
        organizationName: "Org Piloto",
      },
    });
    expect(register.statusCode).toBe(201);
    sessionToken = JSON.parse(register.body).token as string;

    const brand = await app.inject({
      method: "POST",
      url: "/api/v1/brands",
      headers: { authorization: `Bearer ${sessionToken}` },
      payload: { name: "Marca Piloto", websiteUrl: "https://exemplo.com", niche: "outro" },
    });
    expect(brand.statusCode).toBe(201);
    brandId = JSON.parse(brand.body).id as string;

    const key = await app.inject({
      method: "POST",
      url: "/api/v1/muse-connector/api-keys",
      headers: { authorization: `Bearer ${sessionToken}` },
      payload: {
        name: "Muse piloto",
        scopes: [
          "modo:read:brand",
          "modo:read:plan",
          "modo:read:content:approved",
          "modo:read:analytics",
          "modo:write:signal",
        ],
      },
    });
    expect(key.statusCode).toBe(201);
    apiKey = JSON.parse(key.body).apiKey.apiKey as string;
  });

  afterEach(async () => {
    await app.close();
  });

  it("expõe status público do conector sem publicar", async () => {
    const status = await app.inject({ method: "GET", url: "/api/v1/muse-connector/status" });
    expect(status.statusCode).toBe(200);
    const body = JSON.parse(status.body);
    expect(body.operations).toContain("getBrandProfile");
    expect(body.publishing).toBe("not_supported");
  });

  it("exige chave do conector e respeita escopo e marca", async () => {
    const noKey = await app.inject({
      method: "GET",
      url: `/api/v1/muse/brand-profile/${brandId}`,
    });
    expect(noKey.statusCode).toBe(401);

    const wrongKey = await app.inject({
      method: "GET",
      url: `/api/v1/muse/brand-profile/${brandId}`,
      headers: { "x-modo-muse-key": "modo_muse_chave-invalida" },
    });
    expect(wrongKey.statusCode).toBe(401);

    const profile = await app.inject({
      method: "GET",
      url: `/api/v1/muse/brand-profile/${brandId}`,
      headers: { "x-modo-muse-key": apiKey },
    });
    expect(profile.statusCode).toBe(200);
    expect(JSON.parse(profile.body).profile.brandId).toBe(brandId);

    const unknownBrand = await app.inject({
      method: "GET",
      url: "/api/v1/muse/brand-profile/00000000-0000-4000-8000-000000000001",
      headers: { "x-modo-muse-key": apiKey },
    });
    expect(unknownBrand.statusCode).toBe(404);
  });

  it("lê plano, conteúdo aprovado e analytics vazios no piloto", async () => {
    const plan = await app.inject({
      method: "GET",
      url: `/api/v1/muse/weekly-plan/${brandId}`,
      headers: { "x-modo-muse-key": apiKey },
    });
    expect(plan.statusCode).toBe(200);

    const approved = await app.inject({
      method: "GET",
      url: `/api/v1/muse/approved-content?brandId=${brandId}`,
      headers: { "x-modo-muse-key": apiKey },
    });
    expect(approved.statusCode).toBe(200);
    expect(JSON.parse(approved.body).approved).toEqual([]);

    const analytics = await app.inject({
      method: "GET",
      url: `/api/v1/muse/analytics/${brandId}`,
      headers: { "x-modo-muse-key": apiKey },
    });
    expect(analytics.statusCode).toBe(200);
  });

  it("revogação invalida a chave", async () => {
    const listed = await app.inject({
      method: "GET",
      url: "/api/v1/muse-connector/api-keys",
      headers: { authorization: `Bearer ${sessionToken}` },
    });
    const keyId = JSON.parse(listed.body).apiKeys[0].id as string;

    const revoked = await app.inject({
      method: "POST",
      url: `/api/v1/muse-connector/api-keys/${keyId}/revoke`,
      headers: { authorization: `Bearer ${sessionToken}` },
      payload: {},
    });
    expect(revoked.statusCode).toBe(200);

    const after = await app.inject({
      method: "GET",
      url: `/api/v1/muse/brand-profile/${brandId}`,
      headers: { "x-modo-muse-key": apiKey },
    });
    expect(after.statusCode).toBe(401);
  });
});
