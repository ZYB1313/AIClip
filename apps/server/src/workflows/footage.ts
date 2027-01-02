// footage_analyze: what each piece of B-roll / screen recording / image shows (vision model on sampled
// frames — images only, never video input) → asset.analysis.
// broll_match: "按口播自动配画面" — match every voice-over sentence to footage by content and lay it on the
// picture track (V2) as full-frame B-roll, as one undoable timeline edit.
import { createHash } from 'node:crypto';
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
  frameTimes,
  heuristicMatch,
  dedupePicks,
  usesOf,
  isAutoBroll,
  isSpeakerShot,
  isVisualAsset,
  piecesOf,
  planBrollPlacements,
  rankCandidates,
  sanitizePick,
  secToFrame,
  segmentsOf,
  sentenceQuery,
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
import { contactSheet, detectCuts, grabFrame } from '../media';
import type { ProjectHandle } from '../projects';
import { commitEdit, loadState } from '../timeline-state';
import { sentencesFrom } from './music';
import { gateway, type Services } from './services';

const AnalysisReply = z.object({
  summary: z.string().nullish().transform((v) => v ?? ''),
  tags: z.array(z.string()).nullish().catch([]).transform((v) => v ?? []),
  moments: z
    .array(
      z.object({
        tile: z.coerce.number().int().nonnegative(),
        text: z.string(),
        shot: z.string().nullish().catch(null),
        ocr: z.string().nullish().catch(null),
        flaw: z.string().nullish().catch(null),
      }),
    )
    .nullish()
    .catch([])
    .transform((v) => v ?? []),
});

/** analysis version: 3 = one frame per shot (scene detection) and more in long shots, structured lines, flaws */
export const ANALYSIS_DETAIL = 3;

const SYSTEM_LOOK = `你是剪辑助理，给素材库写画面内容卡片。之后要按口播一句一句地找画面，所以要写得具体、能检索。
只写画面里看得见、能核实的东西，不评价好不好看，不猜画外的事。
summary 一句话（50 字内）概括整段素材；tags 6–12 个具体的中文名词短语（主体、场景、动作、物品）；
moments 每格一条，格号见图上的 t0、t1…：
- text：15–40 字，「谁/什么 + 在做什么 + 在哪里」，写清和上一格相比的变化，镜头运动也写（推近、横移、航拍俯视…）；
- shot：景别，只能是 特写 / 近景 / 中景 / 全景 / 远景 / 航拍 / 屏幕 之一；
- ocr：画面里能读出来的文字（界面标题、按钮、字幕、招牌、数字），没有就不写；
- flaw：这一格不能用的原因（黑屏、严重模糊、转场过渡、片头片尾字卡、水印遮挡、没有内容），能用就不写。`;

