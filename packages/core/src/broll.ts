// Auto B-roll ("按口播自动配画面"): match voice-over sentences to footage by content, then turn the picks
// into picture-track placements. Pure functions; the workflow adds the vision/LLM calls and saves.
import type { Asset } from './schemas';

export interface FootageSegment {
  /** seconds into the footage; a still is one segment 0–0 */
  start: number;
  end: number;
  /** the frame the description was made from */
  anchor: number;
  text: string;
  flaw?: string;
}

export interface FootageItem {
  id: string;
  name: string;
  /** seconds; stills have 0 and can be held for any length */
  duration: number;
  still: boolean;
  /** screen recordings and screenshots are shown whole (letterboxed), not cropped */
  screen: boolean;
  /** everything known about the content: file name, summary, tags, moments */
  text: string;
  moments: { t: number; text: string; flaw?: string }[];
}

export interface MatchSentence {
  text: string;
  startFrame: number;
  endFrame: number;
}

export interface BrollPick {
  sentence: number;
  assetId: string;
  /** seconds into the footage; null = let the planner choose (continue where the last use stopped) */
  start: number | null;
  /** end of the fitting piece (seconds); null/undefined = as long as the clip allows */
  end?: number | null;
  /** 0–1: how sure the matcher is that this picture shows what the sentence says */
  confidence?: number;
  reason: string;
}

export interface BrollPlacement {
  startFrame: number;
  endFrame: number;
  assetId: string;
  /** seconds into the footage */
  mediaStart: number;
  reason: string;
  confidence?: number;
}

/** The user's taste for auto B-roll (project.json brollPrefs), see BrollPrefsSchema. */
export interface MatchPrefs {
  want: string;
  avoid: string;
  preferAssetIds: string[];
  avoidAssetIds: string[];
  rejects: { assetId: string; start: number; end: number; text: string }[];
  minConfidence: number;
}
export const NO_PREFS: MatchPrefs = { want: '', avoid: '', preferAssetIds: [], avoidAssetIds: [], rejects: [], minConfidence: 0.35 };

export const isVisualAsset = (a: Asset) => ['broll', 'image', 'screenshot', 'generated'].includes(a.kind) && (a.kind !== 'generated' || a.probe.hasVideo);

export function footageOf(a: Asset): FootageItem {
  const still = ['image', 'screenshot'].includes(a.kind) || !a.probe.hasVideo || a.probe.duration < 0.3;
  const name = a.originalName.replace(/\.[^.]+$/, '');
  const an = a.analysis;
  return {
    id: a.id,
    name,
    duration: still ? 0 : a.probe.duration,
    still,
    screen: a.kind === 'screenshot' || /录屏|屏幕|screen|截图|界面|演示/i.test(name),
    text: [name.replace(/[_\-.]+/g, ' '), a.description, ...a.tags, an?.summary ?? '', ...(an?.tags ?? []), ...(an?.moments.map((m) => m.text) ?? [])].filter(Boolean).join(' '),
    moments: an?.moments ?? [],
  };
}

/**
 * The pieces of a clip that can be told apart: one per described moment, reaching halfway to the
 * neighbouring moments. A clip nobody looked at frame by frame is one piece described by all its text.
 */
export function segmentsOf(f: FootageItem): FootageSegment[] {
  if (f.still) return [{ start: 0, end: 0, anchor: 0, text: f.text }];
  const ms = [...f.moments].filter((m) => m.t <= f.duration).sort((a, b) => a.t - b.t);
  if (!ms.length) return [{ start: 0, end: f.duration, anchor: 0, text: f.text }];
  return ms.map((m, k) => ({
    start: round2(k === 0 ? 0 : (ms[k - 1].t + m.t) / 2),
    end: round2(k === ms.length - 1 ? f.duration : (m.t + ms[k + 1].t) / 2),
    anchor: m.t,
    text: m.text,
    flaw: m.flaw,
  }));
}

const STOP = new Set(['我们', '你们', '他们', '这个', '那个', '就是', '然后', '一个', '可以', '没有', '什么', '因为', '所以', '如果', '但是', '还是', '自己', '现在', '已经', '大家', '今天', '时候', '这样', '那么', '一下', '模拟', '视觉', '画面', '素材', '视频', 'the', 'and', 'for', 'with', 'this', 'that', 'img', 'mov', 'mp4', 'clip', 'final', 'copy']);

