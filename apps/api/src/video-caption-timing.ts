/**
 * Timing de cena guiado pela narração + legenda palavra a palavra (karaokê).
 *
 * Implementação própria da MODO (02/01/2027), inspirada apenas no formato
 * (legenda sincronizada é padrão de mercado), sem código de terceiros.
 *
 * Como funciona:
 * - A duração real do áudio de cada cena é medida no próprio arquivo
 *   (parser de frames MP3 / cabeçalho WAV), sem depender de timestamps do
 *   provedor de voz nem de transcrição.
 * - Cada cena passa a durar o áudio dela + um respiro curto, em vez de o
 *   tempo total ser dividido igualmente entre as cenas.
 * - As palavras da legenda são distribuídas dentro do tempo do áudio,
 *   ponderadas pelo tamanho da palavra e por pausas de pontuação, para o
 *   destaque karaokê acompanhar a fala.
 * - Fallback seguro: se alguma cena não tiver áudio ou a duração não puder
 *   ser medida, retorna null e o render mantém o comportamento anterior
 *   (frames divididos igualmente, legenda inteira por cena).
 */

export interface CaptionWordTiming {
  text: string;
  /** Frame inicial relativo ao início da cena. */
  startFrame: number;
  /** Frame final (exclusivo) relativo ao início da cena. */
  endFrame: number;
}

export interface RetimedSceneTiming {
  startFrame: number;
  endFrame: number;
  audioDurationSeconds: number;
  captionWords: CaptionWordTiming[];
}

const MPEG1_LAYER3_BITRATES_KBPS = [
  0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320,
];
const MPEG2_LAYER3_BITRATES_KBPS = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const MPEG1_SAMPLE_RATES = [44100, 48000, 32000];

interface Mp3FrameHeader {
  frameLengthBytes: number;
  durationSeconds: number;
}

function parseMp3FrameHeader(data: Buffer, offset: number): Mp3FrameHeader | null {
  if (offset + 4 > data.length) return null;
  const b0 = data[offset];
  const b1 = data[offset + 1];
  const b2 = data[offset + 2];
  if (b0 !== 0xff || (b1 & 0xe0) !== 0xe0) return null;

  const versionBits = (b1 >> 3) & 0x03; // 3=MPEG1, 2=MPEG2, 0=MPEG2.5, 1=reservado
  const layerBits = (b1 >> 1) & 0x03; // 1=Layer III
  if (versionBits === 1 || layerBits !== 1) return null;

  const bitrateIndex = (b2 >> 4) & 0x0f;
  const sampleRateIndex = (b2 >> 2) & 0x03;
  const padding = (b2 >> 1) & 0x01;
  if (bitrateIndex === 0 || bitrateIndex === 15 || sampleRateIndex === 3) return null;

  const isMpeg1 = versionBits === 3;
  const bitrateKbps = isMpeg1
    ? MPEG1_LAYER3_BITRATES_KBPS[bitrateIndex]
    : MPEG2_LAYER3_BITRATES_KBPS[bitrateIndex];
  const baseSampleRate = MPEG1_SAMPLE_RATES[sampleRateIndex];
  const sampleRate = isMpeg1
    ? baseSampleRate
    : versionBits === 2
      ? baseSampleRate / 2
      : baseSampleRate / 4;
  if (!bitrateKbps || !sampleRate) return null;

  const coefficient = isMpeg1 ? 144 : 72;
  const frameLengthBytes = Math.floor((coefficient * bitrateKbps * 1000) / sampleRate) + padding;
  const samplesPerFrame = isMpeg1 ? 1152 : 576;
  if (frameLengthBytes < 4) return null;
  return { frameLengthBytes, durationSeconds: samplesPerFrame / sampleRate };
}

function mp3DurationSeconds(data: Buffer): number | null {
  let offset = 0;
  // Pula tag ID3v2, se houver.
  if (data.length >= 10 && data.toString("latin1", 0, 3) === "ID3") {
    const size =
      ((data[6] & 0x7f) << 21) | ((data[7] & 0x7f) << 14) | ((data[8] & 0x7f) << 7) | (data[9] & 0x7f);
    offset = 10 + size + ((data[5] & 0x10) !== 0 ? 10 : 0);
  }

  let frames = 0;
  let duration = 0;
  let resyncs = 0;
  while (offset + 4 <= data.length) {
    const header = parseMp3FrameHeader(data, offset);
    if (!header) {
      // Procura o próximo sync; lixo demais = não é MP3 confiável.
      offset += 1;
      resyncs += 1;
      if (resyncs > 4096) return null;
      continue;
    }
    if (offset + header.frameLengthBytes > data.length) break;
    frames += 1;
    duration += header.durationSeconds;
    offset += header.frameLengthBytes;
  }
  if (frames < 3 || duration <= 0) return null;
  return duration;
}

