// final_render: motion shots at full resolution (muted; dialogue comes from the EDL), assembled over the
// raw rough cut with BGM ducking, loudness normalisation (-16 LUFS / -1.5 dBTP), SRT sidecar (+ optional
// burn-in) and a cover frame. Writes 10-最终成片/ and render_report.json.
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DIRS, FILES, frameToSec, RenderReportSchema, type RenderReport } from '@aiclip/core';
import { run, ffmpegPath } from '../bin';
import { nowIso, readJsonIf, toRel, writeJsonVersioned } from '../fsutil';
import type { JobContext } from '../jobs';
import type { ProjectHandle } from '../projects';
import { bundleProject, pool, renderShot, SharedBrowser, shotParallelism } from '../render';
import { fastPieces, renderFast } from '../fastshot';
import { loadSettings } from '../settings';
import { assemble } from './assemble';
import { loadMusic } from './music';
import { shotProps } from './motion';
import type { Services } from './services';
import { loadShotPlan } from './storyboard';

export const loadRenderReport = (h: ProjectHandle) => readJsonIf(join(h.root, FILES.renderReport), RenderReportSchema);

const safeName = (s: string) => s.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'video';

async function makeCover(video: string, sec: number, title: string, out: string, width: number, height: number) {
  const font = ['C:/Windows/Fonts/msyhbd.ttc', 'C:/Windows/Fonts/msyh.ttc', 'C:/Windows/Fonts/simhei.ttf'].find((f) => existsSync(f));
  const size = Math.round(Math.min(width, height) * 0.075);
  const text = title.replace(/[':\\%]/g, ' ');
  const draw = font
    ? `,drawbox=x=0:y=ih*0.68:w=iw:h=ih*0.32:color=black@0.45:t=fill,drawtext=fontfile='${font.replace(':', '\\:')}':text='${text}':x=w*0.06:y=h*0.76:fontsize=${size}:fontcolor=white`
    : '';
  const r = await run(ffmpegPath(), ['-hide_banner', '-nostdin', '-y', '-ss', sec.toFixed(3), '-i', video, '-frames:v', '1', '-vf', `scale=${width}:${height}${draw}`, '-q:v', '2', out]);
  if (r.code !== 0) throw new Error(`cover failed: ${r.stderr.slice(-300)}`);
}

export function finalRenderHandler(s: Services) {
  return async (ctx: JobContext) => {
    const t0 = Date.now();
    const h = s.projects.get(ctx.project.id);
    const project = s.projects.read(h);
    if (!project.gates.roughcutLocked) throw new Error('请先锁定粗剪');
    const plan = loadShotPlan(h);
    const shots = plan?.shots ?? [];
    const pending = shots.filter((x) => x.visualType !== 'speaker' && !x.preview);
    if (pending.length && !ctx.params.force) throw new Error(`还有 ${pending.length} 个动效镜头没有生成预览：${pending.map((x) => x.id).join('、')}`);
    const tl = (await import('./roughcut')).readTimeline(h)!;
    const settings = loadSettings();
    const motion = shots.filter((x) => x.visualType !== 'speaker' && x.preview && (x.effectId || x.customComponent));
    const motionFiles = new Map<string, string>();
    const renderSec: Record<string, number> = {};
    const shotDir = join(h.root, DIRS.motion, 'renders');
    mkdirSync(shotDir, { recursive: true });
    if (motion.length) {
      // plain footage shots straight through FFmpeg, the rest with Remotion in one shared browser; several at once
      const assets = s.projects.assets(h).assets;
      const browser = new SharedBrowser();
      let serve: Promise<string> | null = null;
      const bundle = () => (serve ??= bundleProject(h.root, undefined, (m) => ctx.log(m, 'warn')));
      const share = new Map<string, number>();
      const report = (id: string, p: number, label: string) => {
        share.set(id, p);
        ctx.progress(0.05 + (0.5 * [...share.values()].reduce((n, x) => n + x, 0)) / motion.length, label);
      };
      let fast = 0;
      try {
        await pool(motion, shotParallelism(), async (sh) => {
          const out = join(shotDir, `${sh.id}_r${sh.revision}_full.mp4`);
          if (!existsSync(out)) {
            const st = Date.now();
            const pieces = fastPieces(sh, assets, tl.fps, 'raw', (rel) => s.projects.abs(h, rel));
            const label = `渲染 ${sh.id}（${tl.width}×${tl.height}）`;
            if (pieces) {
              await renderFast({ pieces, width: tl.width, height: tl.height, fps: tl.fps, frames: sh.endFrame - sh.startFrame, out, crf: 16, compound: sh.effectId === 'broll-compound', signal: ctx.signal, onProgress: (p) => report(sh.id, p, label) });
              fast++;
            } else {
              const serveUrl = await bundle();
              await renderShot({ serveUrl, props: shotProps(s, h, tl, sh, 'raw', 0), outMp4: out, scale: 1, crf: 16, muted: true, concurrency: settings.render.concurrency, browser, signal: ctx.signal, onProgress: (p) => report(sh.id, p, label) });
            }
            renderSec[sh.id] = (Date.now() - st) / 1000;
          }
          report(sh.id, 1, `${sh.id} 完成`);
          motionFiles.set(sh.id, out);
        });
      } finally {
        await browser.close();
      }
      if (fast) ctx.log(`${fast} 个纯素材镜头直接用 FFmpeg 剪（不经过浏览器渲染）`);
    }
    const version = project.currentVersion && project.currentVersion !== 'v0' ? project.currentVersion : tl.version;
    const name = `${safeName(project.title)}_${version}`;
    const burn = ctx.params.burnSubtitles !== false;
    const r = await assemble(s, h, { quality: 'final', motionFiles, outName: name, burnSubtitles: burn, onProgress: (p, l) => ctx.progress(0.55 + p * 0.4, l) });
    ctx.progress(0.96, '生成封面');
    const hi = loadMusic(h).audioPlan?.highlights[0]?.frame ?? Math.round(tl.durationFrames * 0.4);
    const cover = join(h.root, DIRS.final, `${name}_cover.jpg`);
    await makeCover(r.file, frameToSec(hi, tl.fps) + 0.5, project.title, cover, tl.width, tl.height);
    const report: RenderReport = {
      version,
      file: toRel(h.root, r.file),
      srt: toRel(h.root, r.srt),
      cover: toRel(h.root, cover),
      width: tl.width,
      height: tl.height,
      fps: tl.fps,
      durationSec: frameToSec(tl.durationFrames, tl.fps),
      shots: shots.map((x) => ({ id: x.id, revision: x.revision, motion: motionFiles.has(x.id), renderSec: renderSec[x.id] })),
      audio: { integratedLufs: r.audio.integratedLufs, truePeakDb: r.audio.truePeakDb, bgm: r.audio.bgm },
      burnedSubtitles: burn,
      costCny: +s.queue.projectCost(ctx.project).toFixed(4),
      renderSec: (Date.now() - t0) / 1000,
      createdAt: nowIso(),
    };
    writeJsonVersioned(h.root, FILES.renderReport, RenderReportSchema, report);
    s.projects.update(h, (p) => void (p.stage = 'finalizing'));
    return { artifacts: [report.file, report.srt, report.cover!], message: `成片 ${report.file}：${report.width}×${report.height}，${report.durationSec.toFixed(1)} 秒，响度 ${report.audio.integratedLufs?.toFixed(1)} LUFS` };
  };
}
