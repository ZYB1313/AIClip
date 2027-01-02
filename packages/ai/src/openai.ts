// OpenAI-compatible adapter (chat/completions + audio/transcriptions). Works with any provider that
// exposes these endpoints; base URL and model ids come from settings.
import { openAsBlob, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { Segment } from '@aiclip/core';
import { dispatcherFor, fetchRetry } from './http';
import { parseWith, repairPrompt } from './json';
import { spreadWords, tokenize } from './mock';
import { emptyUsage, type AiResult, type EmbedProvider, type JsonRequest, type LlmProvider, type ProviderConfig, type SttProvider, type SttRequest, type TtsProvider, type TtsRequest } from './types';

const baseOf = (cfg: ProviderConfig) => (cfg.baseUrl ?? 'https://api.openai.com/v1').replace(/\/$/, '');

const mimeOf = (p: string) => (p.endsWith('.png') ? 'image/png' : p.endsWith('.webp') ? 'image/webp' : 'image/jpeg');

export class OpenAiCompatibleLlm implements LlmProvider {
  readonly mock = false;
  readonly id: string;
  constructor(private cfg: ProviderConfig, private apiKey: string, readonly model: string) {
    this.id = cfg.id;
    if (!model) throw new Error(`provider ${cfg.id}: no model configured`);
  }

  async completeJson<T>(req: JsonRequest<T>): Promise<AiResult<T>> {
    const usage = emptyUsage();
    const content: unknown[] = [{ type: 'text', text: req.prompt }];
    for (const img of req.images ?? []) {
      if (img.label) content.push({ type: 'text', text: img.label });
      content.push({ type: 'image_url', image_url: { url: `data:${img.mime ?? mimeOf(img.path)};base64,${readFileSync(img.path).toString('base64')}` } });
      usage.images++;
    }
    const messages: unknown[] = [
      { role: 'system', content: `${req.system}\nReply with a single JSON object only.` },
      { role: 'user', content },
    ];
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await fetchRetry(`${(this.cfg.baseUrl ?? 'https://api.openai.com/v1').replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify({ model: this.model, messages, response_format: { type: 'json_object' }, max_tokens: req.maxTokens ?? 8000 }),
        dispatcher: dispatcherFor(this.cfg.httpProxy),
      });
      const json = (await res.json()) as { choices: { message: { content: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
      usage.calls++;
      usage.tokensIn += json.usage?.prompt_tokens ?? 0;
      usage.tokensOut += json.usage?.completion_tokens ?? 0;
      const text = json.choices?.[0]?.message?.content ?? '';
      const parsed = parseWith(req.schema, text);
      if (parsed.ok) return { data: parsed.data, usage, source: { provider: this.id, model: this.model, mock: false } };
      messages.push({ role: 'assistant', content: text }, { role: 'user', content: repairPrompt(parsed.error) });
      if (attempt === 1) throw new Error(`${req.task}: model output failed validation twice: ${parsed.error}`);
    }
    throw new Error('unreachable');
  }
}

/** OpenAI-compatible `/embeddings` (Zhipu embedding-3, OpenAI text-embedding-3, …); batches of 32 texts. */
export class OpenAiCompatibleEmbed implements EmbedProvider {
  readonly mock = false;
  readonly id: string;
  constructor(private cfg: ProviderConfig, private apiKey: string, readonly model: string) {
    this.id = cfg.id;
    if (!model) throw new Error(`provider ${cfg.id}: no embedding model configured`);
  }

  async embed(texts: string[]): Promise<AiResult<{ vectors: number[][] }>> {
    const usage = emptyUsage();
    const vectors: number[][] = [];
    for (let i = 0; i < texts.length; i += 32) {
      const batch = texts.slice(i, i + 32).map((t) => t.slice(0, 2000) || ' ');
      const res = await fetchRetry(`${baseOf(this.cfg)}/embeddings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify({ model: this.model, input: batch }),
        dispatcher: dispatcherFor(this.cfg.httpProxy),
      });
      const json = (await res.json()) as { data?: { index: number; embedding: number[] }[]; usage?: { prompt_tokens?: number; total_tokens?: number } };
      if (!json.data?.length) throw new Error(`embeddings: empty reply from ${this.cfg.label}`);
      usage.calls++;
      usage.tokensIn += json.usage?.prompt_tokens ?? json.usage?.total_tokens ?? 0;
      for (const d of [...json.data].sort((a, b) => a.index - b.index)) vectors.push(d.embedding);
    }
    return { data: { vectors }, usage, source: { provider: this.id, model: this.model, mock: false } };
  }
}

