import { AbsoluteFill, interpolate, useCurrentFrame } from 'remotion';
import { color, ease, font, life, pop, safe, unit, type EffectProps } from '../../components/tokens';

export interface KineticTypeParams {
  text: string;
  highlight?: string[];
  position?: 'center' | 'lower';
  size?: number;
}

/** Word-by-word kinetic typography; highlighted words take the accent colour. */
export const KineticType = ({ params, width, height, fps, durationInFrames }: EffectProps<KineticTypeParams>) => {
  const frame = useCurrentFrame();
  const u = unit(width, height);
  const s = safe(width, height);
  const chars = Array.from(params.text ?? '');
  const hl = new Set<number>();
  for (const h of params.highlight ?? []) {
    const i = (params.text ?? '').indexOf(h);
    if (i >= 0) for (let k = i; k < i + h.length; k++) hl.add(k);
  }
  const step = Math.max(1, Math.min(3, Math.floor((durationInFrames * 0.45) / Math.max(1, chars.length))));
  const alpha = life(frame, durationInFrames, 6, 10);
  const size = (params.size ?? 88) * u;
  const lower = (params.position ?? 'center') === 'lower';
  return (
    <AbsoluteFill style={{ justifyContent: lower ? 'flex-end' : 'center', alignItems: 'center', padding: `${s.y}px ${s.x}px`, paddingBottom: lower ? s.y * 2.2 : s.y }}>
      <div style={{ opacity: alpha, display: 'flex', flexWrap: 'wrap', justifyContent: 'center', maxWidth: width - s.x * 2, fontFamily: font.title, fontSize: size, lineHeight: 1.25, fontWeight: 700, letterSpacing: size * 0.02 }}>
        {chars.map((c, i) => {
          const p = pop(frame, fps, i * step);
          const y = interpolate(p, [0, 1], [size * 0.5, 0]);
          return (
            <span key={i} style={{ display: 'inline-block', transform: `translateY(${y}px)`, opacity: p, color: hl.has(i) ? color.accent : color.ink, textShadow: '0 2px 18px rgba(0,0,0,0.45)', whiteSpace: 'pre' }}>
              {c}
            </span>
          );
        })}
      </div>
      <div style={{ opacity: alpha, height: 4 * u, width: interpolate(frame, [step * chars.length, step * chars.length + 14], [0, 160 * u], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease.out }), background: color.accent, marginTop: 24 * u }} />
    </AbsoluteFill>
  );
};
