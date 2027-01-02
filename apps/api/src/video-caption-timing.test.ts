import { describe, expect, it } from "vitest";
import {
  audioDurationSeconds,
  captionWordTimings,
  retimeScenesByAudio,
} from "./video-caption-timing.js";

/** MP3 sintético: frames MPEG1 Layer III, 128 kbps, 44,1 kHz (417 bytes/frame). */
function syntheticMp3(frames: number): Buffer {
  const frameLength = Math.floor((144 * 128_000) / 44_100);
  const data = Buffer.alloc(frameLength * frames);
  for (let index = 0; index < frames; index += 1) {
    const offset = index * frameLength;
    data[offset] = 0xff;
    data[offset + 1] = 0xfb; // sync + MPEG1 + Layer III
    data[offset + 2] = 0x90; // 128 kbps, 44,1 kHz, sem padding
    data[offset + 3] = 0x00;
  }
  return data;
}

function syntheticWav(seconds: number, sampleRate = 8000): Buffer {
  const dataSize = Math.round(seconds * sampleRate) * 2;
  const wav = Buffer.alloc(44 + dataSize);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + dataSize, 4);
  wav.write("WAVE", 8);
  wav.write("fmt ", 12);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(dataSize, 40);
  return wav;
}

describe("audioDurationSeconds", () => {
  it("mede a duração real de um MP3 pelos frames", () => {
    // 100 frames × 1152 amostras / 44100 Hz ≈ 2,61 s
    expect(audioDurationSeconds(syntheticMp3(100), "audio/mpeg")).toBeCloseTo(2.61, 1);
  });

  it("pula tag ID3v2 antes dos frames", () => {
    const tag = Buffer.alloc(10 + 20);
    tag.write("ID3", 0);
    tag[9] = 20; // tamanho synchsafe
    const data = Buffer.concat([tag, syntheticMp3(50)]);
    expect(audioDurationSeconds(data, "audio/mpeg")).toBeCloseTo(1.31, 1);
  });

  it("mede WAV pelo cabeçalho", () => {
    expect(audioDurationSeconds(syntheticWav(3), "audio/wav")).toBeCloseTo(3, 2);
  });

  it("retorna null para lixo ou áudio vazio (fallback, sem chute)", () => {
    expect(audioDurationSeconds(Buffer.alloc(0), "audio/mpeg")).toBeNull();
    expect(audioDurationSeconds(Buffer.from("não é áudio de verdade"), "audio/mpeg")).toBeNull();
  });
});

describe("captionWordTimings", () => {
  it("distribui as palavras em ordem, dentro da cena, acompanhando a fala", () => {
    const words = captionWordTimings({
      caption: "Publicar por publicar só aumenta o ruído.",
      audioSeconds: 3,
      fps: 30,
      sceneFrames: 102,
    });
    expect(words.map((word) => word.text)).toEqual([
      "Publicar",
      "por",
      "publicar",
      "só",
      "aumenta",
      "o",
      "ruído.",
    ]);
    for (let index = 0; index < words.length; index += 1) {
      expect(words[index].startFrame).toBeGreaterThanOrEqual(0);
      expect(words[index].endFrame).toBeGreaterThan(words[index].startFrame);
      expect(words[index].endFrame).toBeLessThanOrEqual(102);
      if (index > 0) {
        expect(words[index].startFrame).toBeGreaterThanOrEqual(words[index - 1].endFrame - 1);
      }
    }
    // Última palavra termina perto do fim do áudio (3 s = 90 frames), não no fim da cena.
    expect(words[words.length - 1].endFrame).toBeGreaterThan(75);
    expect(words[words.length - 1].endFrame).toBeLessThanOrEqual(92);
  });

  it("palavra longa dura mais que palavra curta", () => {
    const words = captionWordTimings({
      caption: "a extraordinariamente b",
      audioSeconds: 3,
      fps: 30,
      sceneFrames: 102,
    });
    const durations = words.map((word) => word.endFrame - word.startFrame);
    expect(durations[1]).toBeGreaterThan(durations[0] * 3);
  });

  it("sem legenda ou sem áudio, não inventa karaokê", () => {
    expect(captionWordTimings({ caption: "  ", audioSeconds: 3, fps: 30, sceneFrames: 90 })).toEqual(
      [],
    );
    expect(
      captionWordTimings({ caption: "Olá mundo", audioSeconds: 0, fps: 30, sceneFrames: 90 }),
    ).toEqual([]);
  });
});

describe("retimeScenesByAudio", () => {
  const scenes = [
    { caption: "Cena curta." },
    { caption: "Cena bem mais longa, com muito mais fala para acompanhar." },
    { caption: "CTA final." },
  ];

  it("dá mais tempo para a cena com narração mais longa (não divide igual)", () => {
    const retimed = retimeScenesByAudio(scenes, [2, 8, 2]);
    expect(retimed).not.toBeNull();
    const durations = retimed!.timings.map((timing) => timing.endFrame - timing.startFrame);
    expect(durations[1]).toBeGreaterThan(durations[0] * 2);
    // Cenas contíguas, sem buraco nem sobreposição.
    expect(retimed!.timings[0].startFrame).toBe(0);
    expect(retimed!.timings[1].startFrame).toBe(retimed!.timings[0].endFrame);
    expect(retimed!.timings[2].startFrame).toBe(retimed!.timings[1].endFrame);
    expect(retimed!.totalFrames).toBe(retimed!.timings[2].endFrame);
    // Cada cena carrega as palavras sincronizadas dela.
    expect(retimed!.timings[1].captionWords.length).toBeGreaterThan(5);
    expect(retimed!.timings[1].audioDurationSeconds).toBe(8);
  });

  it("sem duração de alguma cena, retorna null para manter o timing atual", () => {
    expect(retimeScenesByAudio(scenes, [2, null, 2])).toBeNull();
    expect(retimeScenesByAudio(scenes, [2, undefined, 2])).toBeNull();
    expect(retimeScenesByAudio([], [])).toBeNull();
  });

  it("respeita piso por cena e teto total do vídeo", () => {
    const floored = retimeScenesByAudio([{ caption: "Oi." }], [0.3]);
    expect(floored!.timings[0].endFrame).toBeGreaterThanOrEqual(60); // piso de 2 s a 30 fps

    const capped = retimeScenesByAudio(
      Array.from({ length: 6 }, () => ({ caption: "Fala longa demais para o formato." })),
      [30, 30, 30, 30, 30, 30],
    );
    expect(capped!.totalFrames).toBeLessThanOrEqual(90 * 30 + 6);
  });
});
