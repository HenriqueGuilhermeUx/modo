# Google Ads — Ativação de campanhas v1 (Modo direto)

Status: **implementado em branch, não publicado, sem gasto**. Tudo que esta
versão cria no Google Ads nasce **PAUSED**. Não existe chamada de
ativar/retomar (`ENABLED`) em lugar nenhum do código.

Escopo: **só Modo direto**. A ponte NexOffice ficou fora desta versão por
decisão do Henrique — nenhum endpoint, health ou teste da ponte foi tocado.

## O que mudou

- `GoogleAdsService.createPausedSearchCampaign()` — cria, em sequência, via
  API REST v25 (`:mutate`): `CampaignBudget` → `Campaign` → `AdGroup` →
  `AdGroupAd` (Responsive Search Ad). Opcionalmente, palavras-chave do plano
  (`adGroupCriteria:mutate`).
- `MediaCampaignService.activate()` — gates, idempotência e persistência.
- Endpoint: `POST /api/v1/media-campaigns/:id/activate` (Modo direto,
  Bearer auth).
- Gate: `GOOGLE_ADS_ACTIVATION_ENABLED` (default `false`).
  `GET /api/v1/media-campaigns/health` reporta
  `activation: "disabled" | "test_gated"` e nunca liga a ativação
  incondicionalmente. O readiness do Google Ads
  (`GET /api/v1/google-ads/readiness`) continua reportando
  `externalCampaignActivation: false` até o gate ser habilitado no ambiente.

## Gates de ativação (todos obrigatórios)

1. `GOOGLE_ADS_ACTIVATION_ENABLED=true` no ambiente (senão 503).
2. Campanha em `ready` (draft → review → ready).
3. Aprovação registrada: `review.approved=true` com `approvedAt`.
4. Corpo com `confirmActivation: true` (senão 400).
5. Conta Google Ads conectada para aquele owner (OAuth + conta selecionada).
6. `monthlyBudget > 0` e `<= GOOGLE_ADS_ACTIVATION_MONTHLY_CAP_BRL`
   (default **R$500**; nunca suba sem medir custo real).
7. URL final válida (`finalUrl` no corpo ou `plan.finalUrl`/`plan.landingUrl`).

## Idempotência

Mesma campanha + mesmo `approvalId` (default: `approvedAt`) retorna os
resource names já gravados com `alreadyActivated: true`, sem criar nada de
novo no Google. Outro `approvalId` numa campanha já ativada é rejeitado
(`ALREADY_ACTIVATED`, 409). Os resource names ficam em
`media_campaign_drafts.activation` (jsonb) e cada tentativa vai para
`media_campaign_activation_log`.

## Exemplo

```http
POST /api/v1/media-campaigns/:id/activate
Authorization: Bearer <token>
Content-Type: application/json

{
  "confirmActivation": true,
  "approvalId": "approval-2026-12-08",
  "finalUrl": "https://exemplo.com.br/landing",
  "headlines": ["Gestão sem planilha", "Sua empresa organizada", "Fale com a gente"],
  "descriptions": ["Conheça a oferta e fale com a nossa equipe.", "Atendimento e proposta sem compromisso."],
  "keywords": ["gestão empresarial", "erp para pequenas empresas"]
}
```

Resposta (200, campanha continua `ready` no Modo; no Google, tudo PAUSED):

```json
{
  "id": "<campaign-id>",
  "status": "ready",
  "monthlyBudget": 300,
  "activation": {
    "status": "activated",
    "approvalId": "approval-2026-12-08",
    "customerId": "1234567890",
    "budgetResourceName": "customers/1234567890/campaignBudgets/1",
    "campaignResourceName": "customers/1234567890/campaigns/2",
    "adGroupResourceName": "customers/1234567890/adGroups/3",
    "adResourceName": "customers/1234567890/adGroupAds/4",
    "keywordResourceNames": ["customers/1234567890/adGroupCriteria/5"],
    "dailyBudgetMicros": 10000000,
    "monthlyBudget": 300,
    "activatedAt": "2026-12-08T..."
  }
}
```

Orçamento: o Google trabalha com **orçamento diário em micros**
(1 BRL = 1.000.000 micros). A v1 converte `mensal / 30` em diário
(ex.: R$300/mês → R$10/dia → `10_000_000` micros).

## O que o Henrique ainda precisa fazer (não dá pra automatizar)

### 1. Google Cloud Console — projeto e API

1. Criar/selecionar o projeto no Google Cloud Console.
2. Habilitar a **Google Ads API** (APIs & Services → Library).
3. Criar credenciais OAuth 2.0 do tipo **Web application**.

### 2. OAuth client — registrar a redirect URI do Modo direto

Registrar no OAuth client (senão `redirect_uri_mismatch`):

- `https://modo-api-3m10.onrender.com/api/v1/media-connections/google_ads/oauth/callback`

Essa é a URI do fluxo direto da Modo, configurável via
`GOOGLE_ADS_MODO_REDIRECT_URI` (o código já traz essa URL como default).

