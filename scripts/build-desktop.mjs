// Build the Tauri desktop app with a toolchain that lives entirely on D: (docs/DESKTOP.md).
//   node scripts/build-desktop.mjs              → exe + NSIS installer
//   node scripts/build-desktop.mjs --no-bundle  → exe only
//   --skip-stage                                 → reuse resources/ as it is (otherwise it is re-staged first, so the
//                                                  desktop app always carries the same UI and service as the web build)
//   --notes "…"                                  → release notes written into latest.json (the in-app update dialog shows them)
// Env overrides: AICLIP_DEV_DIR (default D:\dev) holds rustup, cargo, the target dir, temp and Tauri's tool cache.
// Updater signing: AICLIP_SIGNING_KEY (default D:\Claude_projects\AIClip-signing\aiclip-updater.key, outside the repo;
// never commit it). Without the key the installer cannot be offered as an online update.
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dev = process.env.AICLIP_DEV_DIR ?? 'D:\\dev';
const noBundle = process.argv.includes('--no-bundle');
// The windows-gnu toolchain ships dlltool/ld/gcc in a "self-contained" folder; crates using raw-dylib need dlltool on PATH.
const toolchains = join(dev, 'rustup', 'toolchains');
const gnuBin = existsSync(toolchains)
  ? readdirSync(toolchains)
      .filter((t) => t.includes('windows-gnu'))
      .map((t) => join(toolchains, t, 'lib', 'rustlib', 'x86_64-pc-windows-gnu', 'bin', 'self-contained'))
      .find((p) => existsSync(p))
  : undefined;
const env = {
  ...process.env,
  RUSTUP_HOME: join(dev, 'rustup'),
  CARGO_HOME: join(dev, 'cargo'),
  CARGO_TARGET_DIR: join(dev, 'target', 'aiclip'),
  TEMP: join(dev, 'tmp'),
  TMP: join(dev, 'tmp'),
  // A full MinGW-w64 (WinLibs, unzipped to <dev>\mingw64) provides gcc/as/dlltool; Rust's self-contained set lacks `as`.
  PATH: [join(dev, 'cargo', 'bin'), existsSync(join(dev, 'mingw64', 'bin', 'as.exe')) ? join(dev, 'mingw64', 'bin') : gnuBin, process.env.PATH].filter(Boolean).join(';'),
};
const keyPath = process.env.AICLIP_SIGNING_KEY ?? 'D:\\Claude_projects\\AIClip-signing\\aiclip-updater.key';
if (!noBundle) {
  if (!existsSync(keyPath)) throw new Error(`updater signing key not found: ${keyPath} (see docs/DESKTOP.md → 在线更新)`);
  env.TAURI_SIGNING_PRIVATE_KEY = readFileSync(keyPath, 'utf8').trim();
  env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = process.env.AICLIP_SIGNING_KEY_PASSWORD ?? '';
}
mkdirSync(env.TEMP, { recursive: true });
if (!existsSync(join(env.CARGO_HOME, 'bin', 'cargo.exe'))) throw new Error(`Rust not found under ${dev}; see docs/DESKTOP.md`);
if (!process.argv.includes('--skip-stage')) execFileSync(process.execPath, [join(root, 'scripts', 'stage-resources.mjs')], { cwd: root, stdio: 'inherit' });
if (!existsSync(join(root, 'resources', 'server', 'main.mjs'))) throw new Error('resources/ not staged: run pnpm run stage');

// Tauri keeps NSIS and the WebView2 bootstrapper in %LOCALAPPDATA%\tauri (a known-folder path, not an env var).
// Point that folder at D: with a junction so nothing is downloaded to the system drive.
const tauriCache = join(process.env.LOCALAPPDATA, 'tauri');
const cacheOnD = join(dev, 'tauri-cache');
mkdirSync(cacheOnD, { recursive: true });
let linked = false;
try {
  linked = lstatSync(tauriCache).isSymbolicLink();
} catch {
  /* missing */
}
if (!existsSync(tauriCache)) execFileSync('cmd', ['/c', 'mklink', '/J', tauriCache, cacheOnD], { stdio: 'inherit' });
else if (!linked) console.warn(`note: ${tauriCache} already exists as a real folder; Tauri's tools will go there`);

const cli = join(root, 'apps', 'desktop', 'node_modules', '.bin', 'tauri.cmd');
execFileSync(cli, ['build', ...(noBundle ? ['--no-bundle'] : [])], { cwd: join(root, 'apps', 'desktop', 'src-tauri'), env, stdio: 'inherit', shell: true });
const rel = join(env.CARGO_TARGET_DIR, 'release');
console.log(`\nexe: ${join(rel, 'aiclip.exe')}`);
if (!noBundle) {
  // latest.json for the updater (uploaded to the GitHub release together with the installer and its .sig)
  const conf = JSON.parse(readFileSync(join(root, 'apps', 'desktop', 'src-tauri', 'tauri.conf.json'), 'utf8'));
  const nsis = join(rel, 'bundle', 'nsis');
  const exe = readdirSync(nsis).find((f) => f.endsWith('-setup.exe') && f.includes(`_${conf.version}_`));
  if (!exe || !existsSync(join(nsis, `${exe}.sig`))) throw new Error(`no signed installer for ${conf.version} in ${nsis}`);
  const i = process.argv.indexOf('--notes');
  const notes = i > 0 ? process.argv[i + 1] : `AIClip v${conf.version}`;
  const repo = 'ZYB1313/AIClip';
  const latest = {
    version: conf.version,
    notes,
    pub_date: new Date().toISOString(),
    platforms: { 'windows-x86_64': { signature: readFileSync(join(nsis, `${exe}.sig`), 'utf8').trim(), url: `https://github.com/${repo}/releases/download/v${conf.version}/${exe}` } },
  };
  writeFileSync(join(nsis, 'latest.json'), JSON.stringify(latest, null, 2));
  console.log(`installer: ${join(nsis, exe)}\nupdate files: ${exe}.sig, latest.json (upload all three to release v${conf.version})`);
}
