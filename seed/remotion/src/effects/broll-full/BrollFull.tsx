import { AbsoluteFill, Img, interpolate, OffthreadVideo, useCurrentFrame } from 'remotion';
import { color, font, mediaOf, safe, unit, type EffectProps, type Media } from '../../components/tokens';

export interface BrollFullParams {
  media?: Media;
  move?: 'none' | 'push-in' | 'pull-out' | 'pan-left' | 'pan-right';
  fit?: 'cover' | 'contain';
  mediaStart?: number;
  caption?: string;
}

/** B-roll / screen recording / still filling the frame, with an optional slow camera move (Ken Burns). */
export const BrollFull = ({ params, width, height, fps, durationInFrames }: EffectProps<BrollFullParams>) => {
  const frame = useCurrentFrame();
  const u = unit(width, height);
  const s = safe(width, height);
  const m = mediaOf(params.media);
  const t = interpolate(frame, [0, Math.max(1, durationInFrames - 1)], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const move = params.move ?? 'push-in';
  const scale = move === 'push-in' ? 1.02 + t * 0.1 : move === 'pull-out' ? 1.12 - t * 0.1 : move === 'none' ? 1 : 1.12;
  const x = move === 'pan-left' ? (0.04 - t * 0.08) * width : move === 'pan-right' ? (-0.04 + t * 0.08) * width : 0;
  const fit = params.fit ?? 'cover';
  const style: React.CSSProperties = { width: '100%', height: '100%', objectFit: fit, transform: `translateX(${x}px) scale(${scale})` };
  return (
    <AbsoluteFill style={{ background: '#000', overflow: 'hidden' }}>
      {!m ? (
        <AbsoluteFill style={{ background: '#22252c', alignItems: 'center', justifyContent: 'center', color: color.inkDim, fontFamily: font.body, fontSize: 40 * u }}>B-roll 画面</AbsoluteFill>
      ) : m.kind === 'video' ? (
        <OffthreadVideo src={m.src} startFrom={Math.round((params.mediaStart ?? 0) * fps)} muted style={style} />
      ) : (
        <Img src={m.src} style={style} />
      )}
      {params.caption ? (
        <div style={{ position: 'absolute', left: s.x, top: s.y, background: 'rgba(0,0,0,0.55)', color: '#fff', fontFamily: font.body, fontSize: 30 * u, padding: `${8 * u}px ${16 * u}px` }}>{params.caption}</div>
      ) : null}
    </AbsoluteFill>
  );
};
