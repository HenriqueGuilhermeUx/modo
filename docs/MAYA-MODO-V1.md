# Maya dentro da Modo — v1

Assistência conversacional da Modo (Fase 1 do ecossistema Alternative Ventures).
A Maya ajuda o anunciante/criador/operador a usar a Modo — e prepara trabalho
para aprovação em 1 toque. Ela nunca executa sozinha.

## O que ela faz (Nível 1)

- Ensina as features: plano semanal, pedidos de conteúdo, aprovação/revisão,
  Quality Gate, memória da marca, calendário e analytics.
- Explica créditos e planos (Essencial R$97, Presença R$197, Agência R$397;
  trial 7 dias, 3 peças, sem cartão) a partir do saldo real do contexto.
- Sugere pautas a partir da memória da marca (produtos/serviços, prioridades,
  dúvidas frequentes, provas).
- Prepara briefs de peças: o botão "Usar como brief" leva o texto para a tela
  de Criar (`modo.directorPrefill`), onde o usuário revisa e cria no fluxo
  normal — com consumo de créditos e Quality Gate.
- Resume o operacional: peças aguardando aprovação, em produção, aguardando
  revisão, e o saldo de créditos.

## O que ela nunca faz

- Publicar, agendar, aprovar, revisar ou criar peça sozinha. A publicação
  direta depende do Meta App Review (em revisão); hoje é download + post manual.
- Prometer seguidores, vendas ou viralização.
- Tocar em pagamento (só Pix/Woovi; Stripe estacionado) ou conceder crédito.
- Acessar dados de outro produto: uma Maya por produto, sem memória compartilhada.

## Contrato

### Staff — `modo-assistant.mts`

- `GET /.netlify/functions/modo-assistant` → saúde + capabilities.
- `POST /.netlify/functions/modo-assistant` — headers `Authorization: Bearer
  STAFF_MODO_SERVICE_KEY` + `x-modo-workspace-id: <organizationId>`; body
  `{ message, conversationHistory?, context?, correlationId? }`.
- Sem service key → 503 `staff_modo_bridge_not_configured`. Sem workspace →
  400. Contexto de outra organização → 403 `workspace_mismatch`.
- Resposta: `{ ok, response, workspaceId, correlationId, privacyMode:
  'modo_context_only', personalMemoryAccess: false, externalActions: false,
  authorityLevel: 1, usage? }`.
- O gateway `staff-capabilities.mts` conhece a fonte `modo` (auth por
  `STAFF_MODO_SERVICE_KEY`) mas não oferece capability a ela: qualquer pedido
  responde 403 `unsupported_scope`.

### Modo API — `apps/api/src/routes/staff-maya-routes.ts`

- `GET /api/v1/staff/maya/context` — sessão Bearer; contexto só-leitura
  (marcas, saldo, peças pendentes, contagens). Sem sessão → 401.
- `POST /api/v1/staff/maya/chat` — sessão Bearer; `{ message, brandId?,
  conversationHistory? (máx. 12), brandMemory? }`. Repassa para a
  `modo-assistant` com timeout de 30s. Sem bridge configurado → 503
  `staff_modo_bridge_not_configured`. Falha no Staff → 502 genérico.
- `GET /api/v1/staff/maya/health` — sessão + `bridgeConfigured`.

### Web — `apps/web/src/MayaChat.tsx` + `maya-api.ts`

- Card no Diretor (`DirectorWorkspace`), após os banners e antes da memória.
- Sugestões prontas, histórico de 12 mensagens, resumo do operacional e lista
  de peças pendentes. O contexto da marca vem da memória criativa já carregada
  pelo Diretor; nada novo é buscado.

## Envs (só nomes — valores fora do código)

| Onde | Nome | Uso |
|---|---|---|
| Netlify do Staff | `STAFF_MODO_SERVICE_KEY` | Auth da `modo-assistant` + do gateway p/ fonte `modo` |
| Render da Modo API | `STAFF_MODO_SERVICE_KEY` | Mesmo valor do Staff |
| Render da Modo API | `STAFF_MODO_ASSISTANT_URL` | `https://app.smartbots.club/.netlify/functions/modo-assistant` |
| Netlify do Staff | `OPENAI_API_KEY` | Já existe (usado pela `nexoffice-assistant`) |

## Testes

- Staff: `node --test scripts/modo-assistant.test.mjs` (+
  `staff-capabilities.test.mjs` existente).
- Modo API: `npm run typecheck && npm test` em `apps/api` (vitest; inclui
  `staff-maya-routes.test.ts`).

## Pendente (decisão do Henrique, fora desta v1)

- Nível 2 (execução interna autônoma com teto e registro), memória com opt-in,
  voz, rotinas agendadas (briefing/revisão semanal) e Maya no workspace Agência.
