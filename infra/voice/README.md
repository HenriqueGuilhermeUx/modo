# Servidor de voz Kokoro (opcional)

Voz de IA auto-hospedada ([Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) via
[Kokoro-FastAPI](https://github.com/remsky/Kokoro-FastAPI), Apache 2.0), com endpoint
compatível com a OpenAI (`POST /v1/audio/speech`). Atende MODO, SmartBots/Theo e Nexa.

## Quando vale a pena

A voz da OpenAI (`gpt-4o-mini-tts`) custa cerca de US$ 0,015 por minuto e soa melhor em
português. O Kokoro só compensa a partir de ~1.600 minutos de áudio por mês (custo de uma
instância de ~2 GB no Render) ou quando o áudio não puder sair para um provedor externo.

## Deploy no Render

- Tipo: Web Service a partir de imagem: `ghcr.io/remsky/kokoro-fastapi-cpu:<versão>`
  (fixe uma versão; não use `latest` em produção).
- Plano: pelo menos 2 GB de RAM.
- Porta: `8880`. Health check: `/health`.
- Proteja com uma chave: coloque o serviço como **privado** (só rede interna do Render) ou
  na frente de um proxy que exija `Authorization: Bearer <KOKORO_TTS_API_KEY>`.

## Vozes em português do Brasil

`pf_dora` (feminina), `pm_alex` e `pm_santa` (masculinas). Teste antes de usar com cliente.

## Ligar em cada produto

| Produto | Variáveis |
|---|---|
| MODO (vídeos) | `VIDEO_VOICE_PROVIDER=kokoro`, `KOKORO_TTS_URL`, `KOKORO_TTS_VOICE` |
| SmartBots / Theo | `SMARTBOT_TTS_PROVIDER=kokoro`, `KOKORO_TTS_URL` |
| Nexa (Maya/Theo no app) | `NEXA_TTS_PROVIDER=kokoro`, `KOKORO_TTS_URL` |

Se o Kokoro cair, todos voltam sozinhos para a OpenAI.