/** an analysis worth redoing: none yet, or made before shot-by-shot descriptions / by the mock while a real model is set up */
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
  const src = s.projects.abs(h, f.still ? a.path : (a.proxyPath ?? a.path));
  // 1. picture changes, found locally (FFmpeg scene score) — free, also for the mock
  let cuts: number[] = [];
  if (!f.still) {
    try {
      cuts = await detectCuts(src);
    } catch (e) {
      ctx.log(`${a.originalName}：镜头切换检测失败，改为均匀抽帧（${(e as Error).message.slice(0, 80)}）`, 'warn');
    }
  }
  const times = f.still ? [0] : frameTimes(a.probe.duration, cuts);
  // screen recordings get bigger tiles so on-screen text stays readable
  const per = f.screen ? 12 : 24;
  const sheets: { times: number[]; offset: number }[] = [];
  for (let k = 0; k < times.length; k += per) sheets.push({ times: times.slice(k, k + per), offset: k });
  const res: { summary: string; tags: string[]; moments: FootageAnalysis['moments'] } = { summary: '', tags: [], moments: [] };
  let source: FootageAnalysis['source'] = { provider: vlm.id, model: vlm.model, mock: vlm.mock };
  for (let si = 0; si < sheets.length; si++) {
    const sh = sheets[si];
    let sheet = '';
    if (!vlm.mock) {
      const images: string[] = [];
      if (f.still) images.push(src);
      else
        for (let k = 0; k < sh.times.length; k++) {
          const out = join(dir, `d${ANALYSIS_DETAIL}_${Math.round(sh.times[k] * 100)}.jpg`);
          if (!existsSync(out)) await grabFrame(src, sh.times[k], out, f.screen ? 640 : 480);
          images.push(out);
        }
      sheet = join(dir, `sheet_d${ANALYSIS_DETAIL}_${si}.jpg`);
      const n = images.length;
      const cols = n <= 4 ? n : n <= 9 ? 3 : f.screen ? 4 : n <= 16 ? 4 : 6;
      await contactSheet(images, sheet, { cols, tileW: f.screen ? 480 : n > 12 ? 300 : 360, labels: sh.times.map((t, k) => `t${k} ${t.toFixed(1)}s`) });
    }
    if (sheets.length > 1) ctx.log(`${a.originalName}：第 ${si + 1}/${sheets.length} 张接触表（${sh.times.length} 格）`);
    const r = await vlm.completeJson({
      task: 'footage-look',
      schema: AnalysisReply,
      system: SYSTEM_LOOK,
      prompt: [
        `素材「${a.originalName}」（${f.still ? '图片' : `视频 ${a.probe.duration.toFixed(1)} 秒，检测到 ${cuts.length} 处镜头切换`}${f.screen ? '，是录屏/界面' : ''}）。`,
        sheets.length > 1 ? `这是第 ${si + 1}/${sheets.length} 张接触表，覆盖 ${sh.times[0].toFixed(1)}–${sh.times[sh.times.length - 1].toFixed(1)} 秒。${res.summary ? `前面的内容：${res.summary}` : ''}` : '',
        `共 ${sh.times.length} 格（${sh.times.map((t, k) => `t${k}=${t}s`).join('，')}）。输出 {"summary","tags":[...],"moments":[{"tile","text","shot","ocr","flaw"}]}。`,
      ]
        .filter(Boolean)
        .join('\n'),
      images: sheet ? [{ path: sheet, mime: 'image/jpeg', label: `${a.originalName} 接触表 ${si + 1}` }] : undefined,
      mock: () => ({
        // no vision model: only the file name is known. Labelled, never passed off as a description.
        summary: `〔模拟视觉·只看了文件名〕${name}`,
        tags: [...new Set(name.split(/[\s_\-.()（）]+/).filter((x) => x.length > 1))].slice(0, 8),
        moments: [],
      }),
    });
    ctx.usage(r.usage, r.source, gateway().config('vlm'));
    source = r.source;
    if (!res.summary) res.summary = r.data.summary.trim();
    res.tags = [...new Set([...res.tags, ...r.data.tags.map((x) => x.trim()).filter(Boolean)])].slice(0, 16);
    for (const m of r.data.moments) {
      if (m.tile >= sh.times.length || !m.text.trim()) continue;
      res.moments.push({
        t: sh.times[m.tile],
        text: m.text.trim(),
        ...(m.shot?.trim() ? { shot: m.shot.trim().slice(0, 8) } : {}),
        ...(m.ocr?.trim() ? { ocr: m.ocr.trim().slice(0, 80) } : {}),
        ...(m.flaw?.trim() ? { flaw: m.flaw.trim().slice(0, 40) } : {}),
      });
    }
    if (vlm.mock) break; // the mock reads only the name: one answer is enough
  }
  const analysis: FootageAnalysis = { source, summary: res.summary, tags: res.tags, moments: res.moments.sort((x, y) => x.t - y.t), cuts, detail: ANALYSIS_DETAIL, analyzedAt: nowIso() };
  if (!source.mock) cachePut(db, key, 'footage', analysis);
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
4. 素材利用率：素材库里还没用过的素材和片段优先，尽量让每个素材都派上用场；相邻句子尽量换画面，除非在讲同一件事。重复画面按下面「重复画面」的要求处理。
5. 标了〔不可用〕的片段不要用；用户「不要的画面」绝对不能出现，「想要的画面」优先考虑；用户否决过的搭配不要再给。
6. 只能用列表里的 assetId，不编造素材。
confidence 0–1：0.8 以上 = 画面明确展示了这句话说的东西；0.5 = 相关但不精确；0.3 以下 = 只是凑数。`;

const REPEAT_RULE = {
  avoid: '重复画面：尽量不重复。整条片子里同一段画面（同一素材、秒数重叠）只出现一次，「已经在时间线上的画面」也不要再用；实在没有别的可用才重复。',
  some: '重复画面：适度。一般不要重复同一段画面；但前后句在讲同一件事、或者后文回头呼应前面说过的内容时，可以再用同一段画面（呼应是有意义的重复），reason 里写明「呼应」。',
  free: '重复画面：不限。只看画面是否贴合这句话，可以自由重复使用同一段画面。',
} as const;
const REPEAT_NAME = { avoid: '尽量不重复', some: '适度', free: '不限' } as const;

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
  const ex = (prefs.examples ?? []).filter((r) => footage.some((f) => f.id === r.assetId)).slice(-30);
  if (ex.length) lines.push(`用户手动选过的搭配（口味参考，类似的句子优先这样配）：\n${ex.map((r) => `- 「${r.text.slice(0, 30)}」→ ${r.assetId} ${fmt(r.start)}–${fmt(r.end)}s`).join('\n')}`);
  return lines.length ? `用户的偏好（个性化，必须遵守）：\n${lines.join('\n')}` : '';
}

const rejected = (p: BrollPick, s: MatchSentence, prefs: MatchPrefs, f: FootageItem) =>
  prefs.rejects.some((r) => r.assetId === p.assetId && r.text === s.text && (f.still || Math.max(0, Math.min(r.end, p.end ?? f.duration) - Math.max(r.start, p.start ?? 0)) > 0.3));

/**
 * Show the vision model one frame of every pick next to its sentence and let it say whether the picture
 * shows what is said. Returns fit per pick index (missing = not checked). Images only, never video.
 */
async function verifyPicks(s: Services, h: ProjectHandle, ctx: JobContext, picks: BrollPick[], sentences: MatchSentence[], byId: Map<string, FootageItem>, assets: Asset[], fps: number, round = 1): Promise<Map<number, { fit: number; why: string }>> {
  const out = new Map<number, { fit: number; why: string }>();
  const vlm = await gateway().llm('vlm');
  if (vlm.mock) {
    if (round === 1) ctx.log('视觉模型是模拟的，跳过画面核对（配置真实视觉模型后会逐段看图核对）', 'warn');
    return out;
  }
  const dir = join(h.root, DIRS.temp, 'broll-verify');
  mkdirSync(dir, { recursive: true });
  const list = picks.slice(0, 96);
  const PER = 8;
  for (let b = 0; b < list.length; b += PER) {
    const batch = list.slice(b, b + PER);
    const strips: string[] = [];
    for (const p of batch) {
      const f = byId.get(p.assetId)!;
      const a = assets.find((x) => x.id === p.assetId)!;
      if (f.still) {
        strips.push(s.projects.abs(h, a.path));
        continue;
      }
      // the opening, the middle and the end of what would be shown: a piece that drifts off shows it
      const st = sentences[p.sentence];
      const from = p.start ?? 0;
      const to = Math.min(f.duration - 0.1, p.end ?? from + Math.max(1, (st.endFrame - st.startFrame) / fps));
      const ts = [from + 0.2, (from + to) / 2, Math.max(from + 0.3, to - 0.2)].map((t) => Math.max(0, Math.min(f.duration - 0.1, t)));
      const frames: string[] = [];
      for (const t of ts) {
        const file = join(dir, `${p.assetId}_${Math.round(t * 10)}.jpg`);
        if (!existsSync(file)) await grabFrame(s.projects.abs(h, a.proxyPath ?? a.path), t, file, 320);
        frames.push(file);
      }
      const strip = join(dir, `strip_${p.assetId}_${Math.round(ts[0] * 10)}_${Math.round(ts[2] * 10)}.jpg`);
      if (!existsSync(strip)) await contactSheet(frames, strip, { cols: 3, tileW: 240 });
      strips.push(strip);
    }
    const sheet = join(dir, `sheet_r${round}_${b / PER}.jpg`);
    await contactSheet(strips, sheet, { cols: Math.min(2, strips.length), tileW: 600, labels: batch.map((_, k) => `#${k}`) });
    ctx.progress(0.7 + (0.12 * b) / list.length, `看图核对画面 ${b + 1}–${b + batch.length}${round > 1 ? '（换上的画面再核对）' : ''}`);
    const res = await vlm.completeJson({
      task: 'broll-verify',
      schema: VerifyReply,
      system: SYSTEM_VERIFY,
      prompt: `${batch.map((p, k) => `#${k}：口播「${sentences[p.sentence].text}」${sentences[p.sentence].need ? `（应该看到：${sentences[p.sentence].need}）` : ''}`).join('\n')}\n输出 {"checks":[{"tile":格号,"fit":0到1,"why":"一句话"}]}`,
      images: [{ path: sheet, mime: 'image/jpeg', label: '配画面核对' }],
      mock: () => ({ checks: [] }),
    });
    ctx.usage(res.usage, res.source, gateway().config('vlm'));
    for (const c of res.data.checks) if (c.tile < batch.length) out.set(b + c.tile, { fit: c.fit, why: c.why });
  }
  return out;
}

