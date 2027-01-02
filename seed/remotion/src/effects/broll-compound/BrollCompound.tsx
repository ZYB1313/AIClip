import { AbsoluteFill, Img, interpolate, OffthreadVideo, Series, useCurrentFrame } from 'remotion';
import { color, font, mediaOf, unit, type EffectProps, type Media } from '../../components/tokens';

/** one piece of the compound clip: a stretch of a source clip (seconds), shown in order */
export interface CompoundPiece {
  media?: Media;
  in?: number;
  out?: number;
  fit?: 'cover' | 'contain';
}

export interface BrollCompoundParams {
  pieces?: CompoundPiece[];
  fit?: 'cover' | 'contain';
  /** slow push on stills */
  move?: 'none' | 'push-in';
  /** false (editor preview): every piece keeps its own length, black after the last; default true: the last piece fills the shot */
  hold?: boolean;
}

const Still = ({ src, fit, push, len }: { src: string; fit: 'cover' | 'contain'; push: boolean; len: number }) => {
  const frame = useCurrentFrame();
  const s = push ? interpolate(frame, [0, Math.max(1, len - 1)], [1.02, 1.1], { extrapolateRight: 'clamp' }) : 1;
  return <Img src={src} style={{ width: '100%', height: '100%', objectFit: fit, transform: `scale(${s})` }} />;
};

/**
 * 复合片段: several pieces of footage cut together into one picture shot (a nested sequence). Built in the
 * compound editor by hand where the auto B-roll found nothing; the shot's length is the gap it fills.
 */
export const BrollCompound = ({ params, width, height, fps, durationInFrames }: EffectProps<BrollCompoundParams>) => {
  const u = unit(width, height);
  const pieces = (params.pieces ?? []).filter((p) => mediaOf(p.media) && (p.out ?? 0) > (p.in ?? 0));
  if (!pieces.length)
    return <AbsoluteFill style={{ background: '#22252c', alignItems: 'center', justifyContent: 'center', color: color.inkDim, fontFamily: font.body, fontSize: 40 * u }}>复合片段（空）</AbsoluteFill>;
  let used = 0;
  return (
    <AbsoluteFill style={{ background: '#000', overflow: 'hidden' }}>
      <Series>
        {pieces.map((p, i) => {
          const m = mediaOf(p.media)!;
          const want = Math.max(1, Math.round(((p.out ?? 0) - (p.in ?? 0)) * fps));
          const len = i === pieces.length - 1 && params.hold !== false ? Math.max(1, durationInFrames - used) : Math.max(1, Math.min(want, durationInFrames - used));
          used += len;
          if (len <= 0 || used - len >= durationInFrames) return null;
          const fit = p.fit ?? params.fit ?? 'cover';
          return (
            <Series.Sequence key={i} durationInFrames={len}>
              <AbsoluteFill>
                {m.kind === 'video' ? (
                  <OffthreadVideo src={m.src} startFrom={Math.round((p.in ?? 0) * fps)} muted style={{ width: '100%', height: '100%', objectFit: fit }} />
                ) : (
                  <Still src={m.src} fit={fit} push={params.move === 'push-in'} len={len} />
                )}
              </AbsoluteFill>
            </Series.Sequence>
          );
        })}
      </Series>
    </AbsoluteFill>
  );
};
