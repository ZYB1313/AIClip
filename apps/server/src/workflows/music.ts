// music-plan: analyse BGM (beatmap.json) and plan entrances, exits, pauses and the climax (audio_plan.json).
import { join } from 'node:path';
import { z } from 'zod';
import { advanceStage, AudioPlanSchema, BeatmapSchema, CaptionsFileSchema, FILES, frameToSec, secToFrame, type AudioPlan, type Beatmap, type BeatmapTrack, type Caption } from '@vibedeck/core';
import { analyzeTrack } from '../audio/beats';
import { cacheGet, cachePut, projectDb } from '../db';
import type { JobContext } from '../jobs';
import { nowIso, readJsonIf, writeJsonVersioned } from '../fsutil';
import type { ProjectHandle } from '../projects';
import { readTimeline } from './roughcut';
import { gateway, type Services } from './services';

/** The prompt shown in the video (06:45 frame), translated; used verbatim as the music director's brief. */
export const MUSIC_PROMPT_ORIGINAL = `先完整听一遍口播，分析每一段的目的和情绪。
真的去听音乐，不要只看文件名。
规划入场、退场、停顿和高潮。
重点和包袱可以专门设计。
允许留白，不必从头到尾铺满。`;

export interface Sentence {
  segmentId: string;
  text: string;
  startFrame: number;
  endFrame: number;
}

export function sentencesFrom(captions: Caption[]): Sentence[] {
  const out: Sentence[] = [];
  for (const c of captions) {
    const last = out[out.length - 1];
    if (last && last.segmentId === (c.segmentId ?? c.id)) {
      last.text += c.text;
      last.endFrame = c.endFrame;
    } else out.push({ segmentId: c.segmentId ?? c.id, text: c.text, startFrame: c.startFrame, endFrame: c.endFrame });
  }
  return out;
}

const NUM = /[0-9０-９零一二两三四五六七八九十百千万亿%％倍]/;

/** Index of the sentence that best carries the "result" (numbers, 倍, 结果…), used as the climax. */
export function highlightIndex(s: Sentence[]): number {
  let best = -1;
  let score = 0;
  s.forEach((x, i) => {
    let v = 0;
    if (/数据|结果|提升|降到|倍|%|快|增长|节省/.test(x.text)) v += 2;
    if (NUM.test(x.text)) v += 1;
    if (/！|!/.test(x.text)) v += 1;
    if (i === 0 || i === s.length - 1) v -= 1;
    if (v > score) [score, best] = [v, i];
  });
  return best >= 0 ? best : Math.floor(s.length * 0.6);
}

const PlanSchema = z.object({
  voiceSections: z.array(z.object({ startFrame: z.number().int(), endFrame: z.number().int(), purpose: z.string(), emotion: z.string(), energy: z.number().min(0).max(1) })),
  bgm: z.array(z.object({ assetId: z.string(), srcIn: z.number().nonnegative(), srcOut: z.number().positive(), tlStartFrame: z.number().int().nonnegative(), tlEndFrame: z.number().int().positive(), gainDb: z.number(), fadeInMs: z.number().int(), fadeOutMs: z.number().int(), duck: z.boolean(), purpose: z.string() })),
  silences: z.array(z.object({ startFrame: z.number().int(), endFrame: z.number().int(), reason: z.string() })),
  highlights: z.array(z.object({ frame: z.number().int(), note: z.string() })),
  notes: z.string(),
});

/** Deterministic plan used by the mock provider: align the music's drop with the climax sentence. */
export function heuristicMusicPlan(sentences: Sentence[], tracks: BeatmapTrack[], fps: number, totalFrames: number): z.infer<typeof PlanSchema> {
  const hi = highlightIndex(sentences);
  const voiceSections = sentences.map((s, i) => {
    const first = i === 0;
    const last = i === sentences.length - 1;
    const isHi = i === hi;
    return {
      startFrame: s.startFrame,
      endFrame: s.endFrame,
      purpose: first ? '开场：打招呼、引出话题' : last ? '收尾：总结与致谢' : isHi ? '给出结果，让人相信' : '展开说明',
      emotion: first ? '亲切、轻松' : last ? '温和、收束' : isHi ? '振奋、确定' : '专注、平稳',
      energy: first ? 0.35 : last ? 0.3 : isHi ? 0.85 : 0.5,
    };
  });
  const track = tracks[0];
  const bgm: z.infer<typeof PlanSchema>['bgm'] = [];
  const silences: z.infer<typeof PlanSchema>['silences'] = [];
  const highlights: z.infer<typeof PlanSchema>['highlights'] = [];
  if (track) {
    const hiStart = sentences[hi] ? frameToSec(sentences[hi].startFrame, fps) : 0;
    const drop = track.sections.find((x) => x.label === 'drop');
    // start the music so that its drop lands on the climax sentence; fall back to the intro at 0
    let srcIn = drop ? Math.max(0, drop.start - hiStart) : 0;
    let tlStart = drop ? Math.max(0, hiStart - drop.start) : 0;
    // music enters after the opening line (the hook), if the opening is short
    const opening = sentences[0] ? frameToSec(sentences[0].endFrame, fps) : 0;
    if (tlStart < opening && opening < 6) {
      srcIn += opening - tlStart;
      tlStart = opening;
    }
    const total = frameToSec(totalFrames, fps);
    const srcOut = Math.min(track.duration, srcIn + (total - tlStart) + 1.5);
    bgm.push({
      assetId: track.assetId,
      srcIn: +srcIn.toFixed(3),
      srcOut: +srcOut.toFixed(3),
      tlStartFrame: secToFrame(tlStart, fps),
      tlEndFrame: Math.min(totalFrames + secToFrame(1.5, fps), secToFrame(tlStart + (srcOut - srcIn), fps)),
      gainDb: -20,
      fadeInMs: 1200,
      fadeOutMs: 1800,
      duck: true,
      purpose: drop ? `高潮段落（${drop.start.toFixed(1)}s 起）对齐"${sentences[hi]?.text.slice(0, 12)}…"` : '整段铺底',
    });
    if (sentences[hi]) {
      highlights.push({ frame: sentences[hi].startFrame, note: '结果句：音乐进入高潮' });
      const gap = secToFrame(0.6, fps);
      if (sentences[hi].startFrame - gap > (bgm[0]?.tlStartFrame ?? 0)) silences.push({ startFrame: sentences[hi].startFrame - gap, endFrame: sentences[hi].startFrame, reason: '结果出现前留白半拍' });
    }
  }
  return { voiceSections, bgm, silences, highlights, notes: track ? `BGM ${track.bpm} BPM；人声段落压低音乐（ducking）；结尾淡出。` : '没有背景音乐素材：全片只用人声。' };
}

