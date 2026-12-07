import { describe, expect, it, vi } from "vitest";
import {
  estimateHeyGenCostUsd,
  estimateSpeechSeconds,
  HeyGenAvatarProvider,
} from "./heygen-avatar-provider.js";

function jsonResponse(body: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response;
}

describe("HeyGenAvatarProvider", () => {
  it("gera o vídeo e consulta o status até concluir", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ data: { video_id: "video-1" } }))
      .mockResolvedValueOnce(jsonResponse({ data: { status: "processing" } }))
      .mockResolvedValueOnce(
        jsonResponse({
          data: { status: "completed", video_url: "https://cdn/1.mp4", duration: 42 },
        }),
      );
    const provider = new HeyGenAvatarProvider({
      apiKey: "chave-de-teste",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      pollIntervalMs: 1,
    });

    const result = await provider.generate({
      avatarId: "avatar-1",
      script:
        "Três erros que fazem sua clínica perder pacientes. Primeiro, demorar para responder.",
    });

    expect(result.videoId).toBe("video-1");
    expect(result.videoUrl).toBe("https://cdn/1.mp4");
    expect(result.durationSeconds).toBe(42);
    expect(result.estimatedCostUsd).toBeCloseTo(0.69, 2);
    // Geração em 720x1280 com legenda, via API v2.
    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.dimension).toEqual({ width: 720, height: 1280 });
    expect(body.caption).toBe(true);
    expect(body.video_inputs[0].character.avatar_id).toBe("avatar-1");
  });

  it("falha com 502 quando a HeyGen recusa a geração", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ message: "invalid avatar" }, false, 400));
    const provider = new HeyGenAvatarProvider({
      apiKey: "chave-de-teste",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      pollIntervalMs: 1,
    });
    await expect(
      provider.generate({ avatarId: "x", script: "Olá, tudo bem com você?" }),
    ).rejects.toMatchObject({
      code: "HEYGEN_GENERATE_FAILED",
      statusCode: 502,
    });
  });

  it("falha quando o render da HeyGen falha", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ data: { video_id: "video-2" } }))
      .mockResolvedValueOnce(
        jsonResponse({ data: { status: "failed", error: { message: "render error" } } }),
      );
    const provider = new HeyGenAvatarProvider({
      apiKey: "chave-de-teste",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      pollIntervalMs: 1,
    });
    await expect(
      provider.generate({ avatarId: "x", script: "Olá, tudo bem com você?" }),
    ).rejects.toMatchObject({
      code: "HEYGEN_RENDER_FAILED",
      statusCode: 502,
    });
  });

  it("estima custo e duração do roteiro", () => {
    expect(estimateHeyGenCostUsd(45)).toBeCloseTo(0.74, 2);
    expect(estimateSpeechSeconds("palavra ".repeat(150))).toBe(60);
    expect(estimateSpeechSeconds("oi")).toBe(15);
  });
});
