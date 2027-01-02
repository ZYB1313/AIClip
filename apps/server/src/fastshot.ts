// Fast path for plain footage shots: a 全屏画面 (broll-full) or 复合片段 (broll-compound) with nothing drawn on
// top (no caption, keyframes, layout moves or transitions) is only "cut a stretch of a clip and fill the
// frame", so FFmpeg does it directly — seconds instead of a headless browser decoding every frame. The
// output matches the Remotion templates: object-fit cover/contain on black, the same slow moves on stills,
// a piece that runs past its clip holds the last frame. Anything else returns null and goes to Remotion.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Asset, Shot } from '@aiclip/core';
import { ffmpeg } from './bin';

type Fit = 'cover' | 'contain';
type Move = 'none' | 'push-in' | 'pull-out' | 'pan-left' | 'pan-right';

export interface FastPiece {
  file: string;
  still: boolean;
  /** seconds into the clip */
  from: number;
  frames: number;
  fit: Fit;
  move: Move;
}

const MOVES: Move[] = ['none', 'push-in', 'pull-out', 'pan-left', 'pan-right'];
const neutral = (v: unknown, n: number) => v === undefined || v === null || v === '' || Number(v) === n;

/**
 * The pieces FFmpeg has to cut for this shot, or null when the shot needs Remotion (effects, text, custom
 * components, transitions, layout or keyframe moves, missing media, moving video).
 */
export function fastPieces(shot: Shot, assets: Asset[], fps: number, quality: 'proxy' | 'raw', abs: (rel: string) => string): FastPiece[] | null {
  if (shot.customComponent || shot.layout !== 'fullframe') return null;
  if ((shot.transitionIn && shot.transitionIn.type !== 'cut') || (shot.transitionOut && shot.transitionOut.type !== 'cut')) return null;
  const p = shot.params;
  if (!neutral(p._scale, 1) || !neutral(p._dx, 0) || !neutral(p._dy, 0) || (Array.isArray(p._keyframes) && p._keyframes.length)) return null;
  const D = shot.endFrame - shot.startFrame;
  const byId = new Map(assets.map((a) => [a.id, a]));
  const media = (id: unknown) => {
    const a = typeof id === 'string' ? byId.get(id) : undefined;
    if (!a) return null;
    const still = !(a.probe.hasVideo && a.probe.duration > 0.2 && !['image', 'screenshot'].includes(a.kind));
    return { a, still, file: abs(quality === 'proxy' && a.proxyPath && !still ? a.proxyPath : a.path) };
  };
  if (shot.effectId === 'broll-full') {
    if (p.caption) return null;
    const m = media(p.media);
    if (!m) return null;
    const move = (MOVES.includes(p.move as Move) ? p.move : 'push-in') as Move;
    if (!m.still && move !== 'none') return null; // a moving video: Remotion
    return [{ file: m.file, still: m.still, from: m.still ? 0 : Math.max(0, Number(p.mediaStart ?? 0) || 0), frames: D, fit: p.fit === 'contain' ? 'contain' : 'cover', move }];
  }
  if (shot.effectId === 'broll-compound') {
    const list = Array.isArray(p.pieces) ? (p.pieces as { media?: unknown; in?: unknown; out?: unknown; fit?: unknown }[]) : [];
    const valid = list.filter((x) => media(x.media) && Number(x.out) > Number(x.in ?? 0));
    if (!valid.length) return null;
    const out: FastPiece[] = [];
    let used = 0;
    for (let i = 0; i < valid.length && used < D; i++) {
      const x = valid[i];
      const m = media(x.media)!;
      const from = Math.max(0, Number(x.in) || 0);
      const want = Math.max(1, Math.round((Number(x.out) - from) * fps));
      // like the template: the last piece holds to the end of the shot
      const frames = i === valid.length - 1 ? D - used : Math.min(want, D - used);
      if (frames <= 0) break;
      const fit: Fit = (x.fit ?? p.fit) === 'contain' ? 'contain' : 'cover';
      out.push({ file: m.file, still: m.still, from: m.still ? 0 : from, frames, fit, move: m.still && p.move === 'push-in' ? 'push-in' : 'none' });
      used += frames;
    }
    return out;
  }
  return null;
}

