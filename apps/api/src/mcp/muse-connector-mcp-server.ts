import { createServer, type Server } from "node:http";
import { createInterface, type Interface as ReadlineInterface } from "node:readline";
import {
  MUSE_CONNECTOR_OPERATIONS,
  type MuseConnectorOperation,
} from "@modo/contracts/muse-connector";
import { z } from "zod";
import { AuthError } from "../services/auth-service.js";
import { MuseConnectorError } from "../services/muse-connector-service.js";
import {
  MUSE_CONNECTOR_OPERATION_INPUT_SCHEMAS,
  type MuseConnectorOperations,
} from "../services/muse-connector-operations.js";

/**
 * Servidor MCP (Model Context Protocol) do conector Modo ↔ Muse.
 *
 * Implementação mínima do protocolo JSON-RPC 2.0, sem dependência nova:
 * - initialize / ping / tools/list / tools/call (e notificações ignoradas);
 * - transporte stdio (obrigatório, NDJSON) e HTTP stateless (POST /mcp);
 * - sem SDK externo — o SDK oficial (@modelcontextprotocol/sdk) não está
 *   no lockfile e o subconjunto usado aqui cabe em poucas linhas.
 *
 * As 6 tools reutilizam MuseConnectorOperations — a mesma lógica do REST:
 * autenticação por chave do conector (modo_muse_ + hash SHA-256, escopo por
 * operação), verificação de marca e auditoria igual à do REST. Nenhuma tool
 * publica, agenda ou cria conteúdo.
 *
 * Autenticação: a chave pode vir no argumento `apiKey` de cada tool call
 * ou, preferencialmente, da variável de ambiente MODO_MUSE_API_KEY do
 * processo do servidor (assim a chave nunca aparece nos logs de chamadas).
 * A chave nunca é registrada em log — nem em caso de erro.
 */

export const MCP_SERVER_NAME = "modo-muse-connector";
export const MCP_SERVER_VERSION = "1.0.0";
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-03-26", "2024-11-05"];
const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

const TOOL_DESCRIPTIONS: Record<MuseConnectorOperation, string> = {
  getBrandProfile:
    "Lê o perfil criativo e a memória de marca de uma marca (leitura). Não publica nem altera nada.",
  getWeeklyPlan:
    "Lê as recomendações do plano semanal de uma marca (leitura). Não publica nem altera nada.",
  listApprovedContent:
    "Lista os conteúdos com status aprovado de uma marca (leitura). Não publica nem agenda nada.",
  getPublicationAnalytics:
    "Lê o resumo de performance das publicações de uma marca (leitura). Não publica nem altera nada.",
  submitSignal:
    "Registra um sinal de performance de um conteúdo publicado (alcance, impressões, engajamento, cliques, leads, conversões, receita). Só devolve performance; nunca cria ou publica conteúdo.",
  submitFeedback:
    "Registra feedback sobre uma recomendação ou conteúdo (aceito, descartado, aprovado, revisão solicitada, publicado, bom/mau desempenho). Só devolve feedback; nunca cria ou publica conteúdo.",
};

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

interface JsonRpcMessage {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
  result?: unknown;
  error?: unknown;
}

export interface MuseConnectorMcpServerOptions {
  operations: MuseConnectorOperations;
  /** Chave padrão do servidor (env MODO_MUSE_API_KEY). */
  defaultApiKey?: string;
}

function toolInputSchema(operation: MuseConnectorOperation): Record<string, unknown> {
  const schema = z.toJSONSchema(MUSE_CONNECTOR_OPERATION_INPUT_SCHEMAS[operation]) as Record<
    string,
    unknown
  >;
  const properties = (schema.properties ?? {}) as Record<string, unknown>;
  properties.apiKey = {
    type: "string",
    description:
      "Chave do conector (modo_muse_...). Opcional quando o servidor foi iniciado com MODO_MUSE_API_KEY; quando informada, tem precedência sobre a do servidor.",
  };
  return { ...schema, properties };
}

