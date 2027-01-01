// Pure rough-cut math: decisions + transcript → kept source regions → timeline + captions.
import type { Arrangement, Asset, Caption, CutItem, RoughcutSettings, Segment, Timeline, Word } from './schemas';
import { mergeRanges, overlaps, secToFrame, type Range } from './time';

export interface KeptRegion {
  assetId: string;
  start: number; // source seconds
  end: number;
  /** arranged cuts: the segment and the position in the arrangement this region plays */
  segmentId?: string;
  occ?: number;
}

/** Ranges (source seconds) removed by accepted cut items, per asset. Pause items are handled separately. */
export function removedRanges(items: CutItem[], assetId: string): Range[] {
  return mergeRanges(
    items.filter((i) => i.assetId === assetId && i.decision === 'accepted' && i.kind !== 'pause').map((i) => ({ start: i.start, end: i.end })),
  );
}

const mid = (w: Word) => (w.start + w.end) / 2;

/** A word is removed when its midpoint falls inside a removed range. */
export function isWordRemoved(w: Word, removed: Range[]): boolean {
  const m = mid(w);
  return removed.some((r) => m >= r.start && m <= r.end);
}

/**
 * Kept regions for one asset.
 * - Every kept word survives with `handleMs` of air on both sides.
 * - Consecutive kept words stay joined unless an accepted pause item covers the gap; then the gap is
 *   shortened to `pauseKeepMs`.
 * - Removed words split the region; the next region starts `handleMs` before the next kept word.
 */
export function keptRegionsForAsset(
  segments: Segment[],
  items: CutItem[],
  asset: Pick<Asset, 'id' | 'probe'>,
  settings: RoughcutSettings,
): KeptRegion[] {
  const words = segments
    .filter((s) => s.assetId === asset.id)
    .flatMap((s) => s.words)
    .sort((a, b) => a.start - b.start);
  const duration = asset.probe.duration;
  if (!words.length) return duration > 0 ? [{ assetId: asset.id, start: 0, end: duration }] : [];

  const removed = removedRanges(items, asset.id);
  const pauses = items.filter((i) => i.assetId === asset.id && i.kind === 'pause' && i.decision === 'accepted');
  const handle = settings.handleMs / 1000;
  const keepHalf = settings.pauseKeepMs / 2000;

  const regions: Range[] = [];
  let cur: Range | null = null;
  let prev: Word | null = null;
  let gapHasRemoved = false;
  let lastRemovedStart: number | null = null;
  let lastRemovedEnd: number | null = null;
  for (const w of words) {
    if (isWordRemoved(w, removed)) {
      if (!gapHasRemoved) lastRemovedStart = w.start;
      lastRemovedEnd = w.end;
      gapHasRemoved = true;
      continue;
    }
    if (!cur || !prev) {
      cur = { start: w.start - handle, end: w.end + handle };
    } else {
      const gap = { start: prev.end, end: w.start };
      const len = gap.end - gap.start;
      const tooLong = (settings.maxGapMs ?? 0) > 0 && len * 1000 > settings.maxGapMs && len > settings.pauseKeepMs / 1000;
      const shortenPause = !gapHasRemoved && (tooLong || pauses.some((p) => overlaps(p, gap) && len > settings.pauseKeepMs / 1000));
      if (gapHasRemoved) {
        // Removed words in between: join the neighbours with a natural pause (≤ pauseKeepMs),
        // never shorter than the handles and never longer than the shorter original gap.
        const before = (lastRemovedStart ?? w.start) - prev.end;
        const after = w.start - (lastRemovedEnd ?? prev.end);
        const keep = Math.max(2 * handle, Math.min(settings.pauseKeepMs / 1000, before, after));
        cur.end = prev.end + Math.max(handle, keep / 2);
        regions.push(cur);
        cur = { start: w.start - Math.max(handle, keep / 2), end: w.end + handle };
      } else if (shortenPause) {
        cur.end = prev.end + keepHalf;
        regions.push(cur);
        cur = { start: w.start - keepHalf, end: w.end + handle };
      } else {
        cur.end = w.end + handle;
      }
    }
    prev = w;
    gapHasRemoved = false;
    lastRemovedStart = lastRemovedEnd = null;
  }
  if (cur) regions.push(cur);

  // Leading/trailing silence beyond the handle is dropped by construction; removed ranges still win.
  return mergeRanges(regions.map((r) => ({ start: Math.max(0, r.start), end: Math.min(duration, r.end) })))
    .flatMap((r) => subtract(r, removed))
    .filter((r) => r.end - r.start > 0.05)
    .map((r) => ({ assetId: asset.id, ...r }));
}