/** content keys of a text: CJK bigrams + latin words (lower case), without filler words */
export function contentKeys(text: string): Set<string> {
  const out = new Set<string>();
  for (const run of text.match(/[\u3400-\u9fff]+/g) ?? []) {
    for (let i = 0; i + 2 <= run.length; i++) {
      const k = run.slice(i, i + 2);
      if (!STOP.has(k)) out.add(k);
    }
  }
  for (const w of text.toLowerCase().match(/[a-z][a-z0-9]{1,}|\d{2,}/g) ?? []) if (!STOP.has(w)) out.add(w);
  return out;
}

/** how well a footage text fits a sentence: shared content keys, longer keys (latin words) weigh more */
export function matchScore(sentence: string, footageText: string): number {
  const a = contentKeys(sentence);
  if (!a.size) return 0;
  const b = contentKeys(footageText);
  let s = 0;
  for (const k of a) if (b.has(k)) s += /^[a-z]/.test(k) ? 1.5 : 1;
  return s;
}

/** one wish per line, without the "不要 / 多用 / 画面" framing words, as content keys */
export function prefLines(text: string): Set<string>[] {
  return text
    .split(/[\n;；]+/)
    .map((l) => l.replace(/不要|不想|别用|别|禁止|避免|不用|少用|多用|优先|尽量|想要|需要|希望|出现|画面|镜头|素材|的/g, ' ').trim())
    .filter(Boolean)
    .map(contentKeys)
    .filter((k) => k.size > 0);
}

/** share of a wish's keys a text contains (0–1) */
const lineHit = (line: Set<string>, keys: Set<string>) => [...line].filter((k) => keys.has(k)).length / line.size;

const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

/** 0–1 from a raw score: one shared word in the piece ≈ 0.5, three ≈ 0.75 */
export const confidenceOf = (score: number) => (score <= 0 ? 0 : Math.min(0.99, 1 - Math.exp(-score / 2.6)));

export interface Candidate {
  assetId: string;
  start: number;
  end: number;
  anchor: number;
  score: number;
  confidence: number;
  /** the shared words / the wish that decided it */
  why: string;
}

/**
 * Rank the pieces of footage for every sentence: words shared with the piece (strongest), with the whole
 * clip, and with the neighbouring sentences; the user's wishes lift, "不要" lines, flawed frames and pieces
 * they turned down for this sentence sink. Avoided assets are left out.
 */
export function rankCandidates(sentences: MatchSentence[], footage: FootageItem[], prefs: MatchPrefs = NO_PREFS, top = 8): Candidate[][] {
  const want = prefLines(prefs.want);
  const avoid = prefLines(prefs.avoid);
  const prefer = new Set(prefs.preferAssetIds);
  const banned = new Set(prefs.avoidAssetIds);
  const pieces = footage
    .filter((f) => !banned.has(f.id))
    .flatMap((f) => segmentsOf(f).map((g) => ({ f, g, keys: contentKeys(`${g.text} ${f.still || !f.moments.length ? '' : f.name}`), all: contentKeys(f.text) })));
  return sentences.map((s, i) => {
    const sk = contentKeys(s.text);
    const ctx = contentKeys(`${sentences[i - 1]?.text ?? ''}${sentences[i + 1]?.text ?? ''}`);
    const scored = pieces.map(({ f, g, keys, all }) => {
      const shared = [...sk].filter((k) => keys.has(k));
      const sharedAll = [...sk].filter((k) => all.has(k) && !keys.has(k));
      let score = shared.reduce((n, k) => n + (/^[a-z]/.test(k) ? 1.5 : 1) * 1.2, 0) + sharedAll.reduce((n, k) => n + (/^[a-z]/.test(k) ? 1.5 : 1) * 0.5, 0);
      score += Math.min(0.6, [...ctx].filter((k) => keys.has(k)).length * 0.2);
      let why = shared.length ? `内容相关：${[...shared, ...sharedAll].slice(0, 4).join('、')}` : sharedAll.length ? `素材相关：${sharedAll.slice(0, 4).join('、')}` : '';
      const text = new Set([...keys, ...all]);
      const w = want.reduce((m, l) => Math.max(m, lineHit(l, text)), 0);
      if (w >= 0.5 && score > 0) {
        score += 0.8 * w;
        why += '（符合偏好）';
      }
      const bad = avoid.reduce((m, l) => Math.max(m, lineHit(l, keys)), 0);
      if (bad >= 0.5) {
        score -= 4;
        why = '命中「不要的画面」';
      }
      if (g.flaw) score -= 1.5;
      if (prefer.has(f.id) && score > 0) score += 0.4;
      for (const r of prefs.rejects) {
        if (r.assetId !== f.id) continue;
        const o = f.still ? 1 : overlap(r.start, r.end, g.start, g.end) / Math.max(0.1, g.end - g.start);
        if (o < 0.3) continue;
        const same = r.text && (r.text === s.text || matchScore(s.text, r.text) >= Math.max(1, contentKeys(s.text).size * 0.6));
        score -= same ? 6 : 1;
      }
      return { assetId: f.id, start: g.start, end: g.end, anchor: g.anchor, score: round2(score), confidence: round2(confidenceOf(score)), why };
    });
    scored.sort((x, y) => y.score - x.score);
    const per = new Map<string, number>();
    const out: Candidate[] = [];
    for (const c of scored) {
      if (out.length >= top) break;
      const n = per.get(c.assetId) ?? 0;
      if (n >= 3) continue;
      per.set(c.assetId, n + 1);
      out.push(c);
    }
    return out;
  });
}

