import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Player } from '@remotion/player';
import type { Asset, Shot } from '@aiclip/core';
import { ShotComposition, type ShotProps } from '@seed/ShotComposition';
import { api } from '../../api';
import { resolveForPreview } from './ParamForm';

/**
 * Instant preview of a shot with unsaved edits, drawn in the browser by the same composition the renderer
 * uses (built-in templates only; project-specific custom components need a server render).
 */
export function LivePreview({ projectId, shot, draft, assets }: { projectId: string; shot: Shot; draft: Partial<Shot> & { params: Record<string, unknown> }; assets: Asset[] }) {
  const { data } = useQuery({
    queryKey: ['shot-props', projectId, shot.id, shot.startFrame, shot.endFrame],
    queryFn: () => api<{ props: ShotProps }>('GET', `/api/projects/${projectId}/shots/${shot.id}/props`),
    staleTime: 60_000,
  });
  const props = useMemo<ShotProps | null>(() => {
    if (!data) return null;
    return {
      ...data.props,
      effectId: draft.effectId ?? undefined,
      customId: undefined,
      layout: draft.layout ?? data.props.layout,
      transitionIn: draft.transitionIn ?? data.props.transitionIn,
      transitionOut: draft.transitionOut ?? data.props.transitionOut,
      params: resolveForPreview(projectId, assets, draft.params),
      background: data.props.background ? { ...data.props.background, volume: 0 } : undefined,
    };
  }, [data, draft, assets, projectId]);
  if (!props) return <div className="aspect-video bg-black" />;
  return (
    <Player
      component={ShotComposition}
      inputProps={props}
      compositionWidth={props.width}
      compositionHeight={props.height}
      fps={props.fps}
      durationInFrames={Math.max(1, props.durationInFrames)}
      style={{ width: '100%', aspectRatio: `${props.width} / ${props.height}`, background: '#000' }}
      controls
      loop
      autoPlay
    />
  );
}
