import { EventEmitter } from "node:events";
import { describe, it, expect, vi } from "vitest";
import type WebSocket from "ws";
import { synthesizeRealtimeVideoSpeech } from "./realtime-video-speech.js";
import { createVideoVoiceProvider, OpenAiRealtimeVideoVoiceProvider } from "./video-voice-provider.js";

function simulate({ status = "completed", transcript = "Imagine, crie e construa.", chunks = [Buffer.from([1,2,3,4]), Buffer.from([5,6])] } = {}) {
  const socket = new EventEmitter();
  const emit = (event: object) => socket.emit("message", Buffer.from(JSON.stringify(event)));
  const send = vi.fn((raw: string, cb: () => void) => {
    cb();
    const event = JSON.parse(raw);
    if (event.type === "session.update") queueMicrotask(() => emit({ type: "session.updated" }));
    if (event.type === "response.create") queueMicrotask(() => {
      const id = "resp_test";
      emit({ type: "response.created", response: { id } });
      for (const chunk of chunks) emit({ type: "response.output_audio.delta", response_id: id, delta: chunk.toString("base64") });
      emit({ type: "response.output_audio_transcript.done", response_id: id, transcript });
      emit({ type: "response.done", response: { id, status } });
    });
  });
  const close = vi.fn();
  const connect = vi.fn(() => {
    queueMicrotask(() => socket.emit("open"));
    return Object.assign(socket, { send, close }) as unknown as WebSocket;
  });
  return { connect, send, close };
}

const input = { apiKey: "synthetic", voice: "marin", text: "Imagine. Crie e construa.", seconds: 5 };

describe("reserva OpenAI Realtime", () => {
  it("configura sessão sem VAD e monta WAV PCM 24 kHz somente após conclusão", async () => {
    const { connect, send, close } = simulate();
    const result = await synthesizeRealtimeVideoSpeech(input, connect);
    expect(connect).toHaveBeenCalledWith("wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini",
      expect.objectContaining({ headers: { Authorization: "Bearer synthetic" } }));
    expect(send.mock.calls.map(([event]) => JSON.parse(event).type)).toEqual([
      "session.update", "conversation.item.create", "response.create",
    ]);
    expect(JSON.parse(send.mock.calls[0][0]).session.audio).toEqual({
      input: { turn_detection: null },
      output: { format: { type: "audio/pcm", rate: 24000 }, voice: "marin" },
    });
    expect(result.toString("ascii", 0, 4)).toBe("RIFF");
    expect(result.readUInt32LE(24)).toBe(24000);
    expect(result.readUInt32LE(40)).toBe(6);
    expect([...result.subarray(44)]).toEqual([1,2,3,4,5,6]);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["incompleta", { status: "incomplete" }, /não concluiu/],
    ["sem áudio", { chunks: [] }, /não concluiu/],
    ["roteiro alterado", { transcript: "Uma frase totalmente diferente" }, /roteiro integralmente/],
  ] as const)("rejeita resposta %s, mesmo se houver bytes parciais", async (_case, opts, reason) => {
    const { connect, close } = simulate({ ...opts, ...("chunks" in opts ? { chunks: [...opts.chunks] } : {}) });
    await expect(synthesizeRealtimeVideoSpeech(input, connect)).rejects.toThrow(reason);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("mantém Kokoro como principal e passa para Realtime quando Kokoro falha", async () => {
    const { connect } = simulate();
    const spy = vi.spyOn(OpenAiRealtimeVideoVoiceProvider.prototype, "synthesize").mockImplementation(
      () => synthesizeRealtimeVideoSpeech(input, connect).then(data => ({ data, mimeType: "audio/wav", provider: "openai" })),
    );
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("off", { status: 503 }));
    try {
      const provider = createVideoVoiceProvider({
        openAiApiKey: "synthetic",
        env: { VIDEO_VOICE_PROVIDER: "kokoro", KOKORO_TTS_URL: "http://127.0.0.1:32123", VIDEO_VOICE_OPENAI_TRANSPORT: "realtime" },
      });
      expect(provider?.name).toBe("kokoro");
      const audio = await provider!.synthesize({ text: input.text, language: "pt-BR", targetDurationSeconds: 5 });
      expect(audio.mimeType).toBe("audio/wav");
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy.mock.calls[0][0]).toBe("http://127.0.0.1:32123/v1/audio/speech");
      expect(spy).toHaveBeenCalledTimes(1);
      expect(connect).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
      fetchSpy.mockRestore();
    }
  });
});
