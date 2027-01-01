// Shared helpers for acceptance scripts: boot the real server on a random port with isolated config,
// talk to it over HTTP, and record results.
import { mkdtempSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

export const samples = resolve(process.env.AICLIP_SAMPLES ?? 'D:\\AIClip Samples');
export const sampleVideo = join(samples, 'talking-head-test.mp4');
export const sampleBgm = join(samples, 'bgm-test-120bpm.wav');
export const sampleBroll = join(samples, 'broll-test.mp4');
export const sampleShot = join(samples, 'screenshot-test.png');

export async function boot(name: string) {
  if (!existsSync(sampleVideo)) throw new Error(`missing ${sampleVideo}; run node scripts/make-samples.mjs`);
  const tmpRoot = join(process.env.AICLIP_DATA_DIR ?? 'D:\\AIClip Data', 'temp', 'acceptance');
  mkdirSync(tmpRoot, { recursive: true });
  const base = mkdtempSync(join(tmpRoot, `${name}-`));
  process.env.AICLIP_TEMP_DIR = join(base, 'tmp');
  process.env.AICLIP_CONFIG_DIR = join(base, 'config');
  process.env.AICLIP_CACHE_DIR = join(base, 'cache');
  process.env.AICLIP_LOG_DIR = join(base, 'logs');
  process.env.AICLIP_PROJECTS_ROOT = process.env.ACCEPT_PROJECTS_ROOT ?? join(samples, '..', 'AIClip Projects', '_acceptance');
  process.env.AICLIP_MOCK_FIXTURES = join(samples, 'fixtures');
  const { ensureDirs } = await import('../../apps/server/src/env');
  ensureDirs();
  const { buildApp } = await import('../../apps/server/src/app');
  const { app, services } = await buildApp();
  await app.listen({ host: '127.0.0.1', port: 0 });
  const addr = app.server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const url = `http://127.0.0.1:${port}`;
  (await import('../../apps/server/src/render')).setMediaBase(url);
  const api = async <T = any>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await fetch(url + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const j = (await res.json()) as any;
    if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${j.error ?? JSON.stringify(j)}`);
    return j as T;
  };
  const waitJob = async (job: { id: string }) => {
    const done = await services.queue.wait(job.id);
    if (done.status !== 'succeeded') {
      const logs = services.queue.logs(job.id).map((l) => l.text).join('\n');
      throw new Error(`job ${done.type} ${done.status}: ${done.error}\n${logs}`);
    }
    return done;
  };
  // acceptance temp data is throwaway
  return { app, services, url, api, waitJob, close: async () => { await app.close(); try { (await import('node:fs')).rmSync(join(base, 'tmp'), { recursive: true, force: true }); } catch {} } };
}

export function ffprobeDuration(file: string): number {
  const exe = resolve('vendor/bin/win64/ffprobe.exe');
  return Number(execFileSync(exe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString().trim());
}

export function ffprobeStreams(file: string): { codec_type: string; width?: number; height?: number }[] {
  const exe = resolve('vendor/bin/win64/ffprobe.exe');
  return JSON.parse(execFileSync(exe, ['-v', 'error', '-print_format', 'json', '-show_streams', file]).toString()).streams;
}

const results: { name: string; ok: boolean; detail: string }[] = [];
export function check(name: string, ok: boolean, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}
export function summary(): boolean {
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  return failed.length === 0;
}
export const ls = (d: string) => (existsSync(d) ? readdirSync(d) : []);
