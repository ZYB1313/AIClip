import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { existsSync } from 'node:fs';
import { ffmpegPath, run } from '../bin';
import { binDir, env, fontsDir } from '../env';
import { deleteSecret, getSecret, loadSettings, saveSettings, SettingsSchema, setSecret } from '../settings';
import type { Services } from '../workflows/services';

export async function settingsRoutes(app: FastifyInstance, s: Services) {
  app.get('/api/settings', async () => {
    const settings = loadSettings();
    const keys: Record<string, boolean> = {};
    for (const p of settings.ai.providers) keys[p.id] = p.kind === 'mock' ? true : Boolean(await getSecret(p.id));
    return { settings, keys };
  });

  app.put('/api/settings', async (req) => {
    const next = saveSettings(SettingsSchema.parse(req.body));
    s.queue.setLimit('media', next.render.concurrency);
    s.queue.setLimit('render', next.render.concurrency);
    return { settings: next };
  });

  app.put('/api/settings/secrets/:providerId', async (req) => {
    const { providerId } = req.params as { providerId: string };
    const { key } = z.object({ key: z.string().min(8) }).parse(req.body);
    return { stored: await setSecret(providerId, key.trim()) };
  });

  app.delete('/api/settings/secrets/:providerId', async (req) => {
    await deleteSecret((req.params as { providerId: string }).providerId);
    return { ok: true };
  });

  app.get('/api/system', async () => {
    const ff = existsSync(ffmpegPath()) ? (await run(ffmpegPath(), ['-version'])).stdout.toString().split('\n')[0] : 'missing';
    return { ffmpeg: ff, binDir: binDir(), fontsDir: fontsDir(), resourcesDir: env.resourcesDir, configDir: env.configDir, mode: env.isProd ? 'production' : 'development', node: process.version };
  });
}
