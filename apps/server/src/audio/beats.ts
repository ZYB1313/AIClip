// Music analysis in plain TypeScript (PREFLIGHT R7): onset envelope (spectral flux), tempo (autocorrelation
// with a log-normal prior around 120 BPM), beat tracking (dynamic programming, Ellis 2007), RMS energy and
// energy-novelty sections snapped to bars. Output fills beatmap.json.
import type { BeatmapTrack } from '@vibedeck/core';
import { ffmpegPath, run } from '../bin';

const SR = 22050;
const FRAME = 1024;
const HOP = 512;

export async function decodeMono(file: string): Promise<Float32Array> {
  const res = await run(ffmpegPath(), ['-hide_banner', '-nostdin', '-i', file, '-vn', '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-']);
  if (res.code !== 0) throw new Error(`decode failed: ${res.stderr.slice(-300)}`);
  const buf = res.stdout;
  return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength - (buf.byteLength % 4)));
}

function fftMag(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

/** Spectral-flux onset strength per hop (log-compressed magnitudes, half-wave rectified, normalised). */
export function onsetEnvelope(x: Float32Array): Float64Array {
  const frames = Math.max(0, Math.floor((x.length - FRAME) / HOP) + 1);
  const env = new Float64Array(frames);
  const win = new Float64Array(FRAME).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FRAME));
  let prev = new Float64Array(FRAME / 2);
  for (let f = 0; f < frames; f++) {
    const re = new Float64Array(FRAME);
    const im = new Float64Array(FRAME);
    for (let i = 0; i < FRAME; i++) re[i] = x[f * HOP + i] * win[i];
    fftMag(re, im);
    const mag = new Float64Array(FRAME / 2);
    let flux = 0;
    for (let k = 1; k < FRAME / 2; k++) {
      mag[k] = Math.log1p(100 * Math.hypot(re[k], im[k]));
      const d = mag[k] - prev[k];
      if (d > 0) flux += d;
    }
    env[f] = flux;
    prev = mag;
  }
  // subtract local mean, rectify, normalise
  const out = new Float64Array(frames);
  const w = 8;
  let max = 1e-9;
  for (let i = 0; i < frames; i++) {
    let s = 0;
    let n = 0;
    for (let j = Math.max(0, i - w); j <= Math.min(frames - 1, i + w); j++, n++) s += env[j];
    out[i] = Math.max(0, env[i] - s / n);
    max = Math.max(max, out[i]);
  }
  for (let i = 0; i < frames; i++) out[i] /= max;
  return out;
}

export function estimateTempo(env: Float64Array): number {
  const fps = SR / HOP;
  let best = 120;
  let bestScore = -Infinity;
  for (let bpm = 60; bpm <= 180; bpm += 0.5) {
    const lag = (60 / bpm) * fps;
    let s = 0;
    for (const mult of [1, 2]) {
      const l = lag * mult;
      const l0 = Math.floor(l);
      const fr = l - l0;
      for (let i = l0 + 1; i < env.length; i++) s += env[i] * (env[i - l0] * (1 - fr) + env[i - l0 - 1] * fr) / mult;
    }
    const prior = Math.exp(-0.5 * (Math.log2(bpm / 120) / 0.9) ** 2);
    const score = s * prior;
    if (score > bestScore) {
      bestScore = score;
      best = bpm;
    }
  }
  return best;
}

export function trackBeats(env: Float64Array, bpm: number, tightness = 100): number[] {
  const fps = SR / HOP;
  const period = (60 / bpm) * fps;
  const n = env.length;
  const score = new Float64Array(n);
  const back = new Int32Array(n).fill(-1);
  for (let t = 0; t < n; t++) {
    let best = 0;
    let arg = -1;
    for (let p = Math.max(0, Math.round(t - 2 * period)); p <= t - Math.round(period / 2); p++) {
      const pen = -tightness * Math.log((t - p) / period) ** 2;
      const v = score[p] + pen;
      if (arg < 0 || v > best) {
        best = v;
        arg = p;
      }
    }
    score[t] = env[t] + (arg >= 0 ? best : 0);
    back[t] = arg;
  }
  // start from the best-scoring frame in the last period
  let t = n - 1;
  let bestEnd = -Infinity;
  for (let i = Math.max(0, n - Math.round(period)); i < n; i++) if (score[i] > bestEnd) [bestEnd, t] = [score[i], i];
  const beats: number[] = [];
  while (t >= 0) {
    beats.push(t / fps);
    t = back[t];
  }
  return beats.reverse();
}

