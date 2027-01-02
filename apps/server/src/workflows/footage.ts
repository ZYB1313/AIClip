// footage_analyze: what each piece of B-roll / screen recording / image shows (vision model on sampled
// frames — images only, never video input) → asset.analysis.
// broll_match: "按口播自动配画面" — match every voice-over sentence to footage by content and lay it on the
// picture track (V2) as full-frame B-roll, as one undoable timeline edit.
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  applyTimelineOp,
  AUTO_BROLL_NOTE,
  CaptionsFileSchema,
  clipToRanges,
  DIRS,
  EditError,
  FILES,
  footageOf,
  heuristicMatch,
  isSpeakerShot,
  isVisualAsset,
  planBrollPlacements,
  secToFrame,
  type Asset,
  type EditState,
  type FootageAnalysis,
  type FootageItem,
} from '@aiclip/core';
import { cacheGet, cachePut, projectDb } from '../db';
import type { JobContext } from '../jobs';
import { nowIso, readJsonIf } from '../fsutil';
import { contactSheet, grabFrame } from '../media';
import type { ProjectHandle } from '../projects';
import { commitEdit, loadState } from '../timeline-state';
import { sentencesFrom } from './music';
import { gateway, type Services } from './services';

const AnalysisReply = z.object({
  summary: z.string().nullish().transform((v) => v ?? ''),
  tags: z.array(z.string()).nullish().catch([]).transform((v) => v ?? []),
  moments: z
    .array(z.object({ tile: z.coerce.number().int().nonnegative(), text: z.string() }))
    .nullish()
    .catch([])
    .transform((v) => v ?? []),
});

const SYSTEM_LOOK = `你是剪辑助理，给素材库写画面内容卡片，方便之后按口播内容找画面。
只描述画面里看得见、能核实的东西：场景、人物动作、物体、屏幕上的界面和文字、镜头运动。不评价好不好看。
summary 一句话（30 字内）；tags 5–10 个名词短语（中文）；moments 每格一句，格号见图上的 t0、t1…。`;

/** sample times (seconds) for a clip: 2–8 frames, evenly spread, never the very first/last frame */
export const sampleTimes = (duration: number) => {
  const n = Math.max(2, Math.min(8, Math.ceil(duration / 4)));
  return Array.from({ length: n }, (_, k) => +((duration * (k + 0.5)) / n).toFixed(2));
};

/** Analyse one asset (cached by content hash + provider). Returns the analysis written to the asset. */
async function analyzeAsset(s: Services, h: ProjectHandle, a: Asset, ctx: JobContext): Promise<FootageAnalysis> {
  const vlm = await gateway().llm('vlm');
  const db = projectDb(h.root);
  const key = `footage:${a.hash}:${vlm.id}:${vlm.model}`;
  const cached = cacheGet<FootageAnalysis>(db, key);
  if (cached) {
    ctx.log(`${a.originalName}：画面内容来自缓存`);
    return cached;
  }
  const f = footageOf(a);
  const name = a.originalName.replace(/\.[^.]+$/, '');
  const dir = join(h.root, DIRS.temp, 'footage', a.id);
  mkdirSync(dir, { recursive: true });
  const times = f.still ? [0] : sampleTimes(a.probe.duration);
  let images: string[] = [];
  let sheet = '';
  if (!vlm.mock) {
    const src = s.projects.abs(h, f.still ? a.path : (a.proxyPath ?? a.path));
    if (f.still) images = [src];
    else
      for (let k = 0; k < times.length; k++) {
        const out = join(dir, `t${k}.jpg`);
        if (!existsSync(out)) await grabFrame(src, times[k], out, 480);
        images.push(out);
      }
    sheet = join(dir, 'sheet.jpg');
    await contactSheet(images, sheet, { cols: Math.min(4, images.length), tileW: 360, labels: times.map((t, k) => `t${k} ${t.toFixed(1)}s`) });
  }
  const res = await vlm.completeJson({
    task: 'footage-look',
    schema: AnalysisReply,
    system: SYSTEM_LOOK,
    prompt: `素材「${a.originalName}」（${f.still ? '图片' : `视频 ${a.probe.duration.toFixed(1)} 秒`}），接触表里共 ${times.length} 格。输出 {"summary","tags":[...],"moments":[{"tile","text"}]}。`,
    images: sheet ? [{ path: sheet, mime: 'image/jpeg', label: `${a.originalName} 接触表` }] : undefined,
    mock: () => ({
      // no vision model: only the file name is known. Labelled, never passed off as a description.
      summary: `〔模拟视觉·只看了文件名〕${name}`,
      tags: [...new Set(name.split(/[\s_\-.()（）]+/).filter((x) => x.length > 1))].slice(0, 8),
      moments: [],
    }),
  });
  ctx.usage(res.usage, res.source, gateway().config('vlm'));
  const analysis: FootageAnalysis = {
    source: res.source,
    summary: res.data.summary.trim(),
    tags: res.data.tags.map((x) => x.trim()).filter(Boolean).slice(0, 12),
    moments: res.data.moments.filter((m) => m.tile < times.length && m.text.trim()).map((m) => ({ t: times[m.tile], text: m.text.trim() })),
    analyzedAt: nowIso(),
  };
  if (!res.source.mock) cachePut(db, key, 'footage', analysis);
  return analysis;
}

