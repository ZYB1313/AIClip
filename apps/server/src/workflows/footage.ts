// footage_analyze: what each piece of B-roll / screen recording / image shows (vision model on sampled
// frames — images only, never video input) → asset.analysis.
// broll_match: "按口播自动配画面" — match every voice-over sentence to footage by content and lay it on the
// picture track (V2) as full-frame B-roll, as one undoable timeline edit.
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  applyTimelineOp,
  AUTO_BROLL_LOW_NOTE,
  AUTO_BROLL_NOTE,
  BrollPrefsSchema,
  CaptionsFileSchema,
  clipToRanges,
  DIRS,
  EditError,
  FILES,
  footageOf,
  heuristicMatch,
  isAutoBroll,
  isSpeakerShot,
  isVisualAsset,
  planBrollPlacements,
  rankCandidates,
  sanitizePick,
  secToFrame,
  segmentsOf,
  type Asset,
  type BrollPick,
  type EditState,
  type FootageAnalysis,
  type FootageItem,
  type MatchPrefs,
  type MatchSentence,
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
    .array(z.object({ tile: z.coerce.number().int().nonnegative(), text: z.string(), flaw: z.string().nullish().catch(null) }))
    .nullish()
    .catch([])
    .transform((v) => v ?? []),
});

/** analysis version: 2 = a frame every ~2.5 s (up to 24), one line per frame, unusable frames flagged */
export const ANALYSIS_DETAIL = 2;

const SYSTEM_LOOK = `你是剪辑助理，给素材库写画面内容卡片。之后要按口播一句一句地找画面，所以要写得具体、能检索。
只写画面里看得见、能核实的东西：主体（人/物/界面）、动作、场景地点、景别（特写/近景/中景/全景/航拍）、镜头运动、屏幕上能读出的文字和软件界面。不评价好不好看，不猜画外的事。
summary 一句话（50 字内）；tags 6–12 个具体的中文名词短语（主体、场景、动作）；
moments 每格一句（15–40 字），写清这一格里有什么、和上一格比有什么变化，格号见图上的 t0、t1…；
这一格不能用时（黑屏、严重模糊、转场过渡、片头片尾字卡、水印遮挡、没有内容）在 flaw 里写原因，能用就不写 flaw。`;

/** sample times (seconds) for a clip: a frame every ~2.5 s, 2–24 frames, never the very first/last frame */
export const sampleTimes = (duration: number) => {
  const n = Math.max(2, Math.min(24, Math.ceil(duration / 2.5)));
  return Array.from({ length: n }, (_, k) => +((duration * (k + 0.5)) / n).toFixed(2));
};

/** an analysis worth redoing: none yet, or made before frame-by-frame descriptions / by the mock while a real model is set up */
export const staleAnalysis = (a: Asset, vlmMock: boolean) => !a.analysis || (!vlmMock && (a.analysis.source.mock || (a.analysis.detail ?? 1) < ANALYSIS_DETAIL));

/** Analyse one asset (cached by content hash + provider). Returns the analysis written to the asset. */
async function analyzeAsset(s: Services, h: ProjectHandle, a: Asset, ctx: JobContext): Promise<FootageAnalysis> {
  const vlm = await gateway().llm('vlm');
  const db = projectDb(h.root);
  const key = `footage:${a.hash}:${vlm.id}:${vlm.model}:d${ANALYSIS_DETAIL}`;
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
        const out = join(dir, `d${ANALYSIS_DETAIL}_t${k}.jpg`);
        if (!existsSync(out)) await grabFrame(src, times[k], out, 480);
        images.push(out);
      }
    sheet = join(dir, `sheet_d${ANALYSIS_DETAIL}.jpg`);
    const cols = images.length <= 4 ? images.length : images.length <= 9 ? 3 : images.length <= 16 ? 4 : 6;
    await contactSheet(images, sheet, { cols, tileW: images.length > 12 ? 300 : 360, labels: times.map((t, k) => `t${k} ${t.toFixed(1)}s`) });
  }
  const res = await vlm.completeJson({
    task: 'footage-look',
    schema: AnalysisReply,
    system: SYSTEM_LOOK,
    prompt: `素材「${a.originalName}」（${f.still ? '图片' : `视频 ${a.probe.duration.toFixed(1)} 秒`}），接触表里共 ${times.length} 格（${times.map((t, k) => `t${k}=${t}s`).join('，')}）。输出 {"summary","tags":[...],"moments":[{"tile","text","flaw"}]}。`,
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
    moments: res.data.moments
      .filter((m) => m.tile < times.length && m.text.trim())
      .map((m) => ({ t: times[m.tile], text: m.text.trim(), ...(m.flaw?.trim() ? { flaw: m.flaw.trim().slice(0, 40) } : {}) })),
    detail: ANALYSIS_DETAIL,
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
    const vlmMock = (await gateway().llm('vlm')).mock;
    const list = s.projects.assets(h).assets.filter((a) => isVisualAsset(a) && (ids ? ids.includes(a.id) : force || staleAnalysis(a, vlmMock)));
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
        end: z.coerce.number().nonnegative().nullish().catch(null).transform((v) => v ?? null),
        confidence: z.coerce.number().min(0).max(1).nullish().catch(null).transform((v) => v ?? 0.6),
        reason: z.string().nullish().transform((v) => v ?? ''),
      }),
    )
    .catch([]),
});

