import type { FastifyInstance } from 'fastify';
import { existsSync, mkdirSync } from 'node:fs';
import { z } from 'zod';
import { AssetKindSchema, FILES, STYLE_PRESETS, SubtitleStyleSchema } from '@aiclip/core';
import { ProjectService } from '../projects';
import { jobProject, type Services } from '../workflows/services';

const CreateSchema = z.object({
  title: z.string().min(1).max(80),
  aspect: z.enum(['16:9', '9:16', '1:1']).optional(),
  targetDuration: z.number().positive().optional(),
  stylePreset: z.enum(STYLE_PRESETS).optional(),
  platform: z.string().optional(),
  directorNote: z.string().optional(),
  budgetLimit: z.number().nonnegative().optional(),
  script: z.string().optional(),
});

const PatchSchema = z.object({
  title: z.string().min(1).max(80).optional(),
  targetDuration: z.number().positive().optional(),
  stylePreset: z.enum(STYLE_PRESETS).optional(),
  platform: z.string().optional(),
  directorNote: z.string().optional(),
  budgetLimit: z.number().nonnegative().optional(),
  subtitleStyle: SubtitleStyleSchema.optional(),
});

const TEXT_FILES = new Set<string>([FILES.agents, FILES.script, FILES.refsMd]);

export async function projectRoutes(app: FastifyInstance, s: Services) {
  const summary = (id: string) => {
    const h = s.projects.get(id);
    const jp = jobProject(s, h);
    s.queue.remember(jp);
    const project = s.projects.read(h);
    const assets = s.projects.assets(h).assets;
    return { project, root: h.root, cost: s.queue.projectCost(jp), poster: assets.find((a) => a.kind === 'aroll' && a.posterPath)?.posterPath ?? null, assetCount: assets.length };
  };

  app.get('/api/projects', async () => ({ projectsRoot: s.projects.projectsRoot(), projects: s.projects.scan().map((p) => summary(p.project.id)) }));

  app.post('/api/projects', async (req) => {
    const h = s.projects.create(CreateSchema.parse(req.body));
    return summary(h.id);
  });

  app.post('/api/projects/open', async (req) => {
    const { root } = z.object({ root: z.string().min(3) }).parse(req.body);
    if (!existsSync(root)) throw Object.assign(new Error('folder not found'), { statusCode: 404 });
    return summary(s.projects.open(root).id);
  });

  app.get('/api/projects/:id', async (req) => {
    const { id } = req.params as { id: string };
    const h = s.projects.get(id);
    return { ...summary(id), assets: s.projects.assets(h).assets, jobs: s.queue.list(jobProject(s, h), 50) };
  });

  app.patch('/api/projects/:id', async (req) => {
    const { id } = req.params as { id: string };
    const patch = PatchSchema.parse(req.body);
    const project = s.projects.update(s.projects.get(id), (p) => void Object.assign(p, patch));
    return { project };
  });

  app.get('/api/projects/:id/jobs', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    return { jobs: s.queue.list(jobProject(s, h)) };
  });

  // Upload files (multipart). Field "kind" before the files selects the asset kind; otherwise guessed from the extension.
  app.post('/api/projects/:id/assets', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    const imported = [];
    let kind: z.infer<typeof AssetKindSchema> | null = null;
    let autoTranscribe = false;
    for await (const part of req.parts()) {
      if (part.type === 'field' && part.fieldname === 'kind') kind = AssetKindSchema.parse(part.value);
      if (part.type === 'field' && part.fieldname === 'autoTranscribe') autoTranscribe = part.value === 'true';
      if (part.type === 'file') {
        const k = kind ?? ProjectService.guessKind(part.filename);
        imported.push(await s.projects.importAsset(h, k, part.filename, { stream: part.file }));
      }
    }
    const fresh = imported.filter((i) => !i.duplicate).map((i) => i.asset.id);
    const job = fresh.length ? s.queue.enqueue(jobProject(s, h), 'ingest', { assetIds: fresh, autoTranscribe }) : null;
    return { imported, job };
  });

  // Import by local path (desktop shell drag & drop, scripts).
  app.post('/api/projects/:id/assets/import-paths', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    const { paths, kind } = z.object({ paths: z.array(z.string()).min(1), kind: AssetKindSchema.optional() }).parse(req.body);
    const imported = [];
    for (const p of [...paths].sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }))) {
      if (!existsSync(p)) throw Object.assign(new Error(`file not found: ${p}`), { statusCode: 400 });
      imported.push(await s.projects.importAsset(h, kind ?? ProjectService.guessKind(p), p.split(/[\\/]/).pop()!, { path: p }));
    }
    const fresh = imported.filter((i) => !i.duplicate).map((i) => i.asset.id);
    const job = fresh.length ? s.queue.enqueue(jobProject(s, h), 'ingest', { assetIds: fresh }) : null;
    return { imported, job };
  });

  app.patch('/api/projects/:id/assets/:assetId', async (req) => {
    const { id, assetId } = req.params as { id: string; assetId: string };
    const patch = z.object({ kind: AssetKindSchema.optional(), tags: z.array(z.string()).optional(), description: z.string().optional(), order: z.number().int().optional(), source: z.string().optional(), license: z.string().optional() }).parse(req.body);
    const h = s.projects.get(id);
    s.projects.updateAsset(h, assetId, (a) => void Object.assign(a, patch));
    return { assets: s.projects.assets(h).assets };
  });

  app.get('/api/projects/:id/health', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    return s.projects.health(h);
  });

  /** Rebuild derived files (proxies, thumbnails, waveforms) after a copy/sync; Remotion bundles rebuild on demand. */
  app.post('/api/projects/:id/rebuild-cache', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    const { missingDerived } = s.projects.health(h);
    if (!missingDerived.length) return { job: null, message: '缓存完整，不需要重建' };
    return { job: s.queue.enqueue(jobProject(s, h), 'ingest', { assetIds: missingDerived }) };
  });

  app.post('/api/projects/:id/export-portable', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    const { dest } = z.object({ dest: z.string().min(3) }).parse(req.body);
    mkdirSync(dest, { recursive: true });
    return { path: s.projects.exportPortable(h, dest) };
  });

  app.post('/api/projects/:id/ingest', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    const { assetIds } = z.object({ assetIds: z.array(z.string()).optional() }).parse(req.body ?? {});
    return { job: s.queue.enqueue(jobProject(s, h), 'ingest', { assetIds }) };
  });

  app.post('/api/projects/:id/transcribe', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    return { job: s.queue.enqueue(jobProject(s, h), 'transcribe', {}) };
  });

  // Serve project files (proxies, previews, stills) with HTTP Range.
  app.get('/api/projects/:id/files/*', async (req, reply) => {
    const h = s.projects.get((req.params as { id: string }).id);
    const rel = decodeURIComponent((req.params as { '*': string })['*']);
    s.projects.abs(h, rel); // throws when the path escapes the project
    reply.header('cache-control', 'no-cache');
    return reply.sendFile(rel, h.root, { acceptRanges: true });
  });

  app.get('/api/projects/:id/text', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    const { path } = z.object({ path: z.string() }).parse(req.query);
    if (!TEXT_FILES.has(path)) throw Object.assign(new Error('not an editable text file'), { statusCode: 400 });
    return { path, text: s.projects.readText(h, path) };
  });

  app.put('/api/projects/:id/text', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    const { path, text } = z.object({ path: z.string(), text: z.string() }).parse(req.body);
    if (!TEXT_FILES.has(path)) throw Object.assign(new Error('not an editable text file'), { statusCode: 400 });
    s.projects.writeText(h, path, text);
    return { ok: true };
  });
}
