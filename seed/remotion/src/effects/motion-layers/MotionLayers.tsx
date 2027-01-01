import { AbsoluteFill, Img, OffthreadVideo, useCurrentFrame } from 'remotion';
import { color, fontFamily, mediaOf, sampleKeyframes, unit, type EaseName, type EffectProps, type Keyframe, type Media } from '../../components/tokens';

export interface Layer {
  type: 'text' | 'image' | 'video' | 'shape';
  text?: string;
  media?: Media;
  shape?: 'rect' | 'circle' | 'line' | 'arrow';
  color?: string;
  font?: string;
  size?: number;
  /** box centre and size as fractions of the frame */
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  keyframes?: Keyframe[];
  ease?: EaseName;
}
export interface MotionLayersParams {
  layers: Layer[];
  background?: 'footage' | 'dark' | 'none';
}

function Shape({ l, u }: { l: Layer; u: number }) {
  const c = l.color || color.accent;
  if (l.shape === 'circle') return <div style={{ width: '100%', height: '100%', borderRadius: '50%', border: `${6 * u}px solid ${c}` }} />;
  if (l.shape === 'line') return <div style={{ width: '100%', height: 6 * u, background: c, marginTop: '50%' }} />;
  if (l.shape === 'arrow')
    return (
      <svg viewBox="0 0 100 40" width="100%" height="100%" preserveAspectRatio="none">
        <path d="M2 20 H86 M70 6 L94 20 L70 34" fill="none" stroke={c} strokeWidth={5} strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  return <div style={{ width: '100%', height: '100%', background: c }} />;
}

/** Free layers with keyframes: text, images, video and shapes, each moving on its own path. */
export const MotionLayers = ({ params, width, height, durationInFrames }: EffectProps<MotionLayersParams>) => {
  const frame = useCurrentFrame();
  const u = unit(width, height);
  const p = frame / Math.max(1, durationInFrames - 1);
  return (
    <AbsoluteFill style={{ background: params.background === 'dark' ? '#121316' : 'transparent' }}>
      {(params.layers ?? []).map((l, i) => {
        const k = sampleKeyframes(l.keyframes, p, l.ease);
        const w = (l.w ?? (l.type === 'text' ? 0.8 : 0.3)) * width;
        const h = (l.h ?? (l.type === 'text' ? 0.2 : 0.3)) * height;
        const cx = ((l.x ?? 0.5) + k.x) * width;
        const cy = ((l.y ?? 0.5) + k.y) * height;
        const m = mediaOf(l.media);
        return (
          <div key={i} style={{ position: 'absolute', left: cx - w / 2, top: cy - h / 2, width: w, height: h, transform: `scale(${k.scale}) rotate(${k.rotate}deg)`, opacity: k.opacity, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            {l.type === 'text' && <div style={{ fontFamily: fontFamily(l.font), fontSize: (l.size ?? 72) * u, fontWeight: 700, color: l.color || color.ink, textAlign: 'center', lineHeight: 1.2 }}>{l.text}</div>}
            {(l.type === 'image' || l.type === 'video') && m && (m.kind === 'video' ? <OffthreadVideo src={m.src} muted style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : <Img src={m.src} style={{ width: '100%', height: '100%', objectFit: 'contain' }} />)}
            {l.type === 'shape' && <Shape l={l} u={u} />}
          </div>
        );
      })}
    </AbsoluteFill>
  );
};
