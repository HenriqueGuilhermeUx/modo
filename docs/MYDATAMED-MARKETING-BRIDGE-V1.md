# Bridge MyDataMed — marketing v1 (Fase 1 do ecossistema)

Bridge do portal MyDataMed no Modo, espelhando o padrão do bridge NexOffice
(`apps/api/src/routes/nexoffice-marketing-routes.ts`): mesma auth por chave +
workspace, mesmo fluxo de drafts (draft → review → ready), só-proposta.

## Contrato

- Base: `/api/v1/internal/mydatamed/marketing/v1`
- Auth (todos os endpoints): headers `x-mydatamed-key` + `x-mydatamed-workspace-id`
  (comparação em tempo constante, como no NexOffice).
  - Sem `MYDATAMED_SERVICE_KEY` configurada: `503 bridge_not_configured`
  - Chave errada: `401 unauthorized`
  - Sem workspace: `400 workspace_required`
- Escopo: um workspace MyDataMed vira uma organização Modo
  (`mydatamed-<workspace-id>`). Workspaces não enxergam os drafts uns dos outros
  (listagem vazia + `404` em leitura cruzada).

## Endpoints

| Método | Rota | Descrição |
|---|---|---|
| GET | `/health` | Status do bridge, capabilities e governança |
| GET | `/content/drafts` | Lista drafts do workspace |
| GET | `/content/drafts/:id` | Lê um draft do workspace |
| POST | `/content/drafts` | Cria um draft (gera em background, sem cobrar créditos) |
| POST | `/content/drafts/:id/approve` | Aprova um draft (exige aprovação explícita do cliente) |

Capabilities declaradas no health: `content.drafts.read`, `content.drafts.create`.
Workflow: `["draft", "review", "ready"]`.

## Governança (idêntica ao NexOffice)

- `billingMode: "mydatamed_entitlement"`, `modoCreditsCharged: 0` — o portal não
  consome créditos Modo por draft.
- `publishing: false`, `externalPublication: false` — **não há publicação**.
  A publicação no Instagram continua manual (download da peça) até o Meta App
  Review; nada aqui publica, agenda ou ativa campanha.
- `externalCampaignActivation: false`, `externalProspectingOutreach: false`.
- `readyRequirements: ["explicit_client_approval", "authorized_media_account"]`.

## Configuração pendente (fora desta PR)

A env **`MYDATAMED_SERVICE_KEY`** precisa ser criada depois — só o nome, nenhum
valor nesta PR:

1. No Render (serviço `modo-api`): criar a variável `MYDATAMED_SERVICE_KEY`
   com um valor secreto gerado na hora (não versionar, não colar em chat).
2. No portal MyDataMed: configurar a **mesma** chave como `MYDATAMED_SERVICE_KEY`
   no cliente que chama este bridge.

Enquanto a chave não existir, o bridge responde `503 bridge_not_configured` e
nada muda no comportamento atual do Modo.

## Escopo deliberado

Só a superfície de content drafts foi espelhada nesta fase — é a única que o
portal MyDataMed precisa para a Fase 1 (criar peças via API, com aprovação).
Demanda, ads, campanhas, prospecção e radar existem no bridge NexOffice e podem
ser adicionados depois seguindo o mesmo padrão, quando (e se) o portal precisar.