/** scale + crop (cover) or scale + pad (contain) to w×h */
const fitTo = (fit: Fit, w: number, h: number) =>
  fit === 'cover' ? `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}` : `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black`;

/** zoom (relative to the whole picture) and horizontal shift (fraction of the width) over t = 0…1, as BrollFull does */
function moveExpr(move: Move, last: number, compound: boolean): { z: string; dx: string } {
  const t = `(on/${Math.max(1, last)})`;
  if (compound) return { z: `(1.02+0.08*${t})`, dx: '0' };
  switch (move) {
    case 'push-in':
      return { z: `(1.02+0.1*${t})`, dx: '0' };
    case 'pull-out':
      return { z: `(1.12-0.1*${t})`, dx: '0' };
    case 'pan-left':
      return { z: '1.12', dx: `(0.04-0.08*${t})` };
    case 'pan-right':
      return { z: '1.12', dx: `(-0.04+0.08*${t})` };
    default:
      return { z: '1', dx: '0' };
  }
}

/**
 * Cut the pieces into one mp4 of exactly `frames` frames at w×h (no audio). Stills with a move go through
 * zoompan on a 2× picture, so the move stays smooth.
 */
export async function renderFast(o: { pieces: FastPiece[]; width: number; height: number; fps: number; frames: number; out: string; crf: number; compound: boolean; signal?: AbortSignal; onProgress?: (p: number) => void }) {
  const W = Math.round(o.width / 2) * 2;
  const H = Math.round(o.height / 2) * 2;
  const args: string[] = [];
  const graph: string[] = [];
  o.pieces.forEach((p, i) => {
    const sec = p.frames / o.fps;
    if (p.still && p.move !== 'none') {
      args.push('-i', p.file);
      const { z, dx } = moveExpr(p.move, p.frames - 1, o.compound);
      // window of the 2× picture: centred, shifted by dx of the output width (CSS translate after scale)
      graph.push(
        `[${i}:v]${fitTo(p.fit, W * 2, H * 2)},setsar=1,zoompan=z='${z}':x='iw/2-iw/zoom/2-${dx}*iw/zoom':y='ih/2-ih/zoom/2':d=${p.frames}:s=${W}x${H}:fps=${o.fps},trim=end_frame=${p.frames},setpts=PTS-STARTPTS[p${i}]`,
      );
    } else if (p.still) {
      args.push('-loop', '1', '-framerate', String(o.fps), '-t', (sec + 0.2).toFixed(3), '-i', p.file);
      graph.push(`[${i}:v]${fitTo(p.fit, W, H)},setsar=1,fps=${o.fps},trim=end_frame=${p.frames},setpts=PTS-STARTPTS[p${i}]`);
    } else {
      args.push('-ss', p.from.toFixed(3), '-t', (sec + 0.5).toFixed(3), '-i', p.file);
      // a clip that ends early holds its last frame (clone), never black
      graph.push(`[${i}:v]fps=${o.fps},${fitTo(p.fit, W, H)},setsar=1,tpad=stop_mode=clone:stop_duration=${(sec + 1).toFixed(3)},trim=end_frame=${p.frames},setpts=PTS-STARTPTS[p${i}]`);
    }
  });
  const ins = o.pieces.map((_, i) => `[p${i}]`).join('');
  graph.push(`${ins}concat=n=${o.pieces.length}:v=1:a=0,tpad=stop_mode=clone:stop_duration=1,trim=end_frame=${o.frames},format=yuv420p[v]`);
  mkdirSync(dirname(o.out), { recursive: true });
  await ffmpeg([...args, '-filter_complex', graph.join(';'), '-map', '[v]', '-an', '-r', String(o.fps), '-frames:v', String(o.frames), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(o.crf), '-pix_fmt', 'yuv420p', '-movflags', '+faststart', o.out], {
    signal: o.signal,
    durationSec: o.frames / o.fps,
    onProgress: o.onProgress,
  });
}

/** the preview stills (jpg) taken from the rendered mp4 (a fast seek per frame) */
export async function stillsFrom(mp4: string, stills: { frame: number; out: string }[], fps: number) {
  for (const s of stills) {
    mkdirSync(dirname(s.out), { recursive: true });
    await ffmpeg(['-ss', (s.frame / fps).toFixed(3), '-i', mp4, '-frames:v', '1', '-q:v', '3', s.out]);
  }
}
