import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { extractJson, MockLlm, MockStt, parseWith, tokenize, toSegments } from '../src';

describe('json helpers', () => {
  it('extracts fenced and embedded JSON', () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Sure! {"a":[1,2]} done')).toEqual({ a: [1, 2] });
  });
  it('reports schema errors with paths', () => {
    const r = parseWith(z.object({ n: z.number() }), '{"n":"x"}');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('n');
  });
});

describe('mock providers', () => {
  it('mock LLM runs the deterministic fallback and validates it', async () => {
    const r = await new MockLlm().completeJson({ task: 't', schema: z.object({ x: z.number() }), system: '', prompt: '', mock: () => ({ x: 2 }) });
    expect(r.data.x).toBe(2);
    expect(r.source.mock).toBe(true);
  });
  it('mock STT yields placeholder segments over speech ranges', async () => {
    const r = await new MockStt('').transcribe({ assetId: 'a', audioPath: '', mediaHash: 'none', language: 'zh', durationSec: 10, speechRanges: [{ start: 1, end: 3 }, { start: 5, end: 9 }] });
    expect(r.data.segments).toHaveLength(2);
    expect(r.data.segments[0].text).toContain('模拟转写');
    const w = r.data.segments[1].words;
    expect(w[0].start).toBeGreaterThanOrEqual(5);
    expect(w[w.length - 1].end).toBeLessThanOrEqual(9);
    expect(r.source).toMatchObject({ provider: 'mock', mock: true });
  });
  it('tokenizes Chinese per character with trailing punctuation', () => {
    expect(tokenize('你好，AI 剪辑。')).toEqual(['你', '好，', 'AI', '剪', '辑。']);
  });
});

describe('openai-compatible STT mapping', () => {
  it('assigns words to segments', () => {
    const segs = toSegments(
      { text: '', segments: [{ start: 0, end: 1, text: '你好' }, { start: 1, end: 2, text: '世界' }], words: [{ word: '你', start: 0, end: 0.4 }, { word: '好', start: 0.4, end: 0.9 }, { word: '世', start: 1.1, end: 1.4 }, { word: '界', start: 1.4, end: 1.9 }] },
      'a1',
    );
    expect(segs.map((s) => s.words.map((w) => w.text).join(''))).toEqual(['你好', '世界']);
  });
});
