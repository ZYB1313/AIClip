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
  /** picture changes (scene detection), seconds */
  cuts?: number[];
}

export interface MatchSentence {
  text: string;
  startFrame: number;
  endFrame: number;
  /** what the picture should show, written out by the model ("画面需求"); matched along with the words */
  need?: string;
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
  /** pieces chosen by hand for a sentence (manual fills): liked for similar sentences */
  examples?: { assetId: string; start: number; end: number; text: string }[];
  minConfidence: number;
  /** repeated pictures: avoid / some (default: callbacks and same subject may repeat) / free */
  repeat?: 'avoid' | 'some' | 'free';
}
export const NO_PREFS: MatchPrefs = { want: '', avoid: '', preferAssetIds: [], avoidAssetIds: [], rejects: [], examples: [], minConfidence: 0.35, repeat: 'some' };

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
    moments: (an?.moments ?? []).map((m) => ({ t: m.t, text: [m.text, m.shot, m.ocr ? `画面文字「${m.ocr}」` : ''].filter(Boolean).join(' '), flaw: m.flaw })),
    cuts: an?.cuts ?? [],
  };
}

/**
 * When to look at a clip: one frame inside every shot (between picture changes), more in long shots
 * (every ~2.5 s in short clips, ~3.5 s in long ones), at most `cap` frames. Without cuts: even spacing.
 */
export function frameTimes(duration: number, cuts: number[] = [], cap = 144): number[] {
  if (duration <= 0.3) return [0];
  const step = duration < 60 ? 2.5 : 3.5;
  const bounds = [0, ...cuts.filter((c) => c > 0.2 && c < duration - 0.2).sort((a, b) => a - b), duration];
  const shots: [number, number][] = [];
  for (let i = 0; i + 1 < bounds.length; i++) if (bounds[i + 1] - bounds[i] >= 0.25) shots.push([bounds[i], bounds[i + 1]]);
  const plan = (k: number) => shots.map(([a, b]) => Math.max(1, Math.ceil((b - a) / (step * k))));
  let k = 1;
  let counts = plan(k);
  while (counts.reduce((n, x) => n + x, 0) > cap && k < 64) counts = plan((k *= 1.5));
  let out = shots.flatMap(([a, b], i) => Array.from({ length: counts[i] }, (_, j) => a + ((b - a) * (j + 0.5)) / counts[i]));
  if (out.length > cap) out = Array.from({ length: cap }, (_, j) => out[Math.floor((j * out.length) / cap)]);
  if (out.length < 2 && duration > 1) out = [duration / 3, (2 * duration) / 3];
  return out.map((t) => Math.round(t * 100) / 100);
}

/**
 * The pieces of a clip that can be told apart: one per described moment, reaching halfway to the
 * neighbouring moments. A clip nobody looked at frame by frame is one piece described by all its text.
 */
