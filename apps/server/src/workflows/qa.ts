// Vision QA (plan §6.7, PREFLIGHT R15). Measurements first — black/frozen frames, loudness and peaks,
// subtitle coverage, missing assets, and the motion layer's real bounding box vs. the safe area and the
// subtitle band — then a vision model looks at contact sheets (images only, never video) for what cannot be
// measured: faces under subtitles, empty frames, style drift. It never judges taste.
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { CaptionsFileSchema, DIRS, FILES, formatTimecode, frameToSec, QaCheckSchema, QaReportSchema, type QaFinding, type QaReport, type Shot } from '@vibedeck/core';
import type { JobContext } from '../jobs';
import { newId, nowIso, readJsonIf, toRel, writeJsonVersioned } from '../fsutil';
import { alphaBox, contactSheet, detectBlack, detectFreeze, grabFrame, loudness, readRgba } from '../media';
import { bundleProject, renderShot } from '../render';
import { latestPreview } from './assemble';
import { shotProps } from './motion';
import { readTimeline } from './roughcut';
import { gateway, type Services } from './services';
import { loadShotPlan } from './storyboard';

const SAFE = { x: 0.06, y: 0.08 };
/** subtitles live in the bottom band of the frame (MarginV + two lines) */
const SUB_BAND = 0.16;

const VlmSchema = z.object({
  findings: z.array(
    z.object({
      check: QaCheckSchema,
      sheet: z.number().int().nonnegative(),
      tile: z.number().int().nonnegative().optional(),
      severity: z.enum(['error', 'warn', 'info']),
      message: z.string(),
      passed: z.boolean(),
      rect: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).optional(),
    }),
  ),
});

const VLM_SYSTEM = `你是视频质检员，只检查可以验证的布局和遮挡问题，不评价审美。
每张图是一张接触表（多个画面按时间排列，左上角有时间码，黄框是字幕/文字安全区）。
检查：字幕是否压住人脸（subtitle_face_overlap）、画面是否空白或只有底色（empty_frame）、文字是否超出黄框（text_safe_area）、各镜头风格是否明显不统一（style_drift）。
没有问题就不要编造问题；不确定时 severity 用 info。输出 JSON。`;