function wavDurationSeconds(data: Buffer): number | null {
  if (data.length < 44) return null;
  if (data.toString("latin1", 0, 4) !== "RIFF" || data.toString("latin1", 8, 12) !== "WAVE") {
    return null;
  }
  let byteRate = 0;
  let dataBytes = 0;
  let offset = 12;
  while (offset + 8 <= data.length) {
    const chunkId = data.toString("latin1", offset, offset + 4);
    const chunkSize = data.readUInt32LE(offset + 4);
    if (chunkId === "fmt " && chunkSize >= 16 && offset + 8 + 16 <= data.length) {
      byteRate = data.readUInt32LE(offset + 8 + 8);
    } else if (chunkId === "data") {
      dataBytes = Math.min(chunkSize, data.length - (offset + 8));
      break;
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  if (!byteRate || !dataBytes) return null;
  return dataBytes / byteRate;
}

/**
 * Duração real (segundos) de um áudio MP3 ou WAV, medida no arquivo.
 * Retorna null quando não dá para medir com confiança — quem chama deve
 * cair para o timing anterior, nunca chutar.
 */
export function audioDurationSeconds(data: Buffer, mimeType?: string | null): number | null {
  if (!data?.length) return null;
  const hint = (mimeType || "").toLowerCase();
  const duration = hint.includes("wav")
    ? wavDurationSeconds(data) ?? mp3DurationSeconds(data)
    : mp3DurationSeconds(data) ?? wavDurationSeconds(data);
  if (duration === null || !Number.isFinite(duration)) return null;
  if (duration < 0.2 || duration > 600) return null;
  return duration;
}

function wordWeight(word: string): number {
  const letters = word.replace(/[^\p{L}\p{N}]/gu, "").length;
  let weight = Math.max(1, letters);
  if (/[,;:]$/.test(word)) weight += 1.5; // pausa curta
  if (/[.!?…]$/.test(word)) weight += 3; // pausa de fim de frase
  return weight;
}

/**
 * Distribui as palavras da legenda dentro do tempo do áudio da cena.
 * Frames relativos ao início da cena; lista vazia = sem karaokê (fallback
 * para a legenda inteira).
 */
export function captionWordTimings(input: {
  caption: string;
  audioSeconds: number;
  fps: number;
  sceneFrames: number;
}): CaptionWordTiming[] {
  const words = input.caption.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  if (!words.length || !(input.audioSeconds > 0) || input.sceneFrames < 1) return [];

  const leadSeconds = Math.min(0.08, input.audioSeconds * 0.05);
  const usableSeconds = Math.max(0.1, input.audioSeconds - leadSeconds - 0.05);
  const weights = words.map(wordWeight);
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);

  const timings: CaptionWordTiming[] = [];
  let elapsedWeight = 0;
  let previousEnd = 0;
  words.forEach((word, index) => {
    const startSeconds = leadSeconds + (elapsedWeight / totalWeight) * usableSeconds;
    elapsedWeight += weights[index];
    const endSeconds = leadSeconds + (elapsedWeight / totalWeight) * usableSeconds;
    const startFrame = Math.min(
      input.sceneFrames - 1,
      Math.max(previousEnd, Math.floor(startSeconds * input.fps)),
    );
    const endFrame = Math.min(
      input.sceneFrames,
      Math.max(startFrame + 1, Math.round(endSeconds * input.fps)),
    );
    timings.push({ text: word, startFrame, endFrame });
    previousEnd = endFrame;
  });
  return timings;
}

export interface RetimeOptions {
  fps?: number;
  /** Respiro depois da fala antes de trocar de cena. */
  tailSeconds?: number;
  minSceneSeconds?: number;
  maxSceneSeconds?: number;
  /** Teto do vídeo inteiro: protege custo de render se a narração estourar. */
  maxTotalSeconds?: number;
}

/**
 * Retima as cenas pela duração real da narração de cada uma.
 * Retorna null (fallback para o timing atual) se qualquer cena não tiver
 * duração de áudio medida.
 */
export function retimeScenesByAudio(
  scenes: Array<{ caption: string }>,
  audioSecondsByScene: Array<number | null | undefined>,
  options: RetimeOptions = {},
): { timings: RetimedSceneTiming[]; totalFrames: number } | null {
  const fps = options.fps ?? 30;
  const tailSeconds = options.tailSeconds ?? 0.4;
  const minSceneSeconds = options.minSceneSeconds ?? 2;
  const maxSceneSeconds = options.maxSceneSeconds ?? 20;
  const maxTotalSeconds = options.maxTotalSeconds ?? 90;

  if (!scenes.length || audioSecondsByScene.length !== scenes.length) return null;
  const audioSeconds: number[] = [];
  for (const value of audioSecondsByScene) {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
    audioSeconds.push(value);
  }

  let sceneSeconds = audioSeconds.map((seconds) =>
    Math.min(maxSceneSeconds, Math.max(minSceneSeconds, seconds + tailSeconds)),
  );
  const totalSeconds = sceneSeconds.reduce((sum, seconds) => sum + seconds, 0);
  if (totalSeconds > maxTotalSeconds) {
    const scale = maxTotalSeconds / totalSeconds;
    sceneSeconds = sceneSeconds.map((seconds) => Math.max(1, seconds * scale));
  }

  const timings: RetimedSceneTiming[] = [];
  let cursor = 0;
  scenes.forEach((scene, index) => {
    const sceneFrames = Math.max(1, Math.round(sceneSeconds[index] * fps));
    timings.push({
      startFrame: cursor,
      endFrame: cursor + sceneFrames,
      audioDurationSeconds: Math.round(audioSeconds[index] * 1000) / 1000,
      captionWords: captionWordTimings({
        caption: scene.caption,
        audioSeconds: Math.min(audioSeconds[index], sceneSeconds[index]),
        fps,
        sceneFrames,
      }),
    });
    cursor += sceneFrames;
  });
  return { timings, totalFrames: cursor };
}
