import { AbsoluteFill, interpolate, useCurrentFrame } from 'remotion';
import { Background, type Bg } from './components/Background';
import { effects } from './effects';
import { customShots } from './shots';

export interface ShotProps {
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  effectId?: string;
  customId?: string;
  params: Record<string, unknown>;
  layout: 'overlay' | 'fullframe';
  background?: Bg;
  transitionIn?: { type: string; durationFrames: number };
  transitionOut?: { type: string; durationFrames: number };
  /** QA: render only the motion layer on a transparent background (layout measurement) */
  qaLayer?: boolean;
  [key: string]: unknown;
}

export const ShotComposition = (p: ShotProps) => {
  const frame = useCurrentFrame();
  const Effect = (p.customId && customShots[p.customId]) || (p.effectId ? effects[p.effectId] : undefined);
  const common = { params: p.params, width: p.width, height: p.height, fps: p.fps, durationInFrames: p.durationInFrames, background: p.background };
  // Simple dissolve transitions are handled here; motion transitions (whip pan) are effects of their own.
  const tin = p.transitionIn?.type === 'dissolve' ? interpolate(frame, [0, p.transitionIn.durationFrames || 8], [0, 1], { extrapolateRight: 'clamp' }) : 1;
  const tout = p.transitionOut?.type === 'dissolve' ? interpolate(frame, [p.durationInFrames - (p.transitionOut.durationFrames || 8), p.durationInFrames], [1, 0], { extrapolateLeft: 'clamp' }) : 1;
  // Generic layout tweaks any effect accepts (review fixes use them): _scale, _dx / _dy (fractions of the frame).
  const sc = Number(p.params._scale ?? 1);
  const dx = Number(p.params._dx ?? 0) * p.width;
  const dy = Number(p.params._dy ?? 0) * p.height;
  const transform = sc !== 1 || dx || dy ? `translate(${dx}px, ${dy}px) scale(${sc})` : undefined;
  if (p.qaLayer) {
    return (
      <AbsoluteFill style={{ opacity: Math.min(tin, tout), transform }}>{Effect ? <Effect {...common} background={undefined} /> : null}</AbsoluteFill>
    );
  }
  return (
    <AbsoluteFill style={{ background: '#000' }}>
      {p.layout === 'overlay' && <Background bg={p.background} />}
      <AbsoluteFill style={{ opacity: Math.min(tin, tout), transform }}>{Effect ? <Effect {...common} /> : null}</AbsoluteFill>
    </AbsoluteFill>
  );
};
