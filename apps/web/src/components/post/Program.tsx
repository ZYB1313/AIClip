import { forwardRef, useEffect } from 'react';
import { AbsoluteFill, Audio, Sequence, useCurrentFrame } from 'remotion';
import { Player, type PlayerRef } from '@remotion/player';
import type { Caption, SubtitleStyle } from '@aiclip/core';
import { ShotComposition, type ShotProps } from '@seed/ShotComposition';

export interface ProgramData {
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  version: string;
  shots: { id: string; from: number; durationInFrames: number; custom: boolean; props: ShotProps }[];
  voice: { src: string; from: number; startFrom: number; durationInFrames: number; volume: number }[];
  bgm: { id: string; src: string; from: number; startFrom: number; durationInFrames: number; volume: number }[];
  captions: Caption[];
  subtitleStyle: SubtitleStyle;
  defaultFont: string;
}

/** CSS for a caption in a frame of `height` px, matching the ASS force_style the export burns in. */
export function captionCss(st: SubtitleStyle, height: number, defaultFont: string): { wrap: React.CSSProperties; text: React.CSSProperties } {
  const k = height / 288;
  const px = st.fontSize * k;
  const a = Math.round(st.boxOpacity * 255)
    .toString(16)
    .padStart(2, '0');
  const o = Math.max(0, st.outline * k);
  const shadow = o > 0 ? [-1, 0, 1].flatMap((x) => [-1, 0, 1].map((y) => `${x * o}px ${y * o}px 0 ${st.outlineColor}`)).join(',') : 'none';
  return {
    wrap: {
      position: 'absolute',
      left: 0,
      right: 0,
      display: 'flex',
      justifyContent: 'center',
      padding: `0 ${20 * k}px`,
      ...(st.position === 'top' ? { top: st.marginV * k } : st.position === 'middle' ? { top: 0, bottom: 0, alignItems: 'center' } : { bottom: st.marginV * k }),
    },
    text: {
      fontFamily: `"${st.fontName || defaultFont}", "Microsoft YaHei", sans-serif`,
      fontSize: px,
      fontWeight: st.bold ? 700 : 400,
      color: st.color,
      lineHeight: 1.25,
      textAlign: 'center',
      whiteSpace: 'pre-wrap',
      ...(st.box ? { background: `${st.boxColor}${a}`, padding: `${px * 0.08}px ${px * 0.3}px` } : { textShadow: shadow }),
    },
  };
}

function Captions({ captions, st, height, defaultFont }: { captions: Caption[]; st: SubtitleStyle; height: number; defaultFont: string }) {
  const frame = useCurrentFrame();
  const c = captions.find((x) => frame >= x.startFrame && frame < x.endFrame);
  if (!c) return null;
  const css = captionCss(st, height, defaultFont);
  return (
    <div style={css.wrap}>
      <span style={css.text}>{c.text}</span>
    </div>
  );
}

/** The whole edit drawn in the browser: every shot (motion over the A-roll), voice-only audio, music, captions. */
export const ProgramComposition = (p: ProgramData & { showCaptions: boolean }) => (
  <AbsoluteFill style={{ background: '#000' }}>
    {p.shots.map((s) => (
      <Sequence key={`${s.id}_${s.from}`} from={s.from} durationInFrames={Math.max(1, s.durationInFrames)} premountFor={Math.round(p.fps / 2)}>
        <ShotComposition {...s.props} />
      </Sequence>
    ))}
    {p.voice.map((v, i) => (
      <Sequence key={`v${i}`} from={v.from} durationInFrames={Math.max(1, v.durationInFrames)} layout="none">
        <Audio src={v.src} startFrom={v.startFrom} volume={v.volume} />
      </Sequence>
    ))}
    {p.bgm.map((b) => (
      <Sequence key={b.id} from={b.from} durationInFrames={Math.max(1, b.durationInFrames)} layout="none">
        <Audio src={b.src} startFrom={b.startFrom} volume={b.volume} />
      </Sequence>
    ))}
    {p.showCaptions && <Captions captions={p.captions} st={p.subtitleStyle} height={p.height} defaultFont={p.defaultFont} />}
  </AbsoluteFill>
);

export const ProgramMonitor = forwardRef<PlayerRef, { data: ProgramData; showCaptions?: boolean; onFrame: (f: number) => void; onPlaying: (p: boolean) => void }>(function ProgramMonitor({ data, showCaptions = true, onFrame, onPlaying }, ref) {
  useEffect(() => {
    const p = (ref as React.RefObject<PlayerRef | null>).current;
    if (!p) return;
    const f = (e: { detail: { frame: number } }) => onFrame(e.detail.frame);
    const s = (e: { detail: { frame: number } }) => onFrame(e.detail.frame);
    const play = () => onPlaying(true);
    const pause = () => onPlaying(false);
    p.addEventListener('frameupdate', f);
    p.addEventListener('seeked', s);
    p.addEventListener('play', play);
    p.addEventListener('pause', pause);
    return () => {
      p.removeEventListener('frameupdate', f);
      p.removeEventListener('seeked', s);
      p.removeEventListener('play', play);
      p.removeEventListener('pause', pause);
    };
  });
  return (
    <Player
      ref={ref}
      component={ProgramComposition}
      inputProps={{ ...data, showCaptions }}
      compositionWidth={data.width}
      compositionHeight={data.height}
      fps={data.fps}
      durationInFrames={Math.max(1, data.durationInFrames)}
      style={{ width: '100%', height: '100%' }}
      controls
      showVolumeControls
      spaceKeyToPlayOrPause={false}
      clickToPlay
      acknowledgeRemotionLicense
    />
  );
});
