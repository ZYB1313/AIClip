import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { FILES } from '@vibedeck/core';
import { loadRenderReport } from '../workflows/final';
import { installEffect, listLibrary, promoteShot, setLibraryStatus } from '../workflows/library';
import { savePlan } from '../workflows/motion';
import { applyRules, exportSkill, loadRetro, rulesDiff } from '../workflows/retro';
import { jobProject, type Services } from '../workflows/services';
import { loadShotPlan } from '../workflows/storyboard';
import { RetroSchema } from '@vibedeck/core';
import { writeJsonVersioned } from '../fsutil';

export async function finalRoutes(app: FastifyInstance, s: Services) {
  app.get('/api/projects/:id/final', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    const retro = loadRetro(h);
    const agents = s.projects.readText(h, FILES.agents);
    return { report: loadRenderReport(h), retro, rulesDiff: retro ? rulesDiff(agents, retro.rules.filter((r) => r.status === 'proposed')) : '', costByJob: s.queue.costByType(jobProject(s, h)), agentsVersions: s.projects.textVersions(h, FILES.agents).length };
  });
  app.post('/api/projects/:id/final/render', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    const { burnSubtitles, force } = z.object({ burnSubtitles: z.boolean().default(true), force: z.boolean().default(false) }).parse(req.body ?? {});
    return { job: s.queue.enqueue(jobProject(s, h), 'final_render', { burnSubtitles, force }) };
  });
  /** Final approval: lock every shot and the storyboard; the delivered version becomes read-only to AI tools. */
  app.post('/api/projects/:id/final/:action', async (req) => {
    const { id, action } = req.params as { id: string; action: string };
    if (action !== 'approve' && action !== 'reopen') throw Object.assign(new Error('unknown action'), { statusCode: 404 });
    const h = s.projects.get(id);
    if (action === 'approve' && !loadRenderReport(h)) throw Object.assign(new Error('先渲染成片再终审'), { statusCode: 409 });
    const plan = loadShotPlan(h);
    if (plan && action === 'approve') {
      for (const sh of plan.shots) Object.assign(sh, { locked: true, status: 'locked' });
      plan.locked = true;
      savePlan(h, plan);
    }
    return { project: s.projects.update(h, (p) => void Object.assign(p.gates, { finalLocked: action === 'approve', storyboardLocked: action === 'approve' ? true : p.gates.storyboardLocked })) };
  });
  app.post('/api/projects/:id/retro', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    return { job: s.queue.enqueue(jobProject(s, h), 'retro', {}) };
  });
  app.post('/api/projects/:id/retro/rules', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    const { accept, reject } = z.object({ accept: z.array(z.string()).default([]), reject: z.array(z.string()).default([]) }).parse(req.body ?? {});
    const retro = loadRetro(h);
    if (!retro) throw Object.assign(new Error('还没有复盘'), { statusCode: 409 });
    const chosen = retro.rules.filter((r) => accept.includes(r.id) && r.status === 'proposed');
    if (chosen.length) s.projects.writeText(h, FILES.agents, applyRules(s.projects.readText(h, FILES.agents), chosen));
    for (const r of retro.rules) {
      if (accept.includes(r.id)) r.status = 'accepted';
      if (reject.includes(r.id)) r.status = 'rejected';
    }
    writeJsonVersioned(h.root, FILES.retro, RetroSchema, retro);
    return { retro, agents: s.projects.readText(h, FILES.agents) };
  });
  app.post('/api/projects/:id/skill-export', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    return { path: exportSkill(s, h) };
  });

  // cross-project effect library
  app.get('/api/library/effects', async () => ({ effects: listLibrary() }));
  app.post('/api/projects/:id/shots/:shotId/promote', async (req) => {
    const { id, shotId } = req.params as { id: string; shotId: string };
    const h = s.projects.get(id);
    const meta = z.object({ id: z.string(), name: z.string().min(1), englishName: z.string().optional(), category: z.string().default('图形与文字'), useCases: z.array(z.string()).optional() }).parse(req.body);
    return { effect: promoteShot(h, s.projects.read(h).title, shotId, meta) };
  });
  app.post('/api/library/effects/:eid/:action', async (req) => {
    const { eid, action } = req.params as { eid: string; action: string };
    if (action === 'approve') return { effect: setLibraryStatus(eid, 'library') };
    if (action === 'demote') return { effect: setLibraryStatus(eid, 'candidate') };
    if (action === 'remove') return { effect: setLibraryStatus(eid, 'remove') };
    throw Object.assign(new Error('unknown action'), { statusCode: 404 });
  });
  app.post('/api/projects/:id/effects/:eid/install', async (req) => {
    const { id, eid } = req.params as { id: string; eid: string };
    installEffect(s.projects.get(id).root, eid);
    return { ok: true };
  });
}