export function rmsEnergy(x: Float32Array, hopSec = 0.5): number[] {
  const hop = Math.round(SR * hopSec);
  const out: number[] = [];
  for (let i = 0; i < x.length; i += hop) {
    let s = 0;
    const end = Math.min(x.length, i + hop);
    for (let j = i; j < end; j++) s += x[j] * x[j];
    out.push(Math.sqrt(s / Math.max(1, end - i)));
  }
  const max = Math.max(1e-9, ...out);
  return out.map((v) => +(v / max).toFixed(3));
}

/** Sections from energy changes, snapped to bar lines (every 4 beats). */
export function sections(energy: number[], hopSec: number, downbeats: number[], duration: number): BeatmapTrack['sections'] {
  const smooth = energy.map((_, i) => {
    const a = energy.slice(Math.max(0, i - 3), i + 4);
    return a.reduce((x, y) => x + y, 0) / a.length;
  });
  const at = (t: number) => smooth[Math.min(smooth.length - 1, Math.max(0, Math.round(t / hopSec)))] ?? 0;
  const bars = downbeats.length > 2 ? downbeats : Array.from({ length: Math.ceil(duration / 8) }, (_, i) => i * 8);
  const bounds: number[] = [0];
  for (let i = 1; i < bars.length; i++) {
    const before = at(bars[i] - 2);
    const after = at(bars[i] + 2);
    if (Math.abs(after - before) > 0.18 && bars[i] - bounds[bounds.length - 1] >= 6) bounds.push(bars[i]);
  }
  if (duration - bounds[bounds.length - 1] < 4 && bounds.length > 1) bounds.pop();
  bounds.push(duration);
  const raw = bounds.slice(0, -1).map((s, i) => {
    const e = bounds[i + 1];
    const vals = smooth.slice(Math.floor(s / hopSec), Math.ceil(e / hopSec));
    return { start: +s.toFixed(3), end: +e.toFixed(3), energy: +(vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length)).toFixed(3) };
  });
  const peak = Math.max(...raw.map((r) => r.energy));
  return raw.map((r, i) => {
    let label: BeatmapTrack['sections'][number]['label'];
    if (r.energy >= peak * 0.85) label = 'drop';
    else if (i === 0) label = 'intro';
    else if (i === raw.length - 1) label = 'outro';
    else if (raw[i + 1] && raw[i + 1].energy >= peak * 0.85) label = 'build';
    else label = 'break';
    return { ...r, label };
  });
}

export async function analyzeTrack(file: string, assetId: string): Promise<BeatmapTrack> {
  const x = await decodeMono(file);
  const duration = x.length / SR;
  const env = onsetEnvelope(x);
  const bpm = estimateTempo(env);
  const beats = trackBeats(env, bpm).filter((b) => b <= duration);
  // downbeat phase: the beat offset (0–3) with the most onset energy
  const fps = SR / HOP;
  let phase = 0;
  let bestSum = -1;
  for (let ph = 0; ph < 4; ph++) {
    let s = 0;
    for (let i = ph; i < beats.length; i += 4) s += env[Math.round(beats[i] * fps)] ?? 0;
    if (s > bestSum) [bestSum, phase] = [s, ph];
  }
  const downbeats = beats.filter((_, i) => i % 4 === phase % 4);
  const onsets: number[] = [];
  for (let i = 1; i < env.length - 1; i++) if (env[i] > 0.3 && env[i] >= env[i - 1] && env[i] > env[i + 1]) onsets.push(+(i / fps).toFixed(3));
  const hop = 0.5;
  const energy = rmsEnergy(x, hop);
  return {
    assetId,
    duration: +duration.toFixed(3),
    bpm: +bpm.toFixed(1),
    beats: beats.map((b) => +b.toFixed(3)),
    downbeats: downbeats.map((b) => +b.toFixed(3)),
    onsets: onsets.slice(0, 4000),
    energy: { hop, values: energy },
    sections: sections(energy, hop, downbeats, duration),
    analyzer: 'aiclip-js-v1 (spectral flux + DP beat tracking)',
  };
}
