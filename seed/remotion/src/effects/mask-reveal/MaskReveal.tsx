import { AbsoluteFill, interpolate, useCurrentFrame } from 'remotion';
import { color, ease, font, life, safe, unit, type EffectProps } from '../../components/tokens';

export interface MaskRevealParams {
  text: string;
  kicker?: string;
  direction?: 'left' | 'up';
}

/** A bar wipes across and leaves the line of text revealed behind it. */
export const MaskReveal = ({ params, width, height, fps, durationInFrames }: EffectProps<MaskRevealParams>) => {
  const frame = useCurrentFrame();
  const u = unit(width, height);
  const s = safe(width, height);
  const t = interpolate(frame, [4, 4 + fps * 0.6], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease.inOut });
  const up = params.direction === 'up';
  const clip = up ? `inset(${(1 - t) * 100}% 0 0 0)` : `inset(0 ${(1 - t) * 100}% 0 0)`;
  const alpha = life(frame, durationInFrames, 1, 10);
  return (
    <AbsoluteFill style={{ justifyContent: 'center', padding: `${s.y}px ${s.x * 1.4}px`, opacity: alpha }}>
      {params.kicker && <div style={{ fontFamily: font.body, color: color.accent, fontSize: 34 * u, letterSpacing: 4 * u, marginBottom: 16 * u, clipPath: clip }}>{params.kicker}</div>}
      <div style={{ position: 'relative', alignSelf: 'flex-start' }}>
        <div style={{ fontFamily: font.title, color: color.ink, fontSize: 96 * u, fontWeight: 700, background: color.panel, padding: `${12 * u}px ${28 * u}px`, clipPath: clip }}>{params.text}</div>
        <div style={{ position: 'absolute', top: 0, bottom: 0, width: 14 * u, background: color.accent, left: up ? 0 : `calc(${t * 100}% - ${7 * u}px)`, opacity: t < 1 ? 1 : 0 }} />
      </div>
    </AbsoluteFill>
  );
};