const NeedsReply = z.object({
  needs: z
    .array(z.object({ sentence: z.coerce.number().int(), show: z.string().nullish().transform((v) => v ?? '') }))
    .catch([]),
});

const SYSTEM_NEEDS = `你是剪辑指导。给口播的每一句写「画面需求」：观众此刻应该在画面上看到什么具体的、拍得到的东西。
- 具体化：抽象的话换成能拍到的画面（「效率提高三倍」→ 数据图表、快进的操作录屏；「很多人都在焦虑」→ 人群、皱眉看手机的人）。
- 说到具体的人、物、地点、软件、动作时，照直写出来。
- 每句 8–30 字，用名词和动作，不写镜头语言术语以外的废话。`;

/** What each sentence should show (one text call, cached). The mock keeps the sentence itself. */
async function visualNeeds(h: ProjectHandle, ctx: JobContext, sentences: MatchSentence[], topic: string): Promise<string[]> {
  const llm = await gateway().llm('llm.plan');
  const db = projectDb(h.root);
  const key = `broll-needs:${createHash('sha1').update(sentences.map((x) => x.text).join('\n')).digest('hex')}:${llm.id}:${llm.model}`;
  const cached = cacheGet<string[]>(db, key);
  if (cached && cached.length === sentences.length) return cached;
  const res = await llm.completeJson({
    task: 'broll-needs',
    schema: NeedsReply,
    system: SYSTEM_NEEDS,
    prompt: `${topic ? `这期视频讲：${topic}\n` : ''}口播句子：\n${sentences.map((x, i) => `[${i}] ${x.text}`).join('\n')}\n输出 {"needs":[{"sentence":编号,"show":"画面需求"}]}`,
    mock: () => ({ needs: [] }),
  });
  ctx.usage(res.usage, res.source, gateway().config('llm.plan'));
  const out = sentences.map((_, i) => res.data.needs.find((n) => n.sentence === i)?.show.trim().slice(0, 80) ?? '');
  if (!res.source.mock) cachePut(db, key, 'broll-needs', out);
  return out;
}

