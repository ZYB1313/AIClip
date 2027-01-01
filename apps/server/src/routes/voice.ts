// Voice-over (AI TTS, A-roll order), installed fonts and app updates.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { dispatcherFor, proxiedFetch } from '@aiclip/ai';
import { env } from '../env';
import { listFonts } from '../fonts';
import { gateway, jobProject, type Services } from '../workflows/services';

const cmpVersion = (a: string, b: string) => {
  const pa = a.replace(/^v/, '').split(/[.-]/).map((x) => Number(x) || 0);
  const pb = b.replace(/^v/, '').split(/[.-]/).map((x) => Number(x) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
};

export async function voiceRoutes(app: FastifyInstance, s: Services) {
  app.get('/api/tts/info', async () => {
    const cfg = gateway().config('tts');
    const mock = !cfg || cfg.kind === 'mock';
    return { provider: cfg?.label ?? '模拟服务', mock, model: mock ? 'tone-placeholder' : (cfg?.models.tts ?? ''), voice: mock ? 'mock' : (cfg?.ttsVoice ?? ''), voices: mock ? [] : (cfg?.ttsVoices ?? []) };
  });

  app.post('/api/projects/:id/tts', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    const body = z
      .object({ text: z.string().max(50_000).optional(), voice: z.string().optional(), speed: z.number().min(0.5).max(2).optional(), gapMs: z.number().int().min(0).max(1500).optional(), replace: z.boolean().optional() })
      .parse(req.body ?? {});
    return { job: s.queue.enqueue(jobProject(s, h), 'tts', body) };
  });

  /** New A-roll order: ids in playback order (the rough cut joins A-roll files in this order). */
  app.post('/api/projects/:id/assets/reorder', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    const { ids } = z.object({ ids: z.array(z.string()).min(1) }).parse(req.body);
    const file = s.projects.assets(h);
    ids.forEach((id, i) => {
      if (file.assets.some((a) => a.id === id)) s.projects.updateAsset(h, id, (a) => void (a.order = i));
    });
    return { assets: s.projects.assets(h).assets };
  });

  app.get('/api/system/fonts', async (req) => ({ fonts: listFonts((req.query as { refresh?: string }).refresh === '1') }));

  app.get('/api/system/update', async () => {
    const current = env.appVersion;
    const desktop = env.isProd && Boolean(process.env.AICLIP_DESKTOP);
    try {
      const proxy = process.env.HTTPS_PROXY ?? process.env.https_proxy ?? process.env.HTTP_PROXY ?? process.env.http_proxy;
      const res = await proxiedFetch(env.updateFeed, { redirect: 'follow', signal: AbortSignal.timeout(20000), dispatcher: dispatcherFor(proxy) });
      if (!res.ok) return { current, desktop, latest: null, available: false, error: res.status === 404 ? '还没有发布过可在线更新的版本' : `HTTP ${res.status}` };
      const feed = (await res.json()) as { version: string; notes?: string; pub_date?: string };
      return { current, desktop, latest: feed.version, notes: feed.notes ?? '', date: feed.pub_date ?? '', available: cmpVersion(feed.version, current) > 0 };
    } catch (e) {
      return { current, desktop, latest: null, available: false, error: `无法连接更新服务器：${(e as Error).message}` };
    }
  });

  /** Desktop only: asks the Tauri shell (it reads our stdout) to download, verify and install the update. */
  app.post('/api/system/update/install', async () => {
    if (!env.isProd || !process.env.AICLIP_DESKTOP) throw Object.assign(new Error('只有安装版桌面程序可以在线更新；开发模式请用 git pull'), { statusCode: 400 });
    process.stdout.write('AICLIP_UPDATE_NOW\n');
    return { started: true };
  });
}
