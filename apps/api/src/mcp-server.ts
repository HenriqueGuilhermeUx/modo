import "dotenv/config";
import { AuthService } from "./services/auth-service.js";
import { MuseConnectorOperations } from "./services/muse-connector-operations.js";
import { MCP_SERVER_NAME, MuseConnectorMcpServer } from "./mcp/muse-connector-mcp-server.js";

/**
 * Servidor MCP do conector Modo ↔ Muse — ponto de entrada.
 *
 * Uso:
 *   npm run mcp                 # stdio (padrão; para clientes MCP)
 *   npm run mcp:http            # HTTP stateless em http://127.0.0.1:3101/mcp
 *   npm run mcp -- --transport http --port 3200
 *
 * Variáveis de ambiente:
 *   DATABASE_URL        Postgres da MODO (sem ele, memória — dev/teste).
 *   DATABASE_SSL        "true" quando o Postgres exige SSL.
 *   MODO_MUSE_API_KEY   chave do conector (modo_muse_...) usada quando a
 *                       tool call não informa `apiKey`. Sem ela, cada
 *                       chamada precisa enviar a chave no argumento.
 *
 * Em stdio, NADA pode escrever em stdout além do protocolo JSON-RPC —
 * por isso todos os logs vão para stderr.
 */

function parseArgs(argv: string[]): { transport: "stdio" | "http"; port: number } {
  let transport: "stdio" | "http" = "stdio";
  let port = 3101;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--transport" && argv[i + 1]) {
      const value = argv[++i];
      if (value !== "stdio" && value !== "http") {
        throw new Error(`Transporte inválido: ${value}. Use stdio ou http.`);
      }
      transport = value;
    } else if (argv[i] === "--port" && argv[i + 1]) {
      port = Number(argv[++i]);
      if (!Number.isInteger(port) || port <= 0 || port > 65535) {
        throw new Error(`Porta inválida: ${argv[i]}.`);
      }
    } else if (argv[i] === "--help" || argv[i] === "-h") {
      console.error(
        `Uso: tsx src/mcp-server.ts [--transport stdio|http] [--port <porta>]\n` +
          `Env: DATABASE_URL, DATABASE_SSL, MODO_MUSE_API_KEY`,
      );
      process.exit(0);
    }
  }
  return { transport, port };
}

function booleanFromEnv(value: string | undefined): boolean {
  return ["true", "1", "yes", "on"].includes((value ?? "").trim().toLowerCase());
}

const { transport, port } = parseArgs(process.argv.slice(2));
const databaseUrl = process.env.DATABASE_URL?.trim() || undefined;
const databaseSsl = booleanFromEnv(process.env.DATABASE_SSL);
const defaultApiKey = process.env.MODO_MUSE_API_KEY?.trim() || undefined;

if (!databaseUrl) {
  console.error(
    `[${MCP_SERVER_NAME}] sem DATABASE_URL: rodando em memória (chaves e dados se perdem no restart). Não usar em produção assim.`,
  );
}
if (!defaultApiKey) {
  console.error(
    `[${MCP_SERVER_NAME}] sem MODO_MUSE_API_KEY: cada tool call precisa enviar a chave no argumento apiKey.`,
  );
}

const auth = new AuthService({ databaseUrl, databaseSsl });
const operations = new MuseConnectorOperations({ auth, databaseUrl, databaseSsl });
await operations.initialize();
const server = new MuseConnectorMcpServer({ operations, defaultApiKey });

let closing = false;
async function shutdown(signal: string): Promise<void> {
  if (closing) return;
  closing = true;
  console.error(`[${MCP_SERVER_NAME}] ${signal}: encerrando...`);
  await operations.close();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

if (transport === "http") {
  await server.runHttp(port);
} else {
  await server.runStdio();
  await operations.close();
}
