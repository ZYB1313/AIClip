// App settings (<data root>\config\config.json, default D:\AIClip Data) and API keys (Windows Credential Manager).
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { DEFAULT_AI_SETTINGS, type AiSettings } from '@aiclip/ai';
import { env } from './env';
import { writeFileAtomic } from './fsutil';

const ProviderSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  kind: z.enum(['mock', 'openai-compatible', 'anthropic']),
  label: z.string(),
  baseUrl: z.string().optional(),
  models: z.object({ llm: z.string().optional(), vlm: z.string().optional(), stt: z.string().optional(), tts: z.string().optional(), embed: z.string().optional() }),
  sttDialect: z.enum(['openai', 'glm']).optional(),
  ttsVoice: z.string().optional(),
  ttsVoices: z.array(z.string()).optional(),
  prices: z.object({ inPerM: z.number().optional(), outPerM: z.number().optional(), perAudioMin: z.number().optional(), perImage: z.number().optional(), perKChars: z.number().optional() }).optional(),
  httpProxy: z.string().optional(),
});

export const SettingsSchema = z.object({
  projectsRoot: z.string(),
  recentProjects: z.array(z.string()).default([]),
  ai: z.object({
    providers: z.array(ProviderSchema),
    routes: z.object({ stt: z.string().optional(), tts: z.string().optional(), 'llm.plan': z.string().optional(), 'llm.bulk': z.string().optional(), vlm: z.string().optional(), embed: z.string().optional() }),
  }),
  render: z
    .object({ concurrency: z.number().int().min(1).max(4).default(1), proxyEncoder: z.enum(['libx264', 'h264_qsv']).default('libx264'), finalCrf: z.number().int().min(14).max(30).default(18) })
    .default({ concurrency: 1, proxyEncoder: 'libx264', finalCrf: 18 }),
  defaults: z
    .object({ fps: z.number().int().default(30), subtitleFont: z.string().default('Microsoft YaHei'), titleFont: z.string().default('LXGW Neo ZhiSong') })
    .default({ fps: 30, subtitleFont: 'Microsoft YaHei', titleFont: 'LXGW Neo ZhiSong' }),
});
export type Settings = z.infer<typeof SettingsSchema>;

const file = () => join(env.configDir, 'config.json');

export function loadSettings(): Settings {
  if (existsSync(file())) {
    const s = SettingsSchema.safeParse(JSON.parse(readFileSync(file(), 'utf8')));
    if (s.success) {
      if (!s.data.ai.providers.some((p) => p.id === 'mock')) s.data.ai.providers.unshift(DEFAULT_AI_SETTINGS.providers[0] as never);
      return s.data;
    }
  }
  return SettingsSchema.parse({ projectsRoot: env.projectsRootDefault, ai: DEFAULT_AI_SETTINGS });
}

export function saveSettings(s: Settings): Settings {
  const parsed = SettingsSchema.parse(s);
  writeFileAtomic(file(), JSON.stringify(parsed, null, 2));
  return parsed;
}

export const aiSettings = (s: Settings): AiSettings => s.ai as AiSettings;

// ---- secrets ---------------------------------------------------------------
const SERVICE = 'AIClip';
type KeyringEntry = { setPassword(p: string): void; getPassword(): string | null; deletePassword(): boolean };
let keyringCtor: (new (service: string, account: string) => KeyringEntry) | null | undefined;

async function entry(account: string): Promise<KeyringEntry | null> {
  if (keyringCtor === undefined) {
    try {
      keyringCtor = (await import('@napi-rs/keyring')).Entry as never;
    } catch {
      keyringCtor = null;
    }
  }
  return keyringCtor ? new keyringCtor(SERVICE, account) : null;
}

export async function setSecret(providerId: string, value: string): Promise<'keyring'> {
  const e = await entry(providerId);
  if (!e) throw new Error('Windows Credential Manager is unavailable; API keys are never written to plain files');
  e.setPassword(value);
  return 'keyring';
}

export async function getSecret(providerId: string): Promise<string | null> {
  const envKey = process.env[`AICLIP_KEY_${providerId.toUpperCase().replace(/-/g, '_')}`];
  if (envKey) return envKey;
  try {
    return (await entry(providerId))?.getPassword() ?? null;
  } catch {
    return null;
  }
}

export async function deleteSecret(providerId: string): Promise<void> {
  try {
    (await entry(providerId))?.deletePassword();
  } catch {
    /* not stored */
  }
}

export function resetSettingsForTests(): void {
  rmSync(file(), { force: true });
}
