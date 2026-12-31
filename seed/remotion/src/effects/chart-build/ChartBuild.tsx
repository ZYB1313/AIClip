import { AbsoluteFill, interpolate, useCurrentFrame } from 'remotion';
import { color, ease, font, life, safe, unit, type EffectProps } from '../../components/tokens';

export interface ChartBuildParams {
  title?: string;
  labels: string[];
  values: number[];
  unit?: string;
  highlightIndex?: number;
}

/** Bar chart that builds bar by bar; the highlighted bar uses the accent colour. */
export const ChartBuild = ({ params, width, height, fps, durationInFrames }: EffectProps<ChartBuildParams>) => {
  const frame = useCurrentFrame();
  const u = unit(width, height);
  const s = safe(width, height);
  const values = params.values ?? [];
  const max = Math.max(1, ...values);
  const chartH = height * 0.46;
  const alpha = life(frame, durationInFrames, 8, 10);
  const hi = params.highlightIndex ?? values.indexOf(Math.max(...values));
  return (
    <AbsoluteFill style={{ background: 'rgba(12,14,18,0.78)', padding: `${s.y}px ${s.x * 1.5}px`, justifyContent: 'center', opacity: alpha }}>
      {params.title && <div style={{ fontFamily: font.title, color: color.ink, fontSize: 60 * u, marginBottom: 40 * u }}>{params.title}</div>}
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 36 * u, height: chartH, borderBottom: `${2 * u}px solid ${color.line}` }}>
        {values.map((v, i) => {
          const t = interpolate(frame, [8 + i * 5, 8 + i * 5 + fps * 0.8], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease.out });
          return (
            <div key={i} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', height: '100%' }}>
              <div style={{ fontFamily: font.number, color: color.ink, fontSize: 40 * u, marginBottom: 12 * u, opacity: t }}>
                {Math.round(v * t)}
                {params.unit}
              </div>
              <div style={{ width: '70%', height: (v / max) * chartH * 0.82 * t, background: i === hi ? color.accent : color.primary }} />
            </div>
          );
        })}
      </div>
      <div style={{ display: 'flex', gap: 36 * u, marginTop: 16 * u }}>
        {(params.labels ?? []).map((l, i) => (
          <div key={i} style={{ flex: 1, textAlign: 'center', fontFamily: font.body, color: color.inkDim, fontSize: 30 * u }}>{l}</div>
        ))}
      </div>
    </AbsoluteFill>
  );
};
