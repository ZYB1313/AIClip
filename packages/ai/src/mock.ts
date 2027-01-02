import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Segment } from '@aiclip/core';
import { emptyUsage, type AiResult, type EmbedProvider, type JsonRequest, type LlmProvider, type SttProvider, type SttRequest, type TtsProvider, type TtsRequest } from './types';

const MOCK_SOURCE = (model: string) => ({ provider: 'mock', model, mock: true });

/**
 * Mock embeddings: a hashed bag of CJK character pairs and latin words (dimension 256, unit length).
 * Only word overlap, no meaning — labelled mock; callers may skip it.
 */
export class MockEmbed implements EmbedProvider {
  readonly id = 'mock';
  readonly mock = true;
  readonly model = 'hash-bigram-256';
  async embed(texts: string[]): Promise<AiResult<{ vectors: number[][] }>> {
    const vectors = texts.map((t) => {
      const v = new Array<number>(256).fill(0);
      const keys = [...(t.match(/[\u3400-\u9fff]+/g) ?? []).flatMap((r) => Array.from({ length: Math.max(0, r.length - 1) }, (_, i) => r.slice(i, i + 2))), ...(t.toLowerCase().match(/[a-z0-9]{2,}/g) ?? [])];
      for (const k of keys) {
        let h = 2166136261;
        for (let i = 0; i < k.length; i++) h = Math.imul(h ^ k.charCodeAt(i), 16777619);
        v[(h >>> 0) % 256] += 1;
      }
      const n = Math.hypot(...v) || 1;
      return v.map((x) => x / n);
    });
    return { data: { vectors }, usage: { ...emptyUsage(), calls: 1 }, source: MOCK_SOURCE(this.model) };
  }
}

/**
 * Mock LLM/VLM: runs the task's own deterministic fallback (rules/heuristics).
 * Its output is always labelled `mock: true`; it never pretends to be a model.
 */
export class MockLlm implements LlmProvider {
  readonly id = 'mock';
  readonly mock = true;
  constructor(readonly model = 'rules-v1') {}
  async completeJson<T>(req: JsonRequest<T>): Promise<AiResult<T>> {
    const data = req.schema.parse(await req.mock());
    return { data, usage: { ...emptyUsage(), calls: 1 }, source: MOCK_SOURCE(this.model) };
  }
}

interface FixtureSegment {
  start: number;
  end: number;
  text: string;
  words?: { text: string; start: number; end: number }[];
}

/** Splits text into word tokens: CJK characters one by one (punctuation glued to the previous char), latin words whole. */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/[A-Za-z0-9'’.-]+|[\u3400-\u9fff\uf900-\ufaff]|[^\sA-Za-z0-9\u3400-\u9fff]/g)) {
    const t = m[0];
    if (/^[，。！？、；：,.!?;:）)」』”]$/.test(t) && out.length) out[out.length - 1] += t;
    else out.push(t);
  }
  return out;
}

/** Spread tokens across [start,end] proportionally to their length (a stand-in for forced alignment). */
export function spreadWords(text: string, start: number, end: number, idPrefix: string) {
  const toks = tokenize(text);
  const weights = toks.map((t) => Math.max(1, t.replace(/[，。！？、；：,.!?;:]/g, '').length));
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  let t = start;
  return toks.map((tok, i) => {
    const d = ((end - start) * weights[i]) / total;
    const w = { id: `${idPrefix}_w${String(i + 1).padStart(3, '0')}`, text: tok, start: +t.toFixed(3), end: +(t + d * 0.92).toFixed(3), confidence: 1 };
    t += d;
    return w;
  });
}

/**
 * Mock STT. Two clearly labelled modes:
 *  - fixture: `$AICLIP_MOCK_FIXTURES/<mediaHash>.json` holds the known script of a test clip
 *  - placeholder: one segment per detected speech range, text "〔模拟转写·第N段〕"
 */