function rpcError(id: unknown, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

function rpcResult(id: unknown, result: unknown): Record<string, unknown> {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class MuseConnectorMcpServer {
  private readonly operations: MuseConnectorOperations;
  private readonly defaultApiKey?: string;

  constructor(options: MuseConnectorMcpServerOptions) {
    this.operations = options.operations;
    this.defaultApiKey = options.defaultApiKey?.trim() || undefined;
  }

  listTools(): McpTool[] {
    return MUSE_CONNECTOR_OPERATIONS.map((operation) => ({
      name: operation,
      description: TOOL_DESCRIPTIONS[operation],
      inputSchema: toolInputSchema(operation),
    }));
  }

  /** Processa uma mensagem JSON-RPC já decodificada. Null = sem resposta. */
  async handleMessage(message: unknown): Promise<Record<string, unknown> | null> {
    if (!isRecord(message)) {
      return rpcError(null, -32600, "Invalid Request: esperado um objeto JSON-RPC 2.0.");
    }
    if (message.jsonrpc !== "2.0") {
      return rpcError(message.id ?? null, -32600, "Invalid Request: jsonrpc deve ser '2.0'.");
    }
    if (typeof message.method !== "string") {
      // Resposta a um pedido nosso (não enviamos pedidos) ou mensagem inválida.
      return null;
    }
    const id = message.id;
    const isNotification = id === undefined;
    switch (message.method) {
      case "initialize": {
        if (isNotification) return null;
        const requested =
          isRecord(message.params) && typeof message.params.protocolVersion === "string"
            ? message.params.protocolVersion
            : null;
        return rpcResult(id, {
          protocolVersion:
            requested && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
              ? requested
              : LATEST_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
        });
      }
      case "ping":
        return isNotification ? null : rpcResult(id, {});
      case "tools/list":
        return isNotification ? null : rpcResult(id, { tools: this.listTools() });
      case "tools/call": {
        if (isNotification) return null;
        try {
          return rpcResult(id, await this.callTool(message.params));
        } catch (error) {
          if (error instanceof Error && "jsonRpcCode" in error) {
            return rpcError(id, (error as { jsonRpcCode: number }).jsonRpcCode, error.message);
          }
          console.error(`[${MCP_SERVER_NAME}] tools/call falhou:`, error);
          return rpcError(id, -32603, "Internal error. Tente novamente.");
        }
      }
      default:
        if (message.method.startsWith("notifications/")) return null;
        return isNotification ? null : rpcError(id, -32601, `Method not found: ${message.method}`);
    }
  }

  /** Processa uma linha NDJSON (stdio). Retorna a resposta serializada ou null. */
  async handleLine(line: string): Promise<string | null> {
    const trimmed = line.trim();
    if (!trimmed) return null;
    let message: unknown;
    try {
      message = JSON.parse(trimmed);
    } catch {
      return JSON.stringify(rpcError(null, -32700, "Parse error: JSON inválido."));
    }
    const response = await this.handleMessage(message);
    return response ? JSON.stringify(response) : null;
  }

  /**
   * Transporte stdio (NDJSON): lê pedidos de `input`, escreve respostas em
   * `output`. Logs vão para stderr — stdout é o canal do protocolo.
   */
  async runStdio(
    input: NodeJS.ReadableStream = process.stdin,
    output: NodeJS.WritableStream = process.stdout,
  ): Promise<void> {
    const lines: ReadlineInterface = createInterface({ input, crlfDelay: Infinity });
    console.error(
      `[${MCP_SERVER_NAME}] MCP stdio pronto (tools: ${MUSE_CONNECTOR_OPERATIONS.length}).`,
    );
    for await (const line of lines) {
      const response = await this.handleLine(line);
      if (response) output.write(`${response}\n`);
    }
  }

  /**
   * Transporte HTTP stateless (POST /mcp com uma mensagem JSON-RPC).
   * Não implementa o fluxo SSE de notificações iniciadas pelo servidor
   * (Streamable HTTP completo); clientes que só enviam pedidos e aguardam
   * a resposta funcionam. Expor só em localhost ou atrás de proxy com auth.
   */
  async runHttp(port: number): Promise<Server> {
    const server = createServer(async (request, response) => {
      try {
        if (request.url === "/" && request.method === "GET") {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              service: MCP_SERVER_NAME,
              version: MCP_SERVER_VERSION,
              transports: ["stdio", "http"],
              mcpEndpoint: "POST /mcp",
            }),
          );
          return;
        }
        if (request.url !== "/mcp" || request.method !== "POST") {
          response.writeHead(request.url === "/mcp" ? 405 : 404, {
            "content-type": "application/json",
          });
          response.end(
            JSON.stringify({
              error:
                request.url === "/mcp"
                  ? "Use POST /mcp com uma mensagem JSON-RPC 2.0."
                  : "Rota desconhecida. Use POST /mcp.",
            }),
          );
          return;
        }
        const body = await readBody(request);
        let message: unknown;
        try {
          message = JSON.parse(body);
        } catch {
          response.writeHead(400, { "content-type": "application/json" });
          response.end(JSON.stringify(rpcError(null, -32700, "Parse error: JSON inválido.")));
          return;
        }
        const result = await this.handleMessage(message);
        if (!result) {
          response.writeHead(202);
          response.end();
          return;
        }
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(result));
      } catch (error) {
        console.error(`[${MCP_SERVER_NAME}] erro HTTP:`, error);
        if (!response.headersSent) {
          response.writeHead(500, { "content-type": "application/json" });
        }
        response.end(JSON.stringify(rpcError(null, -32603, "Internal error. Tente novamente.")));
      }
    });
    await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
    console.error(`[${MCP_SERVER_NAME}] MCP HTTP em http://127.0.0.1:${port}/mcp`);
    return server;
  }

  private async callTool(params: unknown): Promise<Record<string, unknown>> {
    if (!isRecord(params) || typeof params.name !== "string") {
      throw Object.assign(new Error("tools/call exige { name, arguments }."), {
        jsonRpcCode: -32602,
      });
    }
    const name = params.name as string;
    if (!(MUSE_CONNECTOR_OPERATIONS as readonly string[]).includes(name)) {
      throw Object.assign(new Error(`Ferramenta desconhecida: ${name}.`), {
        jsonRpcCode: -32602,
      });
    }
    const operation = name as MuseConnectorOperation;
    const args = isRecord(params.arguments) ? params.arguments : {};
    const { apiKey: callApiKey, ...input } = args;
    const apiKey =
      typeof callApiKey === "string" && callApiKey.trim() ? callApiKey.trim() : this.defaultApiKey;
    try {
      const result = await this.operations.execute(operation, apiKey, input);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        structuredContent: result as Record<string, unknown>,
      };
    } catch (error) {
      // Erro de execução da tool vira resultado com isError (convenção MCP);
      // erros de protocolo continuam como JSON-RPC error em handleMessage.
      const detail = describeOperationError(error);
      console.error(`[${MCP_SERVER_NAME}] ${operation} falhou: ${detail}`);
      return {
        content: [{ type: "text", text: detail }],
        isError: true,
      };
    }
  }
}

function readBody(request: NodeJS.ReadableStream): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

/** Mensagem de erro segura para o cliente: código + mensagem, sem segredos. */
function describeOperationError(error: unknown): string {
  if (error instanceof z.ZodError) {
    const details = error.issues
      .map((issue) => `${issue.path.join(".") || "(entrada)"}: ${issue.message}`)
      .join("; ");
    return `Parâmetros inválidos: ${details}`;
  }
  if (error instanceof MuseConnectorError || error instanceof AuthError) {
    return `[${error.code}] ${error.message}`;
  }
  if (error instanceof Error && "jsonRpcCode" in error) {
    return error.message;
  }
  return "Erro interno ao executar a operação. Tente novamente.";
}
