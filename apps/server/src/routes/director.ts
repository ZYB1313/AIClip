import type { FastifyInstance } from 'fastify';
import { join } from 'node:path';
import { z } from 'zod';
import { AudioPlanSchema, BrollPrefsSchema, CaptionsFileSchema, FILES, INTENTS, isAutoBroll, ShotSchema, type Shot } from '@aiclip/core';
import { nowIso, readJsonIf, writeJsonVersioned } from '../fsutil';
import { sentencesUnder } from '../workflows/footage';
import { ensureBuiltinEffects } from '../workflows/library';
import { loadMusic } from '../workflows/music';
import { paramsZod, savePlan, shotProps } from '../workflows/motion';
import { readTimeline } from '../workflows/roughcut';
import { jobProject, type Services } from '../workflows/services';
import { loadEffects, loadShotPlan } from '../workflows/storyboard';

const conflict = (m: string) => Object.assign(new Error(m), { statusCode: 409 });

const ShotPatch = z.object({
  intent: z.enum(INTENTS).optional(),
  intentNote: z.string().optional(),
  visualType: ShotSchema.shape.visualType.optional(),
  layout: z.enum(['overlay', 'fullframe']).optional(),
  effectId: z.string().nullable().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  acceptance: z.array(z.string()).optional(),
  notes: z.string().optional(),
  transitionIn: ShotSchema.shape.transitionIn.optional(),
  transitionOut: ShotSchema.shape.transitionOut.optional(),
  assetIds: z.array(z.string()).optional(),
  refs: ShotSchema.shape.refs.optional(),
  /** ask for a hand-written component instead of a template */
  custom: z.boolean().optional(),
});

