import { randomUUID } from "node:crypto";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MUSE_CONNECTOR_OPERATIONS } from "@modo/contracts/muse-connector";
import { AuthService } from "../services/auth-service.js";
import { ContentService } from "../services/content-service.js";
import { MuseConnectorOperations } from "../services/muse-connector-operations.js";
import { MuseConnectorMcpServer } from "./muse-connector-mcp-server.js";

const ALL_SCOPES = [
  "modo:read:brand",
  "modo:read:plan",
  "modo:read:content:approved",
  "modo:read:analytics",
  "modo:write:signal",
] as const;

async function rpc(
  server: MuseConnectorMcpServer,
  id: number,
  method: string,
  params?: Record<string, unknown>,
) {
  const response = await server.handleMessage({
    jsonrpc: "2.0",
    id,
    method,
    ...(params ? { params } : {}),
  });
  return response as { result?: Record<string, any>; error?: { code: number; message: string } };
}

async function callTool(
  server: MuseConnectorMcpServer,
  id: number,
  name: string,
  args: Record<string, unknown>,
) {
  const response = await rpc(server, id, "tools/call", { name, arguments: args });
  expect(response.error).toBeUndefined();
  return response.result as {
    content: { type: string; text: string }[];
    structuredContent?: unknown;
    isError?: boolean;
  };
}

