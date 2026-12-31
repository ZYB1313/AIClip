import { AbsoluteFill, interpolate, useCurrentFrame } from 'remotion';
import { Background } from '../../components/Background';
import { ease, type EffectProps } from '../../components/tokens';

export interface WhipPanParams {
  direction?: 'left' | 'right';
  label?: string;
}

/** Fast pan with motion blur and a short exposure flash, used at chapter changes. */
export const WhipPan = ({ params, width, durationInFrames, background }: EffectProps<WhipPanParams>) => {
  const frame = useCurrentFrame();
  const dir = params.direction === 'right' ? 1 : -1;
  const mid = durationInFrames / 2;
  const t = interpolate(frame, [0, durationInFrames], [0, 1], { easing: ease.inOut });
  const x = interpolate(t, [0, 0.5, 1], [0, dir * width * 0.6, 0]);
  const blur = interpolate(Math.abs(frame - mid), [0, mid], [28, 0], { extrapolateRight: 'clamp' });
  const flash = interpolate(Math.abs(frame - mid), [0, 3], [0.55, 0], { extrapolateRight: 'clamp' });
  return (
    <AbsoluteFill style={{ overflow: 'hidden', background: '#000' }}>
      <AbsoluteFill style={{ transform: `translateX(${x}px) scale(1.15)`, filter: `blur(${blur}px)` }}>
        <Background bg={background} />
      </AbsoluteFill>
      <AbsoluteFill style={{ background: `rgba(255,255,255,${flash})` }} />
    </AbsoluteFill>
  );
};
