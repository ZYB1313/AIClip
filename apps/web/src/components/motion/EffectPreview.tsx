import { useEffect, useMemo, useRef, useState } from 'react';
import { Player, type PlayerRef } from '@remotion/player';
import { TRANSITION_LABELS, type Asset, type EffectManifest } from '@aiclip/core';
import { ShotComposition, type ShotProps } from '@seed/ShotComposition';
import { fileUrl } from '../../api';
import { zh } from '../../i18n/zh';
import { resolveForPreview } from './ParamForm';
import { Icon } from '../Icon';

const W = 1280;
const H = 720;
const FPS = 30;

const defaultsOf = (e: EffectManifest) => Object.fromEntries(Object.entries(e.paramsSchema).filter(([, v]) => v.default !== undefined).map(([k, v]) => [k, v.default]));

/** Mount the player only once the tile scrolls into view (a long dictionary would start 16 players at once). */
function useVisible<T extends Element>() {
  const ref = useRef<T>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || visible) return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setVisible(true), { rootMargin: '120px' });
    io.observe(el);
    return () => io.disconnect();
  }, [visible]);
  return [ref, visible] as const;
}

/** A still at rest; plays while the mouse is over it. */
function HoverPlayer({ props, still, label, className = '' }: { props: ShotProps; still: number; label?: string; className?: string }) {
  const [box, visible] = useVisible<HTMLDivElement>();
  const player = useRef<PlayerRef>(null);
  const [hover, setHover] = useState(false);
  return (
    <div
      ref={box}
      className={`relative bg-black overflow-hidden ${className}`}
      style={{ aspectRatio: `${W} / ${H}` }}
      onMouseEnter={() => {
        setHover(true);
        player.current?.seekTo(0);
        player.current?.play();
      }}
      onMouseLeave={() => {
        setHover(false);
        player.current?.pause();
        player.current?.seekTo(still);
      }}
    >
      {visible && (
        <Player
          ref={player}
          component={ShotComposition}
          inputProps={props}
          compositionWidth={props.width}
          compositionHeight={props.height}
          fps={props.fps}
          durationInFrames={Math.max(1, props.durationInFrames)}
          initialFrame={still}
          style={{ width: '100%', height: '100%' }}
          loop
          clickToPlay={false}
          doubleClickToFullscreen={false}
          spaceKeyToPlayOrPause={false}
          acknowledgeRemotionLicense
        />
      )}
      {!hover && <span className="absolute right-1 bottom-1 text-[10px] px-1 bg-black/60 text-mute pointer-events-none"><Icon name="play" size={9} /> {label ?? zh.lib.preview}</span>}
    </div>
  );
}

/** Small animated preview of a template with its defaults (or a preset), for picking an effect by eye. */
export function EffectThumb({ effect, preset, projectId, assets = [], className }: { effect: EffectManifest; preset?: Record<string, unknown>; projectId?: string; assets?: Asset[]; className?: string }) {
  const props = useMemo<ShotProps>(() => {
    const dur = Math.round(Math.min(5, Math.max(2, effect.defaultDurationSec)) * FPS);
    const params: Record<string, unknown> = { ...defaultsOf(effect), ...(preset ?? {}) };
    // asset params: show the project's own B-roll / image when there is one
    const visual = assets.find((a) => ['broll', 'image', 'screenshot'].includes(a.kind) && (a.proxyPath || a.kind !== 'broll'));
    for (const [k, spec] of Object.entries(effect.paramsSchema)) if (spec.type === 'asset' && params[k] === undefined && visual) params[k] = visual.id;
    // the project's own speaker footage underneath, so overlays are seen where they will sit
    const speaker = projectId ? assets.find((a) => a.kind === 'aroll' && a.probe.hasVideo && a.proxyPath) : undefined;
    const background = speaker && projectId ? { volume: 0, segments: [{ src: fileUrl(projectId, speaker.proxyPath!), from: 0, startFrom: Math.round(Math.min(2, speaker.probe.duration / 3) * FPS), durationInFrames: dur }] } : undefined;
    return {
      width: W,
      height: H,
      fps: FPS,
      durationInFrames: dur,
      effectId: effect.id,
      params: projectId ? resolveForPreview(projectId, assets, params) : params,
      layout: effect.layouts[0],
      background,
    };
  }, [effect, preset, projectId, assets]);
  return <HoverPlayer props={props} still={Math.round(props.durationInFrames * 0.6)} className={className} />;
}

const card = (label: string) =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#e0662f"/><stop offset="1" stop-color="#2f5fa8"/></linearGradient></defs><rect width="1280" height="720" fill="url(#g)"/><rect x="90" y="90" width="1100" height="540" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="6"/><text x="640" y="410" font-size="150" font-family="Microsoft YaHei, sans-serif" font-weight="700" fill="#fff" text-anchor="middle">${label}</text></svg>`,
  )}`;

/** Preview of a transition / cut effect: a title card entering with it. */
export function TransitionThumb({ type, durationFrames = 14, className }: { type: string; durationFrames?: number; className?: string }) {
  const props = useMemo<ShotProps>(
    () => ({
      width: W,
      height: H,
      fps: FPS,
      durationInFrames: 45,
      // a bright full-frame card, so the way it comes in is easy to read
      effectId: 'broll-full',
      params: { media: card(TRANSITION_LABELS[type as keyof typeof TRANSITION_LABELS] ?? type), move: 'none', fit: 'cover' },
      layout: 'fullframe',
      transitionIn: { type, durationFrames: type === 'cut' ? 0 : durationFrames },
    }),
    [type, durationFrames],
  );
  return <HoverPlayer props={props} still={Math.min(44, durationFrames + 8)} className={className} label={TRANSITION_LABELS[type as keyof typeof TRANSITION_LABELS]} />;
}
