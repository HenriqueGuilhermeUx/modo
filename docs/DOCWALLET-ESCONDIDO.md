# DocWallet escondido no Modo (frente D, 11/12/2026)

Decisao do Henrique: quem paga o produto usa documentos/assinaturas por dentro,
sem marca DocWallet gritante, **com limites por plano do produto de origem**.

## Estado

- Esta PR e **aditiva e desligada por padrao** (`DOCWALLET_HIDDEN_ENABLED` != `true`
  = nenhuma chamada de rede, nenhuma mudanca de fluxo atual).
- Contrato reconciliado (rodada 2) com a PR draft docwallet-backend #41
  (ainda nao mergeada/live; flag backend desligada). Ver contrato real abaixo.
- Assinatura: texto canonico ou PDF real (pdf_base64) no backend #41.
- Casos de uso: contrato de cliente/freelancer/termo de uso de imagem.

## Limites propostos por plano (mensal, por workspace)

| Plano | Preco/mes | Docs ativos | Assin. eletronicas | Assin. ICP | Custo Lacuna max (R$ 0,50/ICP) | % do preco |
|---|---|---|---|---|---|---|
| essencial | R$ 97 | 100 | 10 | 3 | R$ 1.50 | 1.5% |
| presenca | R$ 197 | 500 | 30 | 10 | R$ 5.00 | 2.5% |
| agencia | R$ 397 | 2000 | 100 | 30 | R$ 15.00 | 3.8% |

Justificativa: assinatura eletronica tem custo marginal ~zero (OTP/e-mail); o custo
variavel real e ICP/Lacuna. Teto de ICP dimensionado para o custo maximo ficar
entre ~1,5% e ~5% do preco do plano (feature escondida, nao e o produto principal;
no DocWallet standalone a franquia chega a 10-15%). Excedente: pacote +10 ICP
R$ 9,90 (preco ja existente no DocWallet) ou upgrade de plano. Aviso em 80%.
Pre-checagem local por plano; backend #41 impoe teto agregado da conta (ver pendencia).


## Contrato REAL (docwallet-backend PR #41, dw_service_api.py) — rodada 2

Reconciliado em 11/12/2026 contra a branch `draft/docwallet-tinindo-backend-p0p1`.
Backend nasce com `DOCWALLET_SERVICE_API_ENABLED=false` (rotas 404, nenhuma
tabela criada). Cliente segue desligado por `DOCWALLET_HIDDEN_ENABLED`.

```
Auth: Authorization: Bearer dwsk_<prefix>.<segredo>  (escopos por chave:
  documents:write/read, signatures:write/read, usage:write/read)
  NAO existe X-DocWallet-Product — produto vem da conta da chave.

POST /api/service/v1/documents   (documents:write)  SO guarda, nao assina
  { title, content_text XOR pdf_base64, filename?, external_ref? }
  -> 201 { success, document:{id,title,filename,sha256,sizeBytes,externalRef} }
GET  /api/service/v1/documents/:id        (documents:read; sem lista)
POST /api/service/v1/signatures  (signatures:write; /contracts e alias)
  { title, content XOR pdf_base64, filename?,
    parties[{name,email?,phone?}], signature_mode: electronic|icp }
  -> 201 { success, signature:{id,title,status,mode,source,parties[{id,name,email,url}]} }
GET  /api/service/v1/signatures/:id       (signatures:read)
GET  /api/service/v1/usage                (usage:read; SEM query, periodo corrente)
  -> { success, product, originPlan, period, usage:{documents,signatures,icp,whatsapp}, quotas }
POST /api/service/v1/usage/events         (usage:write) { kind, n? }

Erros: 404 flag backend off | 401 chave invalida/expirada | 403 escopo/conta
  inativa | 402 {code:"service_quota",limit:{kind,limit,used}} |
  409 Idempotency-Key com outro payload | 400 validacao | 413 >25MB (doc)
Idempotencia: header Idempotency-Key (<=180, por conta, SEM separar rota no
  backend; cliente usa "<produto>:document|signature:<externalRef>").
  Replay mesmo payload = resposta gravada (201); payload diferente = 409.
Quota: por CONTA de servico e mes (documents/signatures/icp/whatsapp),
  defaults por origin_plan (free/pro/team/plus/business/partner) com override
  `quotas` no provisionamento. NAO e por workspace nem por plan_code do
  payload (campos kind/file_base64/workspace_ref/user_ref/plan_code do
  contrato proposto sao ignorados pelo backend e nao sao mais enviados).
Webhook: SOMENTE signature.completed (sem declined/expired/document.created)
  POST <webhook_url da conta>  headers X-DocWallet-Signature: t=<unix>,v1=<HMAC
  de "t.rawBody"> (janela 300s), X-DocWallet-Event-Id
  payload { eventId:"signature.completed:<id>", type, product,
            signature:{id,title,status,finalHash,completedAt} } (sem external_ref)
  Retry/backoff via cron `flask service-webhooks`; receptor dedup por eventId
  e responde 2xx. Segredo derivado no backend, entregue 1x na criacao da conta.
```

