// Slices 5–6 acceptance (the parts this machine can verify without a Rust toolchain):
// launch the *staged* resources/ exactly like the Tauri shell does — resources/runtime/node.exe,
// production mode, per-launch token, PATH without Node/FFmpeg/Chrome, data on D: — then run a full offline
// job (project → import → transcribe → rough cut → motion shot via bundled Chrome → final MP4) and check that
// closing stdin shuts the service down with no Node process left.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { check, sampleVideo, summary } from './lib';

const res = resolve('resources');
if (!existsSync(join(res, 'server', 'main.mjs'))) throw new Error('resources/ not staged: run pnpm run stage');
const t0 = Date.now();
const base = mkdtempSync(join('D:\\AIClip Data', 'temp', 'sidecar-'));
const token = randomBytes(24).toString('hex');
const sys = process.env.SystemRoot ?? 'C:\\Windows';
const child = spawn(join(res, 'runtime', 'node.exe'), [join(res, 'server', 'main.mjs')], {
  cwd: join(res, 'server'),
  windowsHide: true,
  stdio: ['pipe', 'pipe', 'pipe'],
  env: {
    SystemRoot: sys,
    PATH: `${sys}\\System32;${sys}`, // no node, ffmpeg or chrome on PATH
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    APPDATA: process.env.APPDATA,
    USERPROFILE: process.env.USERPROFILE,
    AICLIP_MODE: 'production',
    AICLIP_TOKEN: token,
    AICLIP_RESOURCES_DIR: res,
    AICLIP_WEB_DIR: join(res, 'web'),
    AICLIP_DATA_DIR: join(base, 'data'),
    AICLIP_PROJECTS_ROOT: join(base, '项目 目录'),
    AICLIP_PORT: '4317',
  },
});
let log = '';
const ready = new Promise<string>((ok, fail) => {
  const timer = setTimeout(() => fail(new Error(`not ready in 45 s\n${log.slice(-2000)}`)), 45000);
  child.stdout.on('data', (b: Buffer) => {
    log += b.toString();
    const m = log.match(/AICLIP_READY (\S+)/);
    if (m) {
      clearTimeout(timer);
      ok(m[1]);
    }
  });
  child.stderr.on('data', (b: Buffer) => (log += b.toString()));
  child.on('exit', (c) => fail(new Error(`exited ${c}\n${log.slice(-2000)}`)));
});
const exited = new Promise<number | null>((ok) => child.on('exit', (c) => ok(c)));

try {
  const url = await ready;
  check('staged service starts from resources/ and prints the ready line', Boolean(url), `${url} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  const h = { 'x-aiclip-token': token };
  const api = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(url + path, { method, headers: { ...h, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const j = (await r.json()) as any;
    if (!r.ok) throw new Error(`${method} ${path} → ${r.status}: ${j.error}`);
    return j;
  };
  check('health is public; API needs the launch token', (await fetch(`${url}/health`)).ok && (await fetch(`${url}/api/projects`)).status === 401 && (await fetch(`${url}/api/projects`, { headers: h })).ok);
  const first = await fetch(`${url}/?token=${token}`, { redirect: 'manual' });
  const cookie = first.headers.get('set-cookie') ?? '';
  const page = await fetch(`${url}/`, { headers: { cookie: cookie.split(';')[0] } });
  check('token → HttpOnly cookie → UI served', /HttpOnly/i.test(cookie) && page.ok && (await page.text()).includes('<div id="root">'));
  const sysInfo = await api('GET', '/api/system');
  check('FFmpeg resolved from resources/, not PATH', sysInfo.binDir.startsWith(res) && /ffmpeg version/.test(sysInfo.ffmpeg) && sysInfo.mode === 'production', sysInfo.binDir);

  // full offline job
  const wait = async (job: { id: string }) => {
    for (;;) {
      const j = (await api('GET', `/api/jobs/${job.id}`)).job;
      if (j.status === 'succeeded') return j;
      if (j.status === 'failed' || j.status === 'canceled') throw new Error(`${j.type}: ${j.error}`);
      await new Promise((r) => setTimeout(r, 500));
    }
  };
  const c = await api('POST', '/api/projects', { title: '打包 验收', aspect: '16:9' });
  const id = c.project.id;
  await wait((await api('POST', `/api/projects/${id}/assets/import-paths`, { paths: [sampleVideo], kind: 'aroll' })).job);
  await wait((await api('POST', `/api/projects/${id}/transcribe`)).job);
  await wait((await api('POST', `/api/projects/${id}/roughcut/plan`, {})).job);
  await wait((await api('POST', `/api/projects/${id}/roughcut/apply`, { force: true })).job);
  await wait((await api('POST', `/api/projects/${id}/storyboard/plan`, { force: true })).job);
  const d = await api('GET', `/api/projects/${id}/director`);
  const shot = d.shotPlan.shots[1];
  await api('PATCH', `/api/projects/${id}/shots/${shot.id}`, { effectId: 'kinetic-type', params: { text: '离线也能渲染', highlight: ['离线'], position: 'center', size: 96 } });
  await wait((await api('POST', `/api/projects/${id}/shots/${shot.id}/generate`, {})).job);
  const d2 = await api('GET', `/api/projects/${id}/director`);
  check('Remotion shot renders with the bundled Chrome + runtime', Boolean(d2.shotPlan.shots[1].preview) && existsSync(join(c.root, d2.shotPlan.shots[1].preview.path)));
  const fr = await wait((await api('POST', `/api/projects/${id}/final/render`, { burnSubtitles: true, force: true })).job);
  const rep = (await api('GET', `/api/projects/${id}/final`)).report;
  check('final MP4 exported in production mode', Boolean(rep) && existsSync(join(c.root, rep.file)), fr.message);

  // shutdown: close stdin like the shell does on exit
  const tClose = Date.now();
  child.stdin.end();
  const code = await Promise.race([exited, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 8000))]);
  check('closing stdin stops the service (no Node left behind)', code !== 'timeout' && child.exitCode !== null, `exit ${String(code)} after ${Date.now() - tClose} ms`);
  console.log(`\nelapsed: ${((Date.now() - t0) / 1000).toFixed(1)}s · data: ${base}`);
} catch (e) {
  console.error(e);
  check('sidecar run', false, (e as Error).message);
} finally {
  if (child.exitCode === null) child.kill();
  rmSync(join(base, 'data', 'temp'), { recursive: true, force: true });
}
mkdirSync(base, { recursive: true });
process.exit(summary() ? 0 : 1);
