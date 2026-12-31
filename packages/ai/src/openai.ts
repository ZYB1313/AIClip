// OpenAI-compatible adapter (chat/completions + audio/transcriptions). Works with any provider that
// exposes these endpoints; base URL and model ids come from settings.
import { openAsBlob, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { Segment } from '@vibedeck/core';
import { dispatcherFor, fetchRetry } from './http';
import { parseWith, repairPrompt } from './json';
import { spreadWords } from './mock';
import { emptyUsage, type AiResult, type JsonRequest, type LlmProvider, type ProviderConfig, type SttProvider, type SttRequest } from './types';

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

interface VerboseJson {
  text: string;
  language?: string;
  duration?: number;
  segments?: { start: number; end: number; text: string }[];
  words?: { word: string; start: number; end: number }[];
}

export class OpenAiCompatibleStt implements SttProvider {
  readonly mock = false;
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
