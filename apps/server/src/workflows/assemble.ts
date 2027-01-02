// Assembly: rough-cut base (continuous dialogue from the EDL) + motion shots laid over their ranges +
// BGM per audio_plan (fades, ducking, planned silences) + shot SFX + subtitles. Draft = 720p review copy,
// final = full resolution with loudness normalisation (slice 4).
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CaptionsFileSchema, DIRS, FILES, frameToSec, PreviewManifestSchema, type PreviewManifest, type Shot, type Timeline } from '@aiclip/core';
import { ffmpeg } from '../bin';
import { nowIso, readJsonIf, writeJsonVersioned } from '../fsutil';
import { exportClips, loudness, subtitlesFilter } from '../media';
import type { ProjectHandle } from '../projects';
import { loadSettings } from '../settings';
import { loadMusic } from './music';
import { shotGenerateHandler } from './motion';
import { loadPlan, readTimeline, toSrt } from './roughcut';
import type { Services } from './services';
import { loadShotPlan } from './storyboard';

export const previewDir = (h: ProjectHandle) => join(h.root, DIRS.review, 'full_preview');

export function listPreviews(h: ProjectHandle): PreviewManifest[] {
  const dir = previewDir(h);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^preview_v\d+\.json$/.test(f))
    .map((f) => readJsonIf(join(dir, f), PreviewManifestSchema))
    .filter((x): x is PreviewManifest => Boolean(x))
    .sort((a, b) => Number(a.version.slice(1)) - Number(b.version.slice(1)));
}
export const latestPreview = (h: ProjectHandle) => listPreviews(h).at(-1) ?? null;

export interface AssembleOptions {
  quality: 'draft' | 'final';
  /** shotId → absolute mp4 of the motion layer (full frame), for shots that are not plain speaker shots */
  motionFiles: Map<string, string>;
  outName: string;
  burnSubtitles: boolean;
  onProgress?: (p: number, label: string) => void;
}

