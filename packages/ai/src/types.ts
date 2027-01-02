import type { Segment, Source } from '@aiclip/core';
import type { ZodType } from 'zod';

export interface Usage {
  tokensIn: number;
  tokensOut: number;
  calls: number;
  audioSeconds: number;
  images: number;
  /** characters sent to text-to-speech */
  chars?: number;
}
export const emptyUsage = (): Usage => ({ tokensIn: 0, tokensOut: 0, calls: 0, audioSeconds: 0, images: 0, chars: 0 });
export const addUsage = (a: Usage, b: Usage): Usage => ({
  tokensIn: a.tokensIn + b.tokensIn,
  tokensOut: a.tokensOut + b.tokensOut,
  calls: a.calls + b.calls,
  audioSeconds: a.audioSeconds + b.audioSeconds,
  images: a.images + b.images,
  chars: (a.chars ?? 0) + (b.chars ?? 0),
});

export interface AiResult<T> {
  data: T;
  usage: Usage;
  source: Source;
}

export interface ImageInput {
  /** absolute path of a JPEG/PNG on disk */
  path: string;
  mime?: 'image/jpeg' | 'image/png' | 'image/webp';
  /** short label the prompt can refer to, e.g. "sheet 1 (00:12–00:24)" */
  label?: string;
}

export interface JsonRequest<T> {
  /** stable task name for logs and caching, e.g. "roughcut", "shot-plan" */
  task: string;
  schema: ZodType<T>;
  system: string;
  prompt: string;
  images?: ImageInput[];
  maxTokens?: number;
  /**
   * Deterministic fallback used only by the mock provider. Real providers never call it.
   * It must compute a useful answer from the inputs (rules/heuristics), labelled as mock by the caller.
   */
  mock: () => T | Promise<T>;
}

export interface LlmProvider {
  readonly id: string;
  readonly model: string;
  readonly mock: boolean;
  completeJson<T>(req: JsonRequest<T>): Promise<AiResult<T>>;
}

export interface SttRequest {
  assetId: string;
  /** absolute path of a 16 kHz mono audio file */
  audioPath: string;
  /** sha256 of the original media, used by the mock provider to find fixtures */
  mediaHash: string;
  language: string;
  durationSec: number;
  /** speech ranges from silence detection, in seconds relative to the start of this audio file */
  speechRanges: { start: number; end: number }[];
  /** text recognised just before this chunk; providers that accept context use it to keep terms consistent */
  prompt?: string;
  /** domain words (names, product terms) that providers with hot-word support should prefer */
  hotwords?: string[];
}

/** How the workflow must cut and encode audio before calling a provider. */
export interface SttChunking {
  /** longest chunk the provider accepts, in seconds */
  maxSec: number;
  format: 'flac' | 'wav' | 'mp3';
}

export interface SttProvider {
  readonly id: string;
  readonly model: string;
  readonly mock: boolean;
  readonly chunking: SttChunking;
  transcribe(req: SttRequest): Promise<AiResult<{ segments: Segment[] }>>;
}

export interface TtsRequest {
  text: string;
  voice?: string;
  /** 0.5–2, 1 = normal */
  speed?: number;
}

export interface TtsProvider {
  readonly id: string;
  readonly model: string;
  readonly mock: boolean;
  readonly voice: string;
  /** longest text accepted in one request */
  readonly maxChars: number;
  /** returns a WAV file */
  synthesize(req: TtsRequest): Promise<AiResult<{ wav: Buffer }>>;
}

export type ProviderKind = 'mock' | 'openai-compatible' | 'anthropic';

/**
 * Speech-to-text dialect of an OpenAI-compatible provider.
 *  - openai: verbose_json with word timestamps, long chunks
 *  - glm: Zhipu GLM-ASR (wav/mp3 only, at most 30 s per request, plain text reply)
 */
export type SttDialect = 'openai' | 'glm';

/** Non-secret provider settings (secrets live in the OS credential store). */
export interface ProviderConfig {
  id: string;
  kind: ProviderKind;
  label: string;
  baseUrl?: string;
  /** model ids are user settings, never hard-coded */
  models: { llm?: string; vlm?: string; stt?: string; tts?: string; embed?: string };
  /** speech-to-text dialect; when missing it is guessed from the base URL and model id */
  sttDialect?: SttDialect;
  /** default text-to-speech voice id, and voice ids offered in the UI */
  ttsVoice?: string;
  ttsVoices?: string[];
  /** optional prices for cost tracking, per 1M tokens / per audio minute / per 1000 TTS characters, in the project currency */
  prices?: { inPerM?: number; outPerM?: number; perAudioMin?: number; perImage?: number; perKChars?: number };
  httpProxy?: string;
}

export type TaskRoute = 'stt' | 'tts' | 'llm.plan' | 'llm.bulk' | 'vlm' | 'embed';

/** Text embeddings (semantic search). OpenAI-compatible `/embeddings`; the mock hashes character pairs. */
export interface EmbedProvider {
  readonly id: string;
  readonly model: string;
  readonly mock: boolean;
  embed(texts: string[]): Promise<AiResult<{ vectors: number[][] }>>;
}

export function sttDialectOf(cfg: Pick<ProviderConfig, 'sttDialect' | 'baseUrl' | 'models'>): SttDialect {
  if (cfg.sttDialect) return cfg.sttDialect;
  if (/bigmodel\.cn|z\.ai|zhipu/i.test(cfg.baseUrl ?? '') || /^glm-asr/i.test(cfg.models.stt ?? '')) return 'glm';
  return 'openai';
}

export function costOf(usage: Usage, prices: ProviderConfig['prices'] = {}): number {
  return (
    (usage.tokensIn / 1e6) * (prices.inPerM ?? 0) +
    (usage.tokensOut / 1e6) * (prices.outPerM ?? 0) +
    (usage.audioSeconds / 60) * (prices.perAudioMin ?? 0) +
    usage.images * (prices.perImage ?? 0) +
    ((usage.chars ?? 0) / 1000) * (prices.perKChars ?? 0)
  );
}