interface VerboseJson {
  text: string;
  language?: string;
  duration?: number;
  segments?: { start: number; end: number; text: string }[];
  words?: { word: string; start: number; end: number }[];
}

export class OpenAiCompatibleStt implements SttProvider {
  readonly mock = false;
  readonly chunking = { maxSec: 600, format: 'flac' as const };
  readonly id: string;
  constructor(private cfg: ProviderConfig, private apiKey: string, readonly model: string) {
    this.id = cfg.id;
    if (!model) throw new Error(`provider ${cfg.id}: no STT model configured`);
  }

  async transcribe(req: SttRequest): Promise<AiResult<{ segments: Segment[] }>> {
    const form = new FormData();
    form.append('file', await openAsBlob(req.audioPath), basename(req.audioPath));
    form.append('model', this.model);
    form.append('language', req.language.slice(0, 2));
    form.append('response_format', 'verbose_json');
    form.append('timestamp_granularities[]', 'word');
    form.append('timestamp_granularities[]', 'segment');
    // Whisper-style APIs have no hot-word field; a prompt listing the terms steers spelling the same way
    const prompt = [req.hotwords?.length ? `术语：${req.hotwords.slice(0, 60).join('、')}。` : '', req.prompt?.slice(-600) ?? ''].join('').trim();
    if (prompt) form.append('prompt', prompt);
    const res = await fetchRetry(`${(this.cfg.baseUrl ?? 'https://api.openai.com/v1').replace(/\/$/, '')}/audio/transcriptions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.apiKey}` },
      body: form,
      dispatcher: dispatcherFor(this.cfg.httpProxy),
    });
    const out = (await res.json()) as VerboseJson;
    return {
      data: { segments: toSegments(out, req.assetId) },
      usage: { ...emptyUsage(), calls: 1, audioSeconds: req.durationSec },
      source: { provider: this.id, model: this.model, mock: false },
    };
  }
}

/** Assign word timestamps to the segments that contain them; segments without words get spread words. */
export function toSegments(out: VerboseJson, assetId: string): Segment[] {
  const segs = out.segments?.length ? out.segments : [{ start: 0, end: out.duration ?? 0, text: out.text }];
  const words = out.words ?? [];
  return segs.map((s, i) => {
    const id = `${assetId}_seg${String(i + 1).padStart(3, '0')}`;
    const inSeg = words.filter((w) => (w.start + w.end) / 2 >= s.start && (w.start + w.end) / 2 < s.end + 0.01);
    const ws = inSeg.length
      ? inSeg.map((w, j) => ({ id: `${id}_w${String(j + 1).padStart(3, '0')}`, text: w.word.trim(), start: w.start, end: w.end, confidence: 1 }))
      : spreadWords(s.text.trim(), s.start, s.end, id);
    return { id, assetId, start: s.start, end: s.end, text: s.text.trim(), words: ws.filter((w) => w.text), speaker: 'S0' };
  });
}

/**
 * Zhipu GLM-ASR (POST {base}/audio/transcriptions). It accepts only .wav/.mp3, at most 30 s and 25 MB per
 * request, and replies with plain text (no timestamps). The workflow cuts audio at silences into ≤28 s WAV
 * chunks; timings come from spreading the recognised text over the chunk's detected speech ranges.
 */
export class GlmAsrStt implements SttProvider {
  readonly mock = false;
  readonly chunking = { maxSec: 28, format: 'wav' as const };
  readonly id: string;
  constructor(private cfg: ProviderConfig, private apiKey: string, readonly model: string) {
    this.id = cfg.id;
    if (!model) throw new Error(`provider ${cfg.id}: no STT model configured`);
  }

  async transcribe(req: SttRequest): Promise<AiResult<{ segments: Segment[] }>> {
    const form = new FormData();
    form.append('file', await openAsBlob(req.audioPath, { type: 'audio/wav' }), basename(req.audioPath));
    form.append('model', this.model);
    if (req.prompt) form.append('prompt', req.prompt.slice(-2000));
    for (const w of (req.hotwords ?? []).slice(0, 100)) form.append('hotwords', w);
    form.append('stream', 'false');
    const res = await fetchRetry(`${(this.cfg.baseUrl ?? 'https://open.bigmodel.cn/api/paas/v4').replace(/\/$/, '')}/audio/transcriptions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.apiKey}` },
      body: form,
      dispatcher: dispatcherFor(this.cfg.httpProxy),
    });
    const out = (await res.json()) as { text?: string; choices?: { message?: { content?: string } }[] };
    const text = (out.text ?? out.choices?.[0]?.message?.content ?? '').trim();
    return {
      data: { segments: alignTextToSpeech(text, req.speechRanges, req.durationSec, req.assetId) },
      usage: { ...emptyUsage(), calls: 1, audioSeconds: req.durationSec },
      source: { provider: this.id, model: this.model, mock: false },
    };
  }
}

