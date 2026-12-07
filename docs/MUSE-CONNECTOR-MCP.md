# Conector Modo ↔ Muse — servidor MCP

Servidor MCP (Model Context Protocol) do conector Modo ↔ Muse. Expõe as
6 operações do conector como **tools MCP**, reutilizando exatamente a mesma
lógica do REST — sem duplicar regra de negócio.

> Leitura primeiro (v1). Nenhuma tool publica, agenda ou cria conteúdo.
> A única escrita é sinal/feedback de performance. A publicação continua
> pelo conector Instagram do Muse até a Meta liberar a publicação direta.

## Arquitetura

```
Cliente MCP (Muse, Claude Desktop, ...)
  │  JSON-RPC 2.0 — stdio (NDJSON) ou HTTP stateless (POST /mcp)
  ▼
apps/api/src/mcp/muse-connector-mcp-server.ts   (protocolo + transportes)
  │  MuseConnectorMcpServer.handleMessage()
  ▼
apps/api/src/services/muse-connector-operations.ts   (lógica compartilhada)
  │  MuseConnectorOperations.execute()
  ├── MuseConnectorService   (chave modo_muse_ + hash SHA-256, auditoria)
  ├── AuthService            (marca pertence à organização da chave)
  ├── CreativeIntelligenceService / ContentService / SignalService
  ▼
Postgres (DATABASE_URL) ou memória (dev/teste)
```

O REST (`apps/api/src/routes/muse-connector-routes.ts`) usa o mesmo
`MuseConnectorOperations` — mesma autenticação, mesmos escopos, mesma
auditoria, mesmos payloads. A gestão de chaves (criar/listar/revogar) e a
consulta de auditoria continuam só no REST, com sessão de usuário (Bearer).

Implementação mínima do protocolo, sem dependência nova: o SDK oficial
(`@modelcontextprotocol/sdk`) não está no lockfile e o subconjunto usado
aqui (`initialize`, `ping`, `tools/list`, `tools/call`, notificações)
cabe em poucas linhas de JSON-RPC 2.0. Versões de protocolo aceitas:
`2025-03-26` e `2024-11-05` (a do cliente é devolvida quando suportada).

## Tools

| Tool | Escopo exigido | O que faz |
| --- | --- | --- |
| `getBrandProfile` | `modo:read:brand` | Perfil criativo / memória de marca |
| `getWeeklyPlan` | `modo:read:plan` | Recomendações do plano semanal |
| `listApprovedContent` | `modo:read:content:approved` | Conteúdos com status `approved` |
| `getPublicationAnalytics` | `modo:read:analytics` | Resumo de performance |
| `submitSignal` | `modo:write:signal` | Registra sinal de performance de um conteúdo |
| `submitFeedback` | `modo:write:signal` | Registra feedback de recomendação/conteúdo |

Os schemas de entrada são gerados dos mesmos esquemas Zod do REST
(`MUSE_CONNECTOR_OPERATION_INPUT_SCHEMAS`), então validação e
documentação nunca divergem. Cada tool aceita ainda um argumento opcional
`apiKey` (ver Autenticação). O resultado vem em `content[0].text`
(JSON) e, quando o cliente suporta, em `structuredContent`.

Erros de execução (chave inválida, validação, marca inexistente) voltam
como resultado da tool com `isError: true` e texto `[CÓDIGO] mensagem`,
seguindo a convenção MCP. Erros de protocolo (método desconhecido,
JSON inválido) voltam como erro JSON-RPC (`-32601`, `-32700`, ...).

## Autenticação

A chave do conector (`modo_muse_...`, uma por organização) é resolvida
nesta ordem, por chamada:

1. argumento `apiKey` da tool call (tem precedência);
2. variável de ambiente `MODO_MUSE_API_KEY` do processo do servidor.

Recomendado: iniciar o servidor com `MODO_MUSE_API_KEY`, para a chave
não aparecer nos logs de chamadas. A chave **nunca** é registrada em
log — nem em caso de erro. Falha de verificação gera auditoria `denied`
(organização `unknown`); sucesso gera auditoria `ok`, igual ao REST.

Como criar uma chave (precisa de sessão de usuário da organização):

```bash
curl -X POST https://<api>/api/v1/muse-connector/api-keys \
  -H "authorization: Bearer <SESSAO>" \
  -H "content-type: application/json" \
  -d '{"name":"Muse MCP","scopes":["modo:read:brand","modo:read:plan","modo:read:content:approved","modo:read:analytics","modo:write:signal"]}'
```

