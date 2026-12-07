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

  async function listKeys(token: string = sessionToken) {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/muse-connector/api-keys",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    return JSON.parse(response.body).apiKeys as Array<Record<string, unknown>>;
  }

  async function listAudit(limit?: number) {
    const response = await app.inject({
      method: "GET",
      url: `/api/v1/muse-connector/audit${limit ? `?limit=${limit}` : ""}`,
      headers: { authorization: `Bearer ${sessionToken}` },
    });
    expect(response.statusCode).toBe(200);
    return JSON.parse(response.body).audit as Array<Record<string, unknown>>;
  }

  async function createKey(scopes: string[]) {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/muse-connector/api-keys",
      headers: { authorization: `Bearer ${sessionToken}` },
      payload: { name: "Chave de teste", scopes },
    });
    expect(response.statusCode).toBe(201);
    return JSON.parse(response.body).apiKey as Record<string, unknown>;
  }

  it("lista chaves sem segredo, com prefixo e últimos dígitos", async () => {
    const keys = await listKeys();
    expect(keys).toHaveLength(1);
    const key = keys[0];
    expect(key).not.toHaveProperty("apiKey");
    expect(key).not.toHaveProperty("keyHash");
    expect(key.keyPrefix).toBe(apiKey.slice(0, 18));
    expect(key.keyLast4).toBe(apiKey.slice(-4));
    expect(typeof key.createdAt).toBe("string");
    expect(key.lastUsedAt).toBeNull();
    expect(key.revokedAt).toBeNull();
  });

  it("atualiza último uso após chamada do conector", async () => {
    const profile = await app.inject({
      method: "GET",
      url: `/api/v1/muse/brand-profile/${brandId}`,
      headers: { "x-modo-muse-key": apiKey },
    });
    expect(profile.statusCode).toBe(200);
    const keys = await listKeys();
    expect(keys[0].lastUsedAt).not.toBeNull();
  });

  it("auditoria registra sucesso, negação com a organização e erro", async () => {
    const keys = await listKeys();
    const keyId = keys[0].id as string;
    const organizationId = keys[0].organizationId as string;

    const profile = await app.inject({
      method: "GET",
      url: `/api/v1/muse/brand-profile/${brandId}`,
      headers: { "x-modo-muse-key": apiKey },
    });
    expect(profile.statusCode).toBe(200);

    // Chave válida sem o escopo: negação auditada com a org real.
    const limited = await createKey(["modo:read:brand"]);
    const denied = await app.inject({
      method: "GET",
      url: `/api/v1/muse/weekly-plan/${brandId}`,
      headers: { "x-modo-muse-key": limited.apiKey as string },
    });
    expect(denied.statusCode).toBe(401);

    // Marca inexistente: erro auditado (não só sucesso/negação).
    const unknownBrand = await app.inject({
      method: "GET",
      url: "/api/v1/muse/brand-profile/00000000-0000-4000-8000-000000000001",
      headers: { "x-modo-muse-key": apiKey },
    });
    expect(unknownBrand.statusCode).toBe(404);

    // Chave desconhecida: negação sem org (não há como identificar).
    const unknownKey = await app.inject({
      method: "GET",
      url: `/api/v1/muse/brand-profile/${brandId}`,
      headers: { "x-modo-muse-key": "modo_muse_chave-que-nao-existe" },
    });
    expect(unknownKey.statusCode).toBe(401);

    const audit = await listAudit();
    const ok = audit.find(
      (entry) => entry.operation === "getBrandProfile" && entry.status === "ok",
    );
    expect(ok?.organizationId).toBe(organizationId);
    expect(ok?.keyId).toBe(keyId);
    expect(typeof ok?.createdAt).toBe("string");

    const scopeDenied = audit.find(
      (entry) => entry.operation === "getWeeklyPlan" && entry.status === "denied",
    );
    expect(scopeDenied?.organizationId).toBe(organizationId);
    expect(scopeDenied?.keyId).toBe(limited.id);

    const error = audit.find(
      (entry) => entry.operation === "getBrandProfile" && entry.status === "error",
    );
    expect(error?.organizationId).toBe(organizationId);

    // Chave desconhecida: negação registrada sem org atribuível —
    // fica no log com organizationId "unknown" e NÃO aparece na lista
    // da organização (não há como atribuir a tentativa a um dono).
    // O registro em si é coberto no teste do serviço.
    const unknownDenied = audit.find(
      (entry) =>
        entry.operation === "getBrandProfile" && entry.status === "denied" && entry.keyId === null,
    );
    expect(unknownDenied).toBeUndefined();

    // Nenhuma entrada de auditoria vaza a chave.
    expect(JSON.stringify(audit)).not.toContain(apiKey);
  });

  it("auditoria registra criação e revogação de chave e aceita limit", async () => {
    const audit = await listAudit();
    expect(audit.some((entry) => entry.operation === "createApiKey" && entry.status === "ok")).toBe(
      true,
    );

    const keys = await listKeys();
    const revoked = await app.inject({
      method: "POST",
      url: `/api/v1/muse-connector/api-keys/${keys[0].id as string}/revoke`,
      headers: { authorization: `Bearer ${sessionToken}` },
      payload: {},
    });
    expect(revoked.statusCode).toBe(200);

    const after = await listAudit();
    expect(after.some((entry) => entry.operation === "revokeApiKey" && entry.status === "ok")).toBe(
      true,
    );

    const limited = await listAudit(1);
    expect(limited).toHaveLength(1);
  });

  it("isola chaves entre organizações", async () => {
    const keys = await listKeys();
    const register = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: {
        name: "Outra Org",
        email: "outra@muse.example.com",
        password: "Senha12345",
        organizationName: "Org Outra",
      },
    });
    expect(register.statusCode).toBe(201);
    const otherToken = JSON.parse(register.body).token as string;

    expect(await listKeys(otherToken)).toEqual([]);

    const revokeOther = await app.inject({
      method: "POST",
      url: `/api/v1/muse-connector/api-keys/${keys[0].id as string}/revoke`,
      headers: { authorization: `Bearer ${otherToken}` },
      payload: {},
    });
    expect(revokeOther.statusCode).toBe(404);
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
