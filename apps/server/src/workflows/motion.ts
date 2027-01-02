// motion-design: one shot at a time. Template first (fill + validate params), code second (write a component).
// Renders 4 stills for a layout check and a 720p preview (plan §6.4).
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z, type ZodType } from 'zod';
import { assertShotTransition, DIRS, FILES, ShotPlanSchema, type EffectManifest, type Shot, type ShotPlan, type Timeline } from '@aiclip/core';
import type { JobContext } from '../jobs';
import { hashJson, nowIso, toRel, writeJsonVersioned } from '../fsutil';
import type { ProjectHandle } from '../projects';
import { bundleProject, mediaUrl, motionRoot, pool, renderShot, SharedBrowser, shotParallelism, sourceHash } from '../render';
import { fastPieces, renderFast, stillsFrom } from '../fastshot';
import { readTimeline } from './roughcut';
import { gateway, type Services } from './services';
import { loadEffects, loadShotPlan } from './storyboard';

const KeyframeZ = z.object({
  at: z.coerce.number().min(0).max(1),
  x: z.coerce.number().optional(),
  y: z.coerce.number().optional(),
  scale: z.coerce.number().optional(),
  rotate: z.coerce.number().optional(),
  opacity: z.coerce.number().min(0).max(1).optional(),
});
const EaseZ = z.enum(['linear', 'out', 'inOut', 'in', 'spring']);
const LayerZ = z
  .object({
    type: z.enum(['text', 'image', 'video', 'shape']),
    text: z.string().optional(),
    media: z.string().optional(),
    shape: z.enum(['rect', 'circle', 'line', 'arrow']).optional(),
    color: z.string().optional(),
    font: z.string().optional(),
    size: z.coerce.number().optional(),
    x: z.coerce.number().optional(),
    y: z.coerce.number().optional(),
    w: z.coerce.number().optional(),
    h: z.coerce.number().optional(),
    keyframes: z.array(KeyframeZ).max(24).optional(),
    ease: EaseZ.optional(),
  })
  .strip();

/** Zod schema from an effect manifest's paramsSchema (defaults applied, unknown keys kept out). */
export function paramsZod(m: EffectManifest): ZodType<Record<string, unknown>> {
  const shape: Record<string, ZodType> = {};
  for (const [k, spec] of Object.entries(m.paramsSchema)) {
    let t: ZodType;
    switch (spec.type) {
      case 'number': {
        let n = z.coerce.number();
        if (spec.min !== undefined) n = n.min(spec.min);
        if (spec.max !== undefined) n = n.max(spec.max);
        t = n;
        break;
      }
      case 'boolean':
        t = z.boolean();
        break;
      case 'string[]':
        t = z.array(z.coerce.string());
        break;
      case 'number[]':
        t = z.array(z.coerce.number());
        break;
      case 'enum': {
        const values = (spec.options ?? []).map((o) => o.value);
        t = values.length ? z.enum(values as [string, ...string[]]) : z.string();
        break;
      }
      case 'keyframes':
        t = z.array(KeyframeZ).max(24);
        break;
      case 'layers':
        t = z.array(LayerZ).max(12);
        break;
      case 'clips':
        // compound clip pieces: assetId + in/out seconds, played in order
        t = z.array(z.object({ media: z.string(), in: z.coerce.number().min(0), out: z.coerce.number().positive(), fit: z.enum(['cover', 'contain']).optional() })).max(60);
        break;
      default:
        // string, text, color, asset (an assetId, resolved to a media URL at render time)
        t = z.string();
    }
    shape[k] = spec.default !== undefined ? (t as z.ZodType).default(spec.default as never) : t.optional();
  }
  // universal layer controls understood by ShotComposition: layout tweaks and keyframe motion
  for (const k of ['_scale', '_dx', '_dy']) shape[k] = z.coerce.number().optional();
  shape._keyframes = z.array(KeyframeZ).max(24).optional();
  shape._ease = EaseZ.optional();
  return z.object(shape) as unknown as ZodType<Record<string, unknown>>;
}

/**
 * Params reference project material by assetId. Before rendering, every string that names an asset of this
 * project is replaced by { src, kind, durationSec } with a URL the renderer can fetch (proxy for previews).
 */
