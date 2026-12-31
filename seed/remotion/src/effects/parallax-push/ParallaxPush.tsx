import { AbsoluteFill, Img, interpolate, useCurrentFrame } from 'remotion';
import { Background } from '../../components/Background';
import { color, ease, font, life, safe, unit, type EffectProps } from '../../components/tokens';

export interface ParallaxPushParams {
  title: string;
  subtitle?: string;
  depth?: number;
  image?: string;
}

/** Layered push-in: background moves least, mid planes more, title most (depth 1–5). */
export const ParallaxPush = ({ params, width, height, durationInFrames, background }: EffectProps<ParallaxPushParams>) => {
  const frame = useCurrentFrame();
  const u = unit(width, height);
  const s = safe(width, height);
  const d = Math.max(1, Math.min(5, params.depth ?? 3));
  const t = interpolate(frame, [0, durationInFrames], [0, 1], { easing: ease.inOut });
  const layer = (k: number) => 1 + t * 0.04 * d * k;
  const alpha = life(frame, durationInFrames, 10, 10);
  return (
    <AbsoluteFill style={{ overflow: 'hidden', background: color.paper }}>
      <AbsoluteFill style={{ transform: `scale(${layer(1)})` }}>
        {params.image ? <Img src={params.image} style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : <Background bg={background} style={{ filter: 'brightness(0.55)' }} />}
      </AbsoluteFill>
      <AbsoluteFill style={{ transform: `scale(${layer(2)}) translateX(${-t * 30 * d * u}px)` }}>
        <div style={{ position: 'absolute', left: width * 0.08, top: height * 0.18, width: width * 0.32, height: height * 0.62, border: `${2 * u}px solid ${color.line}` }} />
        <div style={{ position: 'absolute', right: width * 0.1, bottom: height * 0.14, width: width * 0.22, height: 6 * u, background: color.primary }} />
      </AbsoluteFill>
      <AbsoluteFill style={{ transform: `scale(${layer(3)})`, justifyContent: 'center', padding: `${s.y}px ${s.x * 1.6}px`, opacity: alpha }}>
        <div style={{ fontFamily: font.title, color: color.ink, fontSize: 104 * u, fontWeight: 700, lineHeight: 1.15 }}>{params.title}</div>
        {params.subtitle && <div style={{ fontFamily: font.body, color: color.inkDim, fontSize: 38 * u, marginTop: 20 * u }}>{params.subtitle}</div>}
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
