// MediaService: every FFmpeg/ffprobe operation the workflows use.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { SubtitleStyleSchema, type Probe, type SubtitleStyle } from '@aiclip/core';
import { ffmpeg, ffmpegPath, ffprobeJson, run } from './bin';
import { fontsDir } from './env';

export async function probe(file: string): Promise<Probe> {
  const j = await ffprobeJson(file);
  const v = (j.streams ?? []).find((s: any) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1);
  const a = (j.streams ?? []).find((s: any) => s.codec_type === 'audio');
  const rate = (r?: string) => {
    if (!r) return undefined;
    const [n, d] = r.split('/').map(Number);
    return d ? n / d : n;
  };
  const avg = rate(v?.avg_frame_rate);
  const real = rate(v?.r_frame_rate);
  const rotation = Number(v?.side_data_list?.find((s: any) => s.rotation !== undefined)?.rotation ?? v?.tags?.rotate ?? 0);
  let width = v?.width as number | undefined;
  let height = v?.height as number | undefined;
  if (width && height && Math.abs(rotation) % 180 === 90) [width, height] = [height, width];
  return {
    duration: Number(j.format?.duration ?? v?.duration ?? a?.duration ?? 0),
    hasVideo: Boolean(v),
    hasAudio: Boolean(a),
    width,
    height,
    fps: avg && Number.isFinite(avg) ? +avg.toFixed(3) : undefined,
    vfr: avg && real ? Math.abs(avg - real) > 0.5 : undefined,
    videoCodec: v?.codec_name,
    audioCodec: a?.codec_name,
    sampleRate: a ? Number(a.sample_rate) : undefined,
    rotation: rotation || undefined,
  };
}

/** Scale so the short side is `short` px, keeping aspect ratio (even dimensions). */
const shortSide = (short: number) => `scale='if(gt(iw,ih),-2,${short})':'if(gt(iw,ih),${short},-2)'`;

/**
 * 720p proxy: H.264, constant frame rate at the project fps, short GOP (frame-accurate browser seeking),
 * faststart, AAC 48 kHz stereo (PREFLIGHT R8).
 */