const SYSTEM_MATCH = `你是资深剪辑师，给口播/配音配画面（B-roll）。逐句弄清这句话具体在说什么（人、物、地点、动作、界面、数字），从素材库里挑「画面真的在展示这个东西」的片段。
1. 说到什么就看到什么：这句话的关键名词/动作要在片段描述里出现或明显对应。只是氛围相近不算；宁缺毋滥，拿不准就把 confidence 给低。
2. 精确到片段：start/end 用片段列表里最贴切那一段的秒数，不要从素材开头随便放。
3. 一句话较长、一个片段撑不满时，可以按顺序给同一句 2–3 个片段（同一个 sentence 输出多条）。
4. 同一个片段不要反复用；相邻句子尽量换画面，除非在讲同一件事。
5. 标了〔不可用〕的片段不要用；用户「不要的画面」绝对不能出现，「想要的画面」优先考虑；用户否决过的搭配不要再给。
6. 只能用列表里的 assetId，不编造素材。
confidence 0–1：0.8 以上 = 画面明确展示了这句话说的东西；0.5 = 相关但不精确；0.3 以下 = 只是凑数。`;

const SYSTEM_VERIFY = `你在核对自动配的画面。每一格是给一句口播配的画面截图，格号见左上角 #0、#1…。
只根据画面里看得见的东西，判断它是否在展示这句话说的内容。fit 0–1：1 = 明确展示了；0.5 = 沾边；0 = 无关或画面不可用（黑屏、模糊、转场）。不评价好不好看。`;

const VerifyReply = z.object({
  checks: z
    .array(z.object({ tile: z.coerce.number().int().nonnegative(), fit: z.coerce.number().min(0).max(1).catch(0.5), why: z.string().nullish().transform((v) => v ?? '') }))
    .catch([]),
});

const fmt = (x: number) => (Math.round(x * 10) / 10).toString();

/** the library as the model sees it: one header per asset, one line per piece */
function libraryText(footage: FootageItem[], maxLines = 700): string {
  const out: string[] = [];
  for (const f of footage) {
    out.push(`${f.id} · ${f.name} · ${f.still ? '图片' : `视频 ${f.duration.toFixed(1)}s`}${f.screen ? ' · 录屏/界面' : ''} · ${f.text.slice(0, 120)}`);
    if (!f.still && f.moments.length) for (const g of segmentsOf(f)) out.push(`    ${fmt(g.start)}–${fmt(g.end)}s ${g.text}${g.flaw ? ` 〔不可用：${g.flaw}〕` : ''}`);
    if (out.length > maxLines) {
      out.push('    …（素材太多，后面的省略）');
      break;
    }
  }
  return out.join('\n');
}

