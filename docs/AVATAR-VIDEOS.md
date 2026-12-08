# Vídeos de avatar na Modo

Vídeo curto vertical (9:16, ~45 s) com um apresentador de estoque falando o
roteiro aprovado, com legenda queimada e o selo **"Vídeo feito com IA"**.
O vídeo nasce de um roteiro aprovado em 2 passos (roteiro → vídeo) e nunca
promete views, viralização ou leads: é um formato de conteúdo, não um
resultado garantido.

## Cotas por plano

| Plano | Vídeos de avatar/mês | Base da cota |
| --- | --- | --- |
| Trial | 0 | — |
| Essencial (start) | 1 | por organização |
| Presença (presenca) | 2 | por organização |
| Pro | 1 | por organização |
| Business | 2 | por organização |
| Agência (agency_professional) | 1 | **por marca** |
| Agência Studio | 1 | por marca |
| Agência | 1 | por marca |

- A cota é do **mês-calendário (UTC)** e só conta o vídeo de fato gerado
  (`render_count > 0`). Rascunho, roteiro aprovado sem gerar e render com
  falha não consomem a cota.
- Quando a cota acaba, o render consome primeiro um **crédito de pacote
  avulso** válido e, se não houver, devolve `402 AVATAR_QUOTA_EXCEEDED` com
  o preço do vídeo extra (**R$ 19**). O checkout do extra ainda não existe:
  hoje o cliente compra um pacote avulso (ver abaixo).
- **Re-render:** 1 grátis por vídeo. O 2º re-render devolve
  `402 AVATAR_RERENDER_PAID_REQUIRED` (**R$ 9**); o checkout ainda não
  existe.

## Pacotes avulsos

| Pacote | Preço | Vídeos | Validade |
| --- | --- | --- | --- |
| `avatar_pack_1` | R$ 29 | 1 | 30 dias |
| `avatar_pack_5` | R$ 119 | 5 | 90 dias |
| `avatar_pack_10` | R$ 199 | 10 | 90 dias |
| `avatar_pack_30` | R$ 499 | 30 | 180 dias |

- O crédito expira na data de validade e não é reembolsável depois de usado.
- **A concessão de pacote não é self-service:** não existe rota pública de
  "comprar e ganhar crédito". O crédito só entra via webhook de pagamento
  (Woovi/Stripe) ou via admin — é preciso ligar a venda do pacote ao
  `grantPack` quando o checkout existir.
- Custo estimado por vídeo (HeyGen Avatar III, pay-as-you-go, US$ 0,99/min):
  ~US$ 0,74 (~R$ 4,20) por vídeo de 45 s; ~R$ 5–7 com legenda e acabamento.
  Margem dos pacotes: ~64–79% sobre o custo de geração.

## Provider HeyGen

- `apps/api/src/providers/heygen-avatar-provider.ts` — API v2
  (`POST /v2/video/generate` + polling de status), Avatar III
  (foto/studio), 720×1280, legenda embutida (`caption: true`), voz em
  pt-BR (`pt-BR`).
- A chave vem só de variável de ambiente: **`HEYGEN_API_KEY`**. Sem ela, o
  serviço fica **desabilitado com aviso claro** (`503
  AVATAR_PROVIDER_UNAVAILABLE`) — nunca falha silencioso e nunca gera vídeo
  falso.
- O mapeamento apresentador → avatar de estoque vem de
  **`HEYGEN_AVATAR_IDS_JSON`** (JSON `{"ana-35": "<id>", ...}`). Apresentador
  sem mapeamento devolve `503 AVATAR_PRESENTER_NOT_CONFIGURED`.
- Sem chave real, nenhum teste chama a HeyGen: os testes usam `fetch`
  mockado (provider) e provider fake (serviço).

## Apresentadores (biblioteca fixa)

6 apresentadores de estoque, mesma cara/voz sempre. **Sem clone do dono
nesta fase** (clone só numa v2, com consentimento expresso por escrito).

