import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Segment } from '@vibedeck/core';
import { emptyUsage, type AiResult, type JsonRequest, type LlmProvider, type SttProvider, type SttRequest } from './types';

const MOCK_SOURCE = (model: string) => ({ provider: 'mock', model, mock: true });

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
 *  - fixture: `$VIBEDECK_MOCK_FIXTURES/<mediaHash>.json` holds the known script of a test clip
 *  - placeholder: one segment per detected speech range, text "〔模拟转写·第N段〕"
 */
export class MockStt implements SttProvider {
  readonly id = 'mock';
  readonly mock = true;
  model = 'placeholder';
  constructor(private fixturesDir = process.env.VIBEDECK_MOCK_FIXTURES ?? '') {}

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