/**
 * Places plain recognised text on a timeline: sentences are split at end punctuation, and every token is
 * given a time proportional to its length inside the detected speech ranges (silences get no words).
 * Used for providers that return no timestamps; good enough for rough-cut decisions and captions.
 */
export function alignTextToSpeech(text: string, speech: { start: number; end: number }[], duration: number, assetId: string): Segment[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const ranges = (speech.length ? speech : [{ start: 0, end: duration }]).filter((r) => r.end - r.start > 0.05);
  const total = ranges.reduce((a, r) => a + (r.end - r.start), 0) || duration || 1;
  /** speech-time offset → absolute time */
  const locate = (x: number) => {
    let left = x;
    for (const r of ranges) {
      const d = r.end - r.start;
      if (left < d) return { t: r.start + left, r };
      left -= d;
    }
    const r = ranges[ranges.length - 1] ?? { start: 0, end: duration };
    return { t: r.end, r };
  };
  const sentences = clean.match(/[^。！？!?；;\n]+[。！？!?；;]*/g) ?? [clean];
  const toks = sentences.map((s) => tokenize(s.trim()));
  const weight = (t: string) => Math.max(1, t.replace(/[，。！？、；：,.!?;:]/g, '').length);
  const sum = toks.flat().reduce((a, t) => a + weight(t), 0) || 1;
  let pos = 0;
  const segs: Segment[] = [];
  toks.forEach((ts, i) => {
    if (!ts.length) return;
    const id = `${assetId}_seg${String(segs.length + 1).padStart(3, '0')}`;
    const words = ts.map((tok, k) => {
      const d = (total * weight(tok)) / sum;
      const a = locate(pos);
      // a word never straddles a silence: its end stays inside the speech range it starts in
      const end = Math.min(a.r.end, a.t + d * 0.92);
      const w = { id: `${id}_w${String(k + 1).padStart(3, '0')}`, text: tok, start: +a.t.toFixed(3), end: +end.toFixed(3), confidence: 0.8 };
      pos += d;
      return w;
    });
    segs.push({ id, assetId, start: words[0].start, end: words[words.length - 1].end, text: sentences[i].trim(), words, speaker: 'S0' });
  });
  return segs;
}

/** OpenAI-compatible text-to-speech (POST {base}/audio/speech → WAV bytes). Zhipu GLM-TTS uses the same shape. */
export class OpenAiCompatibleTts implements TtsProvider {
  readonly mock = false;
  readonly id: string;
  readonly maxChars: number;
  constructor(private cfg: ProviderConfig, private apiKey: string, readonly model: string, readonly voice: string) {
    this.id = cfg.id;
    if (!model) throw new Error(`provider ${cfg.id}: no TTS model configured`);
    if (!voice) throw new Error(`provider ${cfg.id}: no TTS voice configured`);
    this.maxChars = /bigmodel\.cn|z\.ai/i.test(cfg.baseUrl ?? '') ? 1000 : 4000;
  }

  async synthesize(req: TtsRequest): Promise<AiResult<{ wav: Buffer }>> {
    const body: Record<string, unknown> = { model: this.model, input: req.text, voice: req.voice || this.voice, response_format: 'wav' };
    if (req.speed && req.speed !== 1) body.speed = Math.min(2, Math.max(0.5, req.speed));
    const res = await fetchRetry(`${baseOf(this.cfg)}/audio/speech`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify(body),
      dispatcher: dispatcherFor(this.cfg.httpProxy),
    });
    const type = res.headers.get('content-type') ?? '';
    const buf = Buffer.from(await res.arrayBuffer());
    if (type.includes('json')) throw new Error(`TTS: provider returned JSON instead of audio: ${buf.toString('utf8').slice(0, 300)}`);
    if (buf.subarray(0, 4).toString('latin1') !== 'RIFF') throw new Error(`TTS: provider did not return a WAV file (content-type ${type || 'unknown'})`);
    return {
      data: { wav: buf },
      usage: { ...emptyUsage(), calls: 1, chars: req.text.length },
      source: { provider: this.id, model: this.model, mock: false },
    };
  }
}
