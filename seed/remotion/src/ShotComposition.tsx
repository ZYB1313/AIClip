import { AbsoluteFill, interpolate, random, useCurrentFrame } from 'remotion';
import { Background, type Bg } from './components/Background';
import { ease, sampleKeyframes, type EaseName, type Keyframe } from './components/tokens';
import { effects } from './effects/index';
import { customShots } from './shots/index';

export type TransitionType = 'cut' | 'dissolve' | 'slide-left' | 'slide-right' | 'slide-up' | 'wipe' | 'iris' | 'whip' | 'zoom-punch' | 'flash' | 'blur' | 'glitch' | 'shake' | 'match-cut' | 'whip-pan';
export interface Transition {
  type: TransitionType | string;
  durationFrames: number;
}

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
  transitionIn?: Transition;
  transitionOut?: Transition;
  /** QA: render only the motion layer on a transparent background (layout measurement) */
  qaLayer?: boolean;
  [key: string]: unknown;
}

/** "Cut effects" act on the whole picture and need nothing from the previous shot. */
export const FRAME_FX = new Set(['zoom-punch', 'flash', 'blur', 'glitch', 'shake']);

/** Progress 0→1 of a transition at the start (dir 'in') or end ('out') of the shot; 1 = fully visible. */
function phase(frame: number, total: number, t: Transition | undefined, dir: 'in' | 'out'): number {
  if (!t || t.type === 'cut' || t.type === 'match-cut') return 1;
  const d = Math.max(2, t.durationFrames || 10);
  return dir === 'in'
    ? interpolate(frame, [0, d], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease.out })
    : interpolate(frame, [total - d, total], [1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease.in });
}

/** Style for a layer-level transition (the layer enters over what is beneath it). */
function layerStyle(type: string, p: number, w: number, h: number, dir: 'in' | 'out'): React.CSSProperties {
  if (p >= 1) return {};
  const q = 1 - p;
  switch (type) {
    case 'dissolve':
      return { opacity: p };
    case 'slide-left':
      return { transform: `translateX(${(dir === 'in' ? 1 : -1) * q * w}px)` };
    case 'slide-right':
      return { transform: `translateX(${(dir === 'in' ? -1 : 1) * q * w}px)` };
    case 'slide-up':
      return { transform: `translateY(${(dir === 'in' ? 1 : -1) * q * h}px)` };
    case 'wipe':
      return { clipPath: dir === 'in' ? `inset(0 ${q * 100}% 0 0)` : `inset(0 0 0 ${q * 100}%)` };
    case 'iris':
      return { clipPath: `circle(${p * 75}% at 50% 50%)` };
    case 'whip':
    case 'whip-pan':
      return { transform: `translateX(${(dir === 'in' ? 1 : -1) * q * w * 0.9}px)`, filter: `blur(${q * 28}px)`, opacity: Math.min(1, p * 2) };
    default:
      return { opacity: p };
  }
}

/** Style + overlay for a frame-level cut effect. */
function frameFx(type: string, p: number, frame: number, lin: number): { style: React.CSSProperties; flash: number; glitch: number } {
  const q = 1 - p;
  if (p >= 1) return { style: {}, flash: 0, glitch: 0 };
  switch (type) {
    case 'zoom-punch':
      return { style: { transform: `scale(${1 + q * 0.18})` }, flash: 0, glitch: 0 };
    case 'flash':
      return { style: {}, flash: lin, glitch: 0 };
    case 'blur':
      return { style: { filter: `blur(${q * 24}px)`, transform: `scale(${1 + q * 0.04})` }, flash: 0, glitch: 0 };
    case 'glitch':
      return { style: { transform: `translateX(${(random(`g${frame}`) - 0.5) * 40 * q}px)` }, flash: 0, glitch: q };
    case 'shake':
      return { style: { transform: `translate(${(random(`sx${frame}`) - 0.5) * 30 * q}px, ${(random(`sy${frame}`) - 0.5) * 30 * q}px)` }, flash: 0, glitch: 0 };
    default:
      return { style: {}, flash: 0, glitch: 0 };
  }
}