export class MockStt implements SttProvider {
  readonly id = 'mock';
  readonly mock = true;
  /** the mock reads whole files (fixtures are keyed by media hash) */
  readonly chunking = { maxSec: Number.POSITIVE_INFINITY, format: 'flac' as const };
  model = 'placeholder';
  constructor(private fixturesDir = process.env.AICLIP_MOCK_FIXTURES ?? '') {}

  async transcribe(req: SttRequest): Promise<AiResult<{ segments: Segment[] }>> {
    const fixture = this.fixturesDir ? join(this.fixturesDir, `${req.mediaHash}.json`) : '';
    let segs: FixtureSegment[];
    let model = 'placeholder';
    if (fixture && existsSync(fixture)) {
      segs = (JSON.parse(readFileSync(fixture, 'utf8')) as { segments: FixtureSegment[] }).segments;
      model = 'fixture';
    } else {
      const ranges = req.speechRanges.length ? req.speechRanges : [{ start: 0, end: req.durationSec }];
      segs = ranges.flatMap((r) => {
        const parts: FixtureSegment[] = [];
        for (let s = r.start; s < r.end - 0.05; s += 6) parts.push({ start: s, end: Math.min(r.end, s + 6), text: '' });
        return parts;
      });
      segs.forEach((s, i) => (s.text = `〔模拟转写·第${i + 1}段〕`));
    }
    const segments: Segment[] = segs.map((s, i) => {
      const id = `${req.assetId}_seg${String(i + 1).padStart(3, '0')}`;
      const words = s.words?.length
        ? s.words.map((w, j) => ({ id: `${id}_w${String(j + 1).padStart(3, '0')}`, text: w.text, start: w.start, end: w.end, confidence: 1 }))
        : spreadWords(s.text, s.start, s.end, id);
      return { id, assetId: req.assetId, start: s.start, end: s.end, text: s.text, words, speaker: 'S0' };
    });
    this.model = model;
    return { data: { segments }, usage: { ...emptyUsage(), calls: 1, audioSeconds: req.durationSec }, source: MOCK_SOURCE(model) };
  }
}

/** Writes a 16-bit PCM WAV (interleaved samples). */
export function pcmToWav(samples: Int16Array, sampleRate: number, channels = 1): Buffer {
  const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * 2 * channels, 28);
  h.writeUInt16LE(2 * channels, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

/**
 * Mock TTS: no voice at all. It writes a quiet hum with one pulse per syllable, timed at a normal
 * speaking rate, so the rest of the pipeline (timing, captions, rough cut) can be exercised. It is
 * labelled "模拟配音" everywhere; it never pretends to be speech.
 */
export class MockTts implements TtsProvider {
  readonly id = 'mock';
  readonly mock = true;
  readonly model = 'tone-placeholder';
  readonly voice = 'mock';
  readonly maxChars = 1000;
  async synthesize(req: TtsRequest): Promise<AiResult<{ wav: Buffer }>> {
    const rate = 24000;
    const toks = tokenize(req.text).filter((t) => /[\p{L}\p{N}]/u.test(t));
    const perTok = 0.22 / (req.speed ?? 1);
    const pause = (t: string) => (/[。！？!?.]$/.test(t) ? 0.35 : /[，、；：,;:]$/.test(t) ? 0.18 : 0);
    const total = Math.max(0.3, toks.reduce((a, t) => a + perTok + pause(t), 0) / 1);
    const samples = new Int16Array(Math.ceil(total * rate));
    let t = 0;
    for (const tok of toks) {
      const a = Math.floor(t * rate);
      const n = Math.floor(perTok * rate);
      for (let i = 0; i < n && a + i < samples.length; i++) {
        const env = Math.sin((Math.PI * i) / n);
        samples[a + i] = Math.round(2400 * env * Math.sin((2 * Math.PI * 180 * i) / rate));
      }
      t += perTok + pause(tok);
    }
    return { data: { wav: pcmToWav(samples, rate) }, usage: { ...emptyUsage(), calls: 1, chars: req.text.length }, source: MOCK_SOURCE(this.model) };
  }
}
