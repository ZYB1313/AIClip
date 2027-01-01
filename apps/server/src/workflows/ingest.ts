// ingest: proxy, poster, filmstrip, waveform peaks and silence map for every imported asset.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DIRS } from '@aiclip/core';
import type { JobContext } from '../jobs';
import { detectSilence, makeFilmstrip, makePeaks, makePoster, makeProxy } from '../media';
import { toRel } from '../fsutil';
import type { Services } from './services';

export function ingestHandler(s: Services) {
  return async (ctx: JobContext) => {
    const h = s.projects.get(ctx.project.id);
    const project = s.projects.read(h);
    const ids = (ctx.params.assetIds as string[] | undefined) ?? s.projects.assets(h).assets.map((a) => a.id);
    const proxies = join(h.root, DIRS.aroll, 'proxies');
    mkdirSync(proxies, { recursive: true });
    const artifacts: string[] = [];
    for (let i = 0; i < ids.length; i++) {
      const asset = s.projects.assets(h).assets.find((a) => a.id === ids[i]);
      if (!asset) continue;
      const src = s.projects.abs(h, asset.path);
      const step = (x: number, m: string) => ctx.progress((i + x) / ids.length, `${asset.originalName}：${m}`);
      const p = asset.probe;
      const isVideo = p.hasVideo && p.duration > 0;
      const out: Record<string, string | number | { start: number; end: number }[]> = {};
      if (isVideo && ['aroll', 'broll', 'ref'].includes(asset.kind)) {
        ctx.log(`${asset.originalName}: ${p.width}x${p.height} ${p.fps}fps ${p.videoCodec}${p.vfr ? ' (variable frame rate → normalised)' : ''}`);
        const proxy = join(proxies, `${asset.id}.mp4`);
        await makeProxy(src, proxy, p, project.fps, (x) => step(x * 0.7, '生成代理文件'));
        out.proxyPath = toRel(h.root, proxy);
        const poster = join(proxies, `${asset.id}.poster.jpg`);
        await makePoster(proxy, poster, p);
        out.posterPath = toRel(h.root, poster);
        const strip = join(proxies, `${asset.id}.strip.jpg`);
        out.filmstripFrames = await makeFilmstrip(proxy, strip, p);
        out.filmstripPath = toRel(h.root, strip);
        step(0.8, '缩略图');
      } else if (asset.kind === 'aroll' && p.hasAudio) {
        // voice-only recording: an audio proxy (AAC in MP4) lets the rough-cut player and drafts use it like footage
        const proxy = join(proxies, `${asset.id}.mp4`);
        await makeProxy(src, proxy, p, project.fps, (x) => step(x * 0.5, '生成音频代理'));
        out.proxyPath = toRel(h.root, proxy);
      } else if (!p.hasAudio && asset.kind !== 'bgm' && asset.kind !== 'sfx') {
        const poster = join(proxies, `${asset.id}.poster.jpg`);
        await makePoster(src, poster, { ...p, duration: 0 });
        out.posterPath = toRel(h.root, poster);
      }
      if (p.hasAudio) {
        const peaks = join(proxies, `${asset.id}.peaks.json`);
        await makePeaks(src, peaks);
        out.peaksPath = toRel(h.root, peaks);
        if (asset.kind === 'aroll') {
          out.silences = await detectSilence(src);
          ctx.log(`${asset.originalName}: ${(out.silences as unknown[]).length} silent ranges`);
        }
        step(0.95, '波形与静音检测');
      }
      s.projects.updateAsset(h, asset.id, (a) => Object.assign(a, out));
      artifacts.push(...(Object.values(out).filter((v) => typeof v === 'string') as string[]));
    }
    // New project flow (plan §2.3 A): after ingest, start transcription automatically.
    const hasAroll = s.projects.assets(h).assets.some((a) => ids.includes(a.id) && a.kind === 'aroll' && a.probe.hasAudio);
    if (ctx.params.autoTranscribe && hasAroll) s.queue.enqueue(ctx.project, 'transcribe', {});
    return { artifacts, message: `已处理 ${ids.length} 个素材` };
  };
}
