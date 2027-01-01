// Review: comments on a preview version (point / region / global), mapped to shots; review_fix turns
// comments into shot changes, re-renders only the affected shots and proposes an A/B for the human.
import { join } from 'node:path';
import { z } from 'zod';
import { FILES, formatTimecode, ReviewsSchema, type Comment, type EffectManifest, type Reviews, type Shot } from '@vibedeck/core';
import type { JobContext } from '../jobs';
import { newId, nowIso, readJsonIf, writeJsonVersioned } from '../fsutil';
import type { ProjectHandle } from '../projects';
import { latestPreview } from './assemble';
import { savePlan, shotGenerateHandler } from './motion';
import { gateway, type Services } from './services';
import { loadEffects, loadShotPlan } from './storyboard';

export const loadReviews = (h: ProjectHandle): Reviews => readJsonIf(join(h.root, FILES.reviews), ReviewsSchema) ?? { version: 'v0', comments: [] };
export const saveReviews = (h: ProjectHandle, r: Reviews) => writeJsonVersioned(h.root, FILES.reviews, ReviewsSchema, r);

export function shotAt(h: ProjectHandle, frame: number): Shot | undefined {
  return loadShotPlan(h)?.shots.find((s) => frame >= s.startFrame && frame < s.endFrame);
}

export const NewCommentSchema = z.object({
  type: z.enum(['point', 'region', 'global']),
  time: z.number().nonnegative().optional(),
  rect: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).optional(),
  arrow: z.object({ x1: z.number(), y1: z.number(), x2: z.number(), y2: z.number() }).optional(),
  text: z.string().min(1),
  severity: z.enum(['must_fix', 'should_fix', 'nice_to_have']).default('must_fix'),
  shotId: z.string().optional(),
  author: z.enum(['human', 'vlm']).default('human'),
});

export function addComment(h: ProjectHandle, input: z.infer<typeof NewCommentSchema>): Comment {
  const r = loadReviews(h);
  const pv = latestPreview(h);
  const fps = pv?.fps ?? 30;
  const frame = input.time !== undefined ? Math.round(input.time * fps) : undefined;
  const c: Comment = {
    id: newId('cmt'),
    type: input.type,
    time: input.time,
    frame,
    rect: input.rect,
    arrow: input.arrow,
    text: input.text,
    severity: input.severity,
    status: 'open',
    author: input.author,
    shotId: input.shotId ?? (frame !== undefined && input.type !== 'global' ? shotAt(h, frame)?.id : undefined),
    version: pv?.version ?? 'v0',
    resolvedInVersion: null,
    createdAt: nowIso(),
  };
  r.comments.push(c);
  r.version = c.version;
  saveReviews(h, r);
  return c;
}

const FixSchema = z.object({
  action: z.enum(['params', 'effect', 'remove-effect', 'manual']),
  effectId: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  summary: z.string(),
});
type Fix = z.infer<typeof FixSchema>;

const STRING_KEYS = ['text', 'label', 'title', 'caption', 'kicker', 'subtitle'];

