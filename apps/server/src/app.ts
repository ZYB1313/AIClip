// Fastify app: same-origin UI + API on 127.0.0.1, per-launch token, SSE job events.
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ZodError } from 'zod';
import type { JobEvent } from '@aiclip/core';
import { env } from './env';
import { JobQueue } from './jobs';
import { ProjectService } from './projects';
import { loadSettings } from './settings';
import { registerWorkflows } from './workflows/register';
import { projectRoutes } from './routes/projects';
import { roughcutRoutes } from './routes/roughcut';
import { settingsRoutes } from './routes/settings';
import type { Services } from './workflows/services';
import { extraRoutes } from './routes/extra';
import { timelineRoutes } from './routes/timeline';

export interface App {
  app: FastifyInstance;
  services: Services;
}

const COOKIE = 'aiclip_session';

export async function buildApp(opts: { logger?: boolean } = {}): Promise<App> {
  const settings = loadSettings();
  const queue = new JobQueue({ media: settings.render.concurrency, render: settings.render.concurrency, ai: 2 });
  const services: Services = { projects: new ProjectService(), queue };
  registerWorkflows(services);

  const app = Fastify({ logger: opts.logger ? { level: 'info' } : false, disableRequestLogging: true, bodyLimit: 20 * 1024 * 1024 });
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: 64 * 1024 * 1024 * 1024, files: 50 } });
  await app.register(fastifyStatic, { root: existsSync(env.webDir) ? env.webDir : env.repoRoot, serve: false });

  // --- auth: one-time token → HttpOnly cookie → clean URL (PREFLIGHT R10)
  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!env.token || req.url === '/health') return;
    const q = req.query as Record<string, string | undefined>;
    if (q.token === env.token) {
      reply.setCookie(COOKIE, env.token, { httpOnly: true, sameSite: 'strict', path: '/' });
      if (req.method === 'GET' && !req.url.startsWith('/api/')) {
        const clean = req.url.replace(/([?&])token=[^&]*&?/, '$1').replace(/[?&]$/, '');
        return reply.redirect(clean || '/');
      }
      return;
    }
    if (req.cookies[COOKIE] === env.token || req.headers['x-aiclip-token'] === env.token || q.k === env.token) return;
    return reply.code(401).send({ error: 'unauthorized' });
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    if (err instanceof ZodError) {
      // say which field was wrong: a bare "invalid input" in the UI tells the user nothing
      const detail = err.issues.slice(0, 4).map((i) => `${i.path.join('.') || '(请求体)'}：${i.message}`).join('；');
      return reply.code(400).send({ error: `请求参数不正确（${detail}）`, issues: err.issues });
    }
    const code = err.statusCode && err.statusCode >= 400 ? err.statusCode : 500;
    if (code >= 500) app.log.error(err);
    return reply.code(code).send({ error: err.message });
  });

  app.get('/health', async () => ({ ok: true, name: 'aiclip', pid: process.pid }));

  // --- jobs
  app.get('/api/jobs/:jobId', async (req) => {
    const { jobId } = req.params as { jobId: string };
    const job = queue.get(jobId);
    if (!job) throw Object.assign(new Error('job not found'), { statusCode: 404 });
    return { job, logs: queue.logs(jobId) };
  });
  app.post('/api/jobs/:jobId/retry', async (req) => ({ job: queue.retry((req.params as { jobId: string }).jobId) }));
  app.post('/api/jobs/:jobId/cancel', async (req) => {
    queue.cancel((req.params as { jobId: string }).jobId);
    return { ok: true };
  });
  app.get('/api/jobs/:jobId/events', (req, reply) => {
    const { jobId } = req.params as { jobId: string };
    const job = queue.get(jobId);
    if (!job) return reply.code(404).send({ error: 'job not found' });
    sse(reply, (send) => {
      send({ jobId, kind: 'state', at: new Date().toISOString(), job });
      const off = queue.subscribe(jobId, (e) => {
        send(e);
        if (e.job && ['succeeded', 'failed', 'canceled', 'paused'].includes(e.job.status) && e.kind === 'state') setTimeout(() => reply.raw.end(), 50);
      });
      return off;
    });
  });
  // all job events of one project (crew panel)
  app.get('/api/projects/:id/events', (req, reply) => {
    const { id } = req.params as { id: string };
    services.projects.get(id);
    sse(reply, (send) => queue.subscribeAll((e) => e.job?.projectId === id && send(e)));
  });

  await projectRoutes(app, services);
  await roughcutRoutes(app, services);
  await settingsRoutes(app, services);
  await extraRoutes(app, services);
  await timelineRoutes(app, services);

  // --- SPA
  app.get('/*', async (req, reply) => {
    if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'not found' });
    if (!existsSync(join(env.webDir, 'index.html'))) return reply.type('text/plain').send('AIClip server is running. Build the web UI (pnpm build) or use the Vite dev server.');
    const path = (req.params as { '*': string })['*'];
    if (path && existsSync(join(env.webDir, path))) return reply.sendFile(path, env.webDir);
    return reply.sendFile('index.html', env.webDir);
  });

  return { app, services };
}

function sse(reply: FastifyReply, start: (send: (e: JobEvent) => void) => () => void) {
  reply.hijack();
  reply.raw.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  reply.raw.write(': connected\n\n');
  const send = (e: JobEvent) => reply.raw.write(`event: ${e.kind}\ndata: ${JSON.stringify(e)}\n\n`);
  const off = start(send);
  const ping = setInterval(() => reply.raw.write(': ping\n\n'), 15_000);
  reply.raw.on('close', () => {
    clearInterval(ping);
    off();
  });
}
