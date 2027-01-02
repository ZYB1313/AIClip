// rough-cut: rule detection + LLM judgement → roughcut-plan.json; apply → locked timeline; export → mp4 + srt.
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { z } from 'zod';
import {
  advanceStage,
  ASPECTS,
  buildCaptions,
  buildCaptionsArranged,
  buildTimeline,
  captionDisplayText,
  CaptionsFileSchema,
  DIRS,
  FILES,
  frameToSec,
  keptRegions,
  keptRegionsArranged,
  normalizeOrder,
  pickHooks,
  RoughcutPlanSchema,
  RoughcutSettingsSchema,
  srtTimestamp,
  TimelineSchema,
  TranscriptSchema,
  type Asset,
  type Caption,
  type CutItem,
  type RoughcutPlan,
  type Segment,
  type SubtitleStyle,
  type Timeline,
  type Transcript,
  type Word,
} from '@aiclip/core';
import type { JobContext } from '../jobs';
import { exportClips } from '../media';
import { hashJson, newId, nowIso, readJson, readJsonIf, writeFileAtomic, writeJsonVersioned } from '../fsutil';
import type { ProjectHandle } from '../projects';
import { loadSettings } from '../settings';
import { gateway, type Services } from './services';

// ------------------------------------------------------------------ rule detection