export function resolveMedia(s: Services, h: ProjectHandle, params: Record<string, unknown>, quality: 'proxy' | 'raw', browser = false): Record<string, unknown> {
  const assets = new Map(s.projects.assets(h).assets.map((a) => [a.id, a]));
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      const a = assets.get(v);
      if (!a) return v;
      const rel = quality === 'proxy' && a.proxyPath ? a.proxyPath : a.path;
      const kind = a.probe.hasVideo && a.probe.duration > 0.2 && !['image', 'screenshot'].includes(a.kind) ? 'video' : 'image';
      return { src: mediaUrl(h.id, rel, browser), kind, durationSec: a.probe.duration };
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(params) as Record<string, unknown>;
}

export interface BgSegment {
  src: string;
  from: number;
  startFrom: number;
  durationInFrames: number;
}

/** A-roll segments under [start,end) of the timeline, as URLs the renderer fetches from this server. */
export function backgroundFor(s: Services, h: ProjectHandle, tl: Timeline, start: number, end: number, quality: 'proxy' | 'raw', browser = false): BgSegment[] {
  const assets = s.projects.assets(h).assets;
  const out: BgSegment[] = [];
  for (const c of tl.tracks.find((t) => t.id === 'a_roll')?.clips ?? []) {
    const a = Math.max(start, c.tlStartFrame);
    const b = Math.min(end, c.tlEndFrame);
    if (b <= a) continue;
    const asset = assets.find((x) => x.id === c.assetId);
    if (!asset || !asset.probe.hasVideo) continue;
    const rel = quality === 'proxy' && asset.proxyPath ? asset.proxyPath : asset.path;
    out.push({ src: mediaUrl(h.id, rel, browser), from: a - start, startFrom: c.srcInFrame + (a - c.tlStartFrame), durationInFrames: b - a });
  }
  return out;
}

export function shotProps(s: Services, h: ProjectHandle, tl: Timeline, shot: Shot, quality: 'proxy' | 'raw', volume: number, browser = false) {
  return {
    width: tl.width,
    height: tl.height,
    fps: tl.fps,
    durationInFrames: shot.endFrame - shot.startFrame,
    effectId: shot.customComponent ? undefined : shot.effectId,
    customId: shot.customComponent ? shot.id : undefined,
    params: resolveMedia(s, h, shot.params, quality, browser),
    layout: shot.layout,
    background: { volume, segments: backgroundFor(s, h, tl, shot.startFrame, shot.endFrame, quality, browser) },
    transitionIn: shot.transitionIn,
    transitionOut: shot.transitionOut,
  };
}

const COMPONENT_SYSTEM = `你是 Remotion 动效设计师。为一个镜头写一个 React 组件（TypeScript）。
只借鉴参考的视觉语言（运动、构图、节奏、字体），不复制内容。只能 import 'remotion' 和 '../components/tokens'。
组件签名：export const <Name> = ({ params, width, height, fps, durationInFrames }: EffectProps<any>) => JSX。
使用 tokens 里的 color/font/ease/safe/unit/life/pop，文字留在安全区内，扁平克制，不用渐变发光。
需要素材时用 mediaOf(params.xxx) 得到 { src, kind }（视频用 OffthreadVideo，图片用 Img）；需要关键帧运动时用 sampleKeyframes(keyframes, frame / durationInFrames)；字体用 fontFamily('serif'|'sans'|'kai'|'display')。
镜头的整体位置、缩放、关键帧和转场由外层统一处理，组件里不要重复实现。`;

/** Deterministic custom component used by the mock provider: a title card built from the shot text. */
export function mockComponent(name: string, text: string): string {
  return `// 由模拟服务生成的自定义组件（规则模板，非模型输出）
import { AbsoluteFill, interpolate, useCurrentFrame } from 'remotion';
import { color, ease, font, life, safe, unit, type EffectProps } from '../components/tokens';

export const ${name} = ({ width, height, durationInFrames }: EffectProps<Record<string, unknown>>) => {
  const frame = useCurrentFrame();
  const u = unit(width, height);
  const s = safe(width, height);
  const t = interpolate(frame, [0, 18], [0, 1], { extrapolateRight: 'clamp', easing: ease.out });
  return (
    <AbsoluteFill style={{ justifyContent: 'center', padding: \`\${s.y}px \${s.x}px\`, opacity: life(frame, durationInFrames, 10, 10) }}>
      <div style={{ width: 120 * u * t, height: 6 * u, background: color.accent, marginBottom: 24 * u }} />
      <div style={{ fontFamily: font.title, color: color.ink, fontSize: 84 * u, fontWeight: 700, transform: \`translateY(\${(1 - t) * 30 * u}px)\` }}>${JSON.stringify(text).slice(1, -1)}</div>
    </AbsoluteFill>
  );
};
`;
}

