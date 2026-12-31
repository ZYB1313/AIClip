import { Composition } from 'remotion';
import { ShotComposition, type ShotProps } from './ShotComposition';

const defaults: ShotProps = {
  width: 1920,
  height: 1080,
  fps: 30,
  durationInFrames: 90,
  effectId: 'kinetic-type',
  params: { text: '把复杂的事，说简单' },
  layout: 'overlay',
};

export const RemotionRoot = () => (
  <Composition
    id="Shot"
    component={ShotComposition}
    width={1920}
    height={1080}
    fps={30}
    durationInFrames={90}
    defaultProps={defaults}
    calculateMetadata={({ props }) => ({ width: props.width, height: props.height, fps: props.fps, durationInFrames: Math.max(1, props.durationInFrames) })}
  />
);
