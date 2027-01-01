// Build the Tauri desktop app with a toolchain that lives entirely on D: (docs/DESKTOP.md).
//   node scripts/build-desktop.mjs              → exe + NSIS installer
//   node scripts/build-desktop.mjs --no-bundle  → exe only
//   --skip-stage                                 → reuse resources/ as it is (otherwise it is re-staged first, so the
//                                                  desktop app always carries the same UI and service as the web build)
// Env overrides: AICLIP_DEV_DIR (default D:\dev) holds rustup, cargo, the target dir, temp and Tauri's tool cache.
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync } from 'node:fs';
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
if (!noBundle) console.log(`installer: ${join(rel, 'bundle', 'nsis')}`);
