// transcribe: speech-to-text for every A-roll asset → 01-文案与脚本/transcript.json (cached by media hash).
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DIRS, FILES, invertRanges, TranscriptSchema, type Segment, type Transcript } from '@vibedeck/core';
import type { Range } from '@vibedeck/core';
import { cacheGet, cachePut, projectDb } from '../db';
import type { JobContext } from '../jobs';
import { extractSpeechAudio } from '../media';
import { nowIso, readJsonIf, writeJsonVersioned } from '../fsutil';
import { advanceStage } from '@vibedeck/core';
import { gateway, type Services } from './services';

const CHUNK_SEC = 600;

/** Split long audio at silences so each request stays under provider size limits. */
export function planChunks(duration: number, silences: Range[], max = CHUNK_SEC): Range[] {
  const out: Range[] = [];
  let start = 0;
  while (duration - start > max) {
    const target = start + max;
    const cut = silences.filter((s) => s.start > start + max * 0.6 && s.start < target).pop();
    const at = cut ? (cut.start + cut.end) / 2 : target;
    out.push({ start, end: at });
    start = at;
  }
  out.push({ start, end: duration });
  return out;
}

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
    const existing = readJsonIf(join(h.root, FILES.transcript), TranscriptSchema);
    const segments: Segment[] = [];
    const audioHashes: Record<string, string> = {};
    const cacheDir = join(h.root, DIRS.vibe, 'cache');
    mkdirSync(cacheDir, { recursive: true });
    for (let i = 0; i < arolls.length; i++) {
      const a = arolls[i];
      audioHashes[a.id] = a.hash;
      const key = `stt:${a.hash}:${stt.id}:${stt.model}:${project.language}`;
      const cached = cacheGet<Segment[]>(db, key);
      if (cached) {
        ctx.log(`${a.originalName}: transcript from cache`);
        segments.push(...cached.map((seg) => ({ ...seg, assetId: a.id })));
        continue;
      }
      const silences = a.silences ?? [];
      const speech = invertRanges(silences, a.probe.duration);
      const chunks = stt.mock ? [{ start: 0, end: a.probe.duration }] : planChunks(a.probe.duration, silences);
      const assetSegs: Segment[] = [];
      for (let c = 0; c < chunks.length; c++) {
        const ch = chunks[c];
        ctx.progress((i + c / chunks.length) / arolls.length, `${a.originalName}：转写 ${c + 1}/${chunks.length}`);
        const audio = join(cacheDir, `${a.hash.slice(0, 16)}_${c}.flac`);
        if (!stt.mock && !existsSync(audio)) await extractSpeechAudio(s.projects.abs(h, a.path), audio, chunks.length > 1 ? ch : undefined);
        const res = await stt.transcribe({
          assetId: a.id,
          audioPath: audio,
          mediaHash: a.hash,
          language: project.language,
          durationSec: ch.end - ch.start,
          speechRanges: speech.filter((r) => r.end > ch.start && r.start < ch.end),
        });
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
    const transcript: Transcript = {
      language: project.language,
      source: { provider: stt.id, model: stt.model, mock: stt.mock },
      audioHashes: { ...(existing?.audioHashes ?? {}), ...audioHashes },
      segments,
      createdAt: nowIso(),
    };
    writeJsonVersioned(h.root, FILES.transcript, TranscriptSchema, transcript);
    s.projects.update(h, (p) => void (p.stage = advanceStage(p.stage, 'roughcut')));
    return { artifacts: [FILES.transcript], message: `转写完成：${segments.length} 段${stt.mock ? '（模拟服务）' : ''}` };
  };
}
