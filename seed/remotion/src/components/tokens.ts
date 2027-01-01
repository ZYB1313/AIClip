// Motion language shared by every effect (plan §6.6): one palette, one easing family, one set of margins.
import { Easing, spring, interpolate } from 'remotion';

export const color = {
  ink: '#F4F2EC',
  inkDim: 'rgba(244,242,236,0.72)',
  paper: '#14161B',
  panel: 'rgba(20,22,27,0.86)',
  primary: '#1152C5',
  accent: '#F05A28',
  ok: '#2FA36B',
  line: 'rgba(244,242,236,0.18)',
};

export const font = {
  title: '"LXGW Neo ZhiSong", "LXGW WenKai", "Noto Serif SC", "Source Han Serif SC", "SimSun", serif',
  body: '"Source Han Sans SC", "Noto Sans SC", "Microsoft YaHei", "PingFang SC", sans-serif',
  number: '"Inter", "DIN Alternate", "Bahnschrift", "Microsoft YaHei", sans-serif',
};

export const ease = {
  out: Easing.bezier(0.16, 1, 0.3, 1),
  inOut: Easing.bezier(0.65, 0, 0.35, 1),
  in: Easing.bezier(0.7, 0, 0.84, 0),
};

/** Title-safe margins: 6% horizontally, 8% vertically (plan §6.6: text stays inside safe areas). */
export const safe = (w: number, h: number) => ({ x: Math.round(w * 0.06), y: Math.round(h * 0.08) });

/** Unit relative to the short side so 16:9, 9:16 and 1:1 share proportions. */
export const unit = (w: number, h: number) => Math.min(w, h) / 1080;

export const pop = (frame: number, fps: number, delay = 0) => spring({ frame: frame - delay, fps, config: { damping: 18, stiffness: 140, mass: 0.9 } });

/** 0→1 in, hold, 1→0 out over the last `outFrames`. */
export function life(frame: number, duration: number, inFrames = 12, outFrames = 10) {
  const a = interpolate(frame, [0, inFrames], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease.out });
  const b = interpolate(frame, [duration - outFrames, duration], [1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease.in });
  return Math.min(a, b);
}

export interface EffectProps<P> {
  params: P;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  /** the A-roll under this shot, if any (effects with layout "fullframe" may transform it) */
  background?: import('./Background').Bg;
}

/** A media parameter after the server/preview resolved it: an asset becomes { src, kind }. */
export type Media = { src: string; kind: 'video' | 'image'; durationSec?: number } | string | undefined;
export const mediaOf = (m: Media): { src: string; kind: 'video' | 'image' } | null => {
  if (!m) return null;
  if (typeof m === 'string') return /\.(mp4|mov|webm|mkv)(\?|$)/i.test(m) ? { src: m, kind: 'video' } : { src: m, kind: 'image' };
  return m.src ? { src: m.src, kind: m.kind } : null;
};

/** Keyframe on a 0..1 timeline of the shot (at), positions as fractions of the frame, scale 1 = as laid out. */
export interface Keyframe {
  at: number;
  x?: number;
  y?: number;
  scale?: number;
  rotate?: number;
  opacity?: number;
}
export type EaseName = 'linear' | 'out' | 'inOut' | 'in' | 'spring';
const easeFn = (e?: EaseName) => (e === 'linear' ? (t: number) => t : e === 'in' ? ease.in : e === 'inOut' ? ease.inOut : e === 'spring' ? Easing.elastic(0.9) : ease.out);

/** Interpolate keyframes at progress p (0..1). Missing properties keep their last value (defaults 0/1). */
export function sampleKeyframes(kfs: Keyframe[] | undefined, p: number, e?: EaseName): Required<Omit<Keyframe, 'at'>> {
  const base = { x: 0, y: 0, scale: 1, rotate: 0, opacity: 1 };
  if (!kfs?.length) return base;
  const ks = [...kfs].sort((a, b) => a.at - b.at);
  const val = (k: keyof typeof base): number => {
    const pts = ks.filter((f) => f[k] !== undefined).map((f) => ({ at: f.at, v: f[k] as number }));
    if (!pts.length) return base[k];
    if (p <= pts[0].at) return pts[0].v;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      if (p <= b.at) return b.at === a.at ? b.v : interpolate(p, [a.at, b.at], [a.v, b.v], { easing: easeFn(e), extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
    }
    return pts[pts.length - 1].v;
  };
  return { x: val('x'), y: val('y'), scale: val('scale'), rotate: val('rotate'), opacity: val('opacity') };
}

/** Font families for text effects, by friendly name. */
const PRESET_FONTS: Record<string, string> = {
  serif: font.title,
  sans: font.body,
  kai: '"LXGW WenKai", "KaiTi", "STKaiti", "楷体", serif',
  display: '"Source Han Sans SC Heavy", "Microsoft YaHei", "SimHei", sans-serif',
  number: font.number,
};
/** A preset name (serif/sans/kai/display/number) or any installed family name, e.g. "HarmonyOS Sans SC". */
export const fontFamily = (name?: string) => (!name ? font.title : (PRESET_FONTS[name] ?? `"${name.replace(/"/g, '')}", ${font.body}`));
