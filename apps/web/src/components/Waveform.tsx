import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fileUrl } from '../api';

/** Draws waveform peaks (100 buckets/s, 0–255) into a canvas. */
export function Waveform({ projectId, path, className, color = '#3b4558', range }: { projectId: string; path: string; className?: string; color?: string; range?: [number, number] }) {
  const { data } = useQuery({ queryKey: ['peaks', projectId, path], queryFn: () => fetch(fileUrl(projectId, path)).then((r) => r.json() as Promise<{ rate: number; peaks: number[] }>), staleTime: Infinity });
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = canvas.current;
    if (!c || !data) return;
    const w = (c.width = c.clientWidth * devicePixelRatio);
    const h = (c.height = c.clientHeight * devicePixelRatio);
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = color;
    const [a, b] = range ? [Math.floor(range[0] * data.rate), Math.ceil(range[1] * data.rate)] : [0, data.peaks.length];
    const n = Math.max(1, b - a);
    for (let x = 0; x < w; x++) {
      const i0 = a + Math.floor((x / w) * n);
      const i1 = a + Math.floor(((x + 1) / w) * n);
      let m = 0;
      for (let i = i0; i <= i1 && i < data.peaks.length; i++) m = Math.max(m, data.peaks[i]);
      const bh = (m / 255) * h * 0.95;
      ctx.fillRect(x, (h - bh) / 2, 1, Math.max(1, bh));
    }
  }, [data, color, range]);
  return <canvas ref={canvas} className={className} />;
}
