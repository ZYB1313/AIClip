import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { listPreviews } from '../workflows/assemble';
import { loadQa } from '../workflows/qa';
import { addComment, decideFix, loadReviews, NewCommentSchema, reviewsMarkdown, saveReviews } from '../workflows/review';
import { jobProject, type Services } from '../workflows/services';
import { loadShotPlan } from '../workflows/storyboard';

export async function reviewRoutes(app: FastifyInstance, s: Services) {
  app.get('/api/projects/:id/review', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    return { previews: listPreviews(h), reviews: loadReviews(h), qa: loadQa(h), shotPlan: loadShotPlan(h) };
  });
  app.post('/api/projects/:id/previews', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    const { burnSubtitles } = z.object({ burnSubtitles: z.boolean().default(true) }).parse(req.body ?? {});
    return { job: s.queue.enqueue(jobProject(s, h), 'preview_assemble', { burnSubtitles }) };
  });
  app.post('/api/projects/:id/comments', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    return { comment: addComment(h, NewCommentSchema.parse(req.body)) };
  });
  app.patch('/api/projects/:id/comments/:cid', async (req) => {
    const { id, cid } = req.params as { id: string; cid: string };
    const h = s.projects.get(id);
    const patch = z.object({ text: z.string().min(1).optional(), shotId: z.string().optional(), severity: z.enum(['must_fix', 'should_fix', 'nice_to_have']).optional(), status: z.enum(['open', 'fixed', 'rejected']).optional() }).parse(req.body);
    const r = loadReviews(h);
    const c = r.comments.find((x) => x.id === cid);
    if (!c) throw Object.assign(new Error('comment not found'), { statusCode: 404 });
    Object.assign(c, patch);
    saveReviews(h, r);
    return { comment: c };
  });
  app.delete('/api/projects/:id/comments/:cid', async (req) => {
    const { id, cid } = req.params as { id: string; cid: string };
    const h = s.projects.get(id);
    const r = loadReviews(h);
    r.comments = r.comments.filter((x) => x.id !== cid);
    saveReviews(h, r);
    return { ok: true };
  });
  app.post('/api/projects/:id/comments/fix', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    const { commentIds } = z.object({ commentIds: z.array(z.string()).optional() }).parse(req.body ?? {});
    return { job: s.queue.enqueue(jobProject(s, h), 'review_fix', { commentIds }) };
  });
  app.post('/api/projects/:id/comments/:cid/:decision', async (req) => {
    const { id, cid, decision } = req.params as { id: string; cid: string; decision: string };
    if (decision !== 'accept' && decision !== 'reject') throw Object.assign(new Error('unknown decision'), { statusCode: 404 });
    return { comment: decideFix(s, s.projects.get(id), cid, decision === 'accept') };
  });
  app.get('/api/projects/:id/reviews.md', async (req, reply) => {
    const h = s.projects.get((req.params as { id: string }).id);
    reply.type('text/markdown; charset=utf-8');
    return reviewsMarkdown(h, s.projects.read(h).title);
  });
  app.post('/api/projects/:id/qa', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    return { job: s.queue.enqueue(jobProject(s, h), 'vlm_qa', {}) };
  });
  /** QA finding → review comment (author vlm), so it goes through the same fix flow */
  app.post('/api/projects/:id/qa/:fid/comment', async (req) => {
    const { id, fid } = req.params as { id: string; fid: string };
    const h = s.projects.get(id);
    const f = loadQa(h)?.findings.find((x) => x.id === fid);
    if (!f) throw Object.assign(new Error('finding not found'), { statusCode: 404 });
    const fps = listPreviews(h).at(-1)?.fps ?? 30;
    return { comment: addComment(h, { type: f.rect ? 'region' : 'point', time: f.startFrame !== undefined ? f.startFrame / fps : undefined, rect: f.rect, text: f.message, severity: f.severity === 'error' ? 'must_fix' : 'should_fix', shotId: f.shotId, author: 'vlm' }) };
  });
}