/** where in a piece to start so a sentence of `need` seconds shows it: at the described frame if it fits, else earlier */
export function startIn(c: { start: number; end: number; anchor: number }, need: number): number {
  if (c.end - c.anchor >= need) return c.anchor;
  return round2(Math.max(c.start, c.end - need));
}

/**
 * Rule-based matching (the labelled mock for the LLM, and its fallback): each sentence gets the piece of
 * footage that shares the most words with it; a long sentence gets a second fitting piece; sentences
 * nothing fits get the least-used footage (coverAll, flagged low confidence so the user knows where to
 * fill by hand) so a voice-over never shows black, or stay on the speaker (relevant mode).
 */
export function heuristicMatch(sentences: MatchSentence[], footage: FootageItem[], coverAll: boolean, prefs: MatchPrefs = NO_PREFS, fps = 30): BrollPick[] {
  const pool = footage.filter((f) => !prefs.avoidAssetIds.includes(f.id));
  if (!pool.length) return [];
  const ranked = rankCandidates(sentences, pool, prefs);
  const byId = new Map(pool.map((f) => [f.id, f]));
  // clips a 不要 line describes: never used to fill a gap
  const avoid = prefLines(prefs.avoid);
  const unwanted = new Set(pool.filter((f) => avoid.some((l) => lineHit(l, contentKeys(f.text)) >= 0.5)).map((f) => f.id));
  const used = new Map<string, number>(pool.map((f) => [f.id, 0]));
  const picks: BrollPick[] = [];
  let prev = '';
  sentences.forEach((s, i) => {
    const need = Math.max(0.5, (s.endFrame - s.startFrame) / fps);
    const options = ranked[i]
      .map((c) => ({ c, v: c.score - (c.assetId === prev ? 0.4 : 0) - (used.get(c.assetId) ?? 0) * 0.15 }))
      .sort((x, y) => y.v - x.v);
    const best = options[0];
    if (best && confidenceOf(best.v) >= prefs.minConfidence) {
      const f = byId.get(best.c.assetId)!;
      const st = f.still ? null : f.moments.length ? startIn(best.c, need) : null;
      picks.push({ sentence: i, assetId: f.id, start: st, end: f.still || !f.moments.length ? null : best.c.end, confidence: round2(confidenceOf(best.v)), reason: best.c.why });
      used.set(f.id, (used.get(f.id) ?? 0) + 1);
      prev = f.id;
      // the piece is shorter than the sentence: a second fitting piece instead of running on into other content
      const got = f.still ? need : best.c.end - (st ?? 0);
      const second = options.find((o) => o !== best && !(o.c.assetId === f.id && o.c.start === best.c.start) && confidenceOf(o.v) >= prefs.minConfidence);
      if (!f.still && f.moments.length && got < need - 1.5 && second) {
        const g = byId.get(second.c.assetId)!;
        picks.push({ sentence: i, assetId: g.id, start: g.still || !g.moments.length ? null : second.c.start, end: g.still || !g.moments.length ? null : second.c.end, confidence: round2(confidenceOf(second.v)), reason: second.c.why });
        used.set(g.id, (used.get(g.id) ?? 0) + 1);
      }
      return;
    }
    if (!coverAll) return;
    // least used, not the same as the sentence before, in import order; never a piece turned down for this sentence
    const order = [...pool].sort((x, y) => (used.get(x.id) ?? 0) - (used.get(y.id) ?? 0) || Number(x.id === prev) - Number(y.id === prev));
    const turnedDown = new Set(prefs.rejects.filter((r) => r.text === s.text).map((r) => r.assetId));
    const f = order.find((x) => !turnedDown.has(x.id) && !unwanted.has(x.id)) ?? order.find((x) => !unwanted.has(x.id)) ?? order[0];
    picks.push({ sentence: i, assetId: f.id, start: null, confidence: round2(Math.min(0.15, best ? confidenceOf(best.v) : 0)), reason: LOW_REASON });
    used.set(f.id, (used.get(f.id) ?? 0) + 1);
    prev = f.id;
  });
  return picks;
}