const cosine = (a: number[], b: number[]) => {
  let d = 0;
  let x = 0;
  let y = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    d += a[i] * b[i];
    x += a[i] * a[i];
    y += b[i] * b[i];
  }
  return x && y ? d / Math.sqrt(x * y) : 0;
};

/**
 * Semantic closeness of every sentence (with its picture need) to every piece of footage, from the embedding
 * route (vectors cached per text). Null when no real embedding model is set up (the mock only repeats word overlap).
 */
async function semanticScores(h: ProjectHandle, ctx: JobContext, sentences: MatchSentence[], footage: FootageItem[], prefs: MatchPrefs): Promise<number[][] | undefined> {
  let emb;
  try {
    emb = await gateway().embed();
  } catch (e) {
    ctx.log(`向量模型不可用，跳过语义候选：${(e as Error).message}`, 'warn');
    return undefined;
  }
  if (emb.mock) {
    ctx.log('向量模型未配置（模拟），语义候选跳过；在 设置 → 任务路由 → 向量 里配置 embedding 模型可以找到意思相近的画面');
    return undefined;
  }
  const db = projectDb(h.root);
  const pieces = piecesOf(footage, prefs).map((p) => p.text);
  const queries = sentences.map(sentenceQuery);
  const texts = [...new Set([...pieces, ...queries])];
  const vec = new Map<string, number[]>();
  const todo: string[] = [];
  for (const t of texts) {
    const c = cacheGet<number[]>(db, `emb:${emb.id}:${emb.model}:${createHash('sha1').update(t).digest('hex')}`);
    if (c) vec.set(t, c);
    else todo.push(t);
  }
  if (todo.length) {
    try {
      const r = await emb.embed(todo);
      ctx.usage(r.usage, r.source, gateway().config('embed'));
      todo.forEach((t, i) => {
        vec.set(t, r.data.vectors[i]);
        cachePut(db, `emb:${emb.id}:${emb.model}:${createHash('sha1').update(t).digest('hex')}`, 'embedding', r.data.vectors[i]);
      });
    } catch (e) {
      ctx.log(`向量模型调用失败，跳过语义候选：${(e as Error).message.slice(0, 120)}`, 'warn');
      return undefined;
    }
  }
  ctx.log(`语义候选：${queries.length} 句 × ${pieces.length} 个画面片段（新算 ${todo.length} 条向量）`);
  return queries.map((q) => pieces.map((p) => cosine(vec.get(q) ?? [], vec.get(p) ?? [])));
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
    const sentences: MatchSentence[] = sentencesFrom(captions);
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
    // footage already on screen outside what is redone (kept shots, hand fills): not shown a second time
    const redoIds = new Set(replace ? redo(before).map((x) => x.id) : []);
    const kept = (before.shotPlan?.shots ?? []).filter((x) => !redoIds.has(x.id) && !isSpeakerShot(x));
    const seed = usesOf(kept, fps);
    const avoidSet = new Set(prefs.avoidAssetIds);
    ctx.log(`${voiceOnly ? '配音没有画面：每句都配' : '口播有人物画面：只在内容对得上的句子配'}（${rawRange ? `重配 ${targets.length} 句` : `${sentences.length} 句`}，${footage.length} 个素材${prefs.want || prefs.avoid || prefs.rejects.length ? '，带个性化偏好' : ''}）`);

    // 3. the editor's choice: whole library with frame-by-frame pieces, rule candidates as hints, the user's taste
    // what each sentence should show (the model writes it out), then which pieces mean the same (embeddings)
    ctx.progress(0.42, '理解每句需要什么画面');
    const needs = await visualNeeds(h, ctx, sentences, [project.title, project.directorNote].filter(Boolean).join('：'));
    sentences.forEach((x, i) => (x.need = needs[i] || undefined));
    const semantic = await semanticScores(h, ctx, sentences, footage, prefs);
    ctx.progress(0.5, '按内容匹配画面');
    const ranked = rankCandidates(sentences, footage, prefs, 6, semantic);
    const llm = await gateway().llm('llm.plan');
    const res = await llm.completeJson({
      task: 'broll-match',
      schema: MatchReply,
      system: `${SYSTEM_MATCH}\n\n项目规则（AGENTS.md）：\n${s.projects.readText(h, FILES.agents).slice(0, 3000)}`,
      prompt: [
        `口播句子（编号 · 时长 · 文本 → 画面需求）：\n${sentences.map((x, i) => `[${i}] ${((x.endFrame - x.startFrame) / fps).toFixed(1)}s ${x.text}${x.need ? ` → ${x.need}` : ''}`).join('\n')}`,
        `素材库（assetId · 名称 · 类型 · 内容；缩进的是逐段画面：秒数 描述）：\n${libraryText(footage)}`,
        `${semantic ? '按字面和语义' : '按字面重合度'}算出的候选（仅供参考，不一定对）：\n${targets
          .map(({ i }) => `[${i}] ${ranked[i].slice(0, 3).filter((c) => c.score > 0).map((c) => `${c.assetId}@${fmt(c.start)}–${fmt(c.end)}s`).join('  ') || '无'}`)
          .join('\n')}`,
        prefsText(prefs, footage, sentences),
        seed.length ? `已经在时间线上的画面（不要再用这些秒数）：\n${seed.slice(0, 80).map((u) => `${u.assetId}@${fmt(u.start)}–${fmt(u.end)}s${u.text ? `（${u.text.slice(0, 14)}）` : ''}`).join('  ')}` : '',
        REPEAT_RULE[prefs.repeat ?? 'some'],
        rawRange ? `这次只重配这些句子：${targets.map((t) => `[${t.i}]`).join('')}，其余不用输出。` : '',
        coverAll ? '这是纯配音，没有人物画面：每一句都必须配素材；实在没有对得上的，也给一个最接近的并把 confidence 给低。' : '口播本身有人物画面：只给内容明显对得上、配了画面更好懂的句子配素材，其余不输出（保持人物）。',
        '输出 JSON：{"picks":[{"sentence":句子编号,"assetId":"…","start":秒,"end":秒,"confidence":0到1,"reason":"一句话理由"}]}',
      ]
        .filter(Boolean)
        .join('\n\n'),
      mock: () => ({ picks: heuristicMatch(sentences, footage, coverAll, prefs, fps, semantic, seed).filter((p) => targetSet.has(p.sentence)) }),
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

    // 4. look at the picks: opening / middle / end frame of each next to its sentence (real vision model only);
    //    a pick that fails is swapped for the next candidate, and the swapped-in ones are looked at again
    if (ctx.params.verify !== false && picks.length) {
      const fits = await verifyPicks(s, h, ctx, picks, sentences, byId, assets, fps);
      let low = 0;
      const swapped: number[] = [];
      const tried = new Map<number, Set<string>>();
      const keyOf = (p: { assetId: string; start: number | null }) => `${p.assetId}@${Math.round((p.start ?? 0) * 2)}`;
      const altFor = (p: BrollPick) => {
        const seen = tried.get(p.sentence) ?? new Set<string>();
        seen.add(keyOf(p));
        tried.set(p.sentence, seen);
        const c = ranked[p.sentence].find((x) => x.confidence >= 0.5 && !seen.has(keyOf({ assetId: x.assetId, start: x.start })));
        if (!c) return null;
        const f = byId.get(c.assetId)!;
        return { sentence: p.sentence, assetId: c.assetId, start: f.still ? null : c.start, end: f.still ? null : c.end, confidence: c.confidence, reason: c.why } as BrollPick;
      };
      picks = picks.map((p, k) => {
        const v = fits.get(k);
        if (!v) return p;
        const conf = Math.round((((p.confidence ?? 0.6) + v.fit) / 2) * 100) / 100;
        if (v.fit >= 0.35) return { ...p, confidence: Math.max(conf, v.fit >= 0.75 ? 0.75 : 0) };
        const alt = altFor(p);
        if (alt) {
          swapped.push(k);
          return { ...alt, reason: `看图核对不符（${v.why}），改用：${alt.reason}` };
        }
        low++;
        return { ...p, confidence: Math.min(conf, 0.2), reason: `${p.reason}（看图核对：${v.why || '画面对不上'}）` };
      });
      let kept = 0;
      if (swapped.length) {
        const again = await verifyPicks(s, h, ctx, swapped.map((k) => picks[k]), sentences, byId, assets, fps, 2);
        swapped.forEach((k, j) => {
          const v = again.get(j);
          const p = picks[k];
          if (!v) return void (picks[k] = { ...p, confidence: Math.min(p.confidence ?? 0.5, 0.45) });
          if (v.fit >= 0.5) {
            kept++;
            picks[k] = { ...p, confidence: Math.round(((p.confidence ?? 0.5) + v.fit) * 50) / 100 };
          } else {
            low++;
            picks[k] = { ...p, confidence: Math.min(v.fit, 0.2), reason: `${p.reason}（再次核对仍对不上：${v.why}）` };
          }
        });
      }
      if (fits.size) ctx.log(`看图核对了 ${fits.size} 段画面（每段看开头、中间、结尾三帧）：${swapped.length} 段换了候选、其中 ${kept} 段复核通过，${low} 段对不上`);
    }
    if (!coverAll) {
      const n = picks.length;
      picks = picks.filter((p) => (p.confidence ?? 0.6) >= prefs.minConfidence);
      if (n > picks.length) ctx.log(`${n - picks.length} 句把握太低，保持人物画面（可以手动补）`);
    } else {
      // a model that skipped sentences: the rules fill them, so a voice-over never shows black
      const have = new Set(picks.map((p) => p.sentence));
      const fill = heuristicMatch(sentences, footage, true, prefs, fps, semantic, seed).filter((p) => targetSet.has(p.sentence) && !have.has(p.sentence));
      if (fill.length && !res.source.mock) ctx.log(`模型漏了 ${fill.length} 句，用规则补上`, 'warn');
      picks = [...picks, ...fill];
    }
    // one picture once per video: repeats swap to footage not shown yet
    const dd = dedupePicks(picks, sentences, rankCandidates(sentences, footage, prefs, 12, semantic), footage, fps, prefs.minConfidence, seed, avoidSet, prefs.repeat ?? 'some', prefs);
    picks = dd.picks;
    if (dd.swapped || dd.kept || dd.callbacks)
      ctx.log(`重复画面（${REPEAT_NAME[prefs.repeat ?? 'some']}）：${dd.swapped} 段换成了没用过的素材${dd.callbacks ? `，${dd.callbacks} 段是前后呼应同一件事、保留重复` : ''}${dd.kept ? `，${dd.kept} 段没有差不多好的可换、保留` : ''}`);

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
    const placements = clipToRanges(planBrollPlacements(sentences, picks, footage, fps, tl.durationFrames, seed, avoidSet, prefs), free, fps);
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