function prefsText(prefs: MatchPrefs, footage: FootageItem[], sentences: MatchSentence[]): string {
  const name = (id: string) => footage.find((f) => f.id === id)?.name ?? id;
  const lines: string[] = [];
  if (prefs.want.trim()) lines.push(`想要的画面：\n${prefs.want.trim()}`);
  if (prefs.avoid.trim()) lines.push(`不要的画面：\n${prefs.avoid.trim()}`);
  if (prefs.preferAssetIds.length) lines.push(`优先用的素材：${prefs.preferAssetIds.map(name).join('、')}`);
  const rej = prefs.rejects.filter((r) => footage.some((f) => f.id === r.assetId)).slice(-40);
  if (rej.length)
    lines.push(
      `用户否决过的搭配（这句话不要配这段）：\n${rej
        .map((r) => {
          const i = sentences.findIndex((x) => x.text === r.text);
          return `- ${i >= 0 ? `[${i}]` : `「${r.text.slice(0, 30)}」`} 不要 ${r.assetId} ${fmt(r.start)}–${fmt(r.end)}s`;
        })
        .join('\n')}`,
    );
  return lines.length ? `用户的偏好（个性化，必须遵守）：\n${lines.join('\n')}` : '';
}

const rejected = (p: BrollPick, s: MatchSentence, prefs: MatchPrefs, f: FootageItem) =>
  prefs.rejects.some((r) => r.assetId === p.assetId && r.text === s.text && (f.still || Math.max(0, Math.min(r.end, p.end ?? f.duration) - Math.max(r.start, p.start ?? 0)) > 0.3));

/**
 * Show the vision model one frame of every pick next to its sentence and let it say whether the picture
 * shows what is said. Returns fit per pick index (missing = not checked). Images only, never video.
 */
async function verifyPicks(s: Services, h: ProjectHandle, ctx: JobContext, picks: BrollPick[], sentences: MatchSentence[], byId: Map<string, FootageItem>, assets: Asset[]): Promise<Map<number, { fit: number; why: string }>> {
  const out = new Map<number, { fit: number; why: string }>();
  const vlm = await gateway().llm('vlm');
  if (vlm.mock) {
    ctx.log('视觉模型是模拟的，跳过画面核对（配置真实视觉模型后会逐段看图核对）', 'warn');
    return out;
  }
  const dir = join(h.root, DIRS.temp, 'broll-verify');
  mkdirSync(dir, { recursive: true });
  const list = picks.slice(0, 96);
  for (let b = 0; b < list.length; b += 12) {
    const batch = list.slice(b, b + 12);
    const images: string[] = [];
    for (let k = 0; k < batch.length; k++) {
      const p = batch[k];
      const f = byId.get(p.assetId)!;
      const a = assets.find((x) => x.id === p.assetId)!;
      if (f.still) {
        images.push(s.projects.abs(h, a.path));
        continue;
      }
      const t = Math.min(f.duration - 0.1, (p.start ?? 0) + Math.min(1, ((p.end ?? (p.start ?? 0) + 2) - (p.start ?? 0)) / 2));
      const file = join(dir, `${p.assetId}_${Math.round(t * 10)}.jpg`);
      if (!existsSync(file)) await grabFrame(s.projects.abs(h, a.proxyPath ?? a.path), Math.max(0, t), file, 360);
      images.push(file);
    }
    const sheet = join(dir, `sheet_${b / 12}.jpg`);
    await contactSheet(images, sheet, { cols: Math.min(4, images.length), tileW: 320, labels: batch.map((_, k) => `#${k}`) });
    ctx.progress(0.7 + (0.12 * b) / list.length, `看图核对画面 ${b + 1}–${b + batch.length}`);
    const res = await vlm.completeJson({
      task: 'broll-verify',
      schema: VerifyReply,
      system: SYSTEM_VERIFY,
      prompt: `${batch.map((p, k) => `#${k}：口播「${sentences[p.sentence].text}」`).join('\n')}\n输出 {"checks":[{"tile":格号,"fit":0到1,"why":"一句话"}]}`,
      images: [{ path: sheet, mime: 'image/jpeg', label: '配画面核对' }],
      mock: () => ({ checks: [] }),
    });
    ctx.usage(res.usage, res.source, gateway().config('vlm'));
    for (const c of res.data.checks) if (c.tile < batch.length) out.set(b + c.tile, { fit: c.fit, why: c.why });
  }
  return out;
}