export const LOW_REASON = '没有明显对应的画面，先轮换素材保证有画面（待人工补）';

/** clamp a model's pick to the clip: start/end inside the footage, end after start */
export function sanitizePick(p: BrollPick, f: FootageItem): BrollPick {
  if (f.still) return { ...p, start: null, end: null };
  const start = p.start === null ? null : Math.max(0, Math.min(p.start, Math.max(0, f.duration - 0.5)));
  let end = p.end ?? null;
  if (end !== null) end = Math.min(f.duration, Math.max((start ?? 0) + 0.5, end));
  return { ...p, start: start === null ? null : round2(start), end: end === null ? null : round2(end) };
}

/** a slack (s) a clip may run past the end of its fitting piece before handing over to the next one */
const SLACK = 1.5;

/**
 * Picks → placements that tile the sentences' time (a sentence runs until the next one starts, the first
 * from frame 0, the last to the end). Several picks for one sentence share its time in order; a piece with
 * an end stops there (plus a little slack) and hands over; a video shorter than its sentence hands over to
 * the next footage; consecutive uses of one clip continue where the last use stopped.
 */
export function planBrollPlacements(sentences: MatchSentence[], picks: BrollPick[], footage: FootageItem[], fps: number, durationFrames: number): BrollPlacement[] {
  const byId = new Map(footage.map((f) => [f.id, f]));
  const cursor = new Map<string, number>();
  const out: BrollPlacement[] = [];
  const order = footage;
  const bySentence = new Map<number, BrollPick[]>();
  for (const p of picks) {
    if (!byId.has(p.assetId) || p.sentence < 0 || p.sentence >= sentences.length) continue;
    const l = bySentence.get(p.sentence) ?? [];
    if (l.length < 4) l.push(sanitizePick(p, byId.get(p.assetId)!));
    bySentence.set(p.sentence, l);
  }
  sentences.forEach((s, i) => {
    const list = bySentence.get(i);
    if (!list) return;
    let a = i === 0 ? 0 : s.startFrame;
    const b = i === sentences.length - 1 ? durationFrames : Math.max(a + 1, sentences[i + 1].startFrame);
    for (let k = 0; k < list.length && a < b; k++) {
      const p = list[k];
      const f = byId.get(p.assetId)!;
      const last = k === list.length - 1;
      const need = (b - a) / fps;
      const conf = p.confidence;
      if (f.still) {
        const len = last ? need : need / (list.length - k);
        const end = last ? b : Math.min(b, a + Math.max(1, Math.round(len * fps)));
        out.push({ startFrame: a, endFrame: end, assetId: f.id, mediaStart: 0, reason: p.reason, confidence: conf });
        a = end;
        continue;
      }
      let from = p.start ?? cursor.get(f.id) ?? 0;
      if (from >= f.duration - 0.5) from = 0; // used up: start over
      if (p.start === null && f.duration - from < Math.min(need, f.duration) * 0.6) from = 0;
      let room = f.duration - from;
      if (p.end != null && p.end > from) room = Math.min(room, p.end - from + (last ? SLACK : 0));
      const len = last ? Math.min(need, room) : Math.min(room, need - (list.length - k - 1) * 0.5);
      if (len <= 0) continue;
      const end = len >= need - 1 / fps ? b : a + Math.max(1, Math.floor(len * fps));
      out.push({ startFrame: a, endFrame: end, assetId: f.id, mediaStart: round2(from), reason: p.reason, confidence: conf });
      cursor.set(f.id, from + (end - a) / fps);
      a = end;
    }
    // the picks ran out before the sentence did: continue with other footage (least used first)
    let f = byId.get(list[list.length - 1].assetId)!;
    const base = list[0];
    let start: number | null = null;
    for (let hop = 0; a < b && hop < 8; hop++) {
      const next = order.filter((x) => x.id !== f.id).sort((x, y) => (cursor.get(x.id) ?? 0) / (x.duration || 1) - (cursor.get(y.id) ?? 0) / (y.duration || 1))[0];
      if (next) {
        f = next;
        start = null;
      } else start = 0; // only one clip: hold it from its start again
      const need = (b - a) / fps;
      const reason = `${base.reason}（上一段素材不够长，接着用另一段）`;
      const conf = base.confidence === undefined ? undefined : round2(Math.min(base.confidence, 0.3));
      if (f.still) {
        out.push({ startFrame: a, endFrame: b, assetId: f.id, mediaStart: 0, reason, confidence: conf });
        break;
      }
      let from = start ?? cursor.get(f.id) ?? 0;
      if (from >= f.duration - 0.5) from = 0;
      if (start === null && f.duration - from < Math.min(need, f.duration) * 0.6) from = 0;
      const len = Math.min(need, f.duration - from);
      const end = len >= need - 1 / fps ? b : a + Math.max(1, Math.floor(len * fps));
      out.push({ startFrame: a, endFrame: end, assetId: f.id, mediaStart: round2(from), reason, confidence: conf });
      cursor.set(f.id, from + (end - a) / fps);
      a = end;
    }
  });
  return mergePlacements(out, byId, fps);
}