export async function assemble(s: Services, h: ProjectHandle, o: AssembleOptions): Promise<{ file: string; srt: string; manifestShots: PreviewManifest['shots']; tl: Timeline; audio: PreviewManifest['audio'] }> {
  const tl = readTimeline(h);
  if (!tl) throw new Error('请先锁定粗剪');
  const plan = loadShotPlan(h);
  const shots: Shot[] = plan?.shots ?? [];
  const assets = s.projects.assets(h).assets;
  const draft = o.quality === 'draft';
  const scale = draft ? 720 / Math.min(tl.width, tl.height) : 1;
  const W = Math.round((tl.width * scale) / 2) * 2;
  const H = Math.round((tl.height * scale) / 2) * 2;
  const outDir = o.quality === 'draft' ? previewDir(h) : join(h.root, DIRS.final);
  mkdirSync(outDir, { recursive: true });
  const temp = join(h.root, DIRS.temp, `assemble_${Date.now()}`);
  mkdirSync(temp, { recursive: true });

  // 1. base: dialogue edit (video + audio) from the locked timeline
  o.onProgress?.(0, '拼接口播底片');
  const base = join(temp, 'base.mp4');
  const clips = tl.tracks.find((t) => t.id === 'a_roll')!.clips.map((c) => {
    const a = assets.find((x) => x.id === c.assetId)!;
    return { file: s.projects.abs(h, draft && a.proxyPath ? a.proxyPath : a.path), start: frameToSec(c.srcInFrame, tl.fps), end: frameToSec(c.srcOutFrame, tl.fps), hasAudio: a.probe.hasAudio, hasVideo: a.probe.hasVideo };
  });
  await exportClips(clips, base, { width: W, height: H, fps: tl.fps, crossfadeMs: loadPlan(h)?.settings.crossfadeMs ?? 10, crf: draft ? 16 : 12, preset: 'veryfast', tempDir: join(temp, 'clips'), onProgress: (p) => o.onProgress?.(p * 0.4, '拼接口播底片') });

  // 2. one pass: overlays + audio mix + subtitles
  const inputs: string[] = ['-i', base];
  const vf: string[] = [];
  const af: string[] = [];
  let v = '[0:v]';
  let n = 1;
  const motionShots = shots.filter((x) => o.motionFiles.has(x.id));
  for (const sh of motionShots) {
    inputs.push('-i', o.motionFiles.get(sh.id)!);
    const a = frameToSec(sh.startFrame, tl.fps);
    const b = frameToSec(sh.endFrame, tl.fps);
    vf.push(`[${n}:v]scale=${W}:${H},setsar=1,setpts=PTS-STARTPTS+${a.toFixed(3)}/TB[m${n}]`);
    vf.push(`${v}[m${n}]overlay=eof_action=pass:enable='between(t,${a.toFixed(3)},${(b - 0.001).toFixed(3)})'[v${n}]`);
    v = `[v${n}]`;
    n++;
  }
  // subtitles
  const captions = readJsonIf(join(h.root, FILES.captions), CaptionsFileSchema)?.captions ?? [];
  const srtName = `${o.outName}.srt`;
  writeFileSync(join(outDir, srtName), toSrt(captions, tl.fps, s.projects.read(h).subtitleStyle.punctuation), 'utf8');
  if (o.burnSubtitles && captions.length) {
    vf.push(`${v}${subtitlesFilter(srtName, s.projects.read(h).subtitleStyle, loadSettings().defaults.subtitleFont)}[vout]`);
  } else vf.push(`${v}null[vout]`);

  // audio: dialogue + BGM cues + SFX
  const fmt = 'aformat=sample_rates=48000:channel_layouts=stereo';
  const { audioPlan } = loadMusic(h);
  const cues = (audioPlan?.bgm ?? []).filter((c) => assets.some((a) => a.id === c.assetId));
  const sfx = shots.flatMap((sh) => sh.sfx.map((x) => ({ ...x, at: frameToSec(sh.startFrame + x.offsetFrames, tl.fps) }))).filter((x) => existsSync(join(h.root, x.file)));
  const duckedIdx = cues.map((c, i) => (c.duck ? i : -1)).filter((i) => i >= 0);
  af.push(duckedIdx.length ? `[0:a]${fmt},asplit=${duckedIdx.length + 1}[dlg]${duckedIdx.map((i) => `[sc${i}]`).join('')}` : `[0:a]${fmt}[dlg]`);
  const mixIn = ['[dlg]'];
  cues.forEach((c, i) => {
    const a = assets.find((x) => x.id === c.assetId)!;
    const len = c.srcOut - c.srcIn;
    inputs.push('-ss', c.srcIn.toFixed(3), '-t', len.toFixed(3), '-i', s.projects.abs(h, a.path));
    const start = frameToSec(c.tlStartFrame, tl.fps);
    const mutes = (audioPlan?.silences ?? []).map((m) => `,volume=enable='between(t,${frameToSec(m.startFrame, tl.fps).toFixed(3)},${frameToSec(m.endFrame, tl.fps).toFixed(3)})':volume=0`).join('');
    af.push(`[${n}:a]${fmt},volume=${c.gainDb}dB,afade=t=in:d=${(c.fadeInMs / 1000).toFixed(2)},afade=t=out:st=${Math.max(0, len - c.fadeOutMs / 1000).toFixed(2)}:d=${(c.fadeOutMs / 1000).toFixed(2)},adelay=delays=${Math.round(start * 1000)}:all=1${mutes}[bg${i}]`);
    if (c.duck) {
      af.push(`[bg${i}][sc${i}]sidechaincompress=threshold=0.02:ratio=10:attack=15:release=350[bgd${i}]`);
      mixIn.push(`[bgd${i}]`);
    } else mixIn.push(`[bg${i}]`);
    n++;
  });
  sfx.forEach((x, i) => {
    inputs.push('-i', join(h.root, x.file));
    af.push(`[${n}:a]${fmt},volume=${x.gainDb}dB,adelay=delays=${Math.round(x.at * 1000)}:all=1[sfx${i}]`);
    mixIn.push(`[sfx${i}]`);
    n++;
  });
  const master = draft ? 'alimiter=limit=0.89' : 'loudnorm=I=-16:TP=-1.5:LRA=11';
  af.push(`${mixIn.join('')}amix=inputs=${mixIn.length}:normalize=0:duration=first,${master},${fmt}[aout]`);
  const graph = [...vf, ...af];
  const script = join(temp, 'graph.txt');
  writeFileSync(script, graph.join(';\n'));
  const file = join(outDir, `${o.outName}.mp4`);
  o.onProgress?.(0.4, draft ? '合成审片版' : '合成成片');
  const res = await ffmpeg(
    ['-y', ...inputs, '-/filter_complex', script, '-map', '[vout]', '-map', '[aout]', '-c:v', 'libx264', '-preset', draft ? 'veryfast' : 'medium', '-crf', draft ? '24' : String(loadSettings().render.finalCrf ?? 18), '-pix_fmt', 'yuv420p', '-r', String(tl.fps), '-c:a', 'aac', '-b:a', draft ? '160k' : '256k', '-ar', '48000', '-movflags', '+faststart', '-t', frameToSec(tl.durationFrames, tl.fps).toFixed(3), file],
    { cwd: outDir, durationSec: frameToSec(tl.durationFrames, tl.fps), onProgress: (p) => o.onProgress?.(0.4 + p * 0.55, draft ? '合成审片版' : '合成成片') },
  );
  if (res.code !== 0) throw new Error(`assembly failed: ${res.stderr.slice(-800)}`);
  const lu = await loudness(file);
  return {
    file,
    srt: join(outDir, srtName),
    tl,
    manifestShots: shots.map((x) => ({ id: x.id, startFrame: x.startFrame, endFrame: x.endFrame, revision: x.revision, motion: o.motionFiles.has(x.id) })),
    audio: { bgm: cues.length > 0, loudnorm: !draft, integratedLufs: Number.isFinite(lu.integrated) ? lu.integrated : undefined, truePeakDb: Number.isFinite(lu.truePeak) ? lu.truePeak : undefined },
  };
}

