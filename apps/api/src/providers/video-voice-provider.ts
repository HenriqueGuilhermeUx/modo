import { synthesizeRealtimeVideoSpeech } from "./realtime-video-speech.js";
import { recordCost } from "../services/cost-meter.js";
export type VideoVoiceProviderName = "openai" | "kokoro";

export interface VideoVoiceSynthesisInput {
  text: string;
  targetDurationSeconds: number;
  language: "pt-BR";
  /** Id do projeto de vídeo e da organização, só para medir custo. */
  reference?: string;
  organizationId?: string;
}

export interface VideoVoiceSynthesisResult {
  provider: VideoVoiceProviderName;
  mimeType: "audio/mpeg" | "audio/wav";
  data: Buffer;
}

export interface VideoVoiceProvider {
  readonly name: VideoVoiceProviderName;
  synthesize(input: VideoVoiceSynthesisInput): Promise<VideoVoiceSynthesisResult>;
}

function safeText(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function speechInput(text: string) {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= 4096) return normalized;
  const clipped = normalized.slice(0, 4096);
  const lastSentence = Math.max(
    clipped.lastIndexOf(". "),
    clipped.lastIndexOf("! "),
    clipped.lastIndexOf("? "),
  );
  return (lastSentence >= 1200 ? clipped.slice(0, lastSentence + 1) : clipped).trim();
}

export class OpenAiVideoVoiceProvider implements VideoVoiceProvider {
  readonly name = "openai" as const;

  constructor(
    private readonly apiKey: string,
    private readonly model = "gpt-4o-mini-tts",
    private readonly voice = "coral",
  ) {}

  async synthesize(input: VideoVoiceSynthesisInput): Promise<VideoVoiceSynthesisResult> {
    const narration = speechInput(input.text);
    if (!narration) throw new Error("O roteiro não possui texto de locução para narrar.");

    const response = await fetch("https://api.openai.com/v1/audio/speech", {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: this.model,
        voice: this.voice,
        input: narration,
        response_format: "mp3",
        instructions: [
          "Fale em português brasileiro natural e claro.",
          "Tom confiante, humano e profissional, sem soar como locução publicitária exagerada.",
          `Busque concluir a narração em aproximadamente ${Math.max(5, Math.round(input.targetDurationSeconds))} segundos.`,
          "Respeite pausas curtas entre ideias e dê ênfase leve ao gancho e ao CTA.",
        ].join(" "),
      }),
      signal: AbortSignal.timeout(60_000),
    });

    recordCost({
      operation: "tts",
      purpose: "video_voice",
      model: this.model,
      organizationId: input.organizationId,
      reference: input.reference,
      characters: narration.length,
      ok: response.ok,
    });
    if (!response.ok) {
      const payload = (await response.json().catch(() => ({}))) as any;
      throw new Error(
        safeText(payload.error?.message) ||
          `O provider de voz rejeitou a narração (${response.status}).`,
      );
    }

    const data = Buffer.from(await response.arrayBuffer());
    if (!data.length) throw new Error("O provider de voz retornou um áudio vazio.");
    return { provider: this.name, mimeType: "audio/mpeg", data };
  }
}

/** Realtime uses PCM/WAV, leaving the legacy Speech provider available only in the old mode. */
export class OpenAiRealtimeVideoVoiceProvider implements VideoVoiceProvider {
  readonly name = "openai" as const;

  constructor(
    private readonly apiKey: string,
    private readonly voice = "marin",
    private readonly synthesizeSpeech = synthesizeRealtimeVideoSpeech,
  ) {}

  async synthesize(input: VideoVoiceSynthesisInput): Promise<VideoVoiceSynthesisResult> {
    const text = speechInput(input.text);
    if (!text) throw new Error("O roteiro não possui texto de locução para narrar.");
    let ok = false;
    try {
      const seconds = Number.isFinite(input.targetDurationSeconds)
        ? Math.min(90, Math.max(1, Math.round(input.targetDurationSeconds))) : 10;
      const data = await this.synthesizeSpeech({ apiKey: this.apiKey, voice: this.voice, text, seconds });
      ok = true;
      return { provider: this.name, mimeType: "audio/wav", data };
    } finally {
      recordCost({
        operation: "tts",
        purpose: "video_voice",
        model: "gpt-realtime-2.1-mini",
        organizationId: input.organizationId,
        reference: input.reference,
        characters: text.length,
        ok,
      });
    }
  }
}