/** Rule-based reading of common Chinese review notes (mock provider). Unknown notes become "manual". */
export function heuristicFix(c: Pick<Comment, 'text' | 'rect'>, shot: Shot, effects: EffectManifest[]): Fix {
  const t = c.text.trim();
  const params = { ...shot.params } as Record<string, unknown>;
  const num = (k: string, d: number) => Number(params[k] ?? d);
  const notes: string[] = [];
  if (/(去掉|不要|删掉)(这个)?(动效|效果|动画)/.test(t)) return { action: 'remove-effect', summary: '去掉动效，恢复人物画面' };
  const swap = t.match(/(?:换成|改用)(.+?)(?:效果|动效)?$/);
  if (swap) {
    const want = swap[1].trim();
    const e = effects.find((x) => want.includes(x.name) || x.name.includes(want) || want.toLowerCase().includes(x.englishName.toLowerCase()) || want.includes(x.id));
    if (e) return { action: 'effect', effectId: e.id, params: Object.fromEntries(Object.entries(e.paramsSchema).filter(([, v]) => v.default !== undefined).map(([k, v]) => [k, v.default])), summary: `换成「${e.name}」` };
  }
  if (!shot.effectId && !shot.customComponent) {
    if (/加|强调|突出|动效|金句/.test(t) && effects.some((e) => e.id === 'kinetic-type')) {
      return { action: 'effect', effectId: 'kinetic-type', params: { text: shot.text.replace(/[。！？]$/, '').slice(0, 18), highlight: [], position: 'lower', size: 88 }, summary: '人物画面上加逐字动态字幕' };
    }
    return { action: 'manual', summary: '这是人物画面镜头，这条意见需要回粗剪室或手动处理' };
  }
  const rename = t.match(/(?:改成|改为|换成文字|写成)[“"「『]?(.+?)[”"」』]?$/);
  if (rename) {
    const key = STRING_KEYS.find((k) => typeof params[k] === 'string') ?? STRING_KEYS.find((k) => k in params);
    if (key) {
      params[key] = rename[1];
      notes.push(`${key} 改为「${rename[1]}」`);
    }
  }
  if (/(大一?点|放大|太小|看不清)/.test(t)) {
    params._scale = +(num('_scale', 1) * 1.2).toFixed(3);
    notes.push('整体放大 20%');
  }
  if (/(小一?点|缩小|太大|太占)/.test(t)) {
    params._scale = +(num('_scale', 1) / 1.2).toFixed(3);
    notes.push('整体缩小');
  }
  const explicitX = /(往|向)?(左|右)(移|挪|一点|点|边)|太靠(左|右)/.test(t);
  if (/(挡|遮)(住|到)?(了)?(脸|人|头)/.test(t)) {
    params._scale = +(num('_scale', 1) * 0.9).toFixed(3);
    if (!explicitX) {
      // move away from the marked face: to the right when the face is left of or at the centre
      const cx = c.rect ? c.rect.x + c.rect.w / 2 : 0.5;
      params._dx = +(num('_dx', 0) + (cx <= 0.5 ? 0.12 : -0.12)).toFixed(3);
      notes.push('避开人脸：横移并缩小');
    } else notes.push('避开人脸：缩小');
  }
  if (/(挡|遮)(住|到)?(了)?字幕/.test(t)) {
    params._dy = +(num('_dy', 0) - 0.1).toFixed(3);
    notes.push('避开字幕：上移');
  }
  if (/(往|向)?上(移|挪|一点|点)|太靠下/.test(t)) {
    params._dy = +(num('_dy', 0) - 0.06).toFixed(3);
    notes.push('上移');
  }
  if (/(往|向)?下(移|挪|一点|点)|太靠上/.test(t)) {
    params._dy = +(num('_dy', 0) + 0.06).toFixed(3);
    notes.push('下移');
  }
  if (/(往|向)?左(移|挪|一点|点|边)|太靠右/.test(t)) {
    params._dx = +(num('_dx', 0) - (/(挡|遮)/.test(t) ? 0.12 : 0.06)).toFixed(3);
    notes.push('左移');
  }
  if (/(往|向)?右(移|挪|一点|点|边)|太靠左/.test(t)) {
    params._dx = +(num('_dx', 0) + (/(挡|遮)/.test(t) ? 0.12 : 0.06)).toFixed(3);
    notes.push('右移');
  }
  if (!notes.length) return { action: 'manual', summary: '规则读不懂这条意见：需要接入真实模型，或在检查器里手动修改' };
  return { action: 'params', params, summary: notes.join('；') };
}

export function reviewFixHandler(s: Services) {
  return async (ctx: JobContext) => {
    const h = s.projects.get(ctx.project.id);
    const ids = ctx.params.commentIds as string[] | undefined;
    const reviews = loadReviews(h);
    const targets = reviews.comments.filter((c) => (ids ? ids.includes(c.id) : c.status === 'open') && c.shotId);
    if (!targets.length) return { message: '没有可修改的批注（全局批注需要先指定镜头）' };
    const effects = loadEffects(h.root);
    const llm = await gateway().llm('llm.plan');
    const toRender = new Map<string, Comment[]>();
    for (const c of targets) {
      const plan = loadShotPlan(h)!;
      const shot = plan.shots.find((x) => x.id === c.shotId);
      if (!shot) continue;
      if (shot.locked) {
        c.status = 'rejected';
        c.fix = { summary: `${shot.id} 已锁定，不能被修改（先解锁）`, files: [] };
        continue;
      }
      ctx.ensureBudget();
      const effect = effects.find((e) => e.id === shot.effectId);
      const res = await llm.completeJson({
        task: 'review-fix',
        schema: FixSchema,
        system: '你是剪辑助理。把审片意见翻译成对一个镜头的最小修改：改参数、换效果模板、去掉动效，或说明需要人工处理。只改这个镜头。通用布局参数：_scale（缩放）、_dx/_dy（按画面比例平移）。',
        prompt: `镜头 ${shot.id}：口播「${shot.text}」\n当前效果：${shot.effectId ?? (shot.customComponent ? '自定义组件' : '无（人物画面）')}\n参数：${JSON.stringify(shot.params)}\n${effect ? `参数说明：${JSON.stringify(effect.paramsSchema)}` : ''}\n可用模板：${effects.map((e) => `${e.id}(${e.name})`).join('、')}\n审片意见（${c.type}${c.rect ? `，区域 ${JSON.stringify(c.rect)}` : ''}）：${c.text}`,
        mock: () => heuristicFix(c, shot, effects),
      });
      ctx.usage(res.usage, res.source, gateway().config('llm.plan'));
      const fix = res.data;
      const before = { params: { ...shot.params }, effectId: shot.effectId, preview: shot.preview?.path };
      if (fix.action === 'manual') {
        c.fix = { summary: fix.summary, files: [] };
        continue;
      }
      if (fix.action === 'remove-effect') Object.assign(shot, { effectId: undefined, customComponent: undefined, visualType: 'speaker', params: {}, preview: undefined, status: 'approved' });
      else if (fix.action === 'effect') Object.assign(shot, { effectId: fix.effectId, customComponent: undefined, visualType: shot.visualType === 'speaker' ? 'motion' : shot.visualType, params: fix.params ?? {}, status: 'planned' });
      else Object.assign(shot, { params: fix.params ?? shot.params, status: 'planned' });
      savePlan(h, plan);
      c.status = 'fixing';
      c.fix = { summary: fix.summary, files: [FILES.shotPlan], before: before.preview, beforeParams: before.params, afterParams: shot.params, beforeEffectId: before.effectId };
      if (fix.action !== 'remove-effect') toRender.set(shot.id, [...(toRender.get(shot.id) ?? []), c]);
      else c.status = 'proposed';
      ctx.log(`${c.id} → ${shot.id}: ${fix.summary}${res.source.mock ? ' (rules, mock LLM)' : ''}`);
    }
    saveReviews(h, reviews);
    if (toRender.size) {
      const child: JobContext = {
        job: ctx.job,
        project: ctx.project,
        params: { shotIds: [...toRender.keys()] },
        signal: ctx.signal,
        log: (t, l) => ctx.log(t, l),
        progress: (p, m) => ctx.progress(0.1 + p * 0.9, m),
        usage: (u, src, cfg) => ctx.usage(u, src, cfg),
        ensureBudget: () => ctx.ensureBudget(),
        setInputHash: () => undefined,
      };
      await shotGenerateHandler(s)(child);
      const plan = loadShotPlan(h)!;
      const fresh = loadReviews(h);
      for (const [shotId, cs] of toRender) {
        const shot = plan.shots.find((x) => x.id === shotId)!;
        for (const c of cs) {
          const fc = fresh.comments.find((x) => x.id === c.id)!;
          fc.status = 'proposed';
          fc.fix = { ...fc.fix!, after: shot.preview?.path, shotRevision: shot.revision };
        }
      }
      saveReviews(h, fresh);
    }
    const n = targets.length;
    return { message: `${n} 条批注已处理，${toRender.size} 个镜头重新渲染（其余镜头未动）` };
  };
}