/** Rewrite src/shots/index.ts so it registers every custom component the shot plan references. */
export function writeShotRegistry(projectRoot: string, plan: ShotPlan) {
  const custom = plan.shots.filter((x) => x.customComponent && existsSync(join(projectRoot, x.customComponent)));
  const lines = ['// Generated by AIClip from shot_plan.json — custom (AI-written) shot components.', "import type { FC } from 'react';"];
  for (const c of custom) lines.push(`import { ${c.id} } from './${c.id}';`);
  lines.push('', `export const customShots: Record<string, FC<any>> = { ${custom.map((c) => c.id).join(', ')} };`, '');
  writeFileSync(join(motionRoot(projectRoot), 'src', 'shots', 'index.ts'), lines.join('\n'));
}

/** a shot whose generation failed goes back to planned, with the reason in its notes */
function failShot(h: ProjectHandle, id: string, e: unknown) {
  const fresh = loadShotPlan(h);
  const target = fresh?.shots.find((x) => x.id === id);
  if (!fresh || !target) return;
  target.status = 'planned';
  target.notes = `生成失败：${(e as Error).message.slice(0, 300)}`;
  savePlan(h, fresh);
}

export function savePlan(h: ProjectHandle, plan: ShotPlan) {
  plan.updatedAt = nowIso();
  return writeJsonVersioned(h.root, FILES.shotPlan, ShotPlanSchema, plan);
}

