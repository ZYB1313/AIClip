// transcribe: speech-to-text for every A-roll asset → 01-文案与脚本/transcript.json (cached by media hash).
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DIRS, FILES, invertRanges, replaceInSegments, TranscriptSchema, type Segment, type Transcript } from '@aiclip/core';
import type { Range } from '@aiclip/core';
import { cacheGet, cachePut, projectDb } from '../db';
import type { JobContext } from '../jobs';
import { extractSpeechAudio } from '../media';
import { hashJson, nowIso, readJsonIf, writeJsonVersioned } from '../fsutil';
import { advanceStage } from '@aiclip/core';
import { gateway, type Services } from './services';

const CHUNK_SEC = 600;

/** AI voice-overs made by the tts workflow carry their own script timing: no speech-to-text needed. */
export const ttsSidecar = (root: string, hash: string) => join(root, DIRS.state, 'tts', `${hash}.json`);

/**
 * Split long audio at silences so each request stays under the provider's limit. Chunks are balanced
 * (31 s with a 28 s limit → about 15.5 + 15.5 s, not 28 + 3.5): providers reject very short pieces
 * ("不支持当前文件格式", "no audio segment found"), and a short tail also has too little context.
 */
export function planChunks(duration: number, silences: Range[], max = CHUNK_SEC): Range[] {
  if (duration <= max) return [{ start: 0, end: duration }];
  const out: Range[] = [];
  let start = 0;
  while (duration - start > max) {
    const left = duration - start;
    const n = Math.ceil(left / max);
    const ideal = left / n;
    const target = start + ideal;
    const hi = start + max; // never exceed the provider limit
    const lo = start + Math.max(ideal * 0.6, max * 0.35);
    const cut = silences
      .map((s) => ({ s, mid: (s.start + s.end) / 2 }))
      .filter(({ mid }) => mid > lo && mid < hi)
      .sort((a, b) => Math.abs(a.mid - target) - Math.abs(b.mid - target))[0];
    const at = cut ? Math.min(cut.mid, hi) : Math.min(target, hi);
    out.push({ start, end: at });
    start = at;
  }
  out.push({ start, end: duration });
  return out;
}

/** a provider reply that only means "this piece holds no speech" */
const NO_SPEECH = /no audio segment|未检测到|没有检测到语音/i;

