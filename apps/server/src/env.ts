// Runtime paths. Production (Tauri sidecar) passes everything through environment variables;
// development falls back to the repository layout. Binaries are never taken from PATH.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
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
const localAppData = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
/**
 * Everything AIClip writes outside project folders (settings, caches, logs, temp files incl. Remotion's
 * frame buffers and Chrome profiles) lives under one data root. It defaults to D:\AIClip Data when a D:
 * drive exists, so the system drive is not filled; AICLIP_DATA_DIR overrides it. API keys are not here:
 * they go to Windows Credential Manager.
 */
const dataRoot = resolve(process.env.AICLIP_DATA_DIR ?? (existsSync('D:\\') ? 'D:\\AIClip Data' : join(localAppData, 'AIClip')));

export const env = {
  isProd: process.env.AICLIP_MODE === 'production',
  port: Number(process.env.AICLIP_PORT ?? process.env.PORT ?? 4317),
  host: '127.0.0.1',
  /** one-time per-launch token; empty in development */
  token: process.env.AICLIP_TOKEN ?? '',
  repoRoot,
  /** resources/ in production, repo root in development */
  resourcesDir: resolve(process.env.AICLIP_RESOURCES_DIR ?? repoRoot),
  dataRoot,
  configDir: resolve(process.env.AICLIP_CONFIG_DIR ?? join(dataRoot, 'config')),
  cacheDir: resolve(process.env.AICLIP_CACHE_DIR ?? join(dataRoot, 'cache')),
  logDir: resolve(process.env.AICLIP_LOG_DIR ?? join(dataRoot, 'logs')),
  tempDir: resolve(process.env.AICLIP_TEMP_DIR ?? join(dataRoot, 'temp')),
  projectsRootDefault: resolve(process.env.AICLIP_PROJECTS_ROOT ?? 'D:\\AIClip Projects'),
  webDir: resolve(process.env.AICLIP_WEB_DIR ?? join(repoRoot, 'apps', 'web', 'dist')),
  /** app version: passed by the desktop shell, else the repository's package.json */
  appVersion: process.env.AICLIP_APP_VERSION ?? repoVersion(),
  /** update manifest published with every GitHub release (same URL the Tauri updater uses) */
  updateFeed: process.env.AICLIP_UPDATE_URL ?? 'https://github.com/ZYB1313/AIClip/releases/latest/download/latest.json',
};

function repoVersion(): string {
  try {
    return (JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { version?: string }).version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

// Development convenience: the labelled mock STT reads known scripts of the synthetic samples.
if (!env.isProd && !process.env.AICLIP_MOCK_FIXTURES) {
  const f = join(resolve(process.env.AICLIP_SAMPLES ?? 'D:\\AIClip Samples'), 'fixtures');
  if (existsSync(f)) process.env.AICLIP_MOCK_FIXTURES = f;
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
  for (const d of [env.configDir, env.cacheDir, env.logDir, env.tempDir]) mkdirSync(d, { recursive: true });
  // os.tmpdir() (used by Remotion, Chrome and FFmpeg helpers) follows these variables
  process.env.TEMP = process.env.TMP = process.env.TMPDIR = env.tempDir;
}