describe("servidor MCP do conector Muse", () => {
  let auth: AuthService;
  let content: ContentService;
  let operations: MuseConnectorOperations;
  let server: MuseConnectorMcpServer;
  let organizationId: string;
  let brandId: string;
  let contentId: string;
  let apiKey: string;

  beforeEach(async () => {
    auth = new AuthService();
    content = new ContentService();
    operations = new MuseConnectorOperations({ auth, content });
    await operations.initialize();
    server = new MuseConnectorMcpServer({ operations });

    const session = await auth.register({
      name: "Piloto MCP",
      email: "piloto-mcp@muse.example.com",
      password: "Senha12345",
      organizationName: "Org Piloto MCP",
    });
    organizationId = session.organization.id;
    const brand = await auth.createBrand(organizationId, {
      name: "Marca Piloto MCP",
      websiteUrl: "https://exemplo.com",
      niche: "outro",
    });
    brandId = brand.id;

    const created = await operations.connector.createApiKey(organizationId, "Muse MCP", [
      ...ALL_SCOPES,
    ]);
    apiKey = created.apiKey;

    contentId = randomUUID();
    await content.create(
      contentId,
      organizationId,
      {
        brandId,
        contentType: "static_post",
        objective: "autoridade",
        brief: "Post piloto para validar o servidor MCP.",
        channel: "Instagram",
      },
      0,
      3,
    );
    await content.complete(contentId, {
      hook: "Post piloto MCP",
      title: "Post piloto",
      caption: "Conteúdo piloto para validar o servidor MCP.",
      cta: "Saiba mais",
      hashtags: ["#piloto"],
      visualDirection: "Limpo e direto.",
      slides: [],
      script: [],
      storyFrames: [],
      adaptationNotes: [],
      imagePrompt: "",
      imageAlt: "",
      imageUrl: null,
      imageStatus: "not_requested",
      visualAssets: [],
    });
    await content.approve(contentId, organizationId);
  });

  afterEach(async () => {
    await operations.close();
  });

  it("responde initialize com versão de protocolo e info do servidor", async () => {
    const response = await rpc(server, 1, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "teste", version: "0" },
    });
    expect(response.error).toBeUndefined();
    expect(response.result?.protocolVersion).toBe("2025-03-26");
    expect(response.result?.serverInfo).toEqual({
      name: "modo-muse-connector",
      version: "1.0.0",
    });
    expect(response.result?.capabilities).toEqual({ tools: { listChanged: false } });
  });

  it("responde ping", async () => {
    const response = await rpc(server, 2, "ping");
    expect(response.result).toEqual({});
  });

  it("ignora notificações sem id", async () => {
    const response = await server.handleMessage({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    expect(response).toBeNull();
  });

  it("lista as 6 tools com schemas de entrada e apiKey opcional", async () => {
    const response = await rpc(server, 3, "tools/list");
    expect(response.error).toBeUndefined();
    const tools = response.result?.tools as {
      name: string;
      description: string;
      inputSchema: { type: string; properties: Record<string, unknown> };
    }[];
    expect(tools.map((tool) => tool.name).sort()).toEqual([...MUSE_CONNECTOR_OPERATIONS].sort());
    for (const tool of tools) {
      expect(tool.description.length).toBeGreaterThan(10);
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.inputSchema.properties.apiKey).toBeDefined();
      expect(
        tool.inputSchema.properties.brandId ?? tool.inputSchema.properties.feedback,
      ).toBeDefined();
    }
  });

  it("chama getBrandProfile com chave válida e registra auditoria ok", async () => {
    const result = await callTool(server, 4, "getBrandProfile", { brandId, apiKey });
    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text) as { profile: { brandId: string } };
    expect(parsed.profile.brandId).toBe(brandId);

    const audit = await operations.connector.listAuditLog(organizationId);
    expect(
      audit.some(
        (entry) =>
          entry.operation === "getBrandProfile" &&
          entry.status === "ok" &&
          entry.brandId === brandId,
      ),
    ).toBe(true);
  });

  it("usa a chave padrão do servidor quando a chamada não informa apiKey", async () => {
    const withDefault = new MuseConnectorMcpServer({ operations, defaultApiKey: apiKey });
    const result = await callTool(withDefault, 5, "getWeeklyPlan", { brandId });
    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text) as {
      brandId: string;
      recommendations: unknown[];
    };
    expect(parsed.brandId).toBe(brandId);
    expect(parsed.recommendations).toEqual([]);
  });

  it("rejeita chave inválida com isError e registra auditoria denied", async () => {
    const result = await callTool(server, 6, "getBrandProfile", {
      brandId,
      apiKey: "modo_muse_chave-invalida",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("MUSE_KEY_UNAUTHORIZED");

    const denied = await operations.connector.listAuditLog("unknown");
    expect(
      denied.some((entry) => entry.operation === "getBrandProfile" && entry.status === "denied"),
    ).toBe(true);
  });

  it("rejeita chamada sem chave alguma", async () => {
    const result = await callTool(server, 7, "getBrandProfile", { brandId });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("MUSE_KEY_REQUIRED");
  });

  it("lê conteúdo aprovado, analytics, registra sinal e feedback", async () => {
    const approved = await callTool(server, 8, "listApprovedContent", { brandId, apiKey });
    expect(approved.isError).toBeUndefined();
    const approvedParsed = JSON.parse(approved.content[0].text) as {
      approved: { id: string }[];
    };
    expect(approvedParsed.approved.map((item) => item.id)).toContain(contentId);

    const analytics = await callTool(server, 9, "getPublicationAnalytics", {
      brandId,
      apiKey,
    });
    expect(analytics.isError).toBeUndefined();
    expect(JSON.parse(analytics.content[0].text).analytics.brandId).toBe(brandId);

    const signal = await callTool(server, 10, "submitSignal", {
      brandId,
      contentRequestId: contentId,
      channel: "instagram",
      reach: 100,
      impressions: 120,
      engagements: 10,
      apiKey,
    });
    expect(signal.isError).toBeUndefined();
    expect(JSON.parse(signal.content[0].text).classification).toBeDefined();

    const feedback = await callTool(server, 11, "submitFeedback", {
      brandId,
      feedback: { contentRequestId: contentId, signal: "performed_well", score: 80 },
      apiKey,
    });
    expect(feedback.isError).toBeUndefined();
    expect(JSON.parse(feedback.content[0].text)).toEqual({ recorded: true });

    const after = await callTool(server, 12, "getPublicationAnalytics", {
      brandId,
      apiKey,
    });
    expect(JSON.parse(after.content[0].text).analytics.totalSignals).toBe(1);
  });

  it("devolve erro de tool (isError) para entrada inválida e marca desconhecida", async () => {
    const invalid = await callTool(server, 13, "getBrandProfile", {
      brandId: "nao-um-uuid",
      apiKey,
    });
    expect(invalid.isError).toBe(true);
    expect(invalid.content[0].text).toContain("Parâmetros inválidos");

    const unknownBrand = await callTool(server, 14, "getBrandProfile", {
      brandId: "00000000-0000-4000-8000-000000000001",
      apiKey,
    });
    expect(unknownBrand.isError).toBe(true);
    expect(unknownBrand.content[0].text).toContain("BRAND_NOT_FOUND");
  });

  it("devolve erro JSON-RPC -32602 para tool desconhecida e -32601 para método desconhecido", async () => {
    const unknownTool = await rpc(server, 15, "tools/call", {
      name: "publishPost",
      arguments: {},
    });
    expect(unknownTool.error?.code).toBe(-32602);

    const unknownMethod = await rpc(server, 16, "resources/list");
    expect(unknownMethod.error?.code).toBe(-32601);
  });

  it("devolve erro JSON-RPC -32700 para linha com JSON inválido", async () => {
    const response = await server.handleLine("{nao-json");
    expect(response).not.toBeNull();
    expect(JSON.parse(response as string).error.code).toBe(-32700);
  });

  it("faz round-trip por stdio (NDJSON) sem vazar logs no stdout", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const chunks: Buffer[] = [];
    output.on("data", (chunk: Buffer) => chunks.push(chunk));

    const running = server.runStdio(input, output);
    input.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "0" } } })}\n`,
    );
    input.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);
    input.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "getBrandProfile", arguments: { brandId, apiKey } } })}\n`,
    );
    input.end();
    await running;

    const lines = Buffer.concat(chunks)
      .toString("utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(lines).toHaveLength(3); // a notificação não gera resposta
    expect(lines[0].result.serverInfo.name).toBe("modo-muse-connector");
    expect(lines[1].result.tools).toHaveLength(6);
    expect(JSON.parse(lines[2].result.content[0].text).profile.brandId).toBe(brandId);
  });

  it("responde por HTTP stateless (POST /mcp)", async () => {
    const httpServer = await server.runHttp(0);
    try {
      const address = httpServer.address();
      if (!address || typeof address === "string") throw new Error("Sem porta HTTP.");
      const base = `http://127.0.0.1:${address.port}`;

      const init = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "t", version: "0" },
          },
        }),
      });
      expect(init.status).toBe(200);
      expect(
        ((await init.json()) as { result: { serverInfo: { name: string } } }).result.serverInfo
          .name,
      ).toBe("modo-muse-connector");

      const call = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "getWeeklyPlan", arguments: { brandId, apiKey } },
        }),
      });
      expect(call.status).toBe(200);
      const callBody = (await call.json()) as {
        result: { content: { text: string }[] };
      };
      expect(JSON.parse(callBody.result.content[0].text).brandId).toBe(brandId);

      const wrongMethod = await fetch(`${base}/mcp`, { method: "GET" });
      expect(wrongMethod.status).toBe(405);
    } finally {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  });
});