function subtract(r: Range, removed: Range[]): Range[] {
  let parts: Range[] = [r];
  for (const x of removed) {
    parts = parts.flatMap((p) => {
      if (!overlaps(p, x)) return [p];
      const out: Range[] = [];
      if (x.start > p.start) out.push({ start: p.start, end: x.start });
      if (x.end < p.end) out.push({ start: x.end, end: p.end });
      return out;
    });
  }
  return parts;
}

export function keptRegions(segments: Segment[], items: CutItem[], assets: Asset[], settings: RoughcutSettings): KeptRegion[] {
  return assets
    .filter((a) => a.kind === 'aroll')
    .sort((a, b) => a.order - b.order)
    .flatMap((a) => keptRegionsForAsset(segments, items, a, settings));
}

/** Arrangement order with every segment present at least once (missing ones appended in source order). */
export function normalizeOrder(segments: Segment[], order: string[]): string[] {
  const ids = new Set(segments.map((s) => s.id));
  const out = order.filter((id) => ids.has(id));
  const seen = new Set(out);
  for (const s of segments) if (!seen.has(s.id)) out.push(s.id);
  return out;
}

/**
 * Kept regions in arrangement order: every segment becomes its own clip(s) — one cut point per sentence —
 * with a breath of max(handle, pauseKeep/2) around it that never reaches into a neighbouring sentence.
 * A-roll assets without any transcript segment follow at the end, whole.
 */
export function keptRegionsArranged(segments: Segment[], items: CutItem[], assets: Asset[], settings: RoughcutSettings, arrangement: Pick<Arrangement, 'order'>): KeptRegion[] {
  const arolls = assets.filter((a) => a.kind === 'aroll').sort((a, b) => a.order - b.order);
  const byId = new Map(segments.map((s) => [s.id, s]));
  const breath = Math.max(settings.handleMs, settings.pauseKeepMs / 2) / 1000;
  const out: KeptRegion[] = [];
  normalizeOrder(
    segments.filter((s) => arolls.some((a) => a.id === s.assetId)),
    arrangement.order,
  ).forEach((segId, occ) => {
    const seg = byId.get(segId)!;
    const asset = arolls.find((a) => a.id === seg.assetId);
    if (!asset || !seg.words.length) return;
    const regions = keptRegionsForAsset([seg], items, asset, settings);
    if (!regions.length) return;
    const removed = removedRanges(items, seg.assetId);
    const kept = seg.words.filter((w) => !isWordRemoved(w, removed));
    if (!kept.length) return;
    const k0 = kept[0];
    const k1 = kept[kept.length - 1];
    const all = segments.filter((s) => s.assetId === seg.assetId).flatMap((s) => s.words);
    const prevEnd = Math.max(0, ...all.filter((w) => w !== k0 && w.end <= k0.start + 1e-6).map((w) => w.end));
    const nextStart = Math.min(asset.probe.duration, ...all.filter((w) => w !== k1 && w.start >= k1.end - 1e-6).map((w) => w.start));
    const head = regions[0];
    const tail = regions[regions.length - 1];
    head.start = Math.min(k0.start, Math.max(prevEnd + 0.02, Math.min(head.start, k0.start - breath), 0));
    tail.end = Math.max(k1.end, Math.min(nextStart - 0.02, Math.max(tail.end, k1.end + breath), asset.probe.duration));
    for (const r of regions) if (r.end - r.start > 0.05) out.push({ ...r, segmentId: seg.id, occ });
  });
  for (const a of arolls) if (!segments.some((s) => s.assetId === a.id) && a.probe.duration > 0) out.push({ assetId: a.id, start: 0, end: a.probe.duration });
  return out;
}

/** Captions for an arranged cut: each arrangement position is captioned on its own clips. */
export function buildCaptionsArranged(tl: Timeline, regions: KeptRegion[], segments: Segment[], items: CutItem[], opts: { language: string; maxChars?: number; maxSec?: number }): Caption[] {
  const track = tl.tracks.find((t) => t.id === 'a_roll');
  if (!track) return [];
  const groups = new Map<number, number[]>();
  regions.forEach((r, i) => {
    if (r.occ === undefined) return;
    groups.set(r.occ, [...(groups.get(r.occ) ?? []), i]);
  });
  const out: Caption[] = [];
  for (const idx of groups.values()) {
    const seg = segments.find((s) => s.id === regions[idx[0]].segmentId);
    if (!seg) continue;
    const sub: Timeline = { ...tl, tracks: [{ ...track, clips: idx.map((i) => track.clips[i]).filter(Boolean) }] };
    out.push(...buildCaptions(sub, [seg], items, opts));
  }
  out.sort((a, b) => a.startFrame - b.startFrame);
  for (let i = 0; i < out.length - 1; i++) if (out[i].endFrame > out[i + 1].startFrame) out[i].endFrame = out[i + 1].startFrame;
  return out.filter((c) => c.endFrame > c.startFrame).map((c, i) => ({ ...c, id: `cap_${String(i + 1).padStart(4, '0')}` }));
}