A chave em texto claro só aparece **uma vez**, na resposta. Depois,
só o hash SHA-256 fica guardado. Revogação e consulta de auditoria:
`POST /api/v1/muse-connector/api-keys/:id/revoke` e
`GET /api/v1/muse-connector/audit`.

## Como rodar

Pré-requisito: dependências instaladas na raiz (`npm install`) e o
pacote `@modo/contracts` compilado (`npm run build --workspace=@modo/contracts`,
feito pelo `postinstall`).

```bash
cd apps/api

# stdio (padrão) — para clientes MCP
MODO_MUSE_API_KEY=modo_muse_... DATABASE_URL=postgres://... npm run mcp

# HTTP stateless em http://127.0.0.1:3101/mcp
MODO_MUSE_API_KEY=modo_muse_... DATABASE_URL=postgres://... npm run mcp:http

# variações
npx tsx src/mcp-server.ts --transport http --port 3200
npx tsx src/mcp-server.ts --help
```

Variáveis de ambiente:

| Variável | Obrigatória | Descrição |
| --- | --- | --- |
| `DATABASE_URL` | não (mas sim em produção) | Postgres da MODO. Sem ele, tudo roda em memória e chaves/dados se perdem no restart. |
| `DATABASE_SSL` | não | `true` quando o Postgres exige SSL. |
| `MODO_MUSE_API_KEY` | não | Chave padrão do servidor (ver Autenticação). |

Em `stdio`, nada pode escrever em `stdout` além do protocolo — todos
os logs vão para `stderr`. O build normal (`npm run build`) gera
`dist/mcp-server.js`, rodável com `node dist/mcp-server.js`.

### Configuração de cliente (exemplo)

```json
{
  "mcpServers": {
    "modo-muse-connector": {
      "command": "npx",
      "args": ["tsx", "/caminho/do/repo/apps/api/src/mcp-server.ts"],
      "env": {
        "DATABASE_URL": "postgres://...",
        "MODO_MUSE_API_KEY": "modo_muse_..."
      }
    }
  }
}
```

Para HTTP, o cliente aponta para `http://127.0.0.1:3101/mcp`.
Sem `MODO_MUSE_API_KEY` no servidor, cada tool call precisa enviar
`apiKey` no argumento.

## Testes

```bash
cd apps/api
npx vitest run src/mcp/muse-connector-mcp-server.test.ts
```

Os testes usam os serviços em memória (sem banco) e cobrem, via
protocolo MCP de verdade:

- `initialize` (versão, `serverInfo`, `capabilities`) e `ping`;
- `tools/list` (6 tools, schemas com `apiKey` opcional);
- `tools/call` de leitura com chave válida e inválida (`isError` +
  `MUSE_KEY_UNAUTHORIZED`), sem chave (`MUSE_KEY_REQUIRED`), com a
  chave padrão do servidor, e com marca desconhecida (`BRAND_NOT_FOUND`);
- `submitSignal` + `submitFeedback` ponta a ponta (o sinal aparece
  depois em `getPublicationAnalytics`);
- auditoria `ok`/`denied` igual à do REST;
- erros JSON-RPC (`-32602` tool desconhecida, `-32601` método
  desconhecido, `-32700` JSON inválido);
- round-trip stdio (NDJSON) com streams, sem vazar logs no stdout;
- HTTP stateless (`POST /mcp`, `GET /mcp` → 405).

## Limitações conhecidas

- **HTTP sem SSE**: o transporte HTTP é stateless (um POST por
  mensagem). Não implementa o fluxo SSE de notificações iniciadas pelo
  servidor do Streamable HTTP — clientes que só enviam pedidos e
  aguardam a resposta funcionam; `GET /mcp` não abre stream.
- **HTTP sem autenticação própria**: a autenticação é por tool call
  (argumento `apiKey` ou `MODO_MUSE_API_KEY` do servidor). Exponha o
  HTTP só em `localhost` ou atrás de um proxy reverso com autenticação.
  O transporte HTTP escuta apenas em `127.0.0.1`.
- **Uma chave por processo**: o servidor usa uma única
  `MODO_MUSE_API_KEY` padrão. Para atender várias organizações, rode
  uma instância por chave (ou informe `apiKey` por chamada).
- **Sem `DATABASE_URL`, tudo é memória**: chaves, marcas, conteúdos e
  auditoria se perdem a cada restart — igual ao REST v1. Não usar em
  produção sem banco.
- **Sem paginação em `tools/list`**: só há 6 tools; `cursor` é ignorado.
- **Sem notificações do servidor**: o servidor não envia
  `notifications/tools/list_changed` nem progresso de execução.