| ID | Nome | Perfil |
| --- | --- | --- |
| `ana-35` | Ana | Mulher, 35, tom acolhedor |
| `carla-45` | Carla | Mulher, 45, tom de autoridade |
| `beatriz-28` | Beatriz | Mulher, 28, tom jovem e direto |
| `rafael-40` | Rafael | Homem, 40, tom de autoridade |
| `diego-32` | Diego | Homem, 32, tom jovem e direto |
| `marcos-50` | Marcos | Homem, 50, tom experiente e calmo |

A marca escolhe 1 apresentador por vídeo; o padrão é `ana-35`.

## Fluxo de aprovação (2 passos)

1. **Roteiro** — `POST /api/v1/avatar-videos` cria o vídeo como
   `script_draft` (o roteiro passa pelas travas de nicho na criação).
   `POST /:id/approve-script` → `script_approved`.
2. **Vídeo** — `POST /:id/render` gera o vídeo (`video_ready`).
   `POST /:id/approve-video` → `video_approved`.
   `POST /:id/deliver` → `delivered`.
3. `POST /:id/rerender` gera de novo (1 grátis). `POST /:id/cancel`
   cancela um rascunho/aprovado.

Rotas (todas com sessão + assinatura ativa):

| Rota | Descrição |
| --- | --- |
| `GET /api/v1/avatar-videos/presenters` | Biblioteca de apresentadores |
| `GET /api/v1/avatar-videos/packs` | Pacotes avulsos e créditos da org |
| `GET /api/v1/avatar-videos/quota?brandId=&plan=` | Cota do mês |
| `GET /api/v1/avatar-videos` | Lista vídeos da org |
| `POST /api/v1/avatar-videos` | Cria roteiro (`script_draft`) |
| `GET /api/v1/avatar-videos/:id` | Detalhe |
| `POST /api/v1/avatar-videos/:id/approve-script` | Aprova o roteiro |
| `POST /api/v1/avatar-videos/:id/render` | Gera o vídeo |
| `POST /api/v1/avatar-videos/:id/rerender` | Gera de novo |
| `POST /api/v1/avatar-videos/:id/approve-video` | Aprova o vídeo |
| `POST /api/v1/avatar-videos/:id/deliver` | Marca como entregue |
| `POST /api/v1/avatar-videos/:id/cancel` | Cancela |

## Selo de IA e travas por nicho

- Toda legenda devolvida pela API já vem com **"Vídeo feito com IA"**
  (o selo é acrescentado na leitura, não precisa estar no texto salvo).
  O vídeo gerado pede legenda embutida à HeyGen; o selo queimado no vídeo
  depende do template de render — validar no primeiro teste real.
- As travas reutilizam `packages/contracts/src/professional-ethics.ts`:
  bloqueiam promessa de resultado, captação indevida, preço na advocacia e
  "antes e depois" na saúde, e **exigem o registro na legenda**
  (CRM na medicina, CRO na odontologia, OAB na advocacia).
  Roteiro bloqueado devolve `409 AVATAR_SCRIPT_BLOCKED` ou
  `409 AVATAR_REGISTRY_REQUIRED`, com o motivo em português.
- Nenhum texto da UI ou do site promete views, viralização ou leads.

## Configuração (Render)

```env
HEYGEN_API_KEY=            # chave da HeyGen (sync: false, nunca no repo)
HEYGEN_AVATAR_IDS_JSON=    # {"ana-35":"<id>","carla-45":"<id>",...}
```

Sem as duas, o endpoint responde `503` com o motivo — a funcionalidade
fica visível como "em breve", não quebra nada.

## O que falta para ir ao ar

1. Criar a conta HeyGen (Creator, US$ 29/mês) e mapear os 6 avatares de
   estoque no painel; cadastrar `HEYGEN_API_KEY` e
   `HEYGEN_AVATAR_IDS_JSON` no Render.
2. Gerar 1 vídeo real de teste e conferir: legenda queimada, selo de IA
   visível, áudio pt-BR, 9:16.
3. Ligar a venda dos pacotes avulsos ao `grantPack` (webhook Woovi/Stripe)
   e o checkout do vídeo extra (R$ 19) e do re-render extra (R$ 9).
4. Validar com Postgres real (hoje os testes rodam em memória).

