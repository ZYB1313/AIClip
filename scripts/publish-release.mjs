// Publish the built installer as a GitHub release so installed apps can update online.
//   node scripts/publish-release.mjs [--draft]
// Uploads AIClip_<v>_x64-setup.exe, its .sig and latest.json from the NSIS bundle folder to release v<version>.
// Uses the GitHub CLI (gh) when installed and logged in; otherwise prints the manual steps.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const conf = JSON.parse(readFileSync(join(root, 'apps', 'desktop', 'src-tauri', 'tauri.conf.json'), 'utf8'));
const v = conf.version;
const nsis = join(process.env.AICLIP_DEV_DIR ?? 'D:\\dev', 'target', 'aiclip', 'release', 'bundle', 'nsis');
const exe = readdirSync(nsis).find((f) => f === `AIClip_${v}_x64-setup.exe`);
const files = exe ? [exe, `${exe}.sig`, 'latest.json'].map((f) => join(nsis, f)) : [];
if (!exe || !files.every(existsSync)) throw new Error(`build v${v} first: node scripts/build-desktop.mjs --notes "…"`);
const latest = JSON.parse(readFileSync(join(nsis, 'latest.json'), 'utf8'));
if (latest.version !== v) throw new Error(`latest.json is for ${latest.version}, not ${v}`);

// gh from PATH, else the D:-drive install (winget --location D:\dev\gh); AICLIP_GH overrides
const ghExe = process.env.AICLIP_GH ?? (spawnSync('gh', ['--version'], { shell: true }).status === 0 ? 'gh' : existsSync('D:\\dev\\gh\\gh.exe') ? 'D:\\dev\\gh\\gh.exe' : null);
if (!ghExe) {
  console.log(`GitHub CLI not found. Publish by hand:
  1. git tag v${v} && git push origin v${v}
  2. Open https://github.com/ZYB1313/AIClip/releases/new?tag=v${v}  (title: AIClip v${v})
  3. Paste the notes: ${latest.notes}
  4. Attach these three files and publish (not as pre-release):
${files.map((f) => `     ${f}`).join('\n')}`);
  process.exit(0);
}
const args = ['release', 'create', `v${v}`, ...files, '--repo', 'ZYB1313/AIClip', '--title', `AIClip v${v}`, '--notes', latest.notes];
if (process.argv.includes('--draft')) args.push('--draft');
execFileSync(ghExe, args, { stdio: 'inherit', cwd: root });
console.log(`published v${v}; installed apps will offer the update on next start`);