export function transcribeHandler(s: Services) {
  return async (ctx: JobContext) => {
    const h = s.projects.get(ctx.project.id);
    const project = s.projects.read(h);
    const arolls = s.projects.assets(h).assets.filter((a) => a.kind === 'aroll' && a.probe.hasAudio).sort((a, b) => a.order - b.order);
    if (!arolls.length) throw new Error('没有带音频的口播素材，请先导入');
    ctx.ensureBudget();
    s.projects.update(h, (p) => void (p.stage = advanceStage(p.stage, 'transcribing')));
    const stt = await gateway().stt();
    const cfg = gateway().config('stt');
    const db = projectDb(h.root);
    const { hotwords, replacements } = project.transcription;
    if (hotwords.length) ctx.log(`热词 ${hotwords.length} 个：${hotwords.slice(0, 12).join('、')}${hotwords.length > 12 ? '…' : ''}${stt.mock ? '（模拟转写不使用热词）' : ''}`);
    const existing = readJsonIf(join(h.root, FILES.transcript), TranscriptSchema);
    const segments: Segment[] = [];
    const audioHashes: Record<string, string> = {};
    const cacheDir = join(h.root, DIRS.state, 'cache');
    mkdirSync(cacheDir, { recursive: true });
    for (let i = 0; i < arolls.length; i++) {
      const a = arolls[i];
      audioHashes[a.id] = a.hash;
      const side = ttsSidecar(h.root, a.hash);
      if (existsSync(side)) {
        const segs = (JSON.parse(readFileSync(side, 'utf8')) as { segments: Segment[] }).segments;
        ctx.log(`${a.originalName}: AI 配音自带逐字稿，不需要转写`);
        segments.push(...segs.map((seg) => ({ ...seg, assetId: a.id })));
        continue;
      }
      // hot words change what the provider hears: a different list is a different transcript
      const key = `stt:${a.hash}:${stt.id}:${stt.model}:${project.language}${hotwords.length && !stt.mock ? `:hw${hashJson(hotwords).slice(0, 12)}` : ''}`;
      const cached = cacheGet<Segment[]>(db, key);
      if (cached) {
        ctx.log(`${a.originalName}: transcript from cache`);
        segments.push(...cached.map((seg) => ({ ...seg, assetId: a.id })));
        continue;
      }
      const silences = a.silences ?? [];
      const speech = invertRanges(silences, a.probe.duration);
      const { maxSec, format } = stt.chunking;
      const chunks = stt.mock || !Number.isFinite(maxSec) ? [{ start: 0, end: a.probe.duration }] : planChunks(a.probe.duration, silences, maxSec);
      const assetSegs: Segment[] = [];
      let context = '';
      for (let c = 0; c < chunks.length; c++) {
        const ch = chunks[c];
        // speech ranges inside this chunk, relative to its start
        const local = speech
          .filter((r) => r.end > ch.start && r.start < ch.end)
          .map((r) => ({ start: Math.max(0, r.start - ch.start), end: Math.min(ch.end, r.end) - ch.start }));
        if (!stt.mock && silences.length && !local.some((r) => r.end - r.start > 0.25)) continue; // silence only: nothing to pay for
        ctx.progress((i + c / chunks.length) / arolls.length, `${a.originalName}：转写 ${c + 1}/${chunks.length}`);
        // the name carries the exact range: a different chunk plan never reuses a stale piece
        const audio = join(cacheDir, `${a.hash.slice(0, 16)}_${Math.round(ch.start * 100)}-${Math.round(ch.end * 100)}${format === 'wav' ? 'p' : ''}.${format}`);
        if (!stt.mock && !existsSync(audio)) await extractSpeechAudio(s.projects.abs(h, a.path), audio, chunks.length > 1 ? ch : undefined, format, format === 'wav' ? 2 : 0);
        let res;
        try {
          res = await stt.transcribe({
            assetId: a.id,
            audioPath: audio,
            mediaHash: a.hash,
            language: project.language,
            durationSec: ch.end - ch.start,
            speechRanges: local,
            prompt: context || undefined,
            hotwords: hotwords.length ? hotwords : undefined,
          });
        } catch (e) {
          if (!NO_SPEECH.test((e as Error).message)) throw e;
          ctx.log(`${a.originalName}：第 ${c + 1} 段没有人声，跳过`, 'warn');
          continue;
        }
        context = (context + res.data.segments.map((x) => x.text).join('')).slice(-1000);
        ctx.usage(res.usage, res.source, cfg);
        const off = stt.mock ? 0 : ch.start;
        for (const seg of res.data.segments) {
          const id = `${a.id}_seg${String(assetSegs.length + 1).padStart(3, '0')}`;
          assetSegs.push({
            ...seg,
            id,
            start: seg.start + off,
            end: seg.end + off,
            words: seg.words.map((w, k) => ({ ...w, id: `${id}_w${String(k + 1).padStart(3, '0')}`, start: w.start + off, end: w.end + off })),
          });
        }
      }
      if (!stt.mock || stt.model === 'fixture') cachePut(db, key, 'stt', assetSegs);
      ctx.log(`${a.originalName}: ${assetSegs.length} segments (${stt.mock ? `模拟：${stt.model}` : `${stt.id}/${stt.model}`})`);
      segments.push(...assetSegs);
    }
    // the project's find → replace list fixes recurring mis-recognitions in every new transcript
    const fixed = replacements.length ? replaceInSegments(segments, replacements) : { segments, count: 0 };
    if (fixed.count) ctx.log(`批量替换：${fixed.count} 处`);
    const transcript: Transcript = {
      language: project.language,
      source: { provider: stt.id, model: stt.model, mock: stt.mock },
      audioHashes: { ...(existing?.audioHashes ?? {}), ...audioHashes },
      segments: fixed.segments,
      createdAt: nowIso(),
    };
    writeJsonVersioned(h.root, FILES.transcript, TranscriptSchema, transcript);
    s.projects.update(h, (p) => void (p.stage = advanceStage(p.stage, 'roughcut')));
    return { artifacts: [FILES.transcript], message: `转写完成：${segments.length} 段${stt.mock ? '（模拟服务）' : ''}` };
  };
}
