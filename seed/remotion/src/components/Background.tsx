import { AbsoluteFill, OffthreadVideo, Sequence } from 'remotion';

/** The A-roll under a shot: one or more source segments (a shot can span cuts of the rough cut). */
export interface Bg {
  volume: number;
  segments: { src: string; from: number; startFrom: number; durationInFrames: number }[];
}

export function Background({ bg, style }: { bg?: Bg; style?: React.CSSProperties }) {
  if (!bg?.segments?.length) return <AbsoluteFill style={{ background: '#14161B', ...style }} />;
  return (
    <AbsoluteFill style={style}>
      {bg.segments.map((s, i) => (
        <Sequence key={i} from={s.from} durationInFrames={s.durationInFrames} layout="none">
          <AbsoluteFill>
            <OffthreadVideo src={s.src} startFrom={s.startFrom} volume={bg.volume} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          </AbsoluteFill>
        </Sequence>
      ))}
    </AbsoluteFill>
  );
}
