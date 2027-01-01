import { AbsoluteFill, interpolate, useCurrentFrame } from 'remotion';
import { color, ease, font, life, unit, type EffectProps } from '../../components/tokens';

export interface PathDrawParams {
  shape?: 'underline' | 'circle' | 'arrow' | 'box' | 'check' | 'custom';
  d?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  color?: string;
  width?: number;
  label?: string;
  drawSec?: number;
}

const SHAPES: Record<string, string> = {
  underline: 'M2 70 C 30 62, 70 62, 98 66',
  circle: 'M50 6 C 80 6, 97 24, 96 50 C 95 78, 74 95, 48 94 C 20 93, 4 74, 5 48 C 6 24, 24 8, 56 9',
  arrow: 'M4 80 C 30 70, 55 45, 88 16 M70 14 L90 14 L88 34',
  box: 'M4 6 L96 5 L95 94 L5 95 Z',
  check: 'M12 52 L40 80 L90 18',
};

/**
 * Scale a path written in a 0–100 box to w×h pixels. Drawing in real pixels keeps the stroke even on a
 * non-square box and lets pathLength/dash animate correctly (non-scaling-stroke breaks dash lengths).
 */
function scalePath(d: string, w: number, h: number): string {
  const sx = w / 100;
  const sy = h / 100;
  const tokens = d.match(/[a-zA-Z]|-?\d*\.?\d+(?:e-?\d+)?/g) ?? [];
  const out: string[] = [];
  let cmd = 'M';
  let idx = 0;
  for (const t of tokens) {
    if (/[a-zA-Z]/.test(t)) {
      cmd = t;
      idx = 0;
      out.push(t);
      continue;
    }
    const v = Number(t);
    const c = cmd.toUpperCase();
    let axis: 'x' | 'y' | 'n';
    if (c === 'H') axis = 'x';
    else if (c === 'V') axis = 'y';
    else if (c === 'A') axis = ['x', 'y', 'n', 'n', 'n', 'x', 'y'][idx % 7] as 'x' | 'y' | 'n';
    else axis = idx % 2 === 0 ? 'x' : 'y';
    out.push(String(+(axis === 'x' ? v * sx : axis === 'y' ? v * sy : v).toFixed(2)));
    idx++;
  }
  return out.join(' ');
}

/** Hand-drawn annotation that draws itself: underline, circle, arrow, box, tick or any SVG path. */
export const PathDraw = ({ params, width, height, fps, durationInFrames }: EffectProps<PathDrawParams>) => {
  const frame = useCurrentFrame();
  const u = unit(width, height);
  const d = params.shape === 'custom' && params.d ? params.d : SHAPES[params.shape ?? 'circle'];
  const p = interpolate(frame, [4, 4 + fps * (params.drawSec ?? 0.8)], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease.inOut });
  const bw = (params.w ?? 0.3) * width;
  const bh = (params.h ?? 0.22) * height;
  const left = (params.x ?? 0.5) * width - bw / 2;
  const top = (params.y ?? 0.5) * height - bh / 2;
  const c = params.color || color.accent;
  return (
    <AbsoluteFill style={{ opacity: life(frame, durationInFrames, 1, 8) }}>
      <svg style={{ position: 'absolute', left, top, overflow: 'visible' }} width={bw} height={bh} viewBox={`0 0 ${bw} ${bh}`}>
        {p > 0 && <path d={scalePath(d, bw, bh)} fill="none" stroke={c} strokeWidth={(params.width ?? 6) * u} strokeLinecap="round" strokeLinejoin="round" pathLength={1} strokeDasharray="1 1" strokeDashoffset={1 - p} />}
      </svg>
      {params.label && (
        <div style={{ position: 'absolute', left, top: top + bh + 14 * u, fontFamily: font.body, fontSize: 34 * u, fontWeight: 600, color: c, opacity: interpolate(p, [0.7, 1], [0, 1], { extrapolateLeft: 'clamp' }) }}>{params.label}</div>
      )}
    </AbsoluteFill>
  );
};
