// Stage everything the desktop app ships into resources/ (PREFLIGHT R3, slice 6):
//   runtime/node.exe · server/main.mjs + production node_modules · web/ · bin/win64 (FFmpeg)
//   chrome-headless-shell/ · seed/ · fonts/ · THIRD_PARTY.md
// Tauri's bundler copies resources/ next to the executable. Nothing here goes to the system drive:
// pnpm's store and all temp output stay on the repo's drive.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'resources');
const step = (m) => console.log(`\n▸ ${m}`);
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: 'inherit', cwd: root, shell: process.platform === 'win32', ...opts });

if (!out.startsWith(root) || out === root) throw new Error('refusing to clean outside the repo');
step('clean resources/');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

step('build web UI');
sh('pnpm', ['--filter', '@aiclip/web', 'build']);
cpSync(join(root, 'apps/web/dist'), join(out, 'web'), { recursive: true });

step('server production dependencies (flat layout, from the local pnpm store)');
sh('pnpm', ['--filter', '@aiclip/server', 'deploy', '--prod', '--legacy', '--config.node-linker=hoisted', 'resources/server']);
for (const d of ['src', 'test']) rmSync(join(out, 'server', d), { recursive: true, force: true });

step('bundle server code (workspace packages inlined, runtime deps external)');
const serverPkg = JSON.parse(readFileSync(join(root, 'apps/server/package.json'), 'utf8'));
const external = Object.keys(serverPkg.dependencies).filter((d) => !d.startsWith('@aiclip/'));
const esbuild = await import('esbuild');
await esbuild.build({
  entryPoints: [join(root, 'apps/server/src/main.ts')],
  outfile: join(out, 'server', 'main.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external: [...external, ...external.map((d) => `${d}/*`)],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  legalComments: 'none',
  logLevel: 'warning',
});
const pkg = JSON.parse(readFileSync(join(out, 'server', 'package.json'), 'utf8'));
writeFileSync(join(out, 'server', 'package.json'), JSON.stringify({ name: 'aiclip-server', private: true, type: 'module', main: 'main.mjs', dependencies: pkg.dependencies }, null, 2));

step('Node runtime');
mkdirSync(join(out, 'runtime'), { recursive: true });
cpSync(process.execPath, join(out, 'runtime', 'node.exe'));

step('FFmpeg / ffprobe');
const bin = join(root, 'vendor/bin/win64');
if (!existsSync(join(bin, 'ffmpeg.exe'))) throw new Error('vendor/bin/win64/ffmpeg.exe missing: run pnpm fetch:binaries');
cpSync(bin, join(out, 'bin', 'win64'), { recursive: true });

step('Chrome Headless Shell');
const chromeBase = join(root, 'packages/renderer/node_modules/.remotion/chrome-headless-shell');
const ver = existsSync(chromeBase) ? readdirSync(chromeBase)[0] : undefined;
const chromeDir = ver && join(chromeBase, ver, 'win64', 'chrome-headless-shell-win64');
if (!chromeDir || !existsSync(join(chromeDir, 'chrome-headless-shell.exe'))) throw new Error('Chrome Headless Shell missing: run: cd packages/renderer && node fetch-browser.mjs');
cpSync(chromeDir, join(out, 'chrome-headless-shell'), { recursive: true });

step('seed + fonts');
cpSync(join(root, 'seed'), join(out, 'seed'), { recursive: true });
if (existsSync(join(root, 'vendor/fonts'))) cpSync(join(root, 'vendor/fonts'), join(out, 'fonts'), { recursive: true });
else mkdirSync(join(out, 'fonts'));

writeFileSync(
  join(out, 'THIRD_PARTY.md'),
  `# Third-party components shipped with AIClip

| Component | Version | License | Notes |
|---|---|---|---|
| Node.js | ${process.version} | MIT | runtime/node.exe |
| FFmpeg / ffprobe | see bin/win64 | GPL-3.0 (gyan.dev "essentials" build) | separate executables invoked on the command line; source: https://ffmpeg.org/download.html and https://www.gyan.dev/ffmpeg/builds/ |
| Chrome Headless Shell | ${ver} | BSD-3-Clause (Chromium) | used by Remotion for rendering |
| Remotion | 4.0.553 | Remotion License (free for individuals and small teams) | https://www.remotion.dev/license |
| React, Fastify, Zod and other npm packages | see server/node_modules | MIT / ISC / Apache-2.0 | |
`,
);

const size = (p) => {
  const s = statSync(p);
  if (!s.isDirectory()) return s.size;
  return readdirSync(p).reduce((a, f) => a + size(join(p, f)), 0);
};
step('done');
for (const d of readdirSync(out)) console.log(`  ${d.padEnd(24)} ${(size(join(out, d)) / 1048576).toFixed(1)} MB`);
console.log(`  total ${(size(out) / 1048576).toFixed(0)} MB → ${out}`);