export function loadMusic(h: ProjectHandle): { beatmap: Beatmap | null; audioPlan: AudioPlan | null } {
  return { beatmap: readJsonIf(join(h.root, FILES.beatmap), BeatmapSchema), audioPlan: readJsonIf(join(h.root, FILES.audioPlan), AudioPlanSchema) };
}

export function musicPlanHandler(s: Services) {
  return async (ctx: JobContext) => {
    const h = s.projects.get(ctx.project.id);
    const project = s.projects.read(h);
    if (project.gates.musicLocked) throw new Error('音乐已锁定，解锁后才能重新编排');
    const timeline = readTimeline(h);
    if (!timeline) throw new Error('请先锁定粗剪（音乐按粗剪后的口播来编排）');
    const captions = readJsonIf(join(h.root, FILES.captions), CaptionsFileSchema)?.captions ?? [];
    const bgms = s.projects.assets(h).assets.filter((a) => a.kind === 'bgm');
    const db = projectDb(h.root);
    const tracks: BeatmapTrack[] = [];
    for (let i = 0; i < bgms.length; i++) {
      ctx.progress((i / Math.max(1, bgms.length)) * 0.6, `分析音乐：${bgms[i].originalName}`);
      const key = `beat:${bgms[i].hash}:v1`;
      let t = cacheGet<BeatmapTrack>(db, key);
      if (!t) {
        t = await analyzeTrack(s.projects.abs(h, bgms[i].path), bgms[i].id);
        cachePut(db, key, 'beat', t);
      }
      t.assetId = bgms[i].id;
      tracks.push(t);
      ctx.log(`${bgms[i].originalName}: ${t.bpm} BPM, sections ${t.sections.map((x) => `${x.label}@${x.start}s`).join(' ')}`);
    }
    writeJsonVersioned(h.root, FILES.beatmap, BeatmapSchema, { tracks, createdAt: nowIso() });
    ctx.ensureBudget();
    ctx.progress(0.7, '编排音乐');
    const sentences = sentencesFrom(captions);
    const llm = await gateway().llm('llm.plan');
    const res = await llm.completeJson({
      task: 'music-plan',
      schema: PlanSchema,
      system: `你是音乐导演。导演给你的原话：\n${MUSIC_PROMPT_ORIGINAL}\n所有时间用整数帧（${timeline.fps} fps）。`,
      prompt: [
        `口播（粗剪后，${timeline.durationFrames} 帧）：\n${sentences.map((x) => `[${x.startFrame}-${x.endFrame}] ${x.text}`).join('\n')}`,
        `音乐分析（秒）：\n${JSON.stringify(tracks.map((t) => ({ assetId: t.assetId, bpm: t.bpm, duration: t.duration, sections: t.sections, downbeats: t.downbeats.slice(0, 64) })))}`,
        '输出 JSON：voiceSections（每段目的/情绪/能量）、bgm（素材片段 srcIn/srcOut 秒，放到时间线 tlStartFrame/tlEndFrame）、silences（留白）、highlights（重点）、notes。',
      ].join('\n\n'),
      mock: () => heuristicMusicPlan(sentences, tracks, timeline.fps, timeline.durationFrames),
    });
    ctx.usage(res.usage, res.source, gateway().config('llm.plan'));
    const plan: AudioPlan = {
      version: (loadMusic(h).audioPlan?.version ?? 0) + 1,
      locked: false,
      source: res.source,
      voiceSections: res.data.voiceSections,
      bgm: res.data.bgm.map((b, i) => ({ id: `bgm_${i + 1}`, ...b })),
      silences: res.data.silences,
      highlights: res.data.highlights,
      notes: res.data.notes,
      createdAt: nowIso(),
    };
    writeJsonVersioned(h.root, FILES.audioPlan, AudioPlanSchema, plan);
    s.projects.update(h, (p) => void (p.stage = advanceStage(p.stage, 'music')));
    return { artifacts: [FILES.beatmap, FILES.audioPlan], message: tracks.length ? `${tracks.length} 首音乐已分析，${plan.bgm.length} 段铺乐${res.source.mock ? '（规则编排，模拟 LLM）' : ''}` : '没有背景音乐素材，已生成纯人声方案' };
  };
}
