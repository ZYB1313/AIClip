// Auto B-roll ("按口播自动配画面"): match voice-over sentences to footage by content, then turn the picks
// into picture-track placements. Pure functions; the workflow adds the vision/LLM calls and saves.
import type { Asset } from './schemas';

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
  moments: { t: number; text: string }[];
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
  reason: string;
}

export interface BrollPlacement {
  startFrame: number;
  endFrame: number;
  assetId: string;
  /** seconds into the footage */
  mediaStart: number;
  reason: string;
}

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

/**
 * Rule-based matching (the labelled mock for the LLM, and its fallback): each sentence gets the footage
 * that shares the most words with it; sentences nothing fits get the least-used footage (coverAll) so a
 * voice-over never shows black, or stay on the speaker (relevant mode).
 */
export function heuristicMatch(sentences: MatchSentence[], footage: FootageItem[], coverAll: boolean): BrollPick[] {
  if (!footage.length) return [];
  const used = new Map<string, number>(footage.map((f) => [f.id, 0]));
  const picks: BrollPick[] = [];
  let prev = '';
  sentences.forEach((s, i) => {
    const scored = footage
      .map((f, k) => ({ f, k, score: matchScore(s.text, f.text) - (f.id === prev ? 0.6 : 0) - (used.get(f.id) ?? 0) * 0.15 }))
      .sort((x, y) => y.score - x.score || (used.get(x.f.id) ?? 0) - (used.get(y.f.id) ?? 0) || x.k - y.k);
    const best = scored[0];
    let f: FootageItem | null = null;
    let reason = '';
    if (best.score > 0.5) {
      f = best.f;
      reason = `内容相关：${[...contentKeys(s.text)].filter((k) => contentKeys(best.f.text).has(k)).slice(0, 4).join('、')}`;
    } else if (coverAll) {
      // least used, not the same as the sentence before, in import order
      f = [...footage].sort((x, y) => (used.get(x.id) ?? 0) - (used.get(y.id) ?? 0) || Number(x.id === prev) - Number(y.id === prev))[0];
      reason = '没有明显对应的画面，轮换素材保证每句都有画面';
    }
    if (!f) return;
    // a moment that fits better than the rest of the clip → start there
    const m = f.moments.map((x) => ({ x, sc: matchScore(s.text, x.text) })).sort((a, b) => b.sc - a.sc)[0];
    picks.push({ sentence: i, assetId: f.id, start: m && m.sc > 0.5 && !f.still ? m.x.t : null, reason });
    used.set(f.id, (used.get(f.id) ?? 0) + 1);
    prev = f.id;
  });
  return picks;
}

/**
 * Picks → placements that tile the sentences' time (a sentence runs until the next one starts, the first
 * from frame 0, the last to the end). A video shorter than its sentence hands over to the next footage;
 * consecutive uses of one clip continue where the last use stopped instead of repeating its opening.
 */
export function planBrollPlacements(sentences: MatchSentence[], picks: BrollPick[], footage: FootageItem[], fps: number, durationFrames: number): BrollPlacement[] {
  const byId = new Map(footage.map((f) => [f.id, f]));
  const cursor = new Map<string, number>();
  const out: BrollPlacement[] = [];
  const order = footage;
  const bySentence = new Map<number, BrollPick>();
  for (const p of picks) if (byId.has(p.assetId) && p.sentence >= 0 && p.sentence < sentences.length && !bySentence.has(p.sentence)) bySentence.set(p.sentence, p);
  sentences.forEach((s, i) => {
    const pick = bySentence.get(i);
    if (!pick) return;
    let a = i === 0 ? 0 : s.startFrame;
    const b = i === sentences.length - 1 ? durationFrames : Math.max(a + 1, sentences[i + 1].startFrame);
    let f = byId.get(pick.assetId)!;
    let start = pick.start;
    let reason = pick.reason;
    for (let hop = 0; a < b && hop < 8; hop++) {
      const need = (b - a) / fps;
      if (f.still) {
        out.push({ startFrame: a, endFrame: b, assetId: f.id, mediaStart: 0, reason });
        break;
      }
      let from = start ?? cursor.get(f.id) ?? 0;
      if (from >= f.duration - 0.5) from = 0; // used up: start over
      if (start === null && f.duration - from < Math.min(need, f.duration) * 0.6) from = 0;
      const avail = f.duration - from;
      const len = Math.min(need, avail);
      const end = len >= need - 1 / fps ? b : a + Math.max(1, Math.floor(len * fps));
      out.push({ startFrame: a, endFrame: end, assetId: f.id, mediaStart: round2(from), reason });
      cursor.set(f.id, from + (end - a) / fps);
      a = end;
      if (a >= b) break;
      // the clip ran out: continue with the next footage (least used first), from its current cursor
      const next = order.filter((x) => x.id !== f.id).sort((x, y) => (cursor.get(x.id) ?? 0) / (x.duration || 1) - (cursor.get(y.id) ?? 0) / (y.duration || 1))[0];
      if (!next) {
        // only one clip: hold it from its start again
        start = 0;
        continue;
      }
      f = next;
      start = null;
      reason = `${pick.reason}（上一段素材不够长，接着用另一段）`;
    }
  });
  return mergePlacements(out, byId, fps);
}

const round2 = (x: number) => Math.round(x * 100) / 100;

/** join neighbours that show one continuous piece of the same clip, and absorb flickers shorter than 0.6 s */
function mergePlacements(list: BrollPlacement[], byId: Map<string, FootageItem>, fps: number): BrollPlacement[] {
  const out: BrollPlacement[] = [];
  for (const p of list) {
    const last = out[out.length - 1];
    if (last && last.endFrame === p.startFrame && last.assetId === p.assetId) {
      const f = byId.get(p.assetId);
      const continuous = f?.still || Math.abs(last.mediaStart + (last.endFrame - last.startFrame) / fps - p.mediaStart) < 0.2;
      if (continuous) {
        last.endFrame = p.endFrame;
        // the reason worth showing is the content match, not the rotation that happened to pick the same clip
        if (!last.reason.startsWith('内容相关') && p.reason.startsWith('内容相关')) last.reason = p.reason;
        continue;
      }
    }
    if (last && last.endFrame === p.startFrame && p.endFrame - p.startFrame < fps * 0.6) {
      const f = byId.get(last.assetId);
      const room = f?.still ? Infinity : (f?.duration ?? 0) - (last.mediaStart + (last.endFrame - last.startFrame) / fps);
      if (room * fps >= p.endFrame - p.startFrame) {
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
