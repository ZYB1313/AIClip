import type { FastifyInstance } from 'fastify';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { AssetKindSchema, BrollPrefsSchema, FILES, RoughcutPlanSchema, STYLE_PRESETS, SubtitleStyleSchema, TranscriptionOptionsSchema, TranscriptSchema } from '@aiclip/core';
import { nowIso, readJsonIf, writeJsonVersioned } from '../fsutil';
import { ProjectService, type ProjectHandle } from '../projects';
import { loadMusic } from '../workflows/music';
import { loadPlan, readTimeline } from '../workflows/roughcut';
import { jobProject, type Services } from '../workflows/services';
import { loadShotPlan } from '../workflows/storyboard';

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
  transcription: TranscriptionOptionsSchema.optional(),
  brollPrefs: BrollPrefsSchema.optional(),
});

/** Where an asset is still used (timeline, shots, music); empty when it can go. */
function usesOf(h: ProjectHandle, assetId: string): string[] {
  const out: string[] = [];
  const tl = readTimeline(h);
  if (tl?.tracks.some((t) => t.clips.some((c) => c.assetId === assetId))) out.push(`时间线 ${tl.version}（口播轨）`);
  const shots = (loadShotPlan(h)?.shots ?? []).filter((x) => x.assetIds.includes(assetId) || JSON.stringify(x.params).includes(`"${assetId}"`));
  if (shots.length) out.push(`镜头 ${shots.map((x) => x.id).join('、')}`);
  if (loadMusic(h).audioPlan?.bgm.some((c) => c.assetId === assetId)) out.push('背景音乐方案');
  return out;
}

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

  // Delete material: refused while something uses it; the file goes to the project's recycle folder.
  app.delete('/api/projects/:id/assets/:assetId', async (req) => {
    const { id, assetId } = req.params as { id: string; assetId: string };
    const h = s.projects.get(id);
    const asset = s.projects.assets(h).assets.find((a) => a.id === assetId);
    if (!asset) throw Object.assign(new Error('素材不存在'), { statusCode: 404 });
    const uses = usesOf(h, assetId);
    if (uses.length) {
      const hint = asset.kind === 'aroll' ? '口播在锁定的粗剪里：先在粗剪里解锁、删掉它的段落并重新锁定，' : '先在时间线上把它换掉或移除，';
      throw Object.assign(new Error(`「${asset.originalName}」还在使用中：${uses.join('；')}。${hint}再删除。`), { statusCode: 409 });
    }
    const res = s.projects.removeAsset(h, assetId);
    // keep the transcript and the rough-cut suggestions consistent with the material that is left
    const tr = readJsonIf(join(h.root, FILES.transcript), TranscriptSchema);
    if (tr?.segments.some((sg) => sg.assetId === assetId)) {
      const { [assetId]: _gone, ...audioHashes } = tr.audioHashes;
      writeJsonVersioned(h.root, FILES.transcript, TranscriptSchema, { ...tr, audioHashes, segments: tr.segments.filter((sg) => sg.assetId !== assetId) });
    }
    const plan = loadPlan(h);
    if (plan?.items.some((i) => i.assetId === assetId)) writeJsonVersioned(h.root, FILES.roughcutPlan, RoughcutPlanSchema, { ...plan, items: plan.items.filter((i) => i.assetId !== assetId), updatedAt: nowIso() });
    req.log.info({ project: h.id, asset: assetId, trashedTo: res.trashedTo }, 'asset removed');
    return { assets: s.projects.assets(h).assets, trashedTo: res.trashedTo };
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