const round2 = (x: number) => Math.round(x * 100) / 100;
const minConf = (a?: number, b?: number) => (a === undefined ? b : b === undefined ? a : Math.min(a, b));

/** join neighbours that show one continuous piece of the same clip, and absorb flickers shorter than 0.6 s */
function mergePlacements(list: BrollPlacement[], byId: Map<string, FootageItem>, fps: number): BrollPlacement[] {
  const out: BrollPlacement[] = [];
  for (const p of list) {
    const last = out[out.length - 1];
    if (last && last.endFrame === p.startFrame && last.assetId === p.assetId) {
      const f = byId.get(p.assetId);
      const continuous = f?.still || Math.abs(last.mediaStart + (last.endFrame - last.startFrame) / fps - p.mediaStart) < 0.2;
      // a sure match and a rotation fill stay apart, so only the unsure part is flagged for the user
      const alike = last.confidence === undefined || p.confidence === undefined || Math.abs(last.confidence - p.confidence) <= 0.2;
      if (continuous && alike) {
        last.endFrame = p.endFrame;
        last.confidence = minConf(last.confidence, p.confidence);
        // the reason worth showing is the content match, not the rotation that happened to pick the same clip
        if (!last.reason.startsWith('内容相关') && p.reason.startsWith('内容相关')) last.reason = p.reason;
        continue;
      }
    }
    if (last && last.endFrame === p.startFrame && p.endFrame - p.startFrame < fps * 0.6) {
      const f = byId.get(last.assetId);
      const room = f?.still ? Infinity : (f?.duration ?? 0) - (last.mediaStart + (last.endFrame - last.startFrame) / fps);
      if (room * fps >= p.endFrame - p.startFrame) {
        // a flicker is absorbed by the shot before it and takes its confidence
        last.endFrame = p.endFrame;
        continue;
      }
    }
    out.push({ ...p });
  }
  return out;
}

/** Cut placements to the free ranges of the picture track (shots still showing the speaker / voice only). */
export function clipToRanges(list: BrollPlacement[], free: { startFrame: number; endFrame: number }[], fps: number, minFrames = 8): BrollPlacement[] {
  const out: BrollPlacement[] = [];
  for (const p of list) {
    for (const r of free) {
      const a = Math.max(p.startFrame, r.startFrame);
      const b = Math.min(p.endFrame, r.endFrame);
      if (b - a < minFrames) continue;
      out.push({ ...p, startFrame: a, endFrame: b, mediaStart: round2(p.mediaStart + (a - p.startFrame) / fps) });
    }
  }
  return out;
}
