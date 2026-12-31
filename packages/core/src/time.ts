// Timeline/shot times are integer frames at the project fps; transcripts use seconds (PREFLIGHT R8).

export const secToFrame = (sec: number, fps: number): number => Math.round(sec * fps);
export const frameToSec = (frame: number, fps: number): number => frame / fps;

/** Seconds → "mm:ss.s" (or "h:mm:ss.s" past an hour). */
export function formatTimecode(sec: number, decimals = 1): string {
  const sign = sec < 0 ? '-' : '';
  const s = Math.abs(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = s - h * 3600 - m * 60;
  const ss = rest.toFixed(decimals).padStart(decimals ? 3 + decimals : 2, '0');
  const mm = String(m).padStart(2, '0');
  return h ? `${sign}${h}:${mm}:${ss}` : `${sign}${mm}:${ss}`;
}

/** Seconds → SRT timestamp "HH:MM:SS,mmm". */
export function srtTimestamp(sec: number): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const r = ms % 1000;
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(h)}:${p(m)}:${p(s)},${p(r, 3)}`;
}

export interface Range {
  start: number;
  end: number;
}

/** Sort and merge overlapping/touching ranges. */
export function mergeRanges<T extends Range>(ranges: T[], gap = 0): Range[] {
  const sorted = [...ranges].filter((r) => r.end > r.start).sort((a, b) => a.start - b.start);
  const out: Range[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.start <= last.end + gap) last.end = Math.max(last.end, r.end);
    else out.push({ start: r.start, end: r.end });
  }
  return out;
}

/** [0,total] minus the given ranges. */
export function invertRanges(ranges: Range[], total: number): Range[] {
  const merged = mergeRanges(ranges);
  const out: Range[] = [];
  let cur = 0;
  for (const r of merged) {
    if (r.start > cur) out.push({ start: cur, end: Math.min(r.start, total) });
    cur = Math.max(cur, r.end);
  }
  if (cur < total) out.push({ start: cur, end: total });
  return out.filter((r) => r.end > r.start);
}

export const overlaps = (a: Range, b: Range): boolean => a.start < b.end && b.start < a.end;