export function brollMatchHandler(s: Services) {
  return async (ctx: JobContext) => {
    const h = s.projects.get(ctx.project.id);
    const project = s.projects.read(h);
    if (!project.gates.roughcutLocked) throw new Error('先在粗剪里锁定粗剪，再自动配画面');
    if (project.gates.finalLocked) throw new Error('成片已锁定，不能再改时间线');
    if (project.gates.storyboardLocked) throw new Error('分镜已锁定，解锁后才能自动配画面');
    const prefs: MatchPrefs = BrollPrefsSchema.parse(project.brollPrefs ?? {});
    const assets = s.projects.assets(h).assets;
    let visuals = assets.filter(isVisualAsset);
    if (!visuals.length) throw new Error('还没有画面素材：先导入 B-roll、录屏或图片');
    const captions = readJsonIf(join(h.root, FILES.captions), CaptionsFileSchema)?.captions ?? [];
    const sentences = sentencesFrom(captions);
    if (!sentences.length) throw new Error('时间线上没有字幕/口播句子，无法按内容配画面');
    ctx.ensureBudget();

    // 1. content of every clip, frame by frame (vision model on frames; cached)
    const vlmMock = (await gateway().llm('vlm')).mock;
    const missing = visuals.filter((a) => staleAnalysis(a, vlmMock));
    for (let i = 0; i < missing.length; i++) {
      ctx.progress((0.4 * i) / missing.length, `看画面：${missing[i].originalName}`);
      const an = await analyzeAsset(s, h, missing[i], ctx);
      s.projects.updateAsset(h, missing[i].id, (a) => void (a.analysis = an));
    }
    if (missing.length) visuals = s.projects.assets(h).assets.filter(isVisualAsset);
    const footage: FootageItem[] = visuals.map(footageOf).filter((f) => !prefs.avoidAssetIds.includes(f.id));
    if (!footage.length) throw new Error('所有画面素材都设成了「不用」，在素材箱里取消几个再试');
    const byId = new Map(footage.map((f) => [f.id, f]));

    // 2. which sentences need a picture: every one when the voice has no picture of its own
    const before = loadState(h);
    const tl = before.timeline;
    const fps = tl.fps;
    const voiceAssets = new Set(tl.tracks.find((t) => t.id === 'a_roll')?.clips.map((c) => c.assetId) ?? []);
    const voiceOnly = [...voiceAssets].every((id) => !assets.find((a) => a.id === id)?.probe.hasVideo);
    const mode = ctx.params.mode === 'all' || ctx.params.mode === 'relevant' ? (ctx.params.mode as 'all' | 'relevant') : voiceOnly ? 'all' : 'relevant';
    const coverAll = mode === 'all';
    // only part of the timeline ("换一段" on one shot): the auto shots it touches are redone, the rest stays
    const rawRange = ctx.params.range as { startFrame: number; endFrame: number } | undefined;
    let range = rawRange ? { startFrame: Math.max(0, rawRange.startFrame), endFrame: Math.min(tl.durationFrames, rawRange.endFrame) } : { startFrame: 0, endFrame: tl.durationFrames };
    const replace = ctx.params.replace !== false;
    const redo = (st0: EditState) => (st0.shotPlan?.shots ?? []).filter((x) => isAutoBroll(x) && !x.locked && x.endFrame > range.startFrame && x.startFrame < range.endFrame);
    if (rawRange && replace) for (const x of redo(before)) range = { startFrame: Math.min(range.startFrame, x.startFrame), endFrame: Math.max(range.endFrame, x.endFrame) };
    const targets = sentences.map((x, i) => ({ x, i })).filter(({ x, i }) => {
      const end = i === sentences.length - 1 ? tl.durationFrames : sentences[i + 1].startFrame;
      return (i === 0 ? 0 : x.startFrame) < range.endFrame && end > range.startFrame;
    });
    const targetSet = new Set(targets.map((t) => t.i));
    ctx.log(`${voiceOnly ? '配音没有画面：每句都配' : '口播有人物画面：只在内容对得上的句子配'}（${rawRange ? `重配 ${targets.length} 句` : `${sentences.length} 句`}，${footage.length} 个素材${prefs.want || prefs.avoid || prefs.rejects.length ? '，带个性化偏好' : ''}）`);

    // 3. the editor's choice: whole library with frame-by-frame pieces, rule candidates as hints, the user's taste
    ctx.progress(0.45, '按内容匹配画面');
    const ranked = rankCandidates(sentences, footage, prefs, 6);
    const llm = await gateway().llm('llm.plan');
    const res = await llm.completeJson({
      task: 'broll-match',
      schema: MatchReply,
      system: `${SYSTEM_MATCH}\n\n项目规则（AGENTS.md）：\n${s.projects.readText(h, FILES.agents).slice(0, 3000)}`,
      prompt: [
        `口播句子（编号 · 时长 · 文本）：\n${sentences.map((x, i) => `[${i}] ${((x.endFrame - x.startFrame) / fps).toFixed(1)}s ${x.text}`).join('\n')}`,
        `素材库（assetId · 名称 · 类型 · 内容；缩进的是逐段画面：秒数 描述）：\n${libraryText(footage)}`,
        `按字面重合度算出的候选（仅供参考，不一定对）：\n${targets
          .map(({ i }) => `[${i}] ${ranked[i].slice(0, 3).filter((c) => c.score > 0).map((c) => `${c.assetId}@${fmt(c.start)}–${fmt(c.end)}s`).join('  ') || '无'}`)
          .join('\n')}`,
        prefsText(prefs, footage, sentences),
        rawRange ? `这次只重配这些句子：${targets.map((t) => `[${t.i}]`).join('')}，其余不用输出。` : '',
        coverAll ? '这是纯配音，没有人物画面：每一句都必须配素材；实在没有对得上的，也给一个最接近的并把 confidence 给低。' : '口播本身有人物画面：只给内容明显对得上、配了画面更好懂的句子配素材，其余不输出（保持人物）。',
        '输出 JSON：{"picks":[{"sentence":句子编号,"assetId":"…","start":秒,"end":秒,"confidence":0到1,"reason":"一句话理由"}]}',
      ]
        .filter(Boolean)
        .join('\n\n'),
      mock: () => ({ picks: heuristicMatch(sentences, footage, coverAll, prefs, fps).filter((p) => targetSet.has(p.sentence)) }),
    });
    ctx.usage(res.usage, res.source, gateway().config('llm.plan'));
    let dropped = 0;
    let picks: BrollPick[] = res.data.picks
      .filter((p) => byId.has(p.assetId) && targetSet.has(p.sentence))
      .map((p) => sanitizePick(p, byId.get(p.assetId)!))
      .filter((p) => {
        const bad = rejected(p, sentences[p.sentence], prefs, byId.get(p.assetId)!);
        if (bad) dropped++;
        return !bad;
      });
    if (dropped) ctx.log(`模型给了 ${dropped} 个用户否决过的搭配，已去掉`, 'warn');

    // 4. look at the picks: a frame of each next to its sentence (real vision model only)
    if (ctx.params.verify !== false && picks.length) {
      const fits = await verifyPicks(s, h, ctx, picks, sentences, byId, assets);
      let replaced = 0;
      let low = 0;
      picks = picks.map((p, k) => {
        const v = fits.get(k);
        if (!v) return p;
        const conf = Math.round((((p.confidence ?? 0.6) + v.fit) / 2) * 100) / 100;
        if (v.fit >= 0.35) return { ...p, confidence: Math.max(conf, v.fit >= 0.75 ? 0.75 : 0) };
        // the picture does not show it: the best rule candidate for the sentence that is not this piece
        const alt = ranked[p.sentence].find((c) => c.confidence >= 0.6 && !(c.assetId === p.assetId && Math.abs(c.start - (p.start ?? 0)) < 0.5));
        if (alt) {
          replaced++;
          const f = byId.get(alt.assetId)!;
          return { sentence: p.sentence, assetId: alt.assetId, start: f.still ? null : alt.start, end: f.still ? null : alt.end, confidence: Math.min(alt.confidence, 0.5), reason: `看图核对不符（${v.why}），改用：${alt.why}` };
        }
        low++;
        return { ...p, confidence: Math.min(conf, 0.2), reason: `${p.reason}（看图核对：${v.why || '画面对不上'}）` };
      });
      if (fits.size) ctx.log(`看图核对了 ${fits.size} 段画面：${replaced} 段换了素材，${low} 段对不上`);
    }
    if (!coverAll) {
      const n = picks.length;
      picks = picks.filter((p) => (p.confidence ?? 0.6) >= prefs.minConfidence);
      if (n > picks.length) ctx.log(`${n - picks.length} 句把握太低，保持人物画面（可以手动补）`);
    } else {
      // a model that skipped sentences: the rules fill them, so a voice-over never shows black
      const have = new Set(picks.map((p) => p.sentence));
      const fill = heuristicMatch(sentences, footage, true, prefs, fps).filter((p) => targetSet.has(p.sentence) && !have.has(p.sentence));
      if (fill.length && !res.source.mock) ctx.log(`模型漏了 ${fill.length} 句，用规则补上`, 'warn');
      picks = [...picks, ...fill];
    }

    // 5. onto the picture track: replace earlier auto B-roll, never touch motion shots or hand-placed media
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
    if (replace) {
      const ids = redo(st).map((x) => x.id);
      if (ids.length) apply({ op: 'shotClear', shotIds: ids });
    }
    const shots = st.shotPlan?.shots ?? [{ startFrame: 0, endFrame: tl.durationFrames, visualType: 'speaker' as const }];
    const free = (st.shotPlan ? st.shotPlan.shots.filter((x) => isSpeakerShot(x) && !x.locked) : shots)
      .map((x) => ({ startFrame: Math.max(range.startFrame, x.startFrame), endFrame: Math.min(range.endFrame, x.endFrame) }))
      .filter((x) => x.endFrame > x.startFrame);
    const placements = clipToRanges(planBrollPlacements(sentences, picks, footage, fps, tl.durationFrames), free, fps);
    ctx.progress(0.85, `放到时间线：${placements.length} 段`);
    let lowCount = 0;
    for (const p of placements) {
      const f = byId.get(p.assetId)!;
      const low = p.confidence !== undefined && p.confidence < prefs.minConfidence;
      if (low) lowCount++;
      apply({
        op: 'placeMedia',
        assetId: p.assetId,
        startFrame: p.startFrame,
        endFrame: p.endFrame,
        effectId: 'broll-full',
        params: { mediaStart: p.mediaStart, move: f.still ? 'push-in' : 'none', fit: f.screen ? 'contain' : 'cover' },
        note: low ? AUTO_BROLL_LOW_NOTE : AUTO_BROLL_NOTE,
        intentNote: `${p.reason}${p.confidence !== undefined ? ` · 把握 ${Math.round(p.confidence * 100)}%` : ''}`,
      });
    }
    const placed = (st.shotPlan?.shots ?? []).filter((x) => isAutoBroll(x) && x.endFrame > range.startFrame && x.startFrame < range.endFrame);
    if (!placed.length && !redo(before).length) {
      return { artifacts: [], message: coverAll ? '没有可以配画面的位置（镜头都已有动效或已锁定）' : '没有找到和口播内容明显对得上的画面；纯配音项目可以选「每句都配」，或在素材箱里手动选段填入' };
    }
    commitEdit(h, before, st, rawRange ? '换一段画面' : '按口播自动配画面');
    const covered = placed.reduce((n, x) => n + x.endFrame - x.startFrame, 0) / Math.max(1, range.endFrame - range.startFrame);
    const mock = res.source.mock || visuals.some((a) => a.analysis?.source.mock);
    return {
      artifacts: [FILES.shotPlan, FILES.timeline],
      message: `已配 ${placed.length} 个画面镜头，覆盖 ${Math.round(covered * 100)}% 时长${lowCount ? `，其中 ${lowCount} 段把握低、标了「待人工补」` : ''}，可撤销${mock ? '（规则匹配：模拟模型，只按文件名/描述里的词）' : ''}`,
    };
  };
}

/** The sentences a shot is shown under (for "这里不要这段画面"). */
export function sentencesUnder(h: ProjectHandle, startFrame: number, endFrame: number): string[] {
  const captions = readJsonIf(join(h.root, FILES.captions), CaptionsFileSchema)?.captions ?? [];
  return sentencesFrom(captions)
    .filter((x) => x.endFrame > startFrame && x.startFrame < endFrame)
    .map((x) => x.text);
}
