// Runtime paths. Production (Tauri sidecar) passes everything through environment variables;
// development falls back to the repository layout. Binaries are never taken from PATH.
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

function findRepoRoot(start: string): string {
  let dir = start;
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir;
    dir = dirname(dir);
  }
  return start;
}

const repoRoot = findRepoRoot(process.cwd());
const appData = process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming');
const localAppData = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');

export const env = {
  isProd: process.env.VIBEDECK_MODE === 'production',
  port: Number(process.env.VIBEDECK_PORT ?? process.env.PORT ?? 4317),
  host: '127.0.0.1',
  /** one-time per-launch token; empty in development */
  token: process.env.VIBEDECK_TOKEN ?? '',
  repoRoot,
  /** resources/ in production, repo root in development */
  resourcesDir: resolve(process.env.VIBEDECK_RESOURCES_DIR ?? repoRoot),
  configDir: resolve(process.env.VIBEDECK_CONFIG_DIR ?? join(appData, 'VibeDeck')),
  cacheDir: resolve(process.env.VIBEDECK_CACHE_DIR ?? join(localAppData, 'VibeDeck', 'cache')),
  logDir: resolve(process.env.VIBEDECK_LOG_DIR ?? join(localAppData, 'VibeDeck', 'logs')),
  projectsRootDefault: resolve(process.env.VIBEDECK_PROJECTS_ROOT ?? 'D:\\VibeDeck Projects'),
  webDir: resolve(process.env.VIBEDECK_WEB_DIR ?? join(repoRoot, 'apps', 'web', 'dist')),
};

// Development convenience: the labelled mock STT reads known scripts of the synthetic samples.
if (!env.isProd && !process.env.VIBEDECK_MOCK_FIXTURES) {
  const f = join(resolve(process.env.VIBEDECK_SAMPLES ?? 'D:\\VibeDeck Samples'), 'fixtures');
  if (existsSync(f)) process.env.VIBEDECK_MOCK_FIXTURES = f;
}

/** Where bundled binaries live: resources/bin/win64 (prod) or vendor/bin/win64 (dev). */
export function binDir(): string {
  const candidates = [join(env.resourcesDir, 'bin', 'win64'), join(env.repoRoot, 'vendor', 'bin', 'win64')];
  return candidates.find((d) => existsSync(join(d, 'ffmpeg.exe'))) ?? candidates[candidates.length - 1];
}

export function seedDir(): string {
  return join(env.resourcesDir, 'seed');
}

export function fontsDir(): string {
  const c = [join(env.resourcesDir, 'fonts'), join(env.repoRoot, 'vendor', 'fonts')];
  return c.find((d) => existsSync(d)) ?? c[0];
}

export function ensureDirs(): void {
  for (const d of [env.configDir, env.cacheDir, env.logDir]) mkdirSync(d, { recursive: true });
}
