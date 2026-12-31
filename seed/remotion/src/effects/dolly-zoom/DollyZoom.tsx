import { AbsoluteFill, interpolate, useCurrentFrame } from 'remotion';
import { Background } from '../../components/Background';
import { color, ease, font, life, safe, unit, type EffectProps } from '../../components/tokens';

export interface DollyZoomParams {
  caption?: string;
  strength?: number;
}

/** Vertigo feel: background scales up while the vignette ring tightens around the subject. */
export const DollyZoom = ({ params, width, height, durationInFrames, background }: EffectProps<DollyZoomParams>) => {
  const frame = useCurrentFrame();
  const u = unit(width, height);
  const s = safe(width, height);
  const k = Math.max(0.5, Math.min(2, params.strength ?? 1));
  const t = interpolate(frame, [0, durationInFrames], [0, 1], { easing: ease.inOut });
  const zoom = 1 + 0.28 * k * t;
  const ring = interpolate(t, [0, 1], [75, 42]);
  return (
    <AbsoluteFill style={{ overflow: 'hidden' }}>
      <AbsoluteFill style={{ transform: `scale(${zoom})` }}>
        <Background bg={background} />
      </AbsoluteFill>
      <AbsoluteFill style={{ background: `radial-gradient(ellipse at 50% 45%, transparent ${ring}%, rgba(0,0,0,${0.35 + 0.35 * t}) ${ring + 18}%)` }} />
      {params.caption && (
        <AbsoluteFill style={{ justifyContent: 'flex-end', padding: `${s.y}px ${s.x}px`, paddingBottom: s.y * 2 }}>
          <div style={{ opacity: life(frame, durationInFrames, 10, 8), fontFamily: font.title, color: color.ink, fontSize: 72 * u, textAlign: 'center' }}>{params.caption}</div>
        </AbsoluteFill>
      )}
    </AbsoluteFill>
  );
};