export function qaHandler(s: Services) {
  return async (ctx: JobContext) => {
    const h = s.projects.get(ctx.project.id);
    const pv = latestPreview(h);
    if (!pv) throw new Error('请先生成审片版');
    const tl = readTimeline(h)!;
    const file = join(h.root, pv.file);
    const fps = pv.fps;
    const plan = loadShotPlan(h);
    const shots = plan?.shots ?? [];
    const shotOf = (sec: number) => shots.find((x) => sec * fps >= x.startFrame && sec * fps < x.endFrame);
    const findings: QaFinding[] = [];
    const add = (f: Omit<QaFinding, 'id'>) => findings.push({ id: newId('qa'), ...f });
    const frames = join(h.root, DIRS.review, 'frames', `qa_${pv.version}`);
    mkdirSync(frames, { recursive: true });

    // --- measurements on the assembled preview
    ctx.progress(0.05, '检测黑场与冻帧');
    for (const b of await detectBlack(file)) add({ check: 'black_frame', method: 'measure', shotId: shotOf(b.start)?.id, startFrame: Math.round(b.start * fps), endFrame: Math.round(b.end * fps), severity: 'error', message: `黑场 ${formatTimecode(b.start)}–${formatTimecode(b.end)}`, passed: false });
    for (const f of await detectFreeze(file)) {
      const sh = shotOf(f.start + 0.05);
      const motion = sh && sh.visualType !== 'speaker';
      add({ check: 'frozen_frame', method: 'measure', shotId: sh?.id, startFrame: Math.round(f.start * fps), endFrame: Number.isFinite(f.end) ? Math.round(f.end * fps) : pv.durationFrames, severity: motion ? 'warn' : 'info', message: `${motion ? '动效镜头里' : ''}画面静止 ${formatTimecode(f.start)} 起 ${Number.isFinite(f.end) ? (f.end - f.start).toFixed(1) + ' 秒' : '到结尾'}${motion ? '' : '（人物画面静止可能正常）'}`, passed: !motion });
    }
    ctx.progress(0.2, '测量响度');
    const lu = await loudness(file);
    add({ check: 'audio_loudness', method: 'measure', severity: Math.abs(lu.integrated + 16) > 3 ? 'warn' : 'info', message: `整体响度 ${lu.integrated.toFixed(1)} LUFS（目标 −16 ±2，成片渲染会做响度标准化）`, passed: Math.abs(lu.integrated + 16) <= 3 || pv.quality === 'draft' });
    add({ check: 'audio_clipping', method: 'measure', severity: lu.truePeak > -1 ? 'error' : 'info', message: `峰值 ${lu.truePeak.toFixed(1)} dBFS${lu.truePeak > -1 ? '：可能爆音' : ''}`, passed: lu.truePeak <= -1 });
    const captions = readJsonIf(join(h.root, FILES.captions), CaptionsFileSchema)?.captions ?? [];
    const speech = shots.reduce((a, x) => a + (x.endFrame - x.startFrame), 0);
    const covered = captions.reduce((a, c) => a + (c.endFrame - c.startFrame), 0);
    add({ check: 'subtitle_missing', method: 'measure', severity: captions.length && covered / Math.max(1, speech) > 0.5 ? 'info' : 'warn', message: captions.length ? `字幕 ${captions.length} 条，覆盖 ${Math.round((covered / Math.max(1, tl.durationFrames)) * 100)}% 时长` : '没有字幕', passed: captions.length > 0 });
    for (const sh of shots) {
      if (sh.visualType !== 'speaker' && !sh.preview) add({ check: 'missing_asset', method: 'measure', shotId: sh.id, startFrame: sh.startFrame, endFrame: sh.endFrame, severity: 'error', message: `${sh.id} 是动效镜头但还没有生成预览`, passed: false });
      const inPv = pv.shots.find((x) => x.id === sh.id);
      if (inPv && inPv.revision !== sh.revision) add({ check: 'missing_asset', method: 'measure', shotId: sh.id, severity: 'warn', message: `${sh.id} 已更新到 r${sh.revision}，审片版里还是 r${inPv.revision}：重新生成审片版`, passed: false });
    }

    // --- layout: render the motion layer alone (transparent) and measure its box
    const motion = shots.filter((x) => x.visualType !== 'speaker' && (x.effectId || x.customComponent));
    if (motion.length) {
      ctx.progress(0.3, '测量动效布局');
      const serveUrl = await bundleProject(h.root);
      for (const sh of motion) {
        const props = { ...shotProps(s, h, tl, sh, 'proxy', 0), qaLayer: true };
        const dur = props.durationInFrames;
        const stills = [0.35, 0.65].map((f, i) => ({ frame: Math.round(dur * f), out: join(frames, `${sh.id}_r${sh.revision}_layer${i + 1}.png`) }));
        await renderShot({ serveUrl, props, stills, stillFormat: 'png', scale: 0.25, signal: ctx.signal });
        let union: { x: number; y: number; w: number; h: number } | null = null;
        for (const st of stills) {
          const img = await readRgba(st.out);
          const b = alphaBox(img);
          if (!b) continue;
          const n = { x: b.x / img.width, y: b.y / img.height, w: b.w / img.width, h: b.h / img.height };
          union = union ? { x: Math.min(union.x, n.x), y: Math.min(union.y, n.y), w: Math.max(union.x + union.w, n.x + n.w) - Math.min(union.x, n.x), h: Math.max(union.y + union.h, n.y + n.h) - Math.min(union.y, n.y) } : n;
        }
        if (!union) {
          add({ check: 'empty_frame', method: 'measure', shotId: sh.id, startFrame: sh.startFrame, endFrame: sh.endFrame, severity: 'error', message: `${sh.id} 的动效层完全不可见（移出画面或没有内容）`, passed: false });
          continue;
        }
        const r = { x: +union.x.toFixed(3), y: +union.y.toFixed(3), w: +union.w.toFixed(3), h: +union.h.toFixed(3) };
        if (sh.layout === 'fullframe' || (r.w > 0.97 && r.h > 0.97)) {
          add({ check: 'text_safe_area', method: 'measure', shotId: sh.id, startFrame: sh.startFrame, endFrame: sh.endFrame, severity: 'info', message: `${sh.id} 是整屏动效：安全区交给视觉检查`, passed: true });
          continue;
        }
        const outside = r.x < SAFE.x - 0.005 || r.y < SAFE.y - 0.005 || r.x + r.w > 1 - SAFE.x + 0.005 || r.y + r.h > 1 - SAFE.y + 0.005;
        add({ check: 'text_safe_area', method: 'measure', shotId: sh.id, startFrame: sh.startFrame, endFrame: sh.endFrame, rect: r, severity: outside ? 'error' : 'info', message: outside ? `${sh.id} 的动效超出安全区（${Math.round(r.x * 100)}%,${Math.round(r.y * 100)}% ${Math.round(r.w * 100)}×${Math.round(r.h * 100)}%）` : `${sh.id} 的动效在安全区内`, passed: !outside });
        const hasSub = captions.some((c) => c.startFrame < sh.endFrame && c.endFrame > sh.startFrame);
        const overlapsSub = r.y + r.h > 1 - SUB_BAND;
        if (hasSub) add({ check: 'subtitle_face_overlap', method: 'measure', shotId: sh.id, startFrame: sh.startFrame, endFrame: sh.endFrame, rect: r, severity: overlapsSub ? 'warn' : 'info', message: overlapsSub ? `${sh.id} 的动效压到字幕区` : `${sh.id} 的动效没有压字幕`, passed: !overlapsSub });
      }
    }

    // --- vision model on contact sheets (images only)
    ctx.progress(0.7, '生成接触表');
    const sheets: string[] = [];
    const labels: string[][] = [];
    const step = Math.max(1.5, frameToSec(pv.durationFrames, fps) / 12);
    const times: number[] = [];
    for (let t = 0.5; t < frameToSec(pv.durationFrames, fps) - 0.2; t += step) times.push(t);
    for (let i = 0; i < times.length; i += 12) {
      const chunk = times.slice(i, i + 12);
      const imgs: string[] = [];
      for (const t of chunk) {
        const out = join(frames, `t_${t.toFixed(2)}.jpg`);
        await grabFrame(file, t, out, 480);
        imgs.push(out);
      }
      const sheet = join(frames, `sheet_${sheets.length + 1}.jpg`);
      const lab = chunk.map((t) => `${formatTimecode(t)} ${shotOf(t)?.id ?? ''}`);
      await contactSheet(imgs, sheet, { cols: 4, tileW: 480, labels: lab, safe: SAFE });
      sheets.push(sheet);
      labels.push(lab);
    }
    ctx.ensureBudget();
    const vlm = await gateway().llm('vlm');
    const res = await vlm.completeJson({
      task: 'vision-qa',
      schema: VlmSchema,
      system: VLM_SYSTEM,
      prompt: sheets.map((_, i) => `接触表 ${i}：${labels[i].map((l, k) => `[${k}] ${l}`).join('，')}`).join('\n') + '\n输出 {"findings":[{"check","sheet","tile","severity","message","passed","rect"}]}，rect 为该格内的归一化坐标。',
      images: sheets.map((p, i) => ({ path: p, mime: 'image/jpeg', label: `接触表 ${i}` })),
      mock: () => ({
        findings: sheets.map((_, i) => ({ check: 'subtitle_face_overlap' as const, sheet: i, severity: 'info' as const, message: '〔模拟视觉模型〕没有调用真实视觉模型，此项未做判断', passed: true })),
      }),
    });
    ctx.usage(res.usage, res.source, gateway().config('vlm'));
    for (const f of res.data.findings) {
      const t = f.tile !== undefined ? times[f.sheet * 12 + f.tile] : undefined;
      const sh: Shot | undefined = t !== undefined ? shotOf(t) : undefined;
      add({ check: f.check, method: 'vlm', shotId: sh?.id, startFrame: t !== undefined ? Math.round(t * fps) : undefined, rect: f.rect, severity: f.severity, message: f.message, passed: f.passed });
    }
    const report: QaReport = { version: pv.version, source: res.source, findings, sheets: sheets.map((x) => toRel(h.root, x)), createdAt: nowIso() };
    writeJsonVersioned(h.root, FILES.qa, QaReportSchema, report);
    const bad = findings.filter((f) => !f.passed && f.severity !== 'info');
    return { artifacts: [FILES.qa, ...report.sheets], message: `质检 ${findings.length} 项，${bad.length} 项需要处理${res.source.mock ? '（视觉模型为模拟服务）' : ''}` };
  };
}

export const loadQa = (h: { root: string }) => readJsonIf(join(h.root, FILES.qa), QaReportSchema);
export const qaSheetExists = (root: string, rel: string) => existsSync(join(root, rel));
