/**
 * Provider de vídeo de avatar via HeyGen API (pay-as-you-go, Avatar III).
 *
 * Custo de referência (pesquisa 07/12/2026, re-checar na página da HeyGen
 * antes de fechar preço): Avatar III foto/stúdio US$ 0,99/min, cobrado por
 * segundo. Um vídeo de 45 s custa ~US$ 0,74 de geração (~R$ 4,20).
 *
 * A chave vem da variável de ambiente HEYGEN_API_KEY e nunca vai para o
 * código, o chat ou o repositório. Sem chave, o provider não é criado e o
 * serviço de avatar responde 503 com aviso claro — nunca falha silencioso.
 *
 * O `fetch` é injetável para os testes (nenhum teste chama a HeyGen de verdade).
 * O payload segue a API v2 da HeyGen (video_inputs/character/voice + dimension
 * 720x1280 + caption); validar o payload exato contra a documentação da HeyGen
 * no primeiro teste real com chave (ver docs/AVATAR-VIDEOS.md).
 */

export interface AvatarVideoProvider {
  readonly name: "heygen";
  generate(input: { avatarId: string; script: string; voiceId?: string }): Promise<{
    videoId: string;
    videoUrl: string;
    durationSeconds: number;
    estimatedCostUsd: number;
  }>;
}

export interface HeyGenAvatarProviderOptions {
  apiKey: string;
  fetchImpl?: typeof fetch;
  pollIntervalMs?: number;
  pollTimeoutMs?: number;
  baseUrl?: string;
}

/** Taxa do Avatar III foto/stúdio (US$/minuto), usada só para estimar custo. */
export const HEYGEN_AVATAR_III_RATE_USD_PER_MINUTE = 0.99;

export function estimateHeyGenCostUsd(durationSeconds: number): number {
  const minutes = Math.max(0, durationSeconds) / 60;
  return Math.round(minutes * HEYGEN_AVATAR_III_RATE_USD_PER_MINUTE * 100) / 100;
}

/** ~130–160 palavras por 45 s de fala em PT-BR; estima a duração pelo roteiro. */
export function estimateSpeechSeconds(script: string): number {
  const words = script.trim().split(/\s+/).filter(Boolean).length;
  const seconds = Math.round((words / 150) * 60);
  return Math.min(90, Math.max(15, seconds));
}

export class HeyGenAvatarError extends Error {
  constructor(
    public readonly code: string,
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "HeyGenAvatarError";
  }
}

type HeyGenGenerateResponse = { data?: { video_id?: string }; error?: unknown };
type HeyGenStatusResponse = {
  data?: {
    status?: string;
    video_url?: string;
    duration?: number;
    error?: { message?: string } | string;
  };
};

export class HeyGenAvatarProvider implements AvatarVideoProvider {
  readonly name = "heygen" as const;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly pollIntervalMs: number;
  private readonly pollTimeoutMs: number;
  private readonly baseUrl: string;

  constructor(options: HeyGenAvatarProviderOptions) {
    if (!options.apiKey) {
      throw new HeyGenAvatarError(
        "HEYGEN_API_KEY_REQUIRED",
        503,
        "A chave da HeyGen (HEYGEN_API_KEY) não está configurada neste ambiente.",
      );
    }
    this.apiKey = options.apiKey;
    this.fetchImpl = options.fetchImpl || fetch;
    this.pollIntervalMs = options.pollIntervalMs ?? 5_000;
    this.pollTimeoutMs = options.pollTimeoutMs ?? 600_000;
    this.baseUrl = (options.baseUrl || "https://api.heygen.com").replace(/\/$/, "");
  }

  async generate(input: { avatarId: string; script: string; voiceId?: string }): Promise<{
    videoId: string;
    videoUrl: string;
    durationSeconds: number;
    estimatedCostUsd: number;
  }> {
    const script = input.script.trim();
    if (!script) {
      throw new HeyGenAvatarError("HEYGEN_SCRIPT_REQUIRED", 409, "O roteiro do avatar está vazio.");
    }
    const durationSeconds = estimateSpeechSeconds(script);
    const generateResponse = await this.fetchImpl(`${this.baseUrl}/v2/video/generate`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": this.apiKey,
      },
      body: JSON.stringify({
        video_inputs: [
          {
            character: { type: "avatar", avatar_id: input.avatarId, avatar_style: "normal" },
            voice: {
              type: "text",
              input_text: script,
              ...(input.voiceId ? { voice_id: input.voiceId } : {}),
            },
            background: { type: "color", value: "#0B0B0B" },
          },
        ],
        dimension: { width: 720, height: 1280 },
        caption: true,
      }),
    });
    if (!generateResponse.ok) {
      const detail = await generateResponse.text().catch(() => "");
      throw new HeyGenAvatarError(
        "HEYGEN_GENERATE_FAILED",
        502,
        `A HeyGen recusou a geração do vídeo de avatar (${generateResponse.status}). ${detail.slice(0, 300)}`.trim(),
      );
    }
    const generated = (await generateResponse.json().catch(() => ({}))) as HeyGenGenerateResponse;
    const videoId = generated.data?.video_id;
    if (!videoId) {
      throw new HeyGenAvatarError(
        "HEYGEN_GENERATE_FAILED",
        502,
        "A HeyGen não devolveu o ID do vídeo de avatar.",
      );
    }

    const deadline = Date.now() + this.pollTimeoutMs;
    for (;;) {
      const status = await this.fetchStatus(videoId);
      if (status.status === "completed" && status.videoUrl) {
        return {
          videoId,
          videoUrl: status.videoUrl,
          durationSeconds: status.durationSeconds || durationSeconds,
          estimatedCostUsd: estimateHeyGenCostUsd(status.durationSeconds || durationSeconds),
        };
      }
      if (status.status === "failed") {
        throw new HeyGenAvatarError(
          "HEYGEN_RENDER_FAILED",
          502,
          `A HeyGen não conseguiu renderizar o vídeo de avatar. ${status.error || ""}`.trim(),
        );
      }
      if (Date.now() >= deadline) {
        throw new HeyGenAvatarError(
          "HEYGEN_RENDER_TIMEOUT",
          504,
          "A HeyGen demorou demais para renderizar o vídeo de avatar. Tente novamente.",
        );
      }
      await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));
    }
  }

  private async fetchStatus(videoId: string): Promise<{
    status: string;
    videoUrl?: string;
    durationSeconds?: number;
    error?: string;
  }> {
    const response = await this.fetchImpl(
      `${this.baseUrl}/v1/video_status.get?video_id=${encodeURIComponent(videoId)}`,
      { headers: { "x-api-key": this.apiKey } },
    );
    if (!response.ok) {
      throw new HeyGenAvatarError(
        "HEYGEN_STATUS_FAILED",
        502,
        `Não foi possível consultar o status do vídeo de avatar (${response.status}).`,
      );
    }
    const parsed = (await response.json().catch(() => ({}))) as HeyGenStatusResponse;
    const data = parsed.data || {};
    const error = data.error;
    return {
      status: data.status || "processing",
      videoUrl: data.video_url || undefined,
      durationSeconds: typeof data.duration === "number" ? data.duration : undefined,
      error: typeof error === "string" ? error : error?.message,
    };
  }
}

export function createHeyGenAvatarProvider(options: {
  apiKey?: string;
  fetchImpl?: typeof fetch;
  pollIntervalMs?: number;
  pollTimeoutMs?: number;
}): HeyGenAvatarProvider | undefined {
  if (!options.apiKey) return undefined;
  return new HeyGenAvatarProvider({ apiKey: options.apiKey, ...options });
}
