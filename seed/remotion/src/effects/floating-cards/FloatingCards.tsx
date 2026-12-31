import { AbsoluteFill, interpolate, useCurrentFrame } from 'remotion';
import { color, font, life, pop, safe, unit, type EffectProps } from '../../components/tokens';

export interface FloatingCardsParams {
  title?: string;
  items: string[];
}

/** 2–4 cards float in with a stagger and drift gently: roles, options, steps. */
export const FloatingCards = ({ params, width, height, fps, durationInFrames, background }: EffectProps<FloatingCardsParams>) => {
  const frame = useCurrentFrame();
  const u = unit(width, height);
  const s = safe(width, height);
  const items = (params.items ?? []).slice(0, 4);
  const alpha = life(frame, durationInFrames, 8, 10);
  const portrait = height > width;
  return (
    // Over a speaker the cards sit in the lower third so the face stays clear; alone they are centred.
    <AbsoluteFill style={{ background: background?.segments?.length ? 'linear-gradient(transparent 45%, rgba(12,14,18,0.7))' : 'rgba(12,14,18,0.55)', justifyContent: background?.segments?.length ? 'flex-end' : 'center', alignItems: 'center', padding: `${s.y}px ${s.x}px`, paddingBottom: background?.segments?.length ? s.y * 1.6 : s.y, opacity: alpha }}>
      {params.title && <div style={{ fontFamily: font.title, color: color.ink, fontSize: 64 * u, marginBottom: 48 * u }}>{params.title}</div>}
      <div style={{ display: 'flex', flexDirection: portrait ? 'column' : 'row', gap: 32 * u }}>
        {items.map((it, i) => {
          const p = pop(frame, fps, 6 + i * 6);
          const drift = Math.sin((frame + i * 20) / (fps * 0.9)) * 6 * u;
          return (
            <div key={i} style={{ transform: `translateY(${interpolate(p, [0, 1], [80 * u, 0]) + drift}px)`, opacity: p, width: portrait ? width - s.x * 2 : Math.min(420 * u, (width - s.x * 2 - 32 * u * (items.length - 1)) / items.length), background: color.panel, border: `${1.5 * u}px solid ${color.line}`, borderTop: `${6 * u}px solid ${i === 0 ? color.accent : color.primary}`, padding: `${32 * u}px ${28 * u}px` }}>
              <div style={{ fontFamily: font.number, color: color.inkDim, fontSize: 26 * u, marginBottom: 10 * u }}>{String(i + 1).padStart(2, '0')}</div>
              <div style={{ fontFamily: font.body, color: color.ink, fontSize: 42 * u, fontWeight: 600, lineHeight: 1.3 }}>{it}</div>
            </div>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};