const HOOK_WORDS = /最|竟然|居然|没想到|千万|一定|绝对|秘密|真相|其实|揭秘|必须|第一|唯一|颠覆|终于|原来|关键|重点|记住|别再|不要|为什么|怎么|如何|到底|多少|谁|秘诀|坑|避雷|爆|免费|翻倍|省下|赚|亏|错/g;

/**
 * Rule-based "爆点" score of a sentence: numbers, questions, strong words, exclamations and a length that
 * works as a standalone teaser score higher; sentences at the very start score nothing (they already open).
 */
export function hookScore(seg: Segment, index: number, total: number): number {
  const text = seg.text;
  const len = text.replace(/[^\p{L}\p{N}]/gu, '').length;
  if (index === 0 || len < 6) return 0;
  let s = 0;
  if (/\d|[一二三四五六七八九十百千万亿两]+(倍|成|个|年|天|块|元|万|%|分钟)/.test(text)) s += 2;
  if (/[?？]/.test(text)) s += 1.5;
  if (/[!！]/.test(text)) s += 1;
  s += Math.min(3, (text.match(HOOK_WORDS) ?? []).length * 1.2);
  if (len >= 8 && len <= 40) s += 1;
  else if (len > 60) s -= 1.5;
  if (index / Math.max(1, total) < 0.1) s -= 1;
  return s;
}

/** Best hook candidates (segment ids), strongest first. */
export function pickHooks(segments: Segment[], n = 1): string[] {
  return segments
    .map((s, i) => ({ id: s.id, score: hookScore(s, i, segments.length) }))
    .filter((x) => x.score >= 2)
    .sort((a, b) => b.score - a.score)
    .slice(0, n)
    .map((x) => x.id);
}

/** Frame-snap kept regions into an A-roll track. */
export function buildTimeline(
  regions: KeptRegion[],
  opts: { fps: number; width: number; height: number; version: string; locked: boolean; planHash: string; now: string },
): Timeline {
  let tl = 0;
  const clips = [] as Timeline['tracks'][number]['clips'];
  regions.forEach((r, i) => {
    const srcIn = secToFrame(r.start, opts.fps);
    const srcOut = Math.max(srcIn + 1, secToFrame(r.end, opts.fps));
    const len = srcOut - srcIn;
    clips.push({ id: `clip_${String(i + 1).padStart(3, '0')}`, assetId: r.assetId, srcInFrame: srcIn, srcOutFrame: srcOut, tlStartFrame: tl, tlEndFrame: tl + len, speed: 1, gainDb: 0, locked: opts.locked });
    tl += len;
  });
  return {
    version: opts.version,
    locked: opts.locked,
    fps: opts.fps,
    width: opts.width,
    height: opts.height,
    durationFrames: tl,
    tracks: [
      { id: 'a_roll', type: 'video', clips },
      { id: 'music', type: 'audio', clips: [] },
      { id: 'sfx', type: 'audio', clips: [] },
    ],
    basedOn: { roughcutPlanHash: opts.planHash },
    createdAt: opts.now,
  };
}

/** Map a source time (seconds) of an asset to a timeline frame, or null when it was cut. */
export function sourceToTimelineFrame(tl: Timeline, assetId: string, sec: number): number | null {
  const f = sec * tl.fps;
  for (const c of tl.tracks.find((t) => t.id === 'a_roll')?.clips ?? []) {
    if (c.assetId === assetId && f >= c.srcInFrame && f <= c.srcOutFrame) return Math.round(c.tlStartFrame + (f - c.srcInFrame));
  }
  return null;
}

/** Map a word (source seconds) onto the timeline using the clip that holds its midpoint, clamping its edges to that clip. */
export function mapWordToTimeline(tl: Timeline, assetId: string, start: number, end: number): { s: number; e: number } | null {
  const m = ((start + end) / 2) * tl.fps;
  for (const c of tl.tracks.find((t) => t.id === 'a_roll')?.clips ?? []) {
    if (c.assetId !== assetId || m < c.srcInFrame || m > c.srcOutFrame) continue;
    const clamp = (f: number) => Math.min(c.srcOutFrame, Math.max(c.srcInFrame, f));
    return { s: Math.round(c.tlStartFrame + clamp(start * tl.fps) - c.srcInFrame), e: Math.round(c.tlStartFrame + clamp(end * tl.fps) - c.srcInFrame) };
  }
  return null;
}