export function footageAnalyzeHandler(s: Services) {
  return async (ctx: JobContext) => {
    const h = s.projects.get(ctx.project.id);
    const ids = ctx.params.assetIds as string[] | undefined;
    const force = ctx.params.force === true;
    const list = s.projects.assets(h).assets.filter((a) => isVisualAsset(a) && (ids ? ids.includes(a.id) : force || !a.analysis));
    if (!list.length) return { artifacts: [], message: '没有需要分析的画面素材' };
    ctx.ensureBudget();
    let mock = false;
    for (let i = 0; i < list.length; i++) {
      ctx.progress(i / list.length, `看画面：${list[i].originalName}`);
      const an = await analyzeAsset(s, h, list[i], ctx);
      mock ||= an.source.mock;
      s.projects.updateAsset(h, list[i].id, (a) => void (a.analysis = an));
    }
    return { artifacts: [FILES.assets], message: `已分析 ${list.length} 个画面素材${mock ? '（模拟视觉模型：只用了文件名）' : ''}` };
  };
}

// ------------------------------------------------------------------ matching

const MatchReply = z.object({
  picks: z
    .array(
      z.object({
        sentence: z.coerce.number().int(),
        assetId: z.string().nullish().transform((v) => v || ''),
        start: z.coerce.number().nonnegative().nullish().catch(null).transform((v) => v ?? null),
        reason: z.string().nullish().transform((v) => v ?? ''),
      }),
    )
    .catch([]),
});

const SYSTEM_MATCH = `你是剪辑师，给口播/配音配画面（B-roll）。按每句话的内容，从素材库里挑最贴切的画面：
说到什么就给看什么；同一段素材不要连着用太多次，能换就换；start 指向素材里最贴切的那一刻（秒）。
素材比句子短没关系，系统会接上下一段。只能用列表里的 assetId，不编造素材。`;

