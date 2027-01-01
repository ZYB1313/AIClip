import { AbsoluteFill, interpolate, useCurrentFrame } from 'remotion';
import { color, ease, font, fontFamily, life, safe, unit, type EffectProps } from '../../components/tokens';

export interface LowerThirdParams {
  name: string;
  title?: string;
  style?: 'bar' | 'line' | 'tag';
  side?: 'left' | 'right';
  accent?: string;
}

/** Name strip in the lower third: who is speaking, or what this section is. */
export const LowerThird = ({ params, width, height, durationInFrames }: EffectProps<LowerThirdParams>) => {
  const frame = useCurrentFrame();
  const u = unit(width, height);
  const s = safe(width, height);
  const acc = params.accent || color.accent;
  const t = interpolate(frame, [0, 16], [0, 1], { extrapolateRight: 'clamp', easing: ease.out });
  const t2 = interpolate(frame, [6, 22], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease.out });
  const right = params.side === 'right';
  const style = params.style ?? 'bar';
  const box: React.CSSProperties = { position: 'absolute', bottom: s.y + height * 0.12, [right ? 'right' : 'left']: s.x, textAlign: right ? 'right' : 'left', opacity: life(frame, durationInFrames, 1, 10) };
  return (
    <AbsoluteFill>
      <div style={box}>
        {style === 'bar' && <div style={{ position: 'absolute', [right ? 'right' : 'left']: 0, top: 0, bottom: 0, width: `${t * 100}%`, background: 'rgba(12,13,16,0.82)' }} />}
        {style === 'line' && <div style={{ height: 4 * u, width: 90 * u * t, background: acc, marginBottom: 12 * u, marginLeft: right ? 'auto' : 0 }} />}
        <div style={{ position: 'relative', padding: style === 'bar' ? `${14 * u}px ${26 * u}px` : 0, clipPath: `inset(0 ${(1 - t) * 100}% 0 0)` }}>
          <div style={{ fontFamily: fontFamily('serif'), fontSize: 52 * u, fontWeight: 700, color: style === 'tag' ? '#111' : color.ink, background: style === 'tag' ? color.ink : 'transparent', padding: style === 'tag' ? `${4 * u}px ${14 * u}px` : 0, display: 'inline-block' }}>{params.name || '姓名'}</div>
          {params.title && <div style={{ fontFamily: font.body, fontSize: 30 * u, color: style === 'tag' ? color.ink : color.inkDim, marginTop: 8 * u, opacity: t2, borderLeft: style === 'bar' ? `${4 * u}px solid ${acc}` : 'none', paddingLeft: style === 'bar' ? 12 * u : 0 }}>{params.title}</div>}
        </div>
      </div>
    </AbsoluteFill>
  );
};