/** Map a timeline frame back to its source (asset + seconds). */
export function timelineToSource(tl: Timeline, frame: number): { assetId: string; sec: number } | null {
  for (const c of tl.tracks.find((t) => t.id === 'a_roll')?.clips ?? []) {
    if (frame >= c.tlStartFrame && frame < c.tlEndFrame) return { assetId: c.assetId, sec: (c.srcInFrame + (frame - c.tlStartFrame)) / tl.fps };
  }
  return null;
}

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;
export function joinWords(words: string[], language: string): string {
  if (language.startsWith('zh') || language.startsWith('ja')) return words.join('');
  return words.reduce((acc, w) => (acc && !CJK.test(w) ? `${acc} ${w}` : acc + w), '');
}

/** Captions on the new timeline: kept words of each segment, split into cues of ≤ maxChars / ≤ maxSec. */
export function buildCaptions(
  tl: Timeline,
  segments: Segment[],
  items: CutItem[],
  opts: { language: string; maxChars?: number; maxSec?: number },
): Caption[] {
  const maxChars = opts.maxChars ?? (opts.language.startsWith('zh') ? 18 : 42);
  const maxFrames = Math.round((opts.maxSec ?? 5) * tl.fps);
  const out: Caption[] = [];
  for (const seg of segments) {
    const removed = removedRanges(items, seg.assetId);
    const kept = seg.words
      .filter((w) => !isWordRemoved(w, removed))
      .map((w) => ({ w, m: mapWordToTimeline(tl, seg.assetId, w.start, w.end) }))
      .filter((x): x is { w: Word; m: { s: number; e: number } } => x.m !== null)
      .map(({ w, m }) => ({ w, s: m.s, e: m.e }));
    let cue: typeof kept = [];
    const flush = () => {
      if (!cue.length) return;
      const text = joinWords(cue.map((c) => c.w.text), opts.language).replace(/^[，。、,.\s]+/, '');
      if (text.trim()) {
        out.push({
          id: `cap_${String(out.length + 1).padStart(4, '0')}`,
          startFrame: cue[0].s,
          endFrame: Math.max(cue[0].s + 1, cue[cue.length - 1].e),
          text: text.trim(),
          segmentId: seg.id,
          words: cue.map((c) => ({ text: c.w.text, startFrame: c.s, endFrame: Math.max(c.s + 1, c.e) })),
        });
      }
      cue = [];
    };
    const soft = /[，、,；;：:]$/;
    for (const k of kept) {
      const len = joinWords([...cue.map((c) => c.w.text), k.w.text], opts.language).length;
      const span = cue.length ? k.e - cue[0].s : 0;
      const jumped = cue.length && k.s - cue[cue.length - 1].e > tl.fps * 0.6;
      if (cue.length && (len > maxChars || span > maxFrames || jumped)) {
        // Prefer breaking after the last comma inside the cue; carry the rest over.
        const at = jumped ? -1 : cue.map((c) => c.w.text).findLastIndex((x) => soft.test(x));
        if (at >= 0 && at < cue.length - 1) {
          const rest = cue.slice(at + 1);
          cue = cue.slice(0, at + 1);
          flush();
          cue = rest;
        } else flush();
      }
      cue.push(k);
      if (/[。！？!?]$/.test(k.w.text)) flush();
    }
    flush();
  }
  // Merge tiny tails (≤ 3 chars) into the previous cue of the same segment.
  for (let i = out.length - 1; i > 0; i--) {
    const a = out[i - 1];
    const b = out[i];
    if (b.segmentId === a.segmentId && b.text.replace(/[，。！？、,.!?]/g, '').length <= 3 && b.startFrame - a.endFrame < tl.fps * 0.6) {
      a.text = joinWords([a.text, b.text], opts.language);
      a.endFrame = b.endFrame;
      a.words.push(...b.words);
      out.splice(i, 1);
    }
  }
  // Clamp overlaps.
  out.sort((a, b) => a.startFrame - b.startFrame);
  for (let i = 0; i < out.length - 1; i++) if (out[i].endFrame > out[i + 1].startFrame) out[i].endFrame = out[i + 1].startFrame;
  return out.filter((c) => c.endFrame > c.startFrame);
}