export function brollMatchHandler(s: Services) {
  return async (ctx: JobContext) => {
    const h = s.projects.get(ctx.project.id);
    const project = s.projects.read(h);
    if (!project.gates.roughcutLocked) throw new Error('先在粗剪里锁定粗剪，再自动配画面');
    if (project.gates.finalLocked) throw new Error('成片已锁定，不能再改时间线');
    if (project.gates.storyboardLocked) throw new Error('分镜已锁定，解锁后才能自动配画面');
    const assets = s.projects.assets(h).assets;
    let visuals = assets.filter(isVisualAsset);
    if (!visuals.length) throw new Error('还没有画面素材：先导入 B-roll、录屏或图片');
    const captions = readJsonIf(join(h.root, FILES.captions), CaptionsFileSchema)?.captions ?? [];
    const sentences = sentencesFrom(captions);
    if (!sentences.length) throw new Error('时间线上没有字幕/口播句子，无法按内容配画面');
    ctx.ensureBudget();

    // 1. content of every clip (vision model on frames; cached)
    const missing = visuals.filter((a) => !a.analysis);
    for (let i = 0; i < missing.length; i++) {
      ctx.progress((0.5 * i) / missing.length, `看画面：${missing[i].originalName}`);
      const an = await analyzeAsset(s, h, missing[i], ctx);
      s.projects.updateAsset(h, missing[i].id, (a) => void (a.analysis = an));
    }
    if (missing.length) visuals = s.projects.assets(h).assets.filter(isVisualAsset);
    const footage: FootageItem[] = visuals.map(footageOf);

    // 2. which sentences need a picture: every one when the voice has no picture of its own
    const before = loadState(h);
    const tl = before.timeline;
    const fps = tl.fps;
    const voiceAssets = new Set(tl.tracks.find((t) => t.id === 'a_roll')?.clips.map((c) => c.assetId) ?? []);
    const voiceOnly = [...voiceAssets].every((id) => !assets.find((a) => a.id === id)?.probe.hasVideo);
    const mode = ctx.params.mode === 'all' || ctx.params.mode === 'relevant' ? (ctx.params.mode as 'all' | 'relevant') : voiceOnly ? 'all' : 'relevant';
    const coverAll = mode === 'all';
    ctx.log(`${voiceOnly ? '配音没有画面：每句都配' : '口播有人物画面：只在内容对得上的句子配'}（${sentences.length} 句，${footage.length} 个素材）`);

    // 3. the editor's choice
    ctx.progress(0.55, '按内容匹配画面');
    const llm = await gateway().llm('llm.plan');
    const res = await llm.completeJson({
      task: 'broll-match',
      schema: MatchReply,
      system: `${SYSTEM_MATCH}\n\n项目规则（AGENTS.md）：\n${s.projects.readText(h, FILES.agents).slice(0, 3000)}`,
      prompt: [
        `口播句子（编号 · 时长 · 文本）：\n${sentences.map((x, i) => `[${i}] ${((x.endFrame - x.startFrame) / fps).toFixed(1)}s ${x.text}`).join('\n')}`,
        `素材库（assetId · 名称 · 类型 · 内容）：\n${footage
          .map((f) => `${f.id} · ${f.name} · ${f.still ? '图片' : `视频 ${f.duration.toFixed(1)}s`} · ${f.text.slice(0, 160)}${f.moments.length ? ` · 片段：${f.moments.map((m) => `${m.t}s ${m.text}`).join('；')}` : ''}`)
          .join('\n')}`,
        coverAll ? '这是纯配音，没有人物画面：每一句都必须配素材。' : '口播本身有人物画面：只给内容明显对得上、配了画面更好懂的句子配素材，其余不输出（保持人物）。',
        '输出 JSON：{"picks":[{"sentence":句子编号,"assetId":"…","start":秒或null,"reason":"一句话理由"}]}',
      ].join('\n\n'),
      mock: () => ({ picks: heuristicMatch(sentences, footage, coverAll) }),
    });
    ctx.usage(res.usage, res.source, gateway().config('llm.plan'));
    const known = new Set(footage.map((f) => f.id));
    let picks = res.data.picks.filter((p) => known.has(p.assetId));
    if (coverAll) {
      // a model that skipped sentences: the rules fill them, so a voice-over never shows black
      const have = new Set(picks.map((p) => p.sentence));
      const fill = heuristicMatch(sentences, footage, true).filter((p) => !have.has(p.sentence));
      if (fill.length) ctx.log(`模型漏了 ${fill.length} 句，用规则补上`, 'warn');
      picks = [...picks, ...fill];
    }

    // 4. onto the picture track: replace earlier auto B-roll, never touch motion shots or hand-placed media
    let st: EditState = before;
    const ectx = { assetFrames: Object.fromEntries(assets.map((a) => [a.id, secToFrame(a.probe.duration, fps)])), now: nowIso() };
    const apply = (op: Parameters<typeof applyTimelineOp>[1]) => {
      try {
        st = applyTimelineOp(st, op, ectx);
      } catch (e) {
        if (e instanceof EditError) ctx.log(e.message, 'warn');
        else throw e;
      }
    };
    if (ctx.params.replace !== false) for (const sh of st.shotPlan?.shots.filter((x) => x.notes === AUTO_BROLL_NOTE && !x.locked) ?? []) apply({ op: 'shotClear', shotId: sh.id });
    const shots = st.shotPlan?.shots ?? [{ startFrame: 0, endFrame: tl.durationFrames, visualType: 'speaker' as const }];
    const free = (st.shotPlan ? st.shotPlan.shots.filter((x) => isSpeakerShot(x) && !x.locked) : shots).map((x) => ({ startFrame: x.startFrame, endFrame: x.endFrame }));
    const placements = clipToRanges(planBrollPlacements(sentences, picks, footage, fps, tl.durationFrames), free, fps);
    ctx.progress(0.85, `放到时间线：${placements.length} 段`);
    const byId = new Map(footage.map((f) => [f.id, f]));
    for (const p of placements) {
      const f = byId.get(p.assetId)!;
      apply({
        op: 'placeMedia',
        assetId: p.assetId,
        startFrame: p.startFrame,
        endFrame: p.endFrame,
        effectId: 'broll-full',
        params: { mediaStart: p.mediaStart, move: f.still ? 'push-in' : 'none', fit: f.screen ? 'contain' : 'cover' },
        note: AUTO_BROLL_NOTE,
        intentNote: p.reason,
      });
    }
    const placed = st.shotPlan?.shots.filter((x) => x.notes === AUTO_BROLL_NOTE) ?? [];
    if (!placed.length && !before.shotPlan?.shots.some((x) => x.notes === AUTO_BROLL_NOTE)) {
      return { artifacts: [], message: coverAll ? '没有可以配画面的位置（镜头都已有动效或已锁定）' : '没有找到和口播内容明显对得上的画面；纯配音项目可以选「每句都配」' };
    }
    commitEdit(h, before, st, '按口播自动配画面');
    const covered = placed.reduce((n, x) => n + x.endFrame - x.startFrame, 0) / Math.max(1, tl.durationFrames);
    const mock = res.source.mock || visuals.some((a) => a.analysis?.source.mock);
    return {
      artifacts: [FILES.shotPlan, FILES.timeline],
      message: `已配 ${placed.length} 个画面镜头，覆盖 ${Math.round(covered * 100)}% 时长，可撤销${mock ? '（规则匹配：模拟模型，只按文件名/描述里的词）' : ''}`,
    };
  };
}
