import { describe, expect, it } from "vitest";
import { MuseConnectorService } from "./muse-connector-service.js";

describe("MuseConnectorService", () => {
  it("cria uma chave, verifica escopo e revoga", async () => {
    const service = new MuseConnectorService();
    await service.initialize();

    const created = await service.createApiKey("org-1", "Muse piloto", [
      "modo:read:brand",
      "modo:read:plan",
      "modo:read:content:approved",
      "modo:read:analytics",
      "modo:write:signal",
    ]);
    // A chave em texto claro só existe no retorno da criação.
    expect(created.apiKey.startsWith("modo_muse_")).toBe(true);
    expect(created.keyPrefix.length).toBeGreaterThan(0);

    // A listagem nunca devolve a chave em texto claro.
    const listed = await service.listApiKeys("org-1");
    expect(listed).toHaveLength(1);
    expect(listed[0]).not.toHaveProperty("apiKey");

    // Escopo presente: autoriza; escopo de outra operação: nega.
    const verified = await service.verifyApiKey(created.apiKey, "getBrandProfile");
    expect(verified?.organizationId).toBe("org-1");

    const otherOrg = await service.createApiKey("org-2", "Outra org", ["modo:read:brand"]);
    expect(await service.verifyApiKey(otherOrg.apiKey, "getWeeklyPlan")).toBeNull();

    // Revogação invalida a chave.
    await service.revokeApiKey("org-1", created.id);
    expect(await service.verifyApiKey(created.apiKey, "getBrandProfile")).toBeNull();

    // Auditoria registra sem guardar segredo.
    const audit = await service.listAuditLog("org-1");
    expect(audit).toHaveLength(0); // verifyApiKey não audita; as rotas auditam.
    await service.auditLog({
      organizationId: "org-1",
      keyId: created.id,
      operation: "getBrandProfile",
      brandId: null,
      status: "ok",
    });
    const entries = await service.listAuditLog("org-1");
    expect(entries).toHaveLength(1);
    expect(JSON.stringify(entries)).not.toContain(created.apiKey);

    await service.close();
  });

  it("recusa chave desconhecida", async () => {
    const service = new MuseConnectorService();
    await service.initialize();
    expect(await service.verifyApiKey("modo_muse_chave-que-nao-existe", "getBrandProfile")).toBeNull();
    await service.close();
  });
});
