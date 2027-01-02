// Compare the FFmpeg fast path with the Remotion templates: the same shots both ways, SSIM per case.
// Usage: tsx scripts/check-fastshot.ts <work dir with fmedia/ (portrait.mp4, wide.mp4, still43.png) and fproj/06-动效工程/remotion/src>
import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { join } from 'node:path';
import { renderFast, type FastPiece } from '../apps/server/src/fastshot';
import { bundleProject, renderShot, SharedBrowser } from '../apps/server/src/render';
import { ffmpeg } from '../apps/server/src/bin';

const S = process.argv[2];
const M = join(S, 'fmedia');
const OUT = join(S, 'fout');

const srv = createServer((req, res) => {
  const f = join(M, decodeURIComponent((req.url ?? '/').split('?')[0].slice(1)));
  try {
    const st = statSync(f);
    const range = req.headers.range?.match(/bytes=(\d+)-(\d*)/);
    const type = f.endsWith('.png') ? 'image/png' : 'video/mp4';
    if (range) {
      const a = Number(range[1]);
      const b = range[2] ? Number(range[2]) : st.size - 1;
      res.writeHead(206, { 'content-type': type, 'content-range': `bytes ${a}-${b}/${st.size}`, 'accept-ranges': 'bytes', 'content-length': b - a + 1 });
      createReadStream(f, { start: a, end: b }).pipe(res);
    } else {
      res.writeHead(200, { 'content-type': type, 'content-length': st.size, 'accept-ranges': 'bytes' });
      createReadStream(f).pipe(res);
    }
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
const port = (srv.address() as { port: number }).port;
const url = (n: string) => `http://127.0.0.1:${port}/${n}`;
const media = (n: string, dur: number) => ({ src: url(n), kind: n.endsWith('.png') ? 'image' : 'video', durationSec: dur });

const serveUrl = await bundleProject(join(S, 'fproj'), undefined, (m) => console.log(m));

const W = 1920, H = 1080, fps = 30, scale = 1 / 3;
type Case = { name: string; frames: number; effectId: string; params: Record<string, unknown>; pieces: FastPiece[]; compound?: boolean };
const f = (n: string) => join(M, n);
const cases: Case[] = [
  { name: 'video-cover', frames: 60, effectId: 'broll-full', params: { media: media('portrait.mp4', 8), move: 'none', fit: 'cover', mediaStart: 1 }, pieces: [{ file: f('portrait.mp4'), still: false, from: 1, frames: 60, fit: 'cover', move: 'none' }] },
  { name: 'video-contain', frames: 60, effectId: 'broll-full', params: { media: media('portrait.mp4', 8), move: 'none', fit: 'contain', mediaStart: 2 }, pieces: [{ file: f('portrait.mp4'), still: false, from: 2, frames: 60, fit: 'contain', move: 'none' }] },
  { name: 'video-past-end', frames: 60, effectId: 'broll-full', params: { media: media('wide.mp4', 8), move: 'none', fit: 'cover', mediaStart: 7 }, pieces: [{ file: f('wide.mp4'), still: false, from: 7, frames: 60, fit: 'cover', move: 'none' }] },
  { name: 'still-push', frames: 75, effectId: 'broll-full', params: { media: media('still43.png', 0), move: 'push-in', fit: 'cover' }, pieces: [{ file: f('still43.png'), still: true, from: 0, frames: 75, fit: 'cover', move: 'push-in' }] },
  { name: 'still-pan-contain', frames: 75, effectId: 'broll-full', params: { media: media('still43.png', 0), move: 'pan-left', fit: 'contain' }, pieces: [{ file: f('still43.png'), still: true, from: 0, frames: 75, fit: 'contain', move: 'pan-left' }] },
  {
    name: 'compound',
    frames: 90,
    effectId: 'broll-compound',
    compound: true,
    params: { pieces: [{ media: media('wide.mp4', 8), in: 0.5, out: 1.5 }, { media: media('still43.png', 0), in: 0, out: 1 }, { media: media('portrait.mp4', 8), in: 2, out: 3, fit: 'contain' }], fit: 'cover', move: 'push-in' },
    pieces: [
      { file: f('wide.mp4'), still: false, from: 0.5, frames: 30, fit: 'cover', move: 'none' },
      { file: f('still43.png'), still: true, from: 0, frames: 30, fit: 'cover', move: 'push-in' },
      { file: f('portrait.mp4'), still: false, from: 2, frames: 30, fit: 'contain', move: 'none' },
    ],
  },
];

const browser = new SharedBrowser();
for (const c of cases) {
  const props = { width: W, height: H, fps, durationInFrames: c.frames, effectId: c.effectId, params: c.params, layout: 'fullframe', background: { volume: 0, segments: [] } };
  const a = join(OUT, `${c.name}_remotion.mp4`);
  const b = join(OUT, `${c.name}_ffmpeg.mp4`);
  let t = Date.now();
  await renderShot({ serveUrl, props, outMp4: a, scale, crf: 18, muted: true, browser });
  const tr = Date.now() - t;
  t = Date.now();
  await renderFast({ pieces: c.pieces, width: W * scale, height: H * scale, fps, frames: c.frames, out: b, crf: 18, compound: !!c.compound });
  const tf = Date.now() - t;
  const r = await ffmpeg(['-i', a, '-i', b, '-lavfi', '[0:v][1:v]ssim', '-f', 'null', '-']);
  const ssim = r.stderr.match(/All:([\d.]+)/)?.[1];
  const n = await ffmpeg(['-i', b, '-map', '0:v', '-f', 'null', '-']);
  const frames = n.stderr.match(/frame=\s*(\d+)/g)?.pop();
  console.log(`${c.name.padEnd(18)} SSIM ${ssim}  remotion ${tr} ms  ffmpeg ${tf} ms  ${frames}`);
}
await browser.close();
srv.close();