export const ShotComposition = (p: ShotProps) => {
  const frame = useCurrentFrame();
  const Effect = (p.customId && customShots[p.customId]) || (p.effectId ? effects[p.effectId] : undefined);
  const common = { params: p.params, width: p.width, height: p.height, fps: p.fps, durationInFrames: p.durationInFrames, background: p.background };
  const tin = p.transitionIn;
  const tout = p.transitionOut;
  const pin = phase(frame, p.durationInFrames, tin, 'in');
  const pout = phase(frame, p.durationInFrames, tout, 'out');

  // Universal layout + keyframe motion on the effect layer: _scale, _dx/_dy (fractions), _keyframes, _ease.
  const kf = sampleKeyframes(p.params._keyframes as Keyframe[] | undefined, frame / Math.max(1, p.durationInFrames - 1), p.params._ease as EaseName);
  const sc = Number(p.params._scale ?? 1) * kf.scale;
  const dx = (Number(p.params._dx ?? 0) + kf.x) * p.width;
  const dy = (Number(p.params._dy ?? 0) + kf.y) * p.height;
  const moved = sc !== 1 || dx || dy || kf.rotate;
  const motion: React.CSSProperties = { transform: moved ? `translate(${dx}px, ${dy}px) scale(${sc}) rotate(${kf.rotate}deg)` : undefined, opacity: kf.opacity };

  // Layer transitions move the effect layer (overlay) or the whole shot over the footage beneath (fullframe).
  const layerIn = tin && !FRAME_FX.has(tin.type) ? layerStyle(tin.type, pin, p.width, p.height, 'in') : {};
  const layerOut = tout && !FRAME_FX.has(tout.type) ? layerStyle(tout.type, pout, p.width, p.height, 'out') : {};
  // a flash decays linearly (an eased curve would lose the white burst within two frames)
  const linIn = tin ? 1 - Math.min(1, frame / Math.max(2, tin.durationFrames || 10)) : 0;
  const linOut = tout ? 1 - Math.min(1, (p.durationInFrames - 1 - frame) / Math.max(2, tout.durationFrames || 10)) : 0;
  const fxIn = tin && FRAME_FX.has(tin.type) ? frameFx(tin.type, pin, frame, linIn) : { style: {}, flash: 0, glitch: 0 };
  const fxOut = tout && FRAME_FX.has(tout.type) ? frameFx(tout.type, pout, frame, Math.max(0, linOut)) : { style: {}, flash: 0, glitch: 0 };
  const merge = (...s: React.CSSProperties[]) => {
    const out: React.CSSProperties = {};
    const tf: string[] = [];
    const fl: string[] = [];
    let op = 1;
    for (const x of s) {
      if (x.transform) tf.push(String(x.transform));
      if (x.filter) fl.push(String(x.filter));
      if (x.opacity !== undefined) op *= Number(x.opacity);
      if (x.clipPath) out.clipPath = x.clipPath;
    }
    if (tf.length) out.transform = tf.join(' ');
    if (fl.length) out.filter = fl.join(' ');
    if (op !== 1) out.opacity = op;
    return out;
  };
  const effectLayer = Effect ? <Effect {...common} {...(p.qaLayer ? { background: undefined } : {})} /> : null;

  if (p.qaLayer) return <AbsoluteFill style={merge(motion, layerIn, layerOut)}>{effectLayer}</AbsoluteFill>;

  const fullframe = p.layout === 'fullframe';
  const flash = Math.max(fxIn.flash, fxOut.flash);
  const glitch = Math.max(fxIn.glitch, fxOut.glitch);
  const content = fullframe ? (
    <AbsoluteFill style={merge(layerIn, layerOut)}>
      <AbsoluteFill style={{ background: '#000' }} />
      <AbsoluteFill style={merge(motion)}>{effectLayer ?? <Background bg={p.background} />}</AbsoluteFill>
    </AbsoluteFill>
  ) : (
    <AbsoluteFill>
      <Background bg={p.background} />
      <AbsoluteFill style={merge(motion, layerIn, layerOut)}>{effectLayer}</AbsoluteFill>
    </AbsoluteFill>
  );
  return (
    <AbsoluteFill style={{ background: fullframe ? 'transparent' : '#000', overflow: 'hidden' }}>
      {fullframe && <Background bg={p.background} />}
      <AbsoluteFill style={merge(fxIn.style, fxOut.style)}>{content}</AbsoluteFill>
      {glitch > 0 && (
        <AbsoluteFill style={{ mixBlendMode: 'screen', opacity: glitch }}>
          <AbsoluteFill style={{ background: `linear-gradient(transparent ${random(`gl${frame}`) * 80}%, rgba(255,0,80,0.35) 0, rgba(0,220,255,0.35) ${random(`gl2${frame}`) * 100}%, transparent 0)` }} />
        </AbsoluteFill>
      )}
      {flash > 0 && <AbsoluteFill style={{ background: `rgba(255,255,255,${flash * 0.85})` }} />}
    </AbsoluteFill>
  );
};