export function previewAssembleHandler(s: Services) {
  return async (ctx: import('../jobs').JobContext) => {
    const h = s.projects.get(ctx.project.id);
    // shots placed or re-timed on the timeline since their last render get rendered first
    const stale = (loadShotPlan(h)?.shots ?? []).filter((x) => !x.locked && (x.effectId || x.customComponent) && x.visualType !== 'speaker' && (!x.preview || x.status === 'planned' || !existsSync(join(h.root, x.preview.path))));
    if (stale.length) {
      ctx.log(`先渲染 ${stale.length} 个还没有预览（或时长已改）的镜头：${stale.map((x) => x.id).join('、')}`);
      await shotGenerateHandler(s)({ ...ctx, params: { shotIds: stale.map((x) => x.id) }, progress: (p: number, l?: string) => ctx.progress(p * 0.5, l) });
    }
    const plan = loadShotPlan(h);
    const motionFiles = new Map<string, string>();
    for (const sh of plan?.shots ?? []) if (sh.preview && sh.visualType !== 'speaker' && existsSync(join(h.root, sh.preview.path))) motionFiles.set(sh.id, join(h.root, sh.preview.path));
    const version = `v${(latestPreview(h) ? Number(latestPreview(h)!.version.slice(1)) : 0) + 1}`;
    const name = `preview_${version}`;
    const r = await assemble(s, h, { quality: 'draft', motionFiles, outName: name, burnSubtitles: ctx.params.burnSubtitles !== false, onProgress: (p, l) => ctx.progress(p, l) });
    const rel = (p: string) => p.slice(h.root.length + 1).replace(/\\/g, '/');
    const manifest: PreviewManifest = { version, quality: 'draft', file: rel(r.file), srt: rel(r.srt), timelineVersion: r.tl.version, durationFrames: r.tl.durationFrames, fps: r.tl.fps, shots: r.manifestShots, audio: r.audio, createdAt: nowIso() };
    writeJsonVersioned(h.root, `${DIRS.review}/full_preview/${name}.json`, PreviewManifestSchema, manifest);
    s.projects.update(h, (p) => void (p.stage = ['generating', 'storyboard', 'music'].includes(p.stage) ? 'reviewing' : p.stage));
    return { artifacts: [manifest.file], message: `审片版 ${version}：${motionFiles.size} 个动效镜头，${r.audio.bgm ? '含背景音乐' : '无背景音乐'}，响度 ${r.audio.integratedLufs?.toFixed(1) ?? '?'} LUFS` };
  };
}