/** Accept a proposed fix (keep it) or reject it (restore the shot as it was). */
export function decideFix(s: Services, h: ProjectHandle, commentId: string, accept: boolean): Comment {
  const reviews = loadReviews(h);
  const c = reviews.comments.find((x) => x.id === commentId);
  if (!c) throw Object.assign(new Error('comment not found'), { statusCode: 404 });
  if (accept) {
    c.status = 'fixed';
    c.resolvedInVersion = 'next';
    const plan = loadShotPlan(h);
    const shot = plan?.shots.find((x) => x.id === c.shotId);
    if (plan && shot && shot.status === 'needs_review') {
      shot.status = 'approved';
      savePlan(h, plan);
    }
  } else {
    const plan = loadShotPlan(h);
    const shot = plan?.shots.find((x) => x.id === c.shotId);
    if (plan && shot && c.fix?.beforeParams && !shot.locked) {
      const prevRev = (c.fix.shotRevision ?? shot.revision) - 1;
      const hadPreview = Boolean(c.fix.before);
      Object.assign(shot, {
        params: c.fix.beforeParams,
        effectId: c.fix.beforeEffectId,
        visualType: c.fix.beforeEffectId ? (shot.visualType === 'speaker' ? 'motion' : shot.visualType) : shot.visualType,
        status: hadPreview ? 'needs_review' : 'planned',
        ...(hadPreview && shot.preview ? { preview: { ...shot.preview, path: c.fix.before!, stills: shot.preview.stills.map((p) => p.replace(/_r\d+_f/, `_r${prevRev}_f`)) } } : {}),
      });
      savePlan(h, plan);
    }
    c.status = 'rejected';
  }
  saveReviews(h, reviews);
  return c;
}

export function reviewsMarkdown(h: ProjectHandle, title: string): string {
  const r = loadReviews(h);
  const pv = latestPreview(h);
  const fps = pv?.fps ?? 30;
  const status: Record<string, string> = { open: '待处理', fixing: '修改中', proposed: '待确认', fixed: '已解决', rejected: '已拒绝' };
  const sev: Record<string, string> = { must_fix: '必须改', should_fix: '建议改', nice_to_have: '可选' };
  const lines = [`# ${title} · 审片意见`, '', `版本 ${pv?.version ?? '—'} · ${r.comments.length} 条`, ''];
  const groups = new Map<string, Comment[]>();
  for (const c of r.comments) groups.set(c.shotId ?? '全局', [...(groups.get(c.shotId ?? '全局') ?? []), c]);
  for (const [k, cs] of groups) {
    lines.push(`## ${k}`, '');
    for (const c of cs) {
      const at = c.frame !== undefined ? formatTimecode(c.frame / fps) : '全片';
      lines.push(`- [${c.status === 'fixed' ? 'x' : ' '}] \`${at}\` ${c.text}（${sev[c.severity]} · ${status[c.status]}${c.author === 'vlm' ? ' · 视觉质检' : ''}）${c.fix ? `\n  - 处理：${c.fix.summary}` : ''}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