### 3. Developer token e nível de acesso

1. No Google Ads, abrir **API Center** (conta de administrador/MCC) e pedir
   o **developer token**. Ele começa no nível **Test**.
2. Níveis de acesso da API:
   - **Test** — só contas de teste, 15.000 ops/dia.
   - **Explorer** — teste + produção, 2.880 ops de produção/dia.
   - **Basic** — 15.000 ops/dia.
   - **Standard** — ilimitado.
3. O developer token **continua obrigatório na v25** em todas as chamadas
   (header `developer-token`, junto com `Authorization: Bearer`). O código
   já o enviava e a v1 manteve isso — não foi descontinuado.
4. Se a conta operada estiver sob um MCC, configure também
   `GOOGLE_ADS_LOGIN_CUSTOMER_ID` (só dígitos, id do MCC). Sem MCC, deixe
   vazio: o `login-customer-id` só é enviado quando configurado.

### 4. Variáveis no Render (API do Modo) — sem colar segredo em chat

| Variável | Valor |
|---|---|
| `GOOGLE_ADS_CLIENT_ID` | Client ID do OAuth client |
| `GOOGLE_ADS_CLIENT_SECRET` | Client secret do OAuth client |
| `GOOGLE_ADS_MODO_REDIRECT_URI` | Callback direto (ver item 2) |
| `GOOGLE_ADS_TOKEN_ENCRYPTION_SECRET` | Segredo novo, só no Render, para criptografar o refresh token |
| `GOOGLE_ADS_DEVELOPER_TOKEN` | Developer token (ainda obrigatório na v25) |
| `GOOGLE_ADS_LOGIN_CUSTOMER_ID` | Opcional, só com MCC |
| `GOOGLE_ADS_ACTIVATION_ENABLED` | `false` até o teste com conta de teste passar; depois `true` |
| `GOOGLE_ADS_ACTIVATION_MONTHLY_CAP_BRL` | Default `500`; não subir sem medir custo |

## Por que o readiness hoje é `configured: false`

`GET /api/v1/google-ads/readiness` retorna `configured: false` porque
nenhuma dessas variáveis existe no ambiente de produção hoje
(`GOOGLE_ADS_CLIENT_ID`, `GOOGLE_ADS_CLIENT_SECRET`,
`GOOGLE_ADS_TOKEN_ENCRYPTION_SECRET`). Sem elas, o `prepare()` nem gera a
URL de autorização — é o comportamento esperado, não um bug. Depois de
configurar as envs, `configured` vira `true`, mas
`externalCampaignActivation` continua `false` até
`GOOGLE_ADS_ACTIVATION_ENABLED=true`.

## Como testar (sem gastar nada)

1. **Conta de teste primeiro.** Criar uma Google Ads **test account** (via
   API Center / conta de teste) e conectar no Modo com ela, com o developer
   token em nível Test. Contas de teste não veiculam nem gastam.
2. Com `GOOGLE_ADS_ACTIVATION_ENABLED=true` em staging, criar projeto →
   campanha (draft → review → ready, `approved: true`) → `POST .../activate`
   com `confirmActivation: true` e orçamento pequeno (ex.: R$100/mês).
3. Conferir no Google Ads (conta de teste) que budget, campanha, grupo e
   anúncio existem e estão **PAUSED**, e que uma segunda ativação com o
   mesmo `approvalId` retorna `alreadyActivated: true` sem duplicar.
4. Só depois, com o nível de acesso em **Explorer/Basic**, repetir com uma
   conta real — ainda PAUSED, orçamento pequeno — e habilitar manualmente
   no painel do Google Ads, fora da API, depois de revisar o anúncio.

## Detalhes da API v25 que afetam o plano

- Endpoints REST: `POST /v25/customers/{id}/campaignBudgets:mutate`,
  `campaigns:mutate`, `adGroups:mutate`, `adGroupAds:mutate`,
  `adGroupCriteria:mutate`. Cada `operations[].create` retorna
  `results[].resourceName`.
- Criação de campanha exige estratégia de lance (`manualCpc: {}`),
  `networkSettings`, `campaignBudget` e, na v25,
  `containsEuPoliticalAdvertising` (`DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING`
  — o campo é obrigatório mesmo fora da UE).
- Anúncio responsivo (RSA): mínimo **3 títulos** (até 30 caracteres cada) e
  **2 descrições** (até 90), `finalUrls` obrigatório. Títulos/descrições
  duplicados falham com `AssetError.DUPLICATE_ASSET`.
- A v1 **não cria palavras-chave por conta própria** — só as do plano. Uma
  campanha Search sem palavra-chave não veicula; isso é intencional e deve
  ser resolvido antes de habilitar manualmente.
- `login-customer-id` só é necessário via MCC; o id da URL é sempre a conta
  cliente selecionada no OAuth.
- O escopo OAuth `https://www.googleapis.com/auth/adwords` é sensível e a
  tela de consentimento em modo de teste limita quem pode autorizar — para
  clientes externos, a verificação do app OAuth precisa ser concluída.
