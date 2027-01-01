import { AbsoluteFill, interpolate, random, useCurrentFrame } from 'remotion';
import { color, ease, fontFamily, life, unit, type EffectProps } from '../../components/tokens';

export interface CodeCanvasParams {
  preset?: 'particles' | 'grid-wave' | 'orbits' | 'flow-lines' | 'bars' | 'rings';
  color?: string;
  accent?: string;
  density?: number;
  speed?: number;
  seed?: number;
  title?: string;
  subtitle?: string;
  dark?: boolean;
}

/**
 * Pure code animation: generative backgrounds drawn from the frame number alone (deterministic,
 * no footage, no video model). Optional title on top.
 */
export const CodeCanvas = ({ params, width, height, fps, durationInFrames }: EffectProps<CodeCanvasParams>) => {
  const frame = useCurrentFrame();
  const u = unit(width, height);
  const c1 = params.color || color.ink;
  const c2 = params.accent || color.accent;
  const n = Math.round(Math.max(0.2, Math.min(3, params.density ?? 1)) * 60);
  const sp = Math.max(0.1, Math.min(4, params.speed ?? 1));
  const t = (frame / fps) * sp;
  const seed = String(params.seed ?? 7);
  const r = (k: string) => random(`${seed}-${k}`);
  const preset = params.preset ?? 'particles';
  const alpha = life(frame, durationInFrames, 12, 12);
  let art: React.ReactNode = null;
  if (preset === 'particles') {
    art = Array.from({ length: n * 2 }, (_, i) => {
      const x = ((r(`x${i}`) + t * 0.02 * (0.3 + r(`v${i}`))) % 1) * width;
      const y = (r(`y${i}`) * height + Math.sin(t + i) * 12 * u) % height;
      const s = (1 + r(`s${i}`) * 3) * u;
      return <circle key={i} cx={x} cy={y} r={s} fill={i % 9 === 0 ? c2 : c1} opacity={0.25 + 0.6 * r(`o${i}`) * (0.6 + 0.4 * Math.sin(t * 2 + i))} />;
    });
  } else if (preset === 'grid-wave') {
    const cols = Math.round(n / 2.5) + 8;
    const rows = Math.round((cols * height) / width);
    art = Array.from({ length: cols * rows }, (_, i) => {
      const cx = ((i % cols) + 0.5) * (width / cols);
      const cy = (Math.floor(i / cols) + 0.5) * (height / rows);
      const d = Math.hypot(cx - width / 2, cy - height / 2) / (width / 2);
      const w = (Math.sin(d * 10 - t * 3) + 1) / 2;
      return <circle key={i} cx={cx} cy={cy} r={(1 + w * 5) * u} fill={w > 0.92 ? c2 : c1} opacity={0.15 + w * 0.7} />;
    });
  } else if (preset === 'orbits') {
    art = Array.from({ length: Math.round(n / 6) + 4 }, (_, i) => {
      const rad = (60 + i * 38) * u;
      const a = t * (0.6 + r(`a${i}`)) * (i % 2 ? 1 : -1) + r(`p${i}`) * 6.28;
      return (
        <g key={i}>
          <circle cx={width / 2} cy={height / 2} r={rad} fill="none" stroke={c1} strokeOpacity={0.14} strokeWidth={1.2 * u} />
          <circle cx={width / 2 + Math.cos(a) * rad} cy={height / 2 + Math.sin(a) * rad} r={(4 + (i % 3) * 2) * u} fill={i % 4 === 0 ? c2 : c1} />
        </g>
      );
    });
  } else if (preset === 'flow-lines') {
    art = Array.from({ length: Math.round(n / 3) + 6 }, (_, i) => {
      const y0 = ((i + 0.5) / (Math.round(n / 3) + 6)) * height;
      const pts = Array.from({ length: 24 }, (_, k) => {
        const x = (k / 23) * width;
        const y = y0 + Math.sin(k * 0.5 + t * 1.5 + i * 0.7) * 30 * u + Math.sin(k * 0.13 + t * 0.4) * 50 * u;
        return `${k ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
      }).join(' ');
      return <path key={i} d={pts} fill="none" stroke={i % 7 === 0 ? c2 : c1} strokeOpacity={i % 7 === 0 ? 0.9 : 0.3} strokeWidth={(i % 7 === 0 ? 3 : 1.4) * u} />;
    });
  } else if (preset === 'bars') {
    const k = Math.round(n / 3) + 12;
    const bw = width / k;
    art = Array.from({ length: k }, (_, i) => {
      const v = (Math.sin(t * 4 + i * 0.6) * 0.5 + 0.5) * 0.6 + r(`b${i}${Math.floor(t * 6)}`) * 0.25 + 0.1;
      const h = v * height * 0.55;
      return <rect key={i} x={i * bw + bw * 0.18} y={height * 0.78 - h} width={bw * 0.64} height={h} fill={v > 0.8 ? c2 : c1} opacity={0.35 + v * 0.6} />;
    });
  } else if (preset === 'rings') {
    art = Array.from({ length: 8 }, (_, i) => {
      const ph = ((t * 0.35 + i / 8) % 1);
      return <circle key={i} cx={width / 2} cy={height / 2} r={ph * Math.max(width, height) * 0.7} fill="none" stroke={i % 3 === 0 ? c2 : c1} strokeWidth={(2 + (1 - ph) * 6) * u} opacity={(1 - ph) * 0.8} />;
    });
  }
  const tp = interpolate(frame, [6, 26], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease.out });
  return (
    <AbsoluteFill style={{ background: params.dark === false ? 'transparent' : '#0f1013', opacity: alpha }}>
      <svg width={width} height={height} style={{ position: 'absolute', inset: 0 }}>
        {art}
      </svg>
      {params.title && (
        <AbsoluteFill style={{ justifyContent: 'center', alignItems: 'center', transform: `translateY(${(1 - tp) * 30 * u}px)`, opacity: tp }}>
          <div style={{ fontFamily: fontFamily('serif'), fontSize: 110 * u, fontWeight: 700, color: color.ink, textShadow: '0 4px 30px rgba(0,0,0,0.6)' }}>{params.title}</div>
          {params.subtitle && <div style={{ fontFamily: fontFamily('sans'), fontSize: 36 * u, color: color.inkDim, marginTop: 18 * u }}>{params.subtitle}</div>}
        </AbsoluteFill>
      )}
    </AbsoluteFill>
  );
};
