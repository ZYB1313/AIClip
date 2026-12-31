import type { Segment, Source } from '@vibedeck/core';
import type { ZodType } from 'zod';

export interface Usage {
  tokensIn: number;
  tokensOut: number;
  calls: number;
  audioSeconds: number;
  images: number;
}
export const emptyUsage = (): Usage => ({ tokensIn: 0, tokensOut: 0, calls: 0, audioSeconds: 0, images: 0 });
export const addUsage = (a: Usage, b: Usage): Usage => ({
  tokensIn: a.tokensIn + b.tokensIn,
  tokensOut: a.tokensOut + b.tokensOut,
  calls: a.calls + b.calls,
  audioSeconds: a.audioSeconds + b.audioSeconds,
  images: a.images + b.images,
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
  /** speech ranges from silence detection (seconds), used by the mock provider */
  speechRanges: { start: number; end: number }[];
}

export interface SttProvider {
  readonly id: string;
  readonly model: string;
  readonly mock: boolean;
  transcribe(req: SttRequest): Promise<AiResult<{ segments: Segment[] }>>;
}

export type ProviderKind = 'mock' | 'openai-compatible' | 'anthropic';

/** Non-secret provider settings (secrets live in the OS credential store). */
export interface ProviderConfig {
  id: string;
  kind: ProviderKind;
  label: string;
  baseUrl?: string;
  /** model ids are user settings, never hard-coded */
  models: { llm?: string; vlm?: string; stt?: string };
  /** optional prices for cost tracking, per 1M tokens / per audio minute, in the project currency */
  prices?: { inPerM?: number; outPerM?: number; perAudioMin?: number; perImage?: number };
  httpProxy?: string;
}

export type TaskRoute = 'stt' | 'llm.plan' | 'llm.bulk' | 'vlm';

export function costOf(usage: Usage, prices: ProviderConfig['prices'] = {}): number {
  return (
    (usage.tokensIn / 1e6) * (prices.inPerM ?? 0) +
    (usage.tokensOut / 1e6) * (prices.outPerM ?? 0) +
    (usage.audioSeconds / 60) * (prices.perAudioMin ?? 0) +
    usage.images * (prices.perImage ?? 0)
  );
}