export async function makeProxy(src: string, dest: string, p: Probe, fps: number, onProgress?: (x: number) => void): Promise<void> {
  mkdirSync(dirname(dest), { recursive: true });
  const args = ['-i', src];
  if (p.hasVideo) args.push('-map', '0:v:0', '-vf', `${shortSide(720)},fps=${fps},format=yuv420p`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-g', String(fps / 2), '-keyint_min', String(fps / 2), '-sc_threshold', '0', '-bf', '0');
  if (p.hasAudio) args.push('-map', '0:a:0', '-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-ar', '48000');
  args.push('-movflags', '+faststart', dest);
  await ffmpeg(args, { durationSec: p.duration, onProgress });
}

export async function makePoster(src: string, dest: string, p: Probe): Promise<void> {
  await ffmpeg(['-ss', String(Math.min(p.duration * 0.1, 3)), '-i', src, '-frames:v', '1', '-vf', shortSide(360), '-q:v', '4', dest]);
}

/** One horizontal sprite of `count` evenly spaced 160px-tall thumbnails, for the timeline. */
export async function makeFilmstrip(src: string, dest: string, p: Probe, count = 24): Promise<number> {
  const n = Math.max(1, Math.min(count, Math.floor(p.duration)));
  await ffmpeg(['-i', src, '-vf', `fps=${n}/${Math.max(p.duration, 0.1).toFixed(3)},scale=-2:90,tile=${n}x1`, '-frames:v', '1', '-q:v', '5', dest]);
  return n;
}

/** Waveform peaks at 100 buckets/second (0–255), from 8 kHz mono PCM. */
export async function makePeaks(src: string, dest: string): Promise<void> {
  const res = await run(ffmpegPath(), ['-hide_banner', '-nostdin', '-i', src, '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', '-']);
  if (res.code !== 0) throw new Error(`peaks: ${res.stderr.slice(-300)}`);
  const pcm = new Int16Array(res.stdout.buffer, res.stdout.byteOffset, Math.floor(res.stdout.byteLength / 2));
  const per = 80;
  const peaks: number[] = [];
  for (let i = 0; i < pcm.length; i += per) {
    let m = 0;
    for (let j = i; j < Math.min(i + per, pcm.length); j++) m = Math.max(m, Math.abs(pcm[j]));
    peaks.push(Math.round(Math.sqrt(m / 32768) * 255));
  }
  writeFileSync(dest, JSON.stringify({ rate: 100, peaks }));
}

export async function detectSilence(src: string, noiseDb = -35, minSec = 0.3): Promise<{ start: number; end: number }[]> {
  const res = await run(ffmpegPath(), ['-hide_banner', '-nostdin', '-i', src, '-vn', '-af', `silencedetect=noise=${noiseDb}dB:d=${minSec}`, '-f', 'null', '-']);
  const out: { start: number; end: number }[] = [];
  let start: number | null = null;
  for (const line of res.stderr.split(/\r?\n/)) {
    const s = line.match(/silence_start: (-?[\d.]+)/);
    const e = line.match(/silence_end: ([\d.]+)/);
    if (s) start = Math.max(0, Number(s[1]));
    if (e && start !== null) {
      out.push({ start, end: Number(e[1]) });
      start = null;
    }
  }
  return out;
}

/** 16 kHz mono FLAC for speech-to-text (small, lossless). */
/** 16 kHz mono speech audio; `minSec` pads a very short piece with silence (some providers reject tiny files). */
export async function extractSpeechAudio(src: string, dest: string, range?: { start: number; end: number }, format: 'flac' | 'wav' | 'mp3' = 'flac', minSec = 0): Promise<void> {
  const args = range ? ['-ss', String(range.start), '-to', String(range.end), '-i', src] : ['-i', src];
  const codec = format === 'wav' ? ['-c:a', 'pcm_s16le', '-f', 'wav'] : format === 'mp3' ? ['-c:a', 'libmp3lame', '-b:a', '64k'] : ['-c:a', 'flac'];
  const pad = minSec > 0 ? ['-af', `apad=whole_dur=${minSec}`] : [];
  // -map_metadata -1 / -bitexact: a plain RIFF header without a LIST chunk (strict parsers choke on it)
  await ffmpeg([...args, '-vn', '-ac', '1', '-ar', '16000', ...pad, '-map_metadata', '-1', '-bitexact', ...codec, '-y', dest]);
}

export interface ExportClip {
  file: string; // absolute source path
  start: number; // seconds
  end: number;
  hasAudio: boolean;
  hasVideo: boolean;
}

export interface ExportOptions {
  width: number;
  height: number;
  fps: number;
  crossfadeMs: number;
  /** burn subtitles from this SRT (file name relative to the output folder) */
  burnSrt?: string;
  fontName?: string;
  subtitleStyle?: Partial<SubtitleStyle>;
  crf?: number;
  preset?: string;
  onProgress?: (p: number) => void;
  tempDir: string;
}

const BATCH = 40;

/**
 * Concatenate source ranges into one H.264/AAC file. Each clip is its own input (accurate seek),
 * normalised to the project size/fps, with short audio fades at every cut to avoid clicks.
 * Long edits are rendered in batches and joined losslessly.
 */
export async function exportClips(clips: ExportClip[], out: string, o: ExportOptions): Promise<void> {
  if (!clips.length) throw new Error('nothing to export: the edit is empty');
  mkdirSync(dirname(out), { recursive: true });
  mkdirSync(o.tempDir, { recursive: true });
  const total = clips.reduce((s, c) => s + (c.end - c.start), 0);
  if (clips.length <= BATCH) {
    await renderBatch(clips, out, o, total, 0, total, o.burnSrt);
    return;
  }
  // Batches without subtitles, then concat + burn in one final pass.
  const parts: string[] = [];
  let done = 0;
  for (let i = 0; i < clips.length; i += BATCH) {
    const chunk = clips.slice(i, i + BATCH);
    const part = join(o.tempDir, `part_${String(parts.length).padStart(3, '0')}.mp4`);
    const len = chunk.reduce((s, c) => s + (c.end - c.start), 0);
    await renderBatch(chunk, part, { ...o, crf: 14, preset: 'veryfast' }, total * 2, done, len, undefined);
    done += len;
    parts.push(part);
  }
  const list = join(o.tempDir, 'parts.txt');
  writeFileSync(list, parts.map((p) => `file '${basename(p)}'`).join('\n'));
  const vf = o.burnSrt ? ['-vf', subtitlesFilter(o.burnSrt, o.subtitleStyle, o.fontName)] : [];
  await ffmpeg(['-f', 'concat', '-safe', '0', '-i', list, ...vf, '-c:v', 'libx264', '-preset', o.preset ?? 'medium', '-crf', String(o.crf ?? 20), '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', out], {
    cwd: o.burnSrt ? dirname(out) : o.tempDir,
    durationSec: total,
    onProgress: (p) => o.onProgress?.(0.5 + p / 2),
  });
}

function escapeFilterValue(v: string): string {
  return v.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

/** "#RRGGBB" + opacity → ASS "&HAABBGGRR" (AA: 00 opaque … FF transparent) */
const assColor = (hex: string, opacity = 1) => {
  const h = hex.replace('#', '');
  const a = Math.round((1 - Math.max(0, Math.min(1, opacity))) * 255);
  const p = (n: number) => n.toString(16).toUpperCase().padStart(2, '0');
  return `&H${p(a)}${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}`.toUpperCase();
};

/** ASS force_style for a project's subtitle look (sizes in the 288-line script space libass uses for SRT). */
export function subtitleForceStyle(style: Partial<SubtitleStyle> | string | undefined, defaultFont = 'Microsoft YaHei'): string {
  const st = SubtitleStyleSchema.parse(typeof style === 'string' ? { fontName: style } : (style ?? {}));
  const font = (st.fontName || defaultFont).replace(/[,']/g, ' ');
  // libass reads force_style Alignment for SRT with the legacy SSA numbering: 2 bottom, 6 top, 10 middle (centred)
  const align = st.position === 'top' ? 6 : st.position === 'middle' ? 10 : 2;
  const parts = [`FontName=${font}`, `FontSize=${st.fontSize}`, `Bold=${st.bold ? -1 : 0}`, `PrimaryColour=${assColor(st.color)}`, `Alignment=${align}`, `MarginV=${st.marginV}`, 'Shadow=0'];
  if (st.box) parts.push('BorderStyle=3', `OutlineColour=${assColor(st.boxColor, st.boxOpacity)}`, `BackColour=${assColor(st.boxColor, st.boxOpacity)}`, 'Outline=1');
  else parts.push('BorderStyle=1', `OutlineColour=${assColor(st.outlineColor, 0.9)}`, `Outline=${st.outline}`);
  return parts.join(',');
}

export function subtitlesFilter(srtName: string, style?: Partial<SubtitleStyle> | string, defaultFont?: string): string {
  const forced = subtitleForceStyle(style, defaultFont);
  return `subtitles=filename='${escapeFilterValue(srtName)}':fontsdir='${escapeFilterValue(fontsDir())}':force_style='${forced}'`;
}

async function renderBatch(clips: ExportClip[], out: string, o: ExportOptions, progressTotal: number, progressBase: number, _len: number, burnSrt?: string) {
  const args: string[] = [];
  const filters: string[] = [];
  const fade = o.crossfadeMs / 1000;
  clips.forEach((c, i) => {
    args.push('-ss', c.start.toFixed(3), '-t', (c.end - c.start).toFixed(3), '-i', c.file);
    const d = c.end - c.start;
    if (c.hasVideo) filters.push(`[${i}:v:0]scale=${o.width}:${o.height}:force_original_aspect_ratio=decrease,pad=${o.width}:${o.height}:(ow-iw)/2:(oh-ih)/2:color=black,fps=${o.fps},setsar=1,format=yuv420p,trim=duration=${d.toFixed(3)},setpts=PTS-STARTPTS[v${i}]`);
    else filters.push(`color=c=black:s=${o.width}x${o.height}:r=${o.fps}:d=${d.toFixed(3)},format=yuv420p[v${i}]`);
    const fades = fade > 0 && d > fade * 4 ? `,afade=t=in:d=${fade},afade=t=out:st=${(d - fade).toFixed(3)}:d=${fade}` : '';
    if (c.hasAudio) filters.push(`[${i}:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=duration=${d.toFixed(3)},asetpts=PTS-STARTPTS${fades}[a${i}]`);
    else filters.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${d.toFixed(3)}[a${i}]`);
  });
  const ins = clips.map((_, i) => `[v${i}][a${i}]`).join('');
  filters.push(`${ins}concat=n=${clips.length}:v=1:a=1[vc][ac]`);
  let vOut = '[vc]';
  if (burnSrt) {
    filters.push(`[vc]${subtitlesFilter(burnSrt, o.subtitleStyle, o.fontName)}[vs]`);
    vOut = '[vs]';
  }
  const script = join(o.tempDir, `filter_${basename(out)}.txt`);
  writeFileSync(script, filters.join(';\n'));
  args.push('-/filter_complex', script, '-map', vOut, '-map', '[ac]', '-c:v', 'libx264', '-preset', o.preset ?? 'medium', '-crf', String(o.crf ?? 20), '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out);
  await ffmpeg(args, {
    cwd: burnSrt ? dirname(out) : o.tempDir,
    durationSec: progressTotal,
    onProgress: (p) => o.onProgress?.(Math.min(1, progressBase / progressTotal + p)),
  });
}

/** Integrated loudness (LUFS) and true peak (dBTP) via ebur128. */
export async function loudness(file: string): Promise<{ integrated: number; truePeak: number; lra: number }> {
  const r = await run(ffmpegPath(), ['-hide_banner', '-nostdin', '-i', file, '-vn', '-af', 'ebur128=peak=true', '-f', 'null', '-']);
  const tail = r.stderr.slice(r.stderr.lastIndexOf('Summary:'));
  const num = (re: RegExp) => Number(tail.match(re)?.[1] ?? NaN);
  return { integrated: num(/I:\s+(-?[\d.]+) LUFS/), truePeak: num(/Peak:\s+(-?[\d.]+|-inf) dBFS/), lra: num(/LRA:\s+(-?[\d.]+) LU/) };
}

/** Ranges (seconds) of black video. */
export async function detectBlack(file: string, minSec = 0.3): Promise<{ start: number; end: number }[]> {
  const r = await run(ffmpegPath(), ['-hide_banner', '-nostdin', '-i', file, '-an', '-vf', `blackdetect=d=${minSec}:pix_th=0.10`, '-f', 'null', '-']);
  return [...r.stderr.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)].map((m) => ({ start: +m[1], end: +m[2] }));
}

/**
 * Picture changes (seconds): FFmpeg scene score on a small, 6 fps copy of the stream — runs locally, no model.
 * Cuts closer than `minGap` to the previous one are dropped (flashes, fast pans).
 */
export async function detectCuts(file: string, threshold = 0.32, minGap = 0.8): Promise<number[]> {
  const r = await run(ffmpegPath(), ['-hide_banner', '-nostdin', '-i', file, '-an', '-sn', '-vf', `fps=6,scale=240:-2,select='gt(scene,${threshold})',showinfo`, '-f', 'null', '-']);
  const out: number[] = [];
  for (const m of r.stderr.matchAll(/pts_time:([\d.]+)/g)) {
    const t = Math.round(+m[1] * 100) / 100;
    if (!out.length || t - out[out.length - 1] >= minGap) out.push(t);
  }
  return out;
}

/** Ranges (seconds) where the picture does not change. */
export async function detectFreeze(file: string, minSec = 1.5): Promise<{ start: number; end: number }[]> {
  const r = await run(ffmpegPath(), ['-hide_banner', '-nostdin', '-i', file, '-an', '-vf', `freezedetect=n=-55dB:d=${minSec}`, '-f', 'null', '-']);
  const starts = [...r.stderr.matchAll(/freeze_start: ([\d.]+)/g)].map((m) => +m[1]);
  const ends = [...r.stderr.matchAll(/freeze_end: ([\d.]+)/g)].map((m) => +m[1]);
  return starts.map((s, i) => ({ start: s, end: ends[i] ?? Infinity }));
}

/** Decode an image to RGBA pixels (ffmpeg) — used for layout measurements on rendered layers. */
export async function readRgba(file: string): Promise<{ width: number; height: number; data: Buffer }> {
  const p = await ffprobeJson(file);
  const v = p.streams.find((x: { codec_type: string }) => x.codec_type === 'video');
  const r = await run(ffmpegPath(), ['-hide_banner', '-nostdin', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-']);
  return { width: v.width, height: v.height, data: r.stdout };
}

/** Bounding box of pixels with alpha above a threshold, or null when fully transparent. */
export function alphaBox(img: { width: number; height: number; data: Buffer }, threshold = 24): { x: number; y: number; w: number; h: number } | null {
  let x0 = img.width;
  let y0 = img.height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      if (img.data[(y * img.width + x) * 4 + 3] > threshold) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** Tile same-aspect images into one contact sheet (cols per row) with ASCII labels and an optional safe-area box. */
export async function contactSheet(images: string[], out: string, o: { cols: number; tileW: number; labels?: string[]; safe?: { x: number; y: number } }): Promise<void> {
  mkdirSync(dirname(out), { recursive: true });
  const first = (await ffprobeJson(images[0])).streams[0];
  const tileH = Math.round((o.tileW * first.height) / first.width / 2) * 2;
  const font = ['C:/Windows/Fonts/arial.ttf', 'C:/Windows/Fonts/segoeui.ttf'].find((f) => existsSync(f));
  const parts = images.map((_, i) => {
    let f = `[${i}:v]scale=${o.tileW}:${tileH}`;
    if (o.safe) f += `,drawbox=x=${Math.round(o.tileW * o.safe.x)}:y=${Math.round(tileH * o.safe.y)}:w=${Math.round(o.tileW * (1 - 2 * o.safe.x))}:h=${Math.round(tileH * (1 - 2 * o.safe.y))}:color=yellow@0.7:t=2`;
    const label = o.labels?.[i]?.replace(/[^\w .\-]/g, ' ');
    if (label && font) f += `,drawtext=fontfile='${font.replace(':', '\\:')}':text='${label}':x=8:y=8:fontsize=${Math.round(tileH / 14)}:fontcolor=white:box=1:boxcolor=black@0.65:boxborderw=4`;
    return `${f}[t${i}]`;
  });
  const layout = images.map((_, i) => `${(i % o.cols) * o.tileW}_${Math.floor(i / o.cols) * tileH}`).join('|');
  const filter = images.length === 1 ? parts[0].replace(/\[t0\]$/, '') : `${parts.join(';')};${images.map((_, i) => `[t${i}]`).join('')}xstack=inputs=${images.length}:layout=${layout}:fill=black`;
  const r = await run(ffmpegPath(), ['-hide_banner', '-nostdin', '-y', ...images.flatMap((f) => ['-i', f]), '-filter_complex', filter, '-frames:v', '1', '-q:v', '3', out]);
  if (r.code !== 0) throw new Error(`contact sheet failed: ${r.stderr.slice(-400)}`);
}

/** Grab a frame at a time (seconds) as JPEG. */
export async function grabFrame(file: string, sec: number, out: string, width = 640): Promise<void> {
  mkdirSync(dirname(out), { recursive: true });
  const r = await run(ffmpegPath(), ['-hide_banner', '-nostdin', '-y', '-ss', sec.toFixed(3), '-i', file, '-frames:v', '1', '-vf', `scale=${width}:-2`, '-q:v', '3', out]);
  if (r.code !== 0) throw new Error(`frame grab failed: ${r.stderr.slice(-300)}`);
}
