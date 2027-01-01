// RenderService: bundles a project's Remotion sources with the app's shared runtime (PREFLIGHT R4) and
// renders shots (stills + mp4). Bundles are cached by a hash of the project's motion sources.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { createRequire } from 'node:module';
import { DIRS } from '@aiclip/core';
import { env } from './env';

const require = createRequire(join(env.repoRoot, 'apps', 'server', 'package.json'));

export const motionRoot = (projectRoot: string) => join(projectRoot, DIRS.motion, 'remotion');

/** Base URL the renderer uses to fetch project media from this server (set once listening). */
let mediaBase = '';
export function setMediaBase(url: string) {
  mediaBase = url.replace(/\/$/, '');
}
/** URL of a project file. `browser`: a same-origin path for the UI (its session cookie authenticates; no token in the page). */
export function mediaUrl(projectId: string, rel: string, browser = false): string {
  if (browser) return `/api/projects/${projectId}/files/${rel.split('/').map(encodeURIComponent).join('/')}`;
  if (!mediaBase) throw new Error('media base URL not set (server not listening yet)');
  const k = env.token ? `?k=${encodeURIComponent(env.token)}` : '';
  return `${mediaBase}/api/projects/${projectId}/files/${rel.split('/').map(encodeURIComponent).join('/')}${k}`;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(tsx?|jsx?|json|css)$/.test(e.name)) out.push(p);
  }
  return out;
}

export function sourceHash(projectRoot: string): string {
  const src = join(motionRoot(projectRoot), 'src');
  const h = createHash('sha256');
  for (const f of walk(src).sort()) {
    h.update(relative(src, f));
    h.update(readFileSync(f));
  }
  h.update(require('remotion/package.json').version);
  return h.digest('hex').slice(0, 16);
}

/** node_modules that hold react/remotion for project sources (shared runtime). */
function runtimeModules(): string[] {
  const dirs = [join(env.resourcesDir, 'server', 'node_modules'), join(env.repoRoot, 'packages', 'renderer', 'node_modules'), join(env.repoRoot, 'apps', 'server', 'node_modules'), join(env.repoRoot, 'node_modules')];
  return dirs.filter((d) => existsSync(join(d, 'react')) || existsSync(join(d, 'remotion')));
}

export function browserExecutable(): string | undefined {
  const candidates = [
    join(env.resourcesDir, 'chrome-headless-shell', 'chrome-headless-shell.exe'),
    join(env.repoRoot, 'vendor', 'chrome-headless-shell', 'chrome-headless-shell.exe'),
  ];
  const found = candidates.find((c) => existsSync(c));
  if (found) return found;
  // development: the browser downloaded by @remotion/renderer's ensureBrowser()
  const base = join(env.repoRoot, 'packages', 'renderer', 'node_modules', '.remotion', 'chrome-headless-shell');
  if (existsSync(base)) {
    for (const v of readdirSync(base)) {
      const exe = join(base, v, 'win64', 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
      if (existsSync(exe)) return exe;
    }
  }
  return undefined;
}

const inflight = new Map<string, Promise<string>>();

export async function bundleProject(projectRoot: string, onProgress?: (p: number) => void): Promise<string> {
  const hash = sourceHash(projectRoot);
  const out = join(projectRoot, DIRS.state, 'cache', 'bundles', hash);
  if (existsSync(join(out, 'index.html'))) return out;
  const key = out;
  if (!inflight.has(key)) {
    const p = (async () => {
      const { bundle } = (await import('@remotion/bundler')) as typeof import('@remotion/bundler');
      mkdirSync(dirname(out), { recursive: true });
      const modules = runtimeModules();
      return bundle({
        entryPoint: join(motionRoot(projectRoot), 'src', 'index.ts'),
        outDir: out,
        onProgress: (x: number) => onProgress?.(x / 100),
        enableCaching: true,
        webpackOverride: (config) => ({
          ...config,
          resolve: { ...config.resolve, modules: [...modules, 'node_modules'] },
          resolveLoader: { ...(config.resolveLoader ?? {}), modules: [...modules, 'node_modules'] },
        }),
      });
    })().finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  return inflight.get(key)!;
}

export interface RenderShotInput {
  serveUrl: string;
  props: Record<string, unknown> & { width: number; height: number; fps: number; durationInFrames: number };
  outMp4?: string;
  stills?: { frame: number; out: string }[];
  /** png keeps transparency (QA layer renders) */
  stillFormat?: 'jpeg' | 'png';
  scale?: number;
  muted?: boolean;
  crf?: number;
  concurrency?: number;
  onProgress?: (p: number) => void;
  signal?: AbortSignal;
}

export async function renderShot(i: RenderShotInput): Promise<void> {
  const { selectComposition, renderMedia, renderStill, makeCancelSignal } = (await import('@remotion/renderer')) as typeof import('@remotion/renderer');
  const browser = browserExecutable();
  const composition = await selectComposition({ serveUrl: i.serveUrl, id: 'Shot', inputProps: i.props, browserExecutable: browser, logLevel: 'error' });
  const cancel = makeCancelSignal();
  i.signal?.addEventListener('abort', () => cancel.cancel());
  for (const s of i.stills ?? []) {
    mkdirSync(dirname(s.out), { recursive: true });
    await renderStill({ composition, serveUrl: i.serveUrl, output: s.out, frame: Math.min(composition.durationInFrames - 1, Math.max(0, s.frame)), inputProps: i.props, imageFormat: i.stillFormat ?? 'jpeg', ...(i.stillFormat === 'png' ? {} : { jpegQuality: 85 }), scale: i.scale ?? 1, browserExecutable: browser, logLevel: 'error' });
  }
  if (i.outMp4) {
    mkdirSync(dirname(i.outMp4), { recursive: true });
    await renderMedia({
      composition,
      serveUrl: i.serveUrl,
      codec: 'h264',
      outputLocation: i.outMp4,
      inputProps: i.props,
      scale: i.scale ?? 1,
      crf: i.crf ?? 20,
      muted: i.muted ?? false,
      imageFormat: 'jpeg',
      jpegQuality: 90,
      pixelFormat: 'yuv420p',
      concurrency: i.concurrency ?? 2,
      browserExecutable: browser,
      cancelSignal: cancel.cancelSignal,
      onProgress: ({ progress }) => i.onProgress?.(progress),
      logLevel: 'error',
    });
  }
}

export const fileSize = (p: string) => (existsSync(p) ? statSync(p).size : 0);