### Divergencias proposto (frente D) x real (#41) corrigidas no cliente
1. Uma chamada documento+assinatura -> duas chamadas separadas.
2. `file_base64` -> `pdf_base64`; texto de assinatura e `content`, nao `content_text`.
3. Header `X-DocWallet-Product` removido; chave e `dwsk_...` com escopos.
4. `402 quota_exceeded` -> `402 code:"service_quota"` (+ `limit`).
5. Usage com `?workspace_ref=&period=` -> sem query, agregado da conta.
6. Webhook 4 eventos + external_ref -> so `signature.completed` + `eventId`.
7. Quota por workspace/plano -> quota agregada da conta (ver pendencia abaixo).

### Pendencia estrutural antes de ligar (decisao Henrique/frente A)
Os limites por plano/workspace da tabela acima NAO sao impostos pelo backend
#41: uma conta por produto = teto unico agregado. Opcoes: (a) provisionar
1 conta+chave por workspace com `quotas` do plano; (b) backend ganhar
workspace_ref na medicao; (c) aceitar teto agregado + pre-checagem local.
Sem isso, nao ligar em producao com promessa de franquia por workspace.
Tambem confirmar: `signature_mode:"icp"` no backend hoje so mede quota ICP;
a assinatura ICP/Lacuna de fato depende do fluxo do dono — nao prometer ICP
ao cliente final sem teste ponta a ponta.


## Envs novas (so nomes; valores fora do repo)

- `DOCWALLET_HIDDEN_ENABLED` (server; default desligado)
- `DOCWALLET_BASE_URL`, `DOCWALLET_API_KEY`, `DOCWALLET_WEBHOOK_SECRET` (server-only)
- Flag de UI quando houver: ver `.env.example` (prefixo publico, so liga a tela).

## Checklist Henrique / ordem de ligacao

1. Merge/deploy da PR #41 do docwallet-backend + resolver quota por workspace (abaixo).
2. Emitir a chave do produto `modo` e o segredo de webhook; cadastrar nos dois lados.
3. Ligar `DOCWALLET_HIDDEN_ENABLED=true` primeiro em staging/preview, 1 workspace piloto.
4. Testar: documento eletronico, ICP (1 assinatura real), webhook, estouro de quota.
5. So depois ligar em producao e anunciar dentro do produto (PDF real so apos
   teste ponta a ponta; ICP idem).

## Especifico Modo

- Rotas **registradas** no `server.ts` (rodada 2) atras de flag (off=503 sem
  auth/banco/rede) + auth de sessao real: organizacao/plano vem da sessao
  (AuthService+BillingService), nunca do corpo. Mapeamento PlanSlug->franquia:
  trial/start=essencial, presenca=presenca, pro/business=agencia (confirmar).
- UI minima segue NAO montada (montar so no workspace autenticado, nao na landing).
- Plano Agencia: franquia por workspace da agencia, com sub-limite sugerido de
  1/3 por marca/cliente para um cliente nao consumir a franquia inteira.
- Nada de publicacao/Instagram envolvido; documento e so contrato/termo.

## Rodada 3 (11/12/2026) — contrato novo do backend #41 (frente A em paralelo)

- `POST /api/service/v1/documents` e `/signatures` agora enviam
  `workspace_ref` (prefixado pelo produto, derivado SO da sessao no
  servidor — id interno, sem PII) e `workspace_limits`
  `{documents, electronic_signatures, icp_signatures}` derivados da tabela
  do plano de origem resolvido no servidor. Browser nunca manda
  workspace/limites (campos do corpo sao ignorados/nao lidos).
- `402 service_quota` novo `{scope:"workspace"|"account", metric, limit,
  used, workspace_ref, period}`: cliente expoe `quota` e mensagem clara
  (workspace = franquia do plano acabou, upgrade/proximo mes; account =
  limite geral do servico, suporte/proximo periodo). Formato legado
  `limit{kind}` continua aceito na leitura.
- `GET /api/service/v1/usage?workspace_ref=&period=YYYY-MM` (sem
  workspace = agregado da conta).
- `signature_mode:"icp"` exige `pdf_base64`: recusado localmente (UI +
  servidor + nucleo) sem rede; texto so na eletronica.
- Webhook: so `signature.completed`, HMAC `t.rawBody`
  (`X-DocWallet-Signature`), `X-DocWallet-Event-Id` conferido com o
  payload, dedupe persistente por eventId (insert unique; replay = 200
  sem reprocessar; store indisponivel = 503 p/ retry, nunca 200 sem
  dedupe). Tabela SQL incluida na PR, NAO aplicada.
- Flags seguem DESLIGADAS; nada mergeado/publicado nesta rodada. Ordem de
  merge: #41 -> rebase #40 -> #31 -> #32 -> escondidos. Flags/chaves/SQL
  so pos merge+deploy+staging (1 workspace piloto, teste real completo).

- Modo: workspace = organizacao da sessao (`modo:<org_id>`), plano do
  billing. Mapeamento confirmado no codigo (PublicPlanSlug/
  BillingWorkspace): Essencial=`start` 100/10/3, Presenca=`presenca`
  500/30/10, Agencia=`agency_professional` 2000/100/30 (legados
  pro/business/agency_studio/agency na mesma franquia); `trial` sem
  franquia. UI autenticada montada no BillingWorkspace (flag
  `VITE_DOCWALLET_HIDDEN_ENABLED` off = invisivel) + `GET
  /api/v1/documents/status` (flag off = 503). Dedupe em
  `docwallet_webhook_events` no Postgres do Modo (SQL nao aplicado).