export function shotGenerateHandler(s: Services) {
  return async (ctx: JobContext) => {
    const h = s.projects.get(ctx.project.id);
    const tl = readTimeline(h);
    if (!tl) throw new Error('请先锁定粗剪');
    let plan = loadShotPlan(h);
    if (!plan) throw new Error('还没有分镜');
    const wanted = (ctx.params.shotIds as string[] | undefined) ?? plan.shots.filter((x) => x.visualType !== 'speaker').map((x) => x.id);
    const effects = loadEffects(h.root);
    const feedback = String(ctx.params.feedback ?? '');
    const done: string[] = [];
    // 1. one by one: validate template params, or have the model write a component (cheap, or needs the plan in order)
    const work: string[] = [];
    for (let n = 0; n < wanted.length; n++) {
      plan = loadShotPlan(h)!;
      const shot = plan.shots.find((x) => x.id === wanted[n]);
      if (!shot) continue;
      if (shot.locked) {
        ctx.log(`${shot.id}: locked, skipped`, 'warn');
        continue;
      }
      ctx.progress((n / wanted.length) * 0.1, `${shot.id}：准备`);
      if (shot.visualType === 'speaker' && !shot.effectId && !shot.customComponent) {
        shot.status = 'approved';
        savePlan(h, plan);
        continue;
      }
      assertShotTransition(shot.status === 'draft' ? 'planned' : shot.status, 'generating');
      shot.status = 'generating';
      savePlan(h, plan);
      try {
        const effect = effects.find((e) => e.id === shot.effectId);
        if (effect && !shot.customComponent) {
          shot.params = paramsZod(effect).parse(shot.params);
          ctx.log(`${shot.id}: template ${effect.id} with ${JSON.stringify(shot.params)}`);
          savePlan(h, plan);
        } else {
          ctx.ensureBudget();
          const rel = shot.customComponent ?? `${DIRS.motion}/remotion/src/shots/${shot.id}.tsx`;
          const llm = await gateway().llm('llm.plan');
          const res = await llm.completeJson({
            task: 'motion-component',
            schema: z.object({ code: z.string().min(50) }),
            system: COMPONENT_SYSTEM,
            prompt: `镜头 ${shot.id}（${(shot.endFrame - shot.startFrame) / tl.fps} 秒，${tl.width}x${tl.height}）\n口播：${shot.text}\n意图：${shot.intent}（${shot.intentNote}）\n验收：${shot.acceptance.join('；')}\n${feedback ? `修改意见：${feedback}\n` : ''}组件名必须是 ${shot.id}。输出 {"code": "..."}。`,
            mock: () => ({ code: mockComponent(shot.id, shot.text.replace(/[。！？]$/, '').slice(0, 16)) }),
          });
          ctx.usage(res.usage, res.source, gateway().config('llm.plan'));
          if (!new RegExp(`export const ${shot.id}\\b`).test(res.data.code)) throw new Error(`generated component does not export ${shot.id}`);
          writeFileSync(join(h.root, rel), res.data.code);
          shot.customComponent = rel;
          savePlan(h, plan);
          writeShotRegistry(h.root, plan);
          ctx.log(`${shot.id}: wrote ${rel}${res.source.mock ? ' (mock template)' : ''}`);
        }
        work.push(shot.id);
      } catch (e) {
        failShot(h, shot.id, e);
        throw e;
      }
    }

    // 2. render: plain footage shots straight through FFmpeg, the rest with Remotion (one shared browser);
    //    several shots at once. Plan writes are synchronous (load → change → save), so they never interleave.
    const assets = s.projects.assets(h).assets;
    const browser = new SharedBrowser();
    let serve: Promise<string> | null = null;
    const bundle = () => (serve ??= bundleProject(h.root, undefined, (m) => ctx.log(m, 'warn')));
    const progress = new Map<string, number>();
    const report = (id: string, p: number, label: string) => {
      progress.set(id, p);
      ctx.progress(0.1 + (0.9 * [...progress.values()].reduce((n, x) => n + x, 0)) / Math.max(1, work.length), label);
    };
    let fast = 0;
    const t0 = Date.now();
    try {
      await pool(work, shotParallelism(), async (id) => {
        const shot = loadShotPlan(h)!.shots.find((x) => x.id === id);
        if (!shot) return;
        try {
          const props = shotProps(s, h, tl, shot, 'proxy', 1);
          const dur = props.durationInFrames;
          const rev = shot.revision + 1;
          const dir = join(h.root, DIRS.review, 'shot_previews');
          const stem = `${shot.id}_r${rev}`;
          const stills = [0.1, 0.35, 0.65, 0.9].map((f, i) => ({ frame: Math.round(dur * f), out: join(dir, `${stem}_f${i + 1}.jpg`) }));
          const out = join(dir, `${stem}.mp4`);
          const scale = 720 / Math.min(tl.width, tl.height);
          const pieces = fastPieces(shot, assets, tl.fps, 'proxy', (rel) => s.projects.abs(h, rel));
          let engine = 'remotion';
          if (pieces) {
            report(id, 0.05, `${shot.id}：剪素材（FFmpeg）`);
            await renderFast({ pieces, width: tl.width * scale, height: tl.height * scale, fps: tl.fps, frames: dur, out, crf: 23, compound: shot.effectId === 'broll-compound', signal: ctx.signal, onProgress: (p) => report(id, 0.05 + p * 0.85, `${shot.id}：剪素材（FFmpeg）`) });
            await stillsFrom(out, stills, tl.fps);
            engine = 'ffmpeg';
            fast++;
          } else {
            report(id, 0.02, `${shot.id}：打包动效工程`);
            const serveUrl = await bundle();
            report(id, 0.1, `${shot.id}：渲染预览`);
            await renderShot({ serveUrl, props, outMp4: out, stills, scale, crf: 23, concurrency: 2, browser, signal: ctx.signal, onProgress: (p) => report(id, 0.1 + p * 0.9, `${shot.id}：渲染预览`) });
          }
          const fresh = loadShotPlan(h)!;
          const target = fresh.shots.find((x) => x.id === shot.id);
          if (!target) return;
          Object.assign(target, { params: shot.params, customComponent: shot.customComponent, revision: rev, status: 'needs_review' as const, preview: { path: toRel(h.root, out), hash: hashJson({ props, src: sourceHash(h.root) }), stills: stills.map((x) => toRel(h.root, x.out)), renderedAt: nowIso() } });
          savePlan(h, fresh);
          done.push(shot.id);
          report(id, 1, `${shot.id}：完成`);
          ctx.log(`${shot.id}: rendered (${engine})`);
        } catch (e) {
          failShot(h, id, e);
          throw e;
        }
      });
    } finally {
      await browser.close();
    }
    if (work.length) ctx.log(`渲染 ${done.length} 个镜头用了 ${((Date.now() - t0) / 1000).toFixed(1)} 秒：${fast} 个纯素材镜头直接用 FFmpeg 剪，${done.length - fast} 个用 Remotion（同时 ${shotParallelism()} 个）`);
    if (done.length) s.projects.update(h, (p) => void (p.stage = p.stage === 'storyboard' ? 'generating' : p.stage));
    return { artifacts: done.map((id) => `${DIRS.review}/shot_previews/${id}`), message: done.length ? `已生成 ${done.join('、')} 的预览` : '没有需要生成的镜头' };
  };
}