/**
 * Kokoro-82M via Kokoro-FastAPI (endpoint compatível com a OpenAI, auto-hospedado).
 * Sem custo por caractere: o custo é só o servidor. Vozes pt-BR: pf_dora (feminina),
 * pm_alex e pm_santa (masculinas).
 */
export class KokoroVideoVoiceProvider implements VideoVoiceProvider {
  readonly name = "kokoro" as const;

  constructor(
    private readonly baseUrl: string,
    private readonly voice = "pf_dora",
    private readonly apiKey?: string,
    private readonly speed = 1,
  ) {}

  async synthesize(input: VideoVoiceSynthesisInput): Promise<VideoVoiceSynthesisResult> {
    const narration = speechInput(input.text);
    if (!narration) throw new Error("O roteiro não possui texto de locução para narrar.");
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;
    const response = await fetch(`${this.baseUrl.replace(/\/$/, "")}/v1/audio/speech`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: "kokoro",
        voice: this.voice,
        input: narration,
        response_format: "mp3",
        speed: this.speed,
      }),
      signal: AbortSignal.timeout(120_000),
    });
    recordCost({
      operation: "tts",
      purpose: "video_voice",
      model: "kokoro-82m",
      organizationId: input.organizationId,
      reference: input.reference,
      characters: narration.length,
      ok: response.ok,
    });
    if (!response.ok) throw new Error(`O servidor de voz Kokoro rejeitou a narração (${response.status}).`);
    const data = Buffer.from(await response.arrayBuffer());
    if (!data.length) throw new Error("O servidor de voz Kokoro retornou um áudio vazio.");
    return { provider: this.name, mimeType: "audio/mpeg", data };
  }
}

/** Tenta a voz principal e, se ela falhar, usa a reserva (o vídeo não fica sem narração). */
export class FallbackVideoVoiceProvider implements VideoVoiceProvider {
  constructor(
    private readonly primary: VideoVoiceProvider,
    private readonly fallback: VideoVoiceProvider,
  ) {}

  get name() {
    return this.primary.name;
  }

  async synthesize(input: VideoVoiceSynthesisInput): Promise<VideoVoiceSynthesisResult> {
    try {
      return await this.primary.synthesize(input);
    } catch (error) {
      console.warn(
        `[video-voice] ${this.primary.name} falhou, usando ${this.fallback.name}: ${error instanceof Error ? error.message : "erro"}`,
      );
      return this.fallback.synthesize(input);
    }
  }
}

/**
 * VIDEO_VOICE_PROVIDER=kokoro usa o Kokoro (KOKORO_TTS_URL) com reserva na OpenAI.
 * Qualquer outro valor mantém a OpenAI, como antes.
 */
export function createVideoVoiceProvider(options: {
  openAiApiKey?: string;
  voiceModel?: string;
  voiceName?: string;
  env?: Record<string, string | undefined>;
}): VideoVoiceProvider | undefined {
  const env = options.env || process.env;
  const openai = options.openAiApiKey
    ? env.VIDEO_VOICE_OPENAI_TRANSPORT === "realtime"
      ? new OpenAiRealtimeVideoVoiceProvider(
          options.openAiApiKey,
          safeText(env.OPENAI_REALTIME_VIDEO_VOICE) || undefined,
        )
      : new OpenAiVideoVoiceProvider(options.openAiApiKey, options.voiceModel, options.voiceName)
    : undefined;
  const kokoroUrl = safeText(env.KOKORO_TTS_URL);
  if (env.VIDEO_VOICE_PROVIDER === "kokoro" && kokoroUrl) {
    const speed = Number(env.KOKORO_TTS_SPEED);
    const kokoro = new KokoroVideoVoiceProvider(
      kokoroUrl,
      safeText(env.KOKORO_TTS_VOICE) || "pf_dora",
      safeText(env.KOKORO_TTS_API_KEY) || undefined,
      Number.isFinite(speed) && speed >= 0.6 && speed <= 1.6 ? speed : 1,
    );
    return openai ? new FallbackVideoVoiceProvider(kokoro, openai) : kokoro;
  }
  return openai;
}
