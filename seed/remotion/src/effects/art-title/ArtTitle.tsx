import { AbsoluteFill, interpolate, spring, useCurrentFrame } from 'remotion';
import { color, ease, fontFamily, life, safe, unit, type EffectProps } from '../../components/tokens';

export interface ArtTitleParams {
  text: string;
  subtitle?: string;
  style?: 'stroke' | 'shadow-3d' | 'duo' | 'handwrite' | 'stamp' | 'block' | 'gradient';
  font?: 'serif' | 'sans' | 'kai' | 'display';
  animation?: 'rise' | 'pop' | 'type' | 'draw' | 'blur';
  color?: string;
  accent?: string;
  size?: number;
  position?: 'center' | 'upper' | 'lower';
}

/** Art text: one line of display type with a chosen treatment and entrance. */
export const ArtTitle = ({ params, width, height, fps, durationInFrames }: EffectProps<ArtTitleParams>) => {
  const frame = useCurrentFrame();
  const u = unit(width, height);
  const s = safe(width, height);
  const text = params.text || '标题文字';
  const chars = Array.from(text);
  const ink = params.color || color.ink;
  const acc = params.accent || color.accent;
  const size = (params.size ?? 120) * u;
  const ff = fontFamily(params.font ?? 'serif');
  const style = params.style ?? 'stroke';
  const anim = params.animation ?? 'rise';
  const alpha = life(frame, durationInFrames, 1, 10);
  const justify = params.position === 'upper' ? 'flex-start' : params.position === 'lower' ? 'flex-end' : 'center';

  // SVG stroke drawing for "handwrite" / "draw"
  if (style === 'handwrite' || anim === 'draw') {
    const p = interpolate(frame, [0, Math.min(durationInFrames * 0.6, fps * 1.6)], [0, 1], { extrapolateRight: 'clamp', easing: ease.inOut });
    const fill = interpolate(p, [0.75, 1], [0, 1], { extrapolateLeft: 'clamp' });
    return (
      <AbsoluteFill style={{ justifyContent: justify, alignItems: 'center', padding: `${s.y}px ${s.x}px`, opacity: alpha }}>
        <svg width={width - s.x * 2} height={size * 1.5} viewBox={`0 0 ${width - s.x * 2} ${size * 1.5}`}>
          <text x="50%" y="62%" textAnchor="middle" fontFamily={ff} fontSize={size} fontWeight={700} fill={ink} fillOpacity={fill} stroke={acc} strokeWidth={2.2 * u} strokeDasharray={3000} strokeDashoffset={3000 * (1 - p)}>
            {text}
          </text>
        </svg>
        {params.subtitle && <div style={{ fontFamily: fontFamily('sans'), color: color.inkDim, fontSize: size * 0.3, opacity: fill }}>{params.subtitle}</div>}
      </AbsoluteFill>
    );
  }

  const decorate = (i: number): React.CSSProperties => {
    switch (style) {
      case 'stroke':
        return { color: 'transparent', WebkitTextStroke: `${Math.max(2, 3 * u)}px ${ink}`, textShadow: `${6 * u}px ${6 * u}px 0 ${acc}` };
      case 'shadow-3d':
        return { color: ink, textShadow: Array.from({ length: 10 }, (_, k) => `${(k + 1) * 1.2 * u}px ${(k + 1) * 1.2 * u}px 0 ${k < 9 ? acc : 'rgba(0,0,0,0.5)'}`).join(',') };
      case 'duo':
        return { color: i % 2 ? acc : ink };
      case 'stamp':
        return { color: acc, border: `${4 * u}px solid ${acc}`, padding: `0 ${8 * u}px`, marginRight: 8 * u, transform: `rotate(${i % 2 ? 4 : -4}deg)` };
      case 'block':
        return { color: '#111', background: ink, padding: `0 ${6 * u}px` };
      case 'gradient':
        return { backgroundImage: `linear-gradient(180deg, ${ink} 20%, ${acc} 100%)`, WebkitBackgroundClip: 'text', color: 'transparent' };
      default:
        return { color: ink };
    }
  };
  const enter = (i: number): React.CSSProperties => {
    const d = i * 2.5;
    if (anim === 'pop') {
      const sp = spring({ frame: frame - d, fps, config: { damping: 11, stiffness: 180 } });
      return { transform: `scale(${sp})`, opacity: Math.min(1, sp * 2) };
    }
    if (anim === 'type') return { opacity: frame >= d * 1.4 ? 1 : 0 };
    if (anim === 'blur') {
      const t = interpolate(frame - d, [0, 14], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
      return { filter: `blur(${(1 - t) * 18}px)`, opacity: t };
    }
    const t = interpolate(frame - d, [0, 14], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease.out });
    return { transform: `translateY(${(1 - t) * 60 * u}px)`, opacity: t };
  };
  return (
    <AbsoluteFill style={{ justifyContent: justify, alignItems: 'center', padding: `${s.y}px ${s.x}px`, opacity: alpha }}>
      <div style={{ fontFamily: ff, fontSize: size, fontWeight: 800, lineHeight: 1.2, letterSpacing: style === 'stamp' ? 0 : 2 * u, display: 'flex', flexWrap: 'wrap', justifyContent: 'center' }}>
        {chars.map((c, i) => (
          <span key={i} style={{ display: 'inline-block', whiteSpace: 'pre', ...decorate(i), ...enter(i) }}>
            {c}
          </span>
        ))}
      </div>
      {params.subtitle && <div style={{ fontFamily: fontFamily('sans'), color: color.inkDim, fontSize: size * 0.3, marginTop: size * 0.2, ...enter(chars.length) }}>{params.subtitle}</div>}
    </AbsoluteFill>
  );
};