export function segmentsOf(f: FootageItem): FootageSegment[] {
  if (f.still) return [{ start: 0, end: 0, anchor: 0, text: f.text }];
  const ms = [...f.moments].filter((m) => m.t <= f.duration).sort((a, b) => a.t - b.t);
  if (!ms.length) return [{ start: 0, end: f.duration, anchor: 0, text: f.text }];
  const cuts = f.cuts ?? [];
  // the border between two described frames: the picture change between them (nearest the middle), else the middle
  const border = (a: number, b: number) => {
    const mid = (a + b) / 2;
    const inside = cuts.filter((c) => c > a && c < b).sort((x, y) => Math.abs(x - mid) - Math.abs(y - mid));
    return inside[0] ?? mid;
  };
  return ms.map((m, k) => ({
    start: round2(k === 0 ? 0 : border(ms[k - 1].t, m.t)),
    end: round2(k === ms.length - 1 ? f.duration : border(m.t, ms[k + 1].t)),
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

/** a stretch of footage already on the picture track (seconds; stills: 0–0) */
export interface FootageUse {
  assetId: string;
  start: number;
  end: number;
  /** what was said while it was on screen (a repeat for the same words is a callback, not a mistake) */
  text?: string;
}

/** two sentences talk about the same thing: a good share of their content words in common */
export function sameSubject(a: string, b: string): boolean {
  const ka = contentKeys(a);
  const kb = contentKeys(b);
  if (!ka.size || !kb.size) return false;
  const shared = [...ka].filter((k) => kb.has(k)).length;
  return shared >= 2 && shared / Math.min(ka.size, kb.size) >= 0.3;
}

/** clips the user turned down for this sentence (「这里不要这段」 records the words of the whole shot, so loosely) */
export function turnedDownFor(prefs: MatchPrefs, text: string): Set<string> {
  return new Set(prefs.rejects.filter((r) => r.text && (r.text === text || r.text.includes(text) || text.includes(r.text) || sameSubject(r.text, text))).map((r) => r.assetId));
}

/** how hard a repeat sinks in the rules, and how close a swap must be to replace it */
const REPEAT_COST = { avoid: 3, some: 1.2, free: 0 } as const;
const SWAP_MARGIN = { avoid: 0.25, some: 0.1, free: 0 } as const;

/**
 * Which seconds of which clip are already on screen, so one piece of footage is shown once per video and
 * unused material comes first. Shared by the matcher, the de-duplication pass and the planner.
 */
export class UsageLedger {
  private spans = new Map<string, [number, number][]>();
  private count = new Map<string, number>();
  private said: FootageUse[] = [];
  constructor(private byId: Map<string, FootageItem>, seed: FootageUse[] = []) {
    for (const u of seed) this.add(u.assetId, u.start, u.end, u.text);
  }
  /** the stretch was shown before while the words were about the same thing (a callback): repeating it is fine */
  callback(id: string, a: number, b: number, text: string): boolean {
    const f = this.byId.get(id);
    return this.said.some((u) => u.assetId === id && (f?.still || overlap(u.start, u.end, a, b) > 0.1) && !!u.text && sameSubject(u.text, text));
  }
  add(id: string, a: number, b: number, text?: string) {
    this.count.set(id, (this.count.get(id) ?? 0) + 1);
    if (text) this.said.push({ assetId: id, start: a, end: b, text });
    const f = this.byId.get(id);
    if (!f || f.still || b <= a) return;
    const list = [...(this.spans.get(id) ?? []), [a, b] as [number, number]].sort((x, y) => x[0] - y[0]);
    const merged: [number, number][] = [];
    for (const r of list) {
      const last = merged[merged.length - 1];
      if (last && r[0] <= last[1] + 0.05) last[1] = Math.max(last[1], r[1]);
      else merged.push([...r]);
    }
    this.spans.set(id, merged);
  }
  uses(id: string) {
    return this.count.get(id) ?? 0;
  }
  /** 0–1: how much of [a,b) of this clip is already used (a still: 1 once it has been shown) */
  usedFraction(id: string, a: number, b: number): number {
    const f = this.byId.get(id);
    if (!f) return 0;
    if (f.still) return this.uses(id) > 0 ? 1 : 0;
    const len = Math.max(0.1, b - a);
    return Math.min(1, (this.spans.get(id) ?? []).reduce((n, r) => n + overlap(r[0], r[1], a, b), 0) / len);
  }
  /** seconds of the clip not shown yet (a still counts as 4 s until it is used) */
  unusedSec(id: string): number {
    const f = this.byId.get(id);
    if (!f) return 0;
    if (f.still) return this.uses(id) ? 0 : 4;
    return Math.max(0, f.duration - (this.spans.get(id) ?? []).reduce((n, r) => n + (Math.min(f.duration, r[1]) - Math.max(0, r[0])), 0));
  }
  /** where an unused stretch of `need` seconds starts (from `from` on, then from the start), else the start of the longest unused stretch, else null */
  freeStart(id: string, need: number, from = 0): number | null {
    const f = this.byId.get(id);
    if (!f || f.still) return null;
    const gaps: [number, number][] = [];
    let at = 0;
    for (const r of this.spans.get(id) ?? []) {
      if (r[0] > at) gaps.push([at, Math.min(r[0], f.duration)]);
      at = Math.max(at, r[1]);
    }
    if (at < f.duration) gaps.push([at, f.duration]);
    const fits = (g: [number, number]) => g[1] - Math.max(g[0], from) >= need - 0.05;
    const after = gaps.find((g) => g[1] > from && fits(g));
    if (after) return round2(Math.max(after[0], from));
    const any = gaps.find((g) => g[1] - g[0] >= need - 0.05);
    if (any) return round2(any[0]);
    const longest = [...gaps].sort((x, y) => y[1] - y[0] - (x[1] - x[0]))[0];
    return longest && longest[1] - longest[0] >= 0.5 ? round2(longest[0]) : null;
  }
}

/** how many seconds of the clip a pick will show for a sentence of `need` seconds */
function spanOf(p: { start: number | null; end?: number | null }, f: FootageItem, need: number): [number, number] {
  if (f.still) return [0, 0];
  const a = p.start ?? 0;
  const b = Math.min(f.duration, p.end != null && p.end > a ? Math.min(p.end + SLACK, a + need) : a + need);
  return [a, Math.max(a + 0.1, b)];
}

/** a pick whose picture is mostly on screen already counts as a repeat */
export const REPEAT_AT = 0.4;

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
/** every piece of the usable footage, in a fixed order (semantic scores are given in this order) */
export function piecesOf(footage: FootageItem[], prefs: MatchPrefs = NO_PREFS) {
  const banned = new Set(prefs.avoidAssetIds);
  return footage.filter((f) => !banned.has(f.id)).flatMap((f) => segmentsOf(f).map((g) => ({ f, g, text: `${f.still || !f.moments.length ? '' : `${f.name} `}${g.text}`.trim() })));
}

/** the text a sentence is matched by: what is said plus the picture it asks for */
export const sentenceQuery = (s: MatchSentence) => (s.need ? `${s.text} ${s.need}` : s.text);

/**
 * Semantic closeness → 0–1 per sentence: how far above this sentence's average a piece is, relative to its
 * best (cosine values of embedding models sit in a narrow band, so the spread carries the meaning).
 */
export function spreadScores(sim: number[][]): number[][] {
  return sim.map((row) => {
    if (!row.length) return row;
    const mean = row.reduce((n, x) => n + x, 0) / row.length;
    const max = Math.max(...row);
    return row.map((x) => (max - mean < 1e-6 ? 0 : Math.max(0, (x - mean) / (max - mean))));
  });
}

export function rankCandidates(sentences: MatchSentence[], footage: FootageItem[], prefs: MatchPrefs = NO_PREFS, top = 8, semantic?: number[][]): Candidate[][] {
  const want = prefLines(prefs.want);
  const avoid = prefLines(prefs.avoid);
  const prefer = new Set(prefs.preferAssetIds);
  const spread = semantic ? spreadScores(semantic) : undefined;
  const pieces = piecesOf(footage, prefs).map((p) => ({ ...p, keys: contentKeys(p.text), all: contentKeys(p.f.text) }));
  return sentences.map((s, i) => {
    const sk = contentKeys(sentenceQuery(s));
    const ctx = contentKeys(`${sentences[i - 1]?.text ?? ''}${sentences[i + 1]?.text ?? ''}`);
    const scored = pieces.map(({ f, g, keys, all }, pi) => {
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
      const sem = spread?.[i]?.[pi] ?? 0;
      if (sem > 0.55) {
        score += 1.8 * sem;
        if (!shared.length) why = `意思相近（语义 ${Math.round(sem * 100)}%）`;
      }
      for (const ex of prefs.examples ?? []) {
        if (ex.assetId !== f.id) continue;
        const near = f.still || overlap(ex.start, ex.end, g.start, g.end) > 0.3;
        const like = ex.text && (ex.text === s.text || matchScore(s.text, ex.text) >= Math.max(1, contentKeys(s.text).size * 0.4));
        if (like && near) {
          score += 1.5;
          why += '（你手动选过类似的）';
        } else if (like) score += 0.3;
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
export function heuristicMatch(sentences: MatchSentence[], footage: FootageItem[], coverAll: boolean, prefs: MatchPrefs = NO_PREFS, fps = 30, semantic?: number[][], seed: FootageUse[] = []): BrollPick[] {
  const pool = footage.filter((f) => !prefs.avoidAssetIds.includes(f.id));
  if (!pool.length) return [];
  const ranked = rankCandidates(sentences, pool, prefs, 12, semantic);
  const byId = new Map(pool.map((f) => [f.id, f]));
  const ledger = new UsageLedger(byId, seed);
  const policy = prefs.repeat ?? 'some';
  // clips a 不要 line describes: never used to fill a gap
  const avoid = prefLines(prefs.avoid);
  const unwanted = new Set(pool.filter((f) => avoid.some((l) => lineHit(l, contentKeys(f.text)) >= 0.5)).map((f) => f.id));
  const picks: BrollPick[] = [];
  let prev = '';
  const take = (p: BrollPick, f: FootageItem, need: number) => {
    const [a, b] = spanOf(p, f, need);
    ledger.add(f.id, a, b, sentences[p.sentence]?.text);
    picks.push(p);
  };
  sentences.forEach((s, i) => {
    const need = Math.max(0.5, (s.endFrame - s.startFrame) / fps);
    // a piece already on screen sinks hard (one picture once per video); clips not used yet get a small lift
    const options = ranked[i]
      .map((c) => {
        const f = byId.get(c.assetId)!;
        const st = f.still ? null : f.moments.length ? startIn(c, need) : ledger.freeStart(f.id, Math.min(need, f.duration));
        const [a, b] = spanOf({ start: st, end: f.moments.length ? c.end : null }, f, need);
        // a callback (the words come back to what this picture showed) may repeat unless the user wants no repeats
        const rep = policy !== 'avoid' && ledger.callback(f.id, a, b, s.text) ? 0 : ledger.usedFraction(f.id, a, b);
        const fresh = policy !== 'free' && ledger.uses(f.id) === 0 && c.score > 0 ? 0.25 : 0;
        return { c, st, rep, v: c.score - (c.assetId === prev ? 0.4 : 0) - ledger.uses(c.assetId) * (policy === 'free' ? 0.05 : 0.15) - rep * REPEAT_COST[policy] + fresh };
      })
      .sort((x, y) => y.v - x.v);
    const best = options[0];
    if (best && confidenceOf(best.v) >= prefs.minConfidence) {
      const f = byId.get(best.c.assetId)!;
      const st = best.st;
      take({ sentence: i, assetId: f.id, start: st, end: f.still || !f.moments.length ? null : best.c.end, confidence: round2(confidenceOf(best.v)), reason: best.c.why }, f, need);
      prev = f.id;
      // the piece is shorter than the sentence: a second fitting piece instead of running on into other content
      const got = f.still ? need : best.c.end - (st ?? 0);
      const second = options.find((o) => o !== best && !(o.c.assetId === f.id && o.c.start === best.c.start) && (o.rep < REPEAT_AT || policy === 'free') && confidenceOf(o.v) >= prefs.minConfidence);
      if (!f.still && f.moments.length && got < need - 1.5 && second) {
        const g = byId.get(second.c.assetId)!;
        take({ sentence: i, assetId: g.id, start: g.still || !g.moments.length ? null : second.c.start, end: g.still || !g.moments.length ? null : second.c.end, confidence: round2(confidenceOf(second.v)), reason: second.c.why }, g, Math.max(0.5, need - got));
      }
      return;
    }
    if (!coverAll) return;
    // nothing fits: the clip with the most footage not shown yet (not the one before, never one turned down for this sentence)
    const turnedDown = turnedDownFor(prefs, s.text);
    const order = [...pool].sort((x, y) => ledger.unusedSec(y.id) - ledger.unusedSec(x.id) || ledger.uses(x.id) - ledger.uses(y.id) || Number(x.id === prev) - Number(y.id === prev));
    const f = order.find((x) => !turnedDown.has(x.id) && !unwanted.has(x.id) && x.id !== prev) ?? order.find((x) => !turnedDown.has(x.id) && !unwanted.has(x.id)) ?? order.find((x) => !unwanted.has(x.id)) ?? order[0];
    const st = f.still ? null : ledger.freeStart(f.id, Math.min(need, f.duration));
    take({ sentence: i, assetId: f.id, start: st, confidence: round2(Math.min(0.15, best ? confidenceOf(best.v) : 0)), reason: LOW_REASON }, f, need);
    prev = f.id;
  });
  return picks;
}

/**
 * One picture once per video: walking the picks in order, a pick whose stretch of footage is already on
 * screen (earlier pick, or a shot kept on the timeline) is swapped for the best candidate not used yet that
 * is nearly as sure; a rotation fill moves to footage not shown yet. What has no alternative stays (and is
 * counted), so a sentence is never left without a picture.
 */
export function dedupePicks(
  picks: BrollPick[],
  sentences: MatchSentence[],
  ranked: Candidate[][],
  footage: FootageItem[],
  fps: number,
  minConfidence: number,
  seed: FootageUse[] = [],
  avoid: Set<string> = new Set(),
  policy: 'avoid' | 'some' | 'free' = 'some',
  prefs: MatchPrefs = NO_PREFS,
): { picks: BrollPick[]; swapped: number; kept: number; callbacks: number } {
  if (policy === 'free') return { picks, swapped: 0, kept: 0, callbacks: 0 };
  const byId = new Map(footage.map((f) => [f.id, f]));
  const ledger = new UsageLedger(byId, seed);
  let callbacks = 0;
  const out: BrollPick[] = [];
  let swapped = 0;
  let kept = 0;
  const order = picks.map((p, k) => ({ p, k })).sort((x, y) => x.p.sentence - y.p.sentence || x.k - y.k);
  for (const { p } of order) {
    const f = byId.get(p.assetId);
    const s = sentences[p.sentence];
    if (!f || !s) continue;
    const share = picks.filter((x) => x.sentence === p.sentence).length;
    const need = Math.max(0.5, (s.endFrame - s.startFrame) / fps / share);
    const [a, b] = spanOf(p, f, need);
    const repeat = ledger.usedFraction(f.id, a, b) >= REPEAT_AT;
    // 适度: the same picture again when the words come back to the same thing (callback / same subject)
    const callback = repeat && policy === 'some' && p.reason !== LOW_REASON && ledger.callback(f.id, a, b, s.text);
    if (!repeat || callback) {
      if (callback) callbacks++;
      ledger.add(f.id, a, b, s.text);
      out.push(p);
      continue;
    }
    const conf = p.confidence ?? 0.6;
    let alt: BrollPick | null = null;
    // a later stretch of the same clip that is still unused (a clip without per-frame pieces, or a rotation fill)
    if (!f.still && (!f.moments.length || p.reason === LOW_REASON)) {
      const st = ledger.freeStart(f.id, Math.min(need, f.duration), a);
      if (st !== null) alt = { ...p, start: st, end: null };
    }
    if (!alt)
      for (const c of ranked[p.sentence] ?? []) {
        const g = byId.get(c.assetId);
        if (!g || avoid.has(g.id) || c.confidence < Math.max(minConfidence, conf - SWAP_MARGIN[policy])) continue;
        const st = g.still ? null : startIn(c, need);
        const [ca, cb] = spanOf({ start: st, end: g.still ? null : c.end }, g, need);
        if (ledger.usedFraction(g.id, ca, cb) >= REPEAT_AT) continue;
        alt = { sentence: p.sentence, assetId: g.id, start: st, end: g.still ? null : c.end, confidence: c.confidence, reason: `${c.why}（换掉重复画面）` };
        break;
      }
    if (!alt && p.reason === LOW_REASON) {
      // a filler: any footage not shown yet
      const no = turnedDownFor(prefs, s.text);
      const g = footage.filter((x) => !avoid.has(x.id) && !no.has(x.id)).sort((x, y) => ledger.unusedSec(y.id) - ledger.unusedSec(x.id))[0];
      if (g && ledger.unusedSec(g.id) >= Math.min(need, 1)) alt = { ...p, assetId: g.id, start: g.still ? null : ledger.freeStart(g.id, Math.min(need, g.duration || need)), end: null };
    }
    const use = alt ?? p;
    if (alt) swapped++;
    else kept++;
    const ug = byId.get(use.assetId)!;
    const [ua, ub] = spanOf(use, ug, need);
    ledger.add(ug.id, ua, ub, s.text);
    out.push(use);
  }
  return { picks: out, swapped, kept, callbacks };
}

/** what the picture track already shows outside the part being matched (kept shots), as footage uses */
export function usesOf(shots: { startFrame: number; endFrame: number; text?: string; params: Record<string, unknown> }[], fps: number): FootageUse[] {
  const out: FootageUse[] = [];
  for (const x of shots) {
    const pieces = x.params.pieces;
    if (Array.isArray(pieces)) {
      for (const p of pieces as { media?: unknown; in?: unknown; out?: unknown }[]) if (typeof p.media === 'string') out.push({ assetId: p.media, start: Number(p.in) || 0, end: Number(p.out) || 0, text: x.text });
    } else if (typeof x.params.media === 'string') {
      const a = Number(x.params.mediaStart ?? 0) || 0;
      out.push({ assetId: x.params.media, start: a, end: a + (x.endFrame - x.startFrame) / fps, text: x.text });
    }
  }
  return out;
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
export function planBrollPlacements(sentences: MatchSentence[], picks: BrollPick[], footage: FootageItem[], fps: number, durationFrames: number, seed: FootageUse[] = [], avoid: Set<string> = new Set(), prefs: MatchPrefs = NO_PREFS): BrollPlacement[] {
  const byId = new Map(footage.map((f) => [f.id, f]));
  const cursor = new Map<string, number>();
  const ledger = new UsageLedger(byId, seed);
  const out: BrollPlacement[] = [];
  const order = footage.filter((f) => !avoid.has(f.id));
  /** where to start in a clip the pick did not pin: after the last use, in footage not shown yet */
  const freeFrom = (f: FootageItem, need: number) => ledger.freeStart(f.id, Math.min(need, f.duration), cursor.get(f.id) ?? 0) ?? cursor.get(f.id) ?? 0;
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
        ledger.add(f.id, 0, 0);
        a = end;
        continue;
      }
      let from = p.start ?? freeFrom(f, need);
      if (from >= f.duration - 0.5) from = ledger.freeStart(f.id, 0.5) ?? 0; // used up: the longest part not shown yet
      let room = f.duration - from;
      if (p.end != null && p.end > from) room = Math.min(room, p.end - from + (last ? SLACK : 0));
      const len = last ? Math.min(need, room) : Math.min(room, need - (list.length - k - 1) * 0.5);
      if (len <= 0) continue;
      const end = len >= need - 1 / fps ? b : a + Math.max(1, Math.floor(len * fps));
      out.push({ startFrame: a, endFrame: end, assetId: f.id, mediaStart: round2(from), reason: p.reason, confidence: conf });
      cursor.set(f.id, from + (end - a) / fps);
      ledger.add(f.id, from, from + (end - a) / fps);
      a = end;
    }
    // the picks ran out before the sentence did: continue with other footage (least used first)
    let f = byId.get(list[list.length - 1].assetId)!;
    const base = list[0];
    let start: number | null = null;
    for (let hop = 0; a < b && hop < 8; hop++) {
      // the clip with the most footage not shown yet
      const no = turnedDownFor(prefs, s.text);
      const next = order.filter((x) => x.id !== f.id && !no.has(x.id)).sort((x, y) => ledger.unusedSec(y.id) - ledger.unusedSec(x.id) || ledger.uses(x.id) - ledger.uses(y.id))[0];
      if (next) {
        f = next;
        start = null;
      } else start = 0; // only one clip: hold it from its start again
      const need = (b - a) / fps;
      const reason = `${base.reason}（上一段素材不够长，接着用另一段）`;
      const conf = base.confidence === undefined ? undefined : round2(Math.min(base.confidence, 0.3));
      if (f.still) {
        out.push({ startFrame: a, endFrame: b, assetId: f.id, mediaStart: 0, reason, confidence: conf });
        ledger.add(f.id, 0, 0);
        break;
      }
      let from = start ?? freeFrom(f, need);
      if (from >= f.duration - 0.5) from = ledger.freeStart(f.id, 0.5) ?? 0;
      const len = Math.min(need, f.duration - from);
      const end = len >= need - 1 / fps ? b : a + Math.max(1, Math.floor(len * fps));
      out.push({ startFrame: a, endFrame: end, assetId: f.id, mediaStart: round2(from), reason, confidence: conf });
      cursor.set(f.id, from + (end - a) / fps);
      ledger.add(f.id, from, from + (end - a) / fps);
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
