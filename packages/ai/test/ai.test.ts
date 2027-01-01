import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { alignTextToSpeech, dispatcherFor, extractJson, proxiedFetch, GlmAsrStt, MockLlm, MockStt, MockTts, parseWith, pcmToWav, sttDialectOf, tokenize, toSegments } from '../src';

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

describe('GLM-ASR and TTS', () => {
  it('detects the GLM speech-to-text dialect', () => {
    expect(sttDialectOf({ baseUrl: 'https://open.bigmodel.cn/api/paas/v4', models: { stt: 'glm-asr-2512' } })).toBe('glm');
    expect(sttDialectOf({ baseUrl: 'https://example.com/v1', models: { stt: 'glm-asr' } })).toBe('glm');
    expect(sttDialectOf({ baseUrl: 'https://api.openai.com/v1', models: { stt: 'whisper-1' } })).toBe('openai');
    expect(sttDialectOf({ sttDialect: 'openai', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', models: {} })).toBe('openai');
  });

  it('spreads plain text over speech ranges only', () => {
    const segs = alignTextToSpeech('你好世界。今天很好！', [{ start: 1, end: 3 }, { start: 6, end: 8 }], 10, 'a');
    expect(segs).toHaveLength(2);
    const words = segs.flatMap((s) => s.words);
    for (const w of words) expect((w.start >= 1 && w.end <= 3.001) || (w.start >= 6 && w.end <= 8.001)).toBe(true);
    expect(segs[0].text).toBe('你好世界。');
    expect(alignTextToSpeech('  ', [], 5, 'a')).toEqual([]);
  });

  it('sends GLM a wav file with model and context, and maps its text reply', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'glm '));
    const wav = join(dir, 'chunk 0.wav');
    writeFileSync(wav, pcmToWav(new Int16Array(1600), 16000));
    let seen: FormData | null = null;
    let url = '';
    const orig = globalThis.fetch;
    globalThis.fetch = (async (u: string, init: RequestInit) => {
      url = u;
      seen = init.body as FormData;
      return new Response(JSON.stringify({ id: 'x', text: '大家好。欢迎收看！' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    try {
      const stt = new GlmAsrStt({ id: 'glm', kind: 'openai-compatible', label: 'GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4/', models: { stt: 'glm-asr-2512' } }, 'k', 'glm-asr-2512');
      expect(stt.chunking).toEqual({ maxSec: 28, format: 'wav' });
      const r = await stt.transcribe({ assetId: 'a', audioPath: wav, mediaHash: 'h', language: 'zh', durationSec: 6, speechRanges: [{ start: 0.5, end: 5.5 }], prompt: '上一段' });
      expect(url).toBe('https://open.bigmodel.cn/api/paas/v4/audio/transcriptions');
      const f = seen as unknown as FormData;
      expect(f.get('model')).toBe('glm-asr-2512');
      expect(f.get('prompt')).toBe('上一段');
      expect((f.get('file') as File).name).toMatch(/\.wav$/);
      expect(f.get('timestamp_granularities[]')).toBeNull();
      expect(r.data.segments.map((s) => s.text)).toEqual(['大家好。', '欢迎收看！']);
      expect(r.source.mock).toBe(false);
    } finally {
      globalThis.fetch = orig;
    }
  });

  it('mock TTS writes a labelled WAV whose length follows the text', async () => {
    const tts = new MockTts();
    const a = await tts.synthesize({ text: '你好。' });
    const b = await tts.synthesize({ text: '你好，这是一段比较长的测试文案。' });
    expect(a.data.wav.subarray(0, 4).toString('latin1')).toBe('RIFF');
    expect(b.data.wav.length).toBeGreaterThan(a.data.wav.length);
    expect(a.source.mock).toBe(true);
    expect(b.usage.chars).toBe(16);
  });
});

describe('proxied requests', () => {
  it('sends multipart bodies through a proxy dispatcher as real multipart', async () => {
    const { createServer } = await import('node:http');
    let seen = '';
    let ctype = '';
    // a tiny forward proxy that answers the request itself
    const srv = createServer((req, res) => {
      ctype = String(req.headers['content-type']);
      req.on('data', (c) => (seen += c));
      req.on('end', () => res.end('{"ok":true}'));
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as { port: number }).port;
    try {
      const fd = new FormData();
      fd.append('model', 'glm-asr-2512');
      fd.append('file', new Blob([new Uint8Array(4)], { type: 'audio/wav' }), 'a.wav');
      const res = await proxiedFetch('http://example.test/audio/transcriptions', { method: 'POST', body: fd, dispatcher: dispatcherFor(`http://127.0.0.1:${port}`) });
      expect(res.status).toBe(200);
      expect(ctype).toMatch(/^multipart\/form-data; boundary=/);
      expect(seen).toContain('glm-asr-2512');
      expect(seen).toContain('filename="a.wav"');
    } finally {
      srv.close();
    }
  });
});
