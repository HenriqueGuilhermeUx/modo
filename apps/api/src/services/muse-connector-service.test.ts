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
    expect(created.keyLast4).toBe(created.apiKey.slice(-4));

    // A listagem nunca devolve a chave em texto claro nem o hash.
    const listed = await service.listApiKeys("org-1");
    expect(listed).toHaveLength(1);
    expect(listed[0]).not.toHaveProperty("apiKey");
    expect(listed[0]).not.toHaveProperty("keyHash");
    expect(listed[0].keyPrefix).toBe(created.keyPrefix);
    expect(listed[0].keyLast4).toBe(created.apiKey.slice(-4));
    expect(listed[0].createdAt).toBe(created.createdAt);
    expect(listed[0].lastUsedAt).toBeNull();
    expect(listed[0].revokedAt).toBeNull();

    // Escopo presente: autoriza; escopo de outra operação: nega.
    const verified = await service.verifyApiKey(created.apiKey, "getBrandProfile");
    expect(verified?.organizationId).toBe("org-1");

    const otherOrg = await service.createApiKey("org-2", "Outra org", ["modo:read:brand"]);
    expect(await service.verifyApiKey(otherOrg.apiKey, "getWeeklyPlan")).toBeNull();

    // Uso bem-sucedido atualiza o último uso.
    const afterUse = await service.listApiKeys("org-1");
    expect(afterUse[0].lastUsedAt).not.toBeNull();

    // Revogação invalida a chave.
    await service.revokeApiKey("org-1", created.id);
    expect(await service.verifyApiKey(created.apiKey, "getBrandProfile")).toBeNull();

    // Revogar de novo (ou de outra org) é 404.
    await expect(service.revokeApiKey("org-1", created.id)).rejects.toMatchObject({
      code: "MUSE_KEY_NOT_FOUND",
      statusCode: 404,
    });
    await expect(service.revokeApiKey("org-2", created.id)).rejects.toMatchObject({
      code: "MUSE_KEY_NOT_FOUND",
      statusCode: 404,
    });

    // findKeyContext identifica a chave revogada para a auditoria,
    // sem devolver segredo; chave desconhecida retorna null.
    expect(await service.findKeyContext(created.apiKey)).toEqual({
      organizationId: "org-1",
      keyId: created.id,
    });
    expect(await service.findKeyContext("modo_muse_chave-que-nao-existe")).toBeNull();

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

    // Negação de chave desconhecida: registrada com org "unknown",
    // listável por "unknown" e invisível na lista da organização.
    await service.auditLog({
      organizationId: "unknown",
      keyId: null,
      operation: "getBrandProfile",
      brandId: null,
      status: "denied",
      detail: "Chave inválida, revogada ou sem o escopo da operação.",
    });
    expect(await service.listAuditLog("org-1")).toHaveLength(1);
    const unknownEntries = await service.listAuditLog("unknown");
    expect(unknownEntries).toHaveLength(1);
    expect(unknownEntries[0].status).toBe("denied");

    await service.close();
  });

  it("recusa chave desconhecida", async () => {
    const service = new MuseConnectorService();
    await service.initialize();
    expect(await service.verifyApiKey("modo_muse_chave-que-nao-existe", "getBrandProfile")).toBeNull();
    await service.close();
  });
});
