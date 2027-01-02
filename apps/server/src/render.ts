// RenderService: bundles a project's Remotion sources with the app's shared runtime (PREFLIGHT R4) and
// renders shots (stills + mp4). Bundles are cached by a hash of the project's motion sources.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
/** Remotion's bundler chdir()s the whole process while it works (and not back when it throws): one bundle at a time */
let bundleChain: Promise<unknown> = Promise.resolve();

/** folder imports the bundler resolves by directory lookup, made explicit (older projects have them) */
function explicitImports(root: string) {
  const f = join(root, 'src', 'ShotComposition.tsx');
  if (!existsSync(f)) return;
  const src = readFileSync(f, 'utf8');
  const next = src.replace(/from '\.\/shots'/g, "from './shots/index'").replace(/from '\.\/effects'/g, "from './effects/index'");
  if (next !== src) writeFileSync(f, next);
}

async function runBundle(projectRoot: string, out: string, caching: boolean, onProgress?: (p: number) => void): Promise<string> {
  const { bundle } = (await import('@remotion/bundler')) as typeof import('@remotion/bundler');
  const modules = runtimeModules();
  const root = motionRoot(projectRoot);
  const errors: string[] = [];
  const cwd = process.cwd();
  try {
    return await bundle({
      entryPoint: join(root, 'src', 'index.ts'),
      rootDir: root,
      outDir: out,
      onProgress: (x: number) => onProgress?.(x / 100),
      enableCaching: caching,
      webpackOverride: (config) => ({
        ...config,
        resolve: { ...config.resolve, modules: [...modules, 'node_modules'] },
        resolveLoader: { ...(config.resolveLoader ?? {}), modules: [...modules, 'node_modules'] },
        plugins: [
          ...(config.plugins ?? []),
          {
            // the bundler reports only the first message; keep which file failed
            apply(compiler: { hooks: { done: { tap: (n: string, f: (stats: { compilation: { errors: { message: string; module?: { resource?: string }; moduleIdentifier?: string }[] } }) => void) => void } } }) {
              compiler.hooks.done.tap('aiclip-errors', (stats) => {
                for (const e of stats.compilation.errors.slice(0, 5)) errors.push(`${e.module?.resource ?? e.moduleIdentifier ?? '?'}: ${String(e.message).split('\n')[0]}`);
              });
            },
          },
        ],
      }),
    });
  } catch (e) {
    const msg = (e as Error).message;
    throw new Error(errors.length ? `${msg.split('\n')[0]}（出错的文件：${errors.map((x) => relative(projectRoot, x.split(': ')[0]) + ': ' + x.split(': ').slice(1).join(': ')).join('；')}）` : msg);
  } finally {
    if (process.cwd() !== cwd) process.chdir(cwd);
  }
}

export async function bundleProject(projectRoot: string, onProgress?: (p: number) => void, log?: (m: string) => void): Promise<string> {
  explicitImports(motionRoot(projectRoot));
  const hash = sourceHash(projectRoot);
  const out = join(projectRoot, DIRS.state, 'cache', 'bundles', hash);
  if (existsSync(join(out, 'index.html'))) return out;
  const key = out;
  if (!inflight.has(key)) {
    const run = async () => {
      if (existsSync(join(out, 'index.html'))) return out;
      mkdirSync(dirname(out), { recursive: true });
      try {
        return await runBundle(projectRoot, out, true, onProgress);
      } catch (e) {
        // a half-written bundle or a bad webpack cache: start clean once, without the cache
        log?.(`打包动效工程失败，清掉缓存重试一次：${(e as Error).message.slice(0, 400)}`);
        rmSync(out, { recursive: true, force: true });
        rmSync(join(motionRoot(projectRoot), 'node_modules', '.cache'), { recursive: true, force: true });
        return await runBundle(projectRoot, out, false, onProgress);
      }
    };
    const queued = bundleChain.then(run, run);
    bundleChain = queued.catch(() => undefined);
    const done = queued.finally(() => inflight.delete(key));
    inflight.set(key, done);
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
  /** one headless browser shared by every shot of a job (opening one costs seconds per shot) */
  browser?: SharedBrowser;
}

type Headless = import('@remotion/renderer').HeadlessBrowser;

/** A headless browser opened on first use and shared by the shots of one job; close() when the job ends. */
export class SharedBrowser {
  private p: Promise<Headless> | null = null;
  get(): Promise<Headless> {
    if (!this.p) {
      this.p = (async () => {
        const { openBrowser } = (await import('@remotion/renderer')) as typeof import('@remotion/renderer');
        return openBrowser('chrome', { browserExecutable: browserExecutable() ?? null, logLevel: 'error' });
      })();
      this.p.catch(() => (this.p = null));
    }
    return this.p;
  }
  async close() {
    const p = this.p;
    this.p = null;
    if (p) await p.then((b) => b.close({ silent: true })).catch(() => undefined);
  }
}

export async function renderShot(i: RenderShotInput): Promise<void> {
  const { selectComposition, renderMedia, renderStill, makeCancelSignal } = (await import('@remotion/renderer')) as typeof import('@remotion/renderer');
  const browser = browserExecutable();
  const puppeteerInstance = i.browser ? await i.browser.get() : undefined;
  const composition = await selectComposition({ serveUrl: i.serveUrl, id: 'Shot', inputProps: i.props, browserExecutable: browser, logLevel: 'error', puppeteerInstance });
  const cancel = makeCancelSignal();
  i.signal?.addEventListener('abort', () => cancel.cancel());
  for (const s of i.stills ?? []) {
    mkdirSync(dirname(s.out), { recursive: true });
    await renderStill({ composition, serveUrl: i.serveUrl, output: s.out, frame: Math.min(composition.durationInFrames - 1, Math.max(0, s.frame)), inputProps: i.props, imageFormat: i.stillFormat ?? 'jpeg', ...(i.stillFormat === 'png' ? {} : { jpegQuality: 85 }), scale: i.scale ?? 1, browserExecutable: browser, logLevel: 'error', puppeteerInstance });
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
      puppeteerInstance,
      cancelSignal: cancel.cancelSignal,
      onProgress: ({ progress }) => i.onProgress?.(progress),
      logLevel: 'error',
    });
  }
}

/** run `fn` over the items, at most `n` at a time, in order of start; the first error stops new starts and is thrown */
export async function pool<T>(items: T[], n: number, fn: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  let failed: unknown = null;
  const worker = async () => {
    while (failed === null && next < items.length) {
      const k = next++;
      try {
        await fn(items[k], k);
      } catch (e) {
        if (failed === null) failed = e;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, worker));
  if (failed !== null) throw failed;
}

/** how many shots render at once: a quarter of the cores, 2–4 (each Remotion render already uses 2 tabs) */
export const shotParallelism = () => Math.max(2, Math.min(4, Math.floor((require('node:os') as typeof import('node:os')).cpus().length / 4)));

export const fileSize = (p: string) => (existsSync(p) ? statSync(p).size : 0);
