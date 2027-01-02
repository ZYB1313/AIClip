import type { FastifyInstance } from 'fastify';
import { join } from 'node:path';
import { z } from 'zod';
import { ArrangementSchema, CaptionsFileSchema, FILES, replaceInCaptions, replaceInSegments, ReplacementSchema, RoughcutPlanSchema, RoughcutSettingsSchema, TranscriptSchema } from '@aiclip/core';
import { newId, nowIso, readJsonIf, writeJsonVersioned } from '../fsutil';
import { loadPlan, previewTimeline, readTimeline } from '../workflows/roughcut';
import { jobProject, type Services } from '../workflows/services';

const EditSchema = z.object({
  decisions: z.array(z.object({ id: z.string(), decision: z.enum(['pending', 'accepted', 'rejected']) })).default([]),
  /** accept or reject every item of the given colours in one go */
  bulk: z.object({ colors: z.array(z.enum(['red', 'yellow', 'gray'])), decision: z.enum(['pending', 'accepted', 'rejected']) }).optional(),
  addManual: z.array(z.object({ assetId: z.string(), start: z.number(), end: z.number(), text: z.string().default('') })).default([]),
  remove: z.array(z.string()).default([]),
  settings: RoughcutSettingsSchema.partial().optional(),
  /** new sentence arrangement; null restores the original order */
  arrangement: ArrangementSchema.omit({ source: true }).nullable().optional(),
});

export async function roughcutRoutes(app: FastifyInstance, s: Services) {
  app.get('/api/projects/:id/transcript', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    return { transcript: readJsonIf(join(h.root, FILES.transcript), TranscriptSchema) };
  });

  /**
   * Batch find → replace in the transcript and in the timeline's captions (word timings kept).
   * `remember` also adds the pairs to the project, so every later transcription gets them too.
   */
  app.post('/api/projects/:id/transcript/replace', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    const { pairs, remember } = z.object({ pairs: z.array(ReplacementSchema).min(1).max(500), remember: z.boolean().default(true) }).parse(req.body);
    const clean = pairs.filter((p) => p.from.trim() && p.from !== p.to).map((p) => ({ from: p.from.trim(), to: p.to.trim() }));
    if (!clean.length) throw Object.assign(new Error('没有要替换的词'), { statusCode: 400 });
    let inTranscript = 0;
    let inCaptions = 0;
    const tr = readJsonIf(join(h.root, FILES.transcript), TranscriptSchema);
    if (tr) {
      const r = replaceInSegments(tr.segments, clean);
      inTranscript = r.count;
      if (r.count) writeJsonVersioned(h.root, FILES.transcript, TranscriptSchema, { ...tr, segments: r.segments });
    }
    const caps = readJsonIf(join(h.root, FILES.captions), CaptionsFileSchema);
    if (caps) {
      const r = replaceInCaptions(caps.captions, clean);
      inCaptions = r.count;
      if (r.count) writeJsonVersioned(h.root, FILES.captions, CaptionsFileSchema, { ...caps, captions: r.captions });
    }
    const project = remember
      ? s.projects.update(h, (p) => {
          const rest = p.transcription.replacements.filter((x) => !clean.some((c) => c.from === x.from));
          p.transcription.replacements = [...rest, ...clean].slice(-500);
        })
      : s.projects.read(h);
    return { inTranscript, inCaptions, project };
  });

  app.get('/api/projects/:id/roughcut', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    const plan = loadPlan(h);
    const timeline = readTimeline(h);
    const captions = readJsonIf(join(h.root, FILES.captions), CaptionsFileSchema);
    let preview = null;
    if (plan) {
      try {
        preview = previewTimeline(s, h, plan, 'preview', false);
      } catch {
        preview = null;
      }
    }
    return { plan, timeline, captions, preview };
  });

  app.post('/api/projects/:id/roughcut/plan', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    const body = z.object({ instruction: z.string().optional(), settings: RoughcutSettingsSchema.partial().optional() }).parse(req.body ?? {});
    return { job: s.queue.enqueue(jobProject(s, h), 'roughcut_plan', body) };
  });

  // Transcript editing: decisions, manual cuts (deleting text), settings. Pure JSON edit, instant.
  app.put('/api/projects/:id/roughcut', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    if (s.projects.read(h).gates.roughcutLocked) throw Object.assign(new Error('粗剪已锁定，解锁后才能修改'), { statusCode: 409 });
    const edit = EditSchema.parse(req.body);
    const plan = loadPlan(h);
    if (!plan) throw Object.assign(new Error('还没有粗剪方案'), { statusCode: 409 });
    const byId = new Map(plan.items.map((i) => [i.id, i]));
    for (const d of edit.decisions) {
      const it = byId.get(d.id);
      if (it) it.decision = d.decision;
    }
    if (edit.bulk) for (const it of plan.items) if (edit.bulk.colors.includes(it.color)) it.decision = edit.bulk.decision;
    plan.items = plan.items.filter((i) => !edit.remove.includes(i.id));
    for (const m of edit.addManual) {
      if (m.end <= m.start) continue;
      plan.items.push({ id: newId('cut'), kind: 'manual', assetId: m.assetId, start: m.start, end: m.end, text: m.text, reason: '手动删除', confidence: 1, color: 'red', decision: 'accepted' });
    }
    if (edit.settings) plan.settings = RoughcutSettingsSchema.parse({ ...plan.settings, ...edit.settings });
    if (edit.arrangement === null) plan.arrangement = undefined;
    else if (edit.arrangement) plan.arrangement = { ...edit.arrangement, note: edit.arrangement.note || '手动调整', source: { provider: 'user', model: 'manual', mock: false } };
    plan.updatedAt = nowIso();
    const saved = writeJsonVersioned(h.root, FILES.roughcutPlan, RoughcutPlanSchema, plan);
    return { plan: saved, preview: previewTimeline(s, h, saved, 'preview', false) };
  });

  // One-click editing tricks: 爆点前置 (hook) or AI restructure; a job because it may call the LLM.
  app.post('/api/projects/:id/roughcut/arrange', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    const body = z.object({ op: z.enum(['hook', 'restructure']), mode: z.enum(['copy', 'move']).default('copy'), instruction: z.string().optional() }).parse(req.body ?? {});
    return { job: s.queue.enqueue(jobProject(s, h), 'roughcut_arrange', body) };
  });

  app.post('/api/projects/:id/roughcut/apply', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    const { force } = z.object({ force: z.boolean().default(false) }).parse(req.body ?? {});
    return { job: s.queue.enqueue(jobProject(s, h), 'roughcut_apply', { force }) };
  });

  app.post('/api/projects/:id/roughcut/unlock', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    const project = s.projects.update(h, (p) => void (p.gates.roughcutLocked = false));
    return { project };
  });

  app.post('/api/projects/:id/roughcut/export', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    const body = z.object({ quality: z.enum(['draft', 'full']).default('full'), burnSubtitles: z.boolean().default(true) }).parse(req.body ?? {});
    return { job: s.queue.enqueue(jobProject(s, h), 'roughcut_export', body) };
  });
}
