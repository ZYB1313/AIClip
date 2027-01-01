import { AbsoluteFill, Img, interpolate, OffthreadVideo, useCurrentFrame } from 'remotion';
import { Background } from '../../components/Background';
import { color, ease, font, mediaOf, unit, type EffectProps, type Media } from '../../components/tokens';

export interface SplitScreenParams {
  left?: Media;
  right?: Media;
  leftLabel?: string;
  rightLabel?: string;
  direction?: 'vertical' | 'horizontal';
  ratio?: number;
}

function Pane({ m, bg }: { m: ReturnType<typeof mediaOf>; bg: EffectProps<unknown>['background'] }) {
  if (!m) return <Background bg={bg} />;
  return m.kind === 'video' ? <OffthreadVideo src={m.src} muted style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : <Img src={m.src} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />;
}

/** Split screen for comparisons: two materials (or speaker + material) with a sliding divider and labels. */
export const SplitScreen = ({ params, width, height, fps, background }: EffectProps<SplitScreenParams>) => {
  const frame = useCurrentFrame();
  const u = unit(width, height);
  const vertical = params.direction !== 'horizontal';
  const target = Math.max(0.25, Math.min(0.75, params.ratio ?? 0.5));
  const r = interpolate(frame, [0, fps * 0.6], [vertical ? 1 : 1, target], { extrapolateRight: 'clamp', easing: ease.out });
  const label = (t: string | undefined, side: 'a' | 'b') =>
    t ? (
      <div style={{ position: 'absolute', [side === 'a' ? 'left' : 'right']: 28 * u, bottom: 40 * u, fontFamily: font.body, fontSize: 34 * u, fontWeight: 600, color: color.ink, background: side === 'a' ? 'rgba(12,13,16,0.75)' : color.accent, padding: `${8 * u}px ${18 * u}px` } as React.CSSProperties}>{t}</div>
    ) : null;
  const a = vertical ? { left: 0, top: 0, width: width * r, height } : { left: 0, top: 0, width, height: height * r };
  const b = vertical ? { left: width * r, top: 0, width: width * (1 - r), height } : { left: 0, top: height * r, width, height: height * (1 - r) };
  return (
    <AbsoluteFill style={{ background: '#000' }}>
      <div style={{ position: 'absolute', ...a, overflow: 'hidden' }}>
        <Pane m={mediaOf(params.left)} bg={background} />
        {label(params.leftLabel, 'a')}
      </div>
      <div style={{ position: 'absolute', ...b, overflow: 'hidden' }}>
        <Pane m={mediaOf(params.right)} bg={background} />
        {label(params.rightLabel, 'b')}
      </div>
      <div style={{ position: 'absolute', background: color.ink, ...(vertical ? { left: width * r - 2 * u, top: 0, width: 4 * u, height } : { top: height * r - 2 * u, left: 0, height: 4 * u, width }) }} />
    </AbsoluteFill>
  );
};
