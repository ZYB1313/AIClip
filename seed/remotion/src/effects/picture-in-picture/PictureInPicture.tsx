import { AbsoluteFill, Img, interpolate, OffthreadVideo, useCurrentFrame } from 'remotion';
import { Background } from '../../components/Background';
import { color, font, mediaOf, pop, safe, unit, type EffectProps, type Media } from '../../components/tokens';

export interface PictureInPictureParams {
  media?: Media;
  mode?: 'inset' | 'speaker-corner';
  corner?: 'tr' | 'tl' | 'br' | 'bl';
  size?: number;
  radius?: number;
  frame?: boolean;
  label?: string;
  enter?: 'pop' | 'slide' | 'fade';
  mediaStart?: number;
}

function MediaView({ m, start = 0, fps }: { m: ReturnType<typeof mediaOf>; start?: number; fps: number }) {
  if (!m) return <AbsoluteFill style={{ background: '#22252c', alignItems: 'center', justifyContent: 'center', color: color.inkDim, fontFamily: font.body, fontSize: 28 }}>选择一个素材</AbsoluteFill>;
  return m.kind === 'video' ? (
    <OffthreadVideo src={m.src} startFrom={Math.round(start * fps)} muted style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
  ) : (
    <Img src={m.src} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
  );
}

/**
 * Picture in picture. "inset": a window with B-roll/screenshot over the speaker.
 * "speaker-corner": the material fills the frame and the speaker shrinks into a corner window.
 */
export const PictureInPicture = ({ params, width, height, fps, background }: EffectProps<PictureInPictureParams>) => {
  const frame = useCurrentFrame();
  const u = unit(width, height);
  const s = safe(width, height);
  const m = mediaOf(params.media);
  const size = Math.max(0.15, Math.min(0.7, params.size ?? 0.38));
  const w = width * size;
  const h = (w * 9) / 16;
  const corner = params.corner ?? 'tr';
  const left = corner.endsWith('l') ? s.x : width - s.x - w;
  const top = corner.startsWith('t') ? s.y : height - s.y - h - (params.label ? 56 * u : 0);
  const p = params.enter === 'fade' ? interpolate(frame, [0, 10], [0, 1], { extrapolateRight: 'clamp' }) : pop(frame, fps);
  const slide = params.enter === 'slide' ? (1 - p) * (corner.endsWith('l') ? -1 : 1) * (w + s.x) : 0;
  const scale = params.enter === 'pop' || !params.enter ? 0.85 + 0.15 * p : 1;
  const radius = (params.radius ?? 14) * u;
  const speakerCorner = params.mode === 'speaker-corner';
  const win = (
    <div style={{ position: 'absolute', left, top, width: w, height: h, transform: `translateX(${slide}px) scale(${scale})`, transformOrigin: corner.endsWith('l') ? 'left center' : 'right center', opacity: params.enter === 'fade' ? p : 1 }}>
      <div style={{ position: 'absolute', inset: 0, borderRadius: radius, overflow: 'hidden', boxShadow: '0 18px 50px rgba(0,0,0,0.45)', outline: params.frame === false ? 'none' : `${3 * u}px solid ${color.ink}` }}>
        {speakerCorner ? <Background bg={background} /> : <MediaView m={m} start={params.mediaStart} fps={fps} />}
      </div>
      {params.label && (
        <div style={{ position: 'absolute', top: h + 12 * u, left: 0, fontFamily: font.body, fontSize: 30 * u, color: color.ink, background: 'rgba(12,13,16,0.72)', padding: `${6 * u}px ${14 * u}px` }}>{params.label}</div>
      )}
    </div>
  );
  return (
    <AbsoluteFill>
      {speakerCorner && (
        <AbsoluteFill>
          <MediaView m={m} start={params.mediaStart} fps={fps} />
        </AbsoluteFill>
      )}
      {win}
    </AbsoluteFill>
  );
};