const PUNCT = /[，。！？、；：,.!?;:"“”'‘’（）()…\s]/g;
const norm = (t: string) => t.replace(PUNCT, '').toLowerCase();
const CJK = /[\u3400-\u9fff]/;
const HARD_FILLERS = new Set(['嗯', '呃', '额', '唔', '欸', '诶', 'um', 'uh', 'er', 'erm', 'hmm']);
const SOFT_FILLERS = ['那个', '这个', '就是', '然后', 'like'];
const STUTTER_CHARS = new Set(['我', '你', '他', '她', '这', '那', '就', '是', '一', '在', '有', '的', '要', '会', '把']);
const ENDS_SENTENCE = /[。！？!?.]$/;

let seq = 0;
const item = (p: Omit<CutItem, 'id' | 'decision'> & { decision?: CutItem['decision'] }): CutItem => ({ id: `cut_${String(++seq).padStart(4, '0')}`, decision: 'pending', ...p });

function span(words: Word[], a: number, b: number) {
  return { start: words[a].start, end: words[b].end, text: words.slice(a, b + 1).map((w) => w.text).join('') };
}

/** Deterministic detectors. Used alone by the mock provider, and as hints for a real LLM. */
export function detectCuts(segments: Segment[], assets: Asset[], maxPauseMs: number): CutItem[] {
  seq = 0;
  const out: CutItem[] = [];
  const byAsset = new Map<string, Segment[]>();
  for (const s of segments) byAsset.set(s.assetId, [...(byAsset.get(s.assetId) ?? []), s]);

  for (const [assetId, segs] of byAsset) {
    segs.sort((a, b) => a.start - b.start);
    // 1. fillers and stutter/repetition inside each segment
    for (const seg of segs) {
      const w = seg.words;
      const toks = w.map((x) => norm(x.text));
      const covered = new Set<number>();
      toks.forEach((t, i) => {
        if (HARD_FILLERS.has(t)) {
          covered.add(i);
          out.push(item({ kind: 'filler', assetId, segmentId: seg.id, ...span(w, i, i), reason: `语气词「${w[i].text.replace(PUNCT, '')}」`, confidence: 0.92, color: 'red' }));
        }
      });
      // immediate repetition (longest first): remove the first copy, keep the second
      for (let n = 12; n >= 1; n--) {
        for (let i = 0; i + 2 * n <= toks.length; i++) {
          const a = toks.slice(i, i + n).join('');
          const b = toks.slice(i + n, i + 2 * n).join('');
          if (!a || a !== b) continue;
          if (n === 1 && CJK.test(a) && !STUTTER_CHARS.has(a)) continue; // 谢谢、看看 are words, not stutters
          if (n === 1 && !CJK.test(a) && a.length < 2) continue;
          if ([...Array(2 * n).keys()].some((k) => covered.has(i + k))) continue;
          for (let k = i; k < i + n; k++) covered.add(k);
          out.push(item({ kind: 'repeat', assetId, segmentId: seg.id, ...span(w, i, i + n - 1), reason: `重复「${w.slice(i, i + n).map((x) => x.text).join('').replace(PUNCT, '')}」，保留第二遍`, confidence: n >= 2 ? 0.9 : 0.75, color: 'red' }));
        }
      }
      // soft fillers (那个/这个/就是…) at a sentence start or doubled: needs confirmation
      for (const f of SOFT_FILLERS) {
        const n = CJK.test(f) ? f.length : 1;
        for (let i = 0; i + n <= toks.length; i++) {
          if (toks.slice(i, i + n).join('') !== f) continue;
          if ([...Array(n).keys()].some((k) => covered.has(i + k))) continue;
          const atStart = i === 0 || ENDS_SENTENCE.test(w[i - 1].text) || w[i].start - w[i - 1].end > 0.35;
          const doubled = toks.slice(i + n, i + 2 * n).join('') === f;
          if (!atStart && !doubled) continue;
          for (let k = i; k < i + n; k++) covered.add(k);
          out.push(item({ kind: 'filler', assetId, segmentId: seg.id, ...span(w, i, i + n - 1), reason: `口头禅「${f}」${doubled ? '连说两次' : '出现在句首/停顿后'}，可能是填充词`, confidence: 0.55, color: 'yellow' }));
        }
      }
    }
    // 2. retakes across consecutive segments
    for (let i = 0; i + 1 < segs.length; i++) {
      const a = norm(segs[i].text);
      const b = norm(segs[i + 1].text);
      if (a.length < 4 || !b) continue;
      let common = 0;
      while (common < Math.min(a.length, b.length) && a[common] === b[common]) common++;
      if (common >= 4 && common >= a.length * 0.5) {
        const aborted = a.length < b.length * 0.9;
        out.push(
          item({
            kind: 'retake',
            assetId,
            segmentId: segs[i].id,
            start: segs[i].words[0]?.start ?? segs[i].start,
            end: segs[i].words[segs[i].words.length - 1]?.end ?? segs[i].end,
            text: segs[i].text,
            reason: aborted ? '说了一半又重说，保留后一遍' : '下一句是同一句话的重录，保留后一遍',
            confidence: aborted ? 0.85 : 0.7,
            color: aborted ? 'red' : 'yellow',
          }),
        );
      }
    }
    // 3. long pauses between words (transcript gaps, confirmed by audio silence when available)
    const words = segs.flatMap((s) => s.words).sort((x, y) => x.start - y.start);
    const silences = assets.find((a) => a.id === assetId)?.silences ?? [];
    for (let i = 0; i + 1 < words.length; i++) {
      const gap = words[i + 1].start - words[i].end;
      if (gap * 1000 <= maxPauseMs) continue;
      const confirmed = !silences.length || silences.some((s) => s.start < words[i + 1].start && s.end > words[i].end && s.end - s.start > gap * 0.5);
      if (!confirmed) continue;
      const keep = ENDS_SENTENCE.test(words[i].text) && gap < 1.6;
      out.push(
        item({
          kind: 'pause',
          assetId,
          start: words[i].end,
          end: words[i + 1].start,
          text: '',
          reason: keep ? `句末停顿 ${gap.toFixed(1)} 秒，可作为呼吸保留` : `停顿 ${gap.toFixed(1)} 秒，超过 ${(maxPauseMs / 1000).toFixed(1)} 秒`,
          confidence: keep ? 0.6 : 0.85,
          color: keep ? 'gray' : 'red',
          decision: keep ? 'rejected' : 'pending',
        }),
      );
    }
  }
  return out.sort((a, b) => a.assetId.localeCompare(b.assetId) || a.start - b.start);
}

// ------------------------------------------------------------------ LLM pass

const LlmCutSchema = z.object({
  items: z.array(
    z.object({
      kind: z.enum(['filler', 'repeat', 'retake', 'slip', 'pause', 'other']),
      startWordId: z.string(),
      endWordId: z.string(),
      reason: z.string(),
      confidence: z.number().min(0).max(1),
      color: z.enum(['red', 'yellow', 'gray']),
    }),
  ),
});

const SYSTEM_A4 = `你是口播粗剪师。逐句检查逐字稿。只删除：口误、重复、无意义的语气词、说错后的重说、明显过长且没有信息量的停顿。
不要删除观点、事实、例子、包袱和有情绪意义的停顿。拿不准的标为 yellow（需要确认），不要直接删。
只给出删除建议，不修改原始素材。`;

function transcriptForPrompt(segments: Segment[]): string {
  return segments.map((s) => `[${s.id}] ${s.words.map((w) => `${w.text}⟨${w.id.split('_w').pop()}⟩`).join('')}`).join('\n');
}

export async function planRoughcut(segments: Segment[], assets: Asset[], opts: { maxPauseMs: number; instruction: string; agents: string; script: string }, ctx?: JobContext) {
  const rules = detectCuts(segments, assets, opts.maxPauseMs);
  const llm = await gateway().llm('llm.plan');
  const wordIndex = new Map<string, { seg: Segment; w: Word }>();
  for (const seg of segments) for (const w of seg.words) wordIndex.set(w.id, { seg, w });
  const res = await llm.completeJson({
    task: 'roughcut',
    schema: LlmCutSchema,
    system: `${SYSTEM_A4}\n\n项目规则（AGENTS.md）：\n${opts.agents.slice(0, 6000)}`,
    prompt: [
      `导演指令：${opts.instruction || '（无）'}`,
      `作者原稿（script.md，可能与口播有出入）：\n${opts.script.slice(0, 6000)}`,
      `逐字稿（每个字后的 ⟨n⟩ 是词编号，完整词 id = 段 id + "_w" + n）：\n${transcriptForPrompt(segments)}`,
      `规则引擎已找到的候选：\n${JSON.stringify(rules.map((r) => ({ kind: r.kind, text: r.text, reason: r.reason, color: r.color })))}`,
      '输出 JSON：{"items":[{"kind","startWordId","endWordId","reason","confidence","color"}]}。停顿用停顿前后两个词的 id。',
    ].join('\n\n'),
    mock: () => ({ items: [] }),
  });
  ctx?.usage(res.usage, res.source, gateway().config('llm.plan'));
  if (llm.mock) return { items: rules, source: res.source };
  // Merge: model items (mapped to times) replace rule items they overlap; remaining rule items stay as hints.
  const modelItems: CutItem[] = [];
  for (const m of res.data.items) {
    const a = wordIndex.get(m.startWordId);
    const b = wordIndex.get(m.endWordId);
    if (!a || !b || a.seg.assetId !== b.seg.assetId) continue;
    const pause = m.kind === 'pause';
    modelItems.push({
      id: newId('cut'),
      kind: m.kind,
      assetId: a.seg.assetId,
      segmentId: a.seg.id,
      start: pause ? a.w.end : a.w.start,
      end: pause ? b.w.start : b.w.end,
      text: pause ? '' : segments.flatMap((s) => s.words).filter((w) => w.start >= a.w.start && w.end <= b.w.end).map((w) => w.text).join(''),
      reason: m.reason,
      confidence: m.confidence,
      color: m.color,
      decision: m.color === 'gray' ? 'rejected' : 'pending',
    });
  }
  const overlapsModel = (r: CutItem) => modelItems.some((m) => m.assetId === r.assetId && m.start < r.end && r.start < m.end);
  return { items: [...modelItems, ...rules.filter((r) => !overlapsModel(r))].sort((x, y) => x.start - y.start), source: res.source };
}

// ------------------------------------------------------------------ handlers

export function loadTranscript(s: Services, h: ProjectHandle): Transcript {
  const t = readJsonIf(join(h.root, FILES.transcript), TranscriptSchema);
  if (!t) throw new Error('还没有逐字稿，请先转写');
  return t;
}

export function loadPlan(h: ProjectHandle): RoughcutPlan | null {
  return readJsonIf(join(h.root, FILES.roughcutPlan), RoughcutPlanSchema);
}

export function roughcutPlanHandler(s: Services) {
  return async (ctx: JobContext) => {
    const h = s.projects.get(ctx.project.id);
    const transcript = loadTranscript(s, h);
    const prev = loadPlan(h);
    const settings = RoughcutSettingsSchema.parse({ ...(prev?.settings ?? {}), ...((ctx.params.settings as object) ?? {}) });
    const instruction = String(ctx.params.instruction ?? prev?.instruction ?? s.projects.read(h).directorNote ?? '');
    ctx.ensureBudget();
    ctx.progress(0.2, '分析逐字稿');
    const { items, source } = await planRoughcut(transcript.segments, s.projects.assets(h).assets, {
      maxPauseMs: settings.maxPauseMs,
      instruction,
      agents: s.projects.readText(h, FILES.agents),
      script: s.projects.readText(h, FILES.script),
    }, ctx);
    // Keep manual cuts from the previous plan.
    const manual = prev?.items.filter((i) => i.kind === 'manual') ?? [];
    const plan: RoughcutPlan = {
      transcriptHash: hashJson(transcript.segments),
      source,
      instruction,
      settings,
      items: [...items, ...manual],
      arrangement: prev?.arrangement,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    writeJsonVersioned(h.root, FILES.roughcutPlan, RoughcutPlanSchema, plan);
    const red = items.filter((i) => i.color === 'red').length;
    const yellow = items.filter((i) => i.color === 'yellow').length;
    return { artifacts: [FILES.roughcutPlan], message: `建议删除 ${red} 处，待确认 ${yellow} 处${source.mock ? '（规则引擎，模拟 LLM）' : ''}` };
  };
}

export function previewTimeline(s: Services, h: ProjectHandle, plan: RoughcutPlan, version: string, locked: boolean): { timeline: Timeline; captions: Caption[] } {
  const project = s.projects.read(h);
  const transcript = loadTranscript(s, h);
  const [w, hgt] = project.resolution.split('x').map(Number);
  const assets = s.projects.assets(h).assets;
  const arranged = Boolean(plan.arrangement?.order.length);
  const regions = arranged ? keptRegionsArranged(transcript.segments, plan.items, assets, plan.settings, plan.arrangement!) : keptRegions(transcript.segments, plan.items, assets, plan.settings);
  const timeline = buildTimeline(regions, { fps: project.fps, width: w || ASPECTS[project.aspect].width, height: hgt || ASPECTS[project.aspect].height, version, locked, planHash: hashJson({ items: plan.items, order: plan.arrangement?.order ?? null }), now: nowIso() });
  const captions = arranged ? buildCaptionsArranged(timeline, regions, transcript.segments, plan.items, { language: project.language }) : buildCaptions(timeline, transcript.segments, plan.items, { language: project.language });
  return { timeline, captions };
}

export function nextVersion(cur: string): string {
  // manual timeline edits add a minor part (v1.3); the next locked rough cut is v2
  const n = parseInt(cur.replace(/^v/, ''), 10) || 0;
  return `v${n + 1}`;
}

export function roughcutApplyHandler(s: Services) {
  return async (ctx: JobContext) => {
    const h = s.projects.get(ctx.project.id);
    const project = s.projects.read(h);
    const existing = readJsonIf(join(h.root, FILES.timeline), TimelineSchema);
    if (existing?.locked && project.gates.roughcutLocked) throw new Error(`粗剪 ${existing.version} 已锁定。要修改请先解锁，解锁会生成新版本。`);
    const plan = loadPlan(h);
    if (!plan) throw new Error('还没有粗剪方案');
    const pending = plan.items.filter((i) => i.decision === 'pending');
    if (pending.length && !ctx.params.force) throw new Error(`还有 ${pending.length} 条建议未处理，请先接受或拒绝（或在锁定时选择“忽略未处理项”）`);
    const version = existing ? nextVersion(existing.version) : 'v1';
    const { timeline, captions } = previewTimeline(s, h, plan, version, true);
    writeJsonVersioned(h.root, FILES.timeline, TimelineSchema, timeline);
    writeFileAtomic(join(h.root, DIRS.edit, 'versions', `timeline.${version}.json`), JSON.stringify(timeline, null, 2));
    writeJsonVersioned(h.root, FILES.captions, CaptionsFileSchema, { version, fps: timeline.fps, captions });
    const assets = s.projects.assets(h).assets;
    writeFileAtomic(
      join(h.root, FILES.edl),
      JSON.stringify(
        {
          version,
          fps: timeline.fps,
          events: timeline.tracks[0].clips.map((c, i) => ({ n: i + 1, clip: c.id, source: assets.find((a) => a.id === c.assetId)?.path, srcIn: frameToSec(c.srcInFrame, timeline.fps), srcOut: frameToSec(c.srcOutFrame, timeline.fps), recIn: frameToSec(c.tlStartFrame, timeline.fps), recOut: frameToSec(c.tlEndFrame, timeline.fps) })),
        },
        null,
        2,
      ),
    );
    s.projects.update(h, (p) => {
      p.gates.roughcutLocked = true;
      p.currentVersion = version;
      p.stage = advanceStage(p.stage, 'music');
    });
    return { artifacts: [FILES.timeline, FILES.captions, FILES.edl], message: `粗剪 ${version} 已锁定：${timeline.tracks[0].clips.length} 段，时长 ${frameToSec(timeline.durationFrames, timeline.fps).toFixed(1)} 秒` };
  };
}

/** SRT of the captions as they are shown: the subtitle style's punctuation rule applies (empty cues dropped). */
export function toSrt(captions: Caption[], fps: number, punctuation?: SubtitleStyle['punctuation']): string {
  return captions
    .map((c) => ({ c, text: captionDisplayText(c.text, punctuation) }))
    .filter((x) => x.text.trim())
    .map(({ c, text }, i) => `${i + 1}\n${srtTimestamp(c.startFrame / fps)} --> ${srtTimestamp(c.endFrame / fps)}\n${text}\n`)
    .join('\n');
}

export function roughcutExportHandler(s: Services) {
  return async (ctx: JobContext) => {
    const h = s.projects.get(ctx.project.id);
    let timeline = readJsonIf(join(h.root, FILES.timeline), TimelineSchema);
    let captions = readJsonIf(join(h.root, FILES.captions), CaptionsFileSchema)?.captions ?? [];
    if (!timeline) {
      const plan = loadPlan(h);
      if (!plan) throw new Error('还没有粗剪方案');
      ({ timeline, captions } = previewTimeline(s, h, plan, 'draft', false));
    }
    const draft = ctx.params.quality === 'draft';
    const burn = ctx.params.burnSubtitles !== false;
    const assets = s.projects.assets(h).assets;
    const outDir = join(h.root, DIRS.review, 'roughcut');
    const name = `roughcut_${timeline.version}${draft ? '_draft' : ''}`;
    const srt = `${name}.srt`;
    writeFileSync(join(outDir, srt), toSrt(captions, timeline.fps, s.projects.read(h).subtitleStyle.punctuation), 'utf8');
    const clips = timeline.tracks[0].clips.map((c) => {
      const a = assets.find((x) => x.id === c.assetId)!;
      const file = s.projects.abs(h, draft && a.proxyPath ? a.proxyPath : a.path);
      return { file, start: frameToSec(c.srcInFrame, timeline!.fps), end: frameToSec(c.srcOutFrame, timeline!.fps), hasAudio: a.probe.hasAudio, hasVideo: a.probe.hasVideo };
    });
    const scale = draft ? 720 / Math.min(timeline.width, timeline.height) : 1;
    const out = join(outDir, `${name}.mp4`);
    const plan = loadPlan(h);
    await exportClips(clips, out, {
      width: Math.round((timeline.width * scale) / 2) * 2,
      height: Math.round((timeline.height * scale) / 2) * 2,
      fps: timeline.fps,
      crossfadeMs: plan?.settings.crossfadeMs ?? 10,
      burnSrt: burn ? srt : undefined,
      fontName: loadSettings().defaults.subtitleFont,
      subtitleStyle: s.projects.read(h).subtitleStyle,
      crf: draft ? 26 : 20,
      preset: draft ? 'veryfast' : 'medium',
      tempDir: join(h.root, DIRS.temp, `export_${Date.now()}`),
      onProgress: (p) => ctx.progress(p, '导出粗剪'),
    });
    const rel = `${DIRS.review}/roughcut/${name}.mp4`;
    return { artifacts: [rel, `${DIRS.review}/roughcut/${srt}`], message: `已导出 ${rel}` };
  };
}

export function readTimeline(h: ProjectHandle): Timeline | null {
  return readJsonIf(join(h.root, FILES.timeline), TimelineSchema);
}

export { readJson };

// ------------------------------------------------------------------ arrangement ("切分重排" / "爆点前置")

const ArrangeSchema = z.object({
  hooks: z.array(z.string()).max(3).default([]),
  order: z.array(z.string()).default([]),
  note: z.string().default(''),
});

const SYSTEM_ARRANGE = `你是短视频剪辑师，负责口播视频的结构和节奏。口播已经按句切开，每句有编号。
你可以：1) 选 1–2 句最抓人的话复制到开头当钩子（爆点前置），原位置保留；2) 在不改变原意的前提下调整句子顺序，
例如结论先行、把例子挪到观点后面、把铺垫太长的开头往后放。不能删除句子（删除由粗剪建议负责），不能编造内容。
不需要调整顺序时 order 留空数组。`;

/** op=hook: put the strongest sentence(s) first as a teaser; op=restructure: also let the model reorder sentences. */
export function roughcutArrangeHandler(s: Services) {
  return async (ctx: JobContext) => {
    const h = s.projects.get(ctx.project.id);
    if (s.projects.read(h).gates.roughcutLocked) throw new Error('粗剪已锁定，解锁后才能调整结构');
    const transcript = loadTranscript(s, h);
    const plan = loadPlan(h);
    if (!plan) throw new Error('还没有粗剪方案，请先生成粗剪建议');
    const op = ctx.params.op === 'restructure' ? 'restructure' : 'hook';
    const mode = ctx.params.mode === 'move' ? 'move' : 'copy';
    const segs = transcript.segments;
    const removedIds = new Set(segs.filter((sg) => sg.words.every((w) => plan.items.some((i) => i.assetId === sg.assetId && i.decision === 'accepted' && i.kind !== 'pause' && (w.start + w.end) / 2 >= i.start && (w.start + w.end) / 2 <= i.end))).map((sg) => sg.id));
    const live = segs.filter((sg) => !removedIds.has(sg.id));
    ctx.ensureBudget();
    ctx.progress(0.2, op === 'hook' ? '寻找爆点' : '调整结构');
    const llm = await gateway().llm('llm.plan');
    const res = await llm.completeJson({
      task: `roughcut-${op}`,
      schema: ArrangeSchema,
      system: `${SYSTEM_ARRANGE}\n\n项目规则（AGENTS.md）：\n${s.projects.readText(h, FILES.agents).slice(0, 4000)}`,
      prompt: [
        `任务：${op === 'hook' ? '只做爆点前置：选出最适合放在开头的一句（最多两句），order 留空。' : '爆点前置，并在需要时重排句子顺序，让节奏更紧凑、结构更清楚。'}`,
        `导演指令：${String(ctx.params.instruction ?? plan.instruction ?? '') || '（无）'}`,
        `句子（已删除的句子不在列表里）：\n${live.map((sg) => `[${sg.id}] ${sg.text}`).join('\n')}`,
        '输出 JSON：{"hooks":["句子编号"],"order":["句子编号（完整顺序，可留空）"],"note":"一句话说明为什么这样剪"}',
      ].join('\n\n'),
      mock: () => {
        const hooks = pickHooks(live, 1);
        return { hooks, order: [], note: hooks.length ? '规则引擎：选了含数字/提问/强语气词的一句放到开头' : '规则引擎没有找到明显的爆点句，顺序未变' };
      },
    });
    ctx.usage(res.usage, res.source, gateway().config('llm.plan'));
    const known = new Set(segs.map((sg) => sg.id));
    const hooks = res.data.hooks.filter((id) => known.has(id) && !removedIds.has(id)).slice(0, 2);
    const body = op === 'restructure' && res.data.order.length ? normalizeOrder(segs, res.data.order.filter((id) => known.has(id))) : segs.map((sg) => sg.id);
    const order = [...hooks, ...(mode === 'move' ? body.filter((id) => !hooks.includes(id)) : body)];
    const unchanged = !hooks.length && order.every((id, i) => id === segs[i]?.id);
    plan.arrangement = unchanged ? undefined : { order, hooks, note: res.data.note, source: res.source };
    plan.updatedAt = nowIso();
    writeJsonVersioned(h.root, FILES.roughcutPlan, RoughcutPlanSchema, plan);
    const hookText = hooks.map((id) => `「${segs.find((sg) => sg.id === id)?.text.slice(0, 24)}」`).join('、');
    return { artifacts: [FILES.roughcutPlan], message: unchanged ? `没有调整：${res.data.note}` : `${hooks.length ? `已把 ${hookText} 放到开头` : '已调整句子顺序'}${res.source.mock ? '（规则引擎）' : ''}` };
  };
}
