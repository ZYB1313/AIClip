import { AbsoluteFill, interpolate, useCurrentFrame } from 'remotion';
import { color, ease, font, life, pop, safe, unit, type EffectProps } from '../../components/tokens';

export interface CountUpParams {
  from?: number;
  to: number;
  unit?: string;
  prefix?: string;
  label?: string;
  decimals?: number;
  compareFrom?: number;
}

/** A number that counts to its value on a quiet card; optional "from → to" comparison line. */
export const CountUp = ({ params, width, height, fps, durationInFrames }: EffectProps<CountUpParams>) => {
  const frame = useCurrentFrame();
  const u = unit(width, height);
  const s = safe(width, height);
  const from = params.from ?? 0;
  const t = interpolate(frame, [6, Math.min(durationInFrames - 12, 6 + fps * 1.4)], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease.out });
  const value = from + (params.to - from) * t;
  const shown = value.toFixed(params.decimals ?? (Number.isInteger(params.to) ? 0 : 1));
  const card = pop(frame, fps);
  const alpha = life(frame, durationInFrames, 8, 10);
  return (
    <AbsoluteFill style={{ justifyContent: 'center', alignItems: 'flex-end', padding: `${s.y}px ${s.x}px` }}>
      <div style={{ opacity: alpha, transform: `translateX(${interpolate(card, [0, 1], [60 * u, 0])}px)`, background: color.panel, borderLeft: `${6 * u}px solid ${color.primary}`, padding: `${36 * u}px ${56 * u}px`, minWidth: 520 * u }}>
        {params.label && <div style={{ fontFamily: font.body, fontSize: 34 * u, color: color.inkDim, marginBottom: 12 * u }}>{params.label}</div>}
        <div style={{ fontFamily: font.number, fontWeight: 700, color: color.ink, fontSize: 168 * u, lineHeight: 1, fontVariantNumeric: 'tabular-nums' }}>
          {params.prefix}
          {shown}
          <span style={{ fontSize: 64 * u, marginLeft: 10 * u, color: color.accent }}>{params.unit}</span>
        </div>
        {params.compareFrom !== undefined && (
          <div style={{ fontFamily: font.body, fontSize: 30 * u, color: color.inkDim, marginTop: 16 * u, opacity: t }}>
            {params.compareFrom}
            {params.unit} → {params.to}
            {params.unit}
          </div>
        )}
      </div>
    </AbsoluteFill>
  );
};
