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