export async function directorRoutes(app: FastifyInstance, s: Services) {
  app.get('/api/projects/:id/director', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    ensureBuiltinEffects(h.root);
    const { beatmap, audioPlan } = loadMusic(h);
    return { beatmap, audioPlan, shotPlan: loadShotPlan(h), effects: loadEffects(h.root), timeline: readTimeline(h), captions: readJsonIf(join(h.root, FILES.captions), CaptionsFileSchema) };
  });

  app.post('/api/projects/:id/music/plan', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    return { job: s.queue.enqueue(jobProject(s, h), 'music_plan', {}) };
  });

  app.put('/api/projects/:id/music', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    if (s.projects.read(h).gates.musicLocked) throw conflict('音乐已锁定');
    const plan = loadMusic(h).audioPlan;
    if (!plan) throw conflict('还没有音乐方案');
    const { bgm } = z.object({ bgm: AudioPlanSchema.shape.bgm }).parse(req.body);
    plan.bgm = bgm;
    return { audioPlan: writeJsonVersioned(h.root, FILES.audioPlan, AudioPlanSchema, plan) };
  });

  app.post('/api/projects/:id/music/:action', async (req) => {
    const { id, action } = req.params as { id: string; action: string };
    if (action !== 'lock' && action !== 'unlock') throw Object.assign(new Error('unknown action'), { statusCode: 404 });
    const h = s.projects.get(id);
    const plan = loadMusic(h).audioPlan;
    if (!plan && action === 'lock') throw conflict('还没有音乐方案（没有背景音乐时也可以生成纯人声方案）');
    if (plan) writeJsonVersioned(h.root, FILES.audioPlan, AudioPlanSchema, { ...plan, locked: action === 'lock' });
    return { project: s.projects.update(h, (p) => void (p.gates.musicLocked = action === 'lock')) };
  });

  app.post('/api/projects/:id/storyboard/plan', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    // tolerant: older desktop builds sent { force: {} } (an async confirm() Promise serialised as an object)
    const { force } = z.object({ force: z.unknown().optional() }).parse(req.body ?? {});
    return { job: s.queue.enqueue(jobProject(s, h), 'storyboard_plan', { force: force === true }) };
  });

  /** 分析画面内容 (vision model on frames) for the given / all not yet analysed visual assets */
  app.post('/api/projects/:id/footage/analyze', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    const body = z.object({ assetIds: z.array(z.string()).optional(), force: z.boolean().default(false) }).parse(req.body ?? {});
    return { job: s.queue.enqueue(jobProject(s, h), 'footage_analyze', body) };
  });

  /** 按口播自动配画面: mode all = every sentence (voice-over without picture), relevant = where content fits */
  app.post('/api/projects/:id/broll/match', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    const body = z
      .object({
        mode: z.enum(['auto', 'all', 'relevant']).default('auto'),
        replace: z.boolean().default(true),
        /** look at a frame of every pick with the vision model (real providers only) */
        verify: z.boolean().default(true),
        /** only redo this part of the timeline */
        range: z.object({ startFrame: z.number().int().nonnegative(), endFrame: z.number().int().positive() }).optional(),
      })
      .parse(req.body ?? {});
    return { job: s.queue.enqueue(jobProject(s, h), 'broll_match', body) };
  });

  /** 这里不要这段画面: remember the piece as turned down for the sentences it sits under, and (auto shots) match that part again */
  app.post('/api/projects/:id/broll/reject', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    const { shotId, rematch } = z.object({ shotId: z.string().min(1), rematch: z.boolean().default(true) }).parse(req.body ?? {});
    const shot = loadShotPlan(h)?.shots.find((x) => x.id === shotId);
    if (!shot) throw Object.assign(new Error('找不到这个镜头'), { statusCode: 404 });
    const media = shot.params.media;
    if (typeof media !== 'string') throw conflict('这个镜头没有画面素材');
    const fps = readTimeline(h)?.fps ?? s.projects.read(h).fps;
    const start = Math.max(0, Number(shot.params.mediaStart ?? 0) || 0);
    const end = Math.round((start + (shot.endFrame - shot.startFrame) / fps) * 100) / 100;
    const texts = sentencesUnder(h, shot.startFrame, shot.endFrame);
    const project = s.projects.update(h, (p) => {
      const prefs = BrollPrefsSchema.parse(p.brollPrefs ?? {});
      prefs.rejects = [...prefs.rejects, ...(texts.length ? texts : ['']).map((text) => ({ assetId: media, start, end, text: text.slice(0, 400), at: nowIso() }))].slice(-300);
      p.brollPrefs = prefs;
    });
    const job = rematch && isAutoBroll(shot) ? s.queue.enqueue(jobProject(s, h), 'broll_match', { mode: 'auto', replace: true, verify: true, range: { startFrame: shot.startFrame, endFrame: shot.endFrame } }) : null;
    return { project, job };
  });

  app.post('/api/projects/:id/storyboard/:action', async (req) => {
    const { id, action } = req.params as { id: string; action: string };
    if (action !== 'lock' && action !== 'unlock') throw Object.assign(new Error('unknown action'), { statusCode: 404 });
    const h = s.projects.get(id);
    const plan = loadShotPlan(h);
    if (!plan) throw conflict('还没有分镜');
    plan.locked = action === 'lock';
    savePlan(h, plan);
    return { project: s.projects.update(h, (p) => void (p.gates.storyboardLocked = action === 'lock')) };
  });

  app.patch('/api/projects/:id/shots/:shotId', async (req) => {
    const { id, shotId } = req.params as { id: string; shotId: string };
    const h = s.projects.get(id);
    const plan = loadShotPlan(h);
    const shot = plan?.shots.find((x) => x.id === shotId);
    if (!plan || !shot) throw Object.assign(new Error('shot not found'), { statusCode: 404 });
    if (shot.locked) throw conflict(`${shotId} 已锁定，先解锁`);
    const patch = ShotPatch.parse(req.body);
    const { effectId, custom, ...rest } = patch;
    // Check params against the effect's manifest now, so a bad value is reported where it was typed.
    const targetEffect = loadEffects(h.root).find((e) => e.id === (effectId === undefined ? shot.effectId : effectId));
    if (rest.params && targetEffect) {
      const r = paramsZod(targetEffect).safeParse(rest.params);
      if (!r.success) throw Object.assign(new Error(`参数不符合「${targetEffect.name}」：${r.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('；')}`), { statusCode: 400 });
      rest.params = r.data;
    }
    Object.assign(shot, rest);
    if (custom) {
      shot.customComponent = `06-动效工程/remotion/src/shots/${shot.id}.tsx`;
      shot.effectId = undefined;
      if (shot.visualType === 'speaker') shot.visualType = 'motion';
    }
    if (effectId !== undefined) {
      shot.effectId = effectId ?? undefined;
      shot.customComponent = undefined;
      if (effectId) shot.visualType = shot.visualType === 'speaker' ? 'motion' : shot.visualType;
    }
    if (shot.status !== 'planned' && shot.status !== 'draft') shot.status = 'planned';
    return { shot: savePlan(h, plan).shots.find((x) => x.id === shotId) };
  });

  /** Props for the in-browser live preview (built-in templates): same as the renderer gets, with same-origin URLs. */
  app.get('/api/projects/:id/shots/:shotId/props', async (req) => {
    const { id, shotId } = req.params as { id: string; shotId: string };
    const h = s.projects.get(id);
    const shot = loadShotPlan(h)?.shots.find((x) => x.id === shotId);
    const tl = readTimeline(h);
    if (!shot || !tl) throw Object.assign(new Error('shot not found'), { statusCode: 404 });
    return { props: shotProps(s, h, tl, shot, 'proxy', 1, true) };
  });

  app.post('/api/projects/:id/shots/generate', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    const { shotIds, feedback } = z.object({ shotIds: z.array(z.string()).optional(), feedback: z.string().optional() }).parse(req.body ?? {});
    return { job: s.queue.enqueue(jobProject(s, h), 'shot_generate', { shotIds, feedback }) };
  });

  app.post('/api/projects/:id/shots/:shotId/:action', async (req) => {
    const { id, shotId, action } = req.params as { id: string; shotId: string; action: string };
    const h = s.projects.get(id);
    if (action === 'generate') return { job: s.queue.enqueue(jobProject(s, h), 'shot_generate', { shotIds: [shotId], feedback: (req.body as { feedback?: string } | null)?.feedback }) };
    const plan = loadShotPlan(h);
    const shot = plan?.shots.find((x) => x.id === shotId);
    if (!plan || !shot) throw Object.assign(new Error('shot not found'), { statusCode: 404 });
    const set = (patch: Partial<Shot>) => Object.assign(shot, patch);
    if (action === 'approve') set({ status: 'approved' });
    else if (action === 'lock') {
      if (!['approved', 'rendered', 'needs_review', 'preview'].includes(shot.status)) throw conflict('先生成并通过预览再锁定');
      set({ status: 'locked', locked: true });
    } else if (action === 'unlock') set({ status: 'approved', locked: false, revision: shot.revision });
    else throw Object.assign(new Error('unknown action'), { statusCode: 404 });
    return { shot: savePlan(h, plan).shots.find((x) => x.id === shotId) };
  });
}
