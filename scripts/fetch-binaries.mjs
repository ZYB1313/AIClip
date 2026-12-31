#!/usr/bin/env node
// Downloads pinned third-party binaries into vendor/ (gitignored) and verifies their SHA-256.
// Usage: node scripts/fetch-binaries.mjs [name...]   (default: all entries in binaries.json)
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, copyFileSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const vendor = join(root, 'vendor');
const downloads = join(vendor, '.downloads');
const manifest = JSON.parse(readFileSync(join(root, 'scripts', 'binaries.json'), 'utf8'));
const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(manifest);

async function sha256(file) {
  const h = createHash('sha256');
  await pipeline(createReadStream(file), h);
  return h.digest('hex');
}

async function download(url, dest) {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`GET ${url} -> ${res.status}`);
  const total = Number(res.headers.get('content-length') ?? 0);
  let seen = 0;
  let lastPct = -10;
  const body = Readable.fromWeb(res.body);
  body.on('data', (c) => {
    seen += c.length;
    const pct = total ? Math.floor((seen / total) * 100) : 0;
    if (pct >= lastPct + 10) { lastPct = pct; process.stdout.write(`  ${pct}%`); }
  });
  await pipeline(body, createWriteStream(dest));
  process.stdout.write('\n');
}

function tarExe() {
  const sys = 'C:\\Windows\\System32\\tar.exe';
  return existsSync(sys) ? sys : 'tar';
}

for (const name of wanted) {
  const entry = manifest[name];
  if (!entry) throw new Error(`unknown binary: ${name}`);
  const stamp = join(vendor, `.${name}.version`);
  const targetsPresent = Object.values(entry.extract).every((t) => existsSync(join(vendor, t)));
  if (targetsPresent && existsSync(stamp) && readFileSync(stamp, 'utf8').trim() === entry.sha256) {
    console.log(`${name} ${entry.version}: already present`);
    continue;
  }
  mkdirSync(downloads, { recursive: true });
  const archive = join(downloads, entry.url.split('/').pop());
  if (!existsSync(archive) || (await sha256(archive)) !== entry.sha256) {
    console.log(`${name} ${entry.version}: downloading ${entry.url}`);
    await download(entry.url, archive);
  }
  const actual = await sha256(archive);
  if (actual !== entry.sha256) {
    rmSync(archive, { force: true });
    throw new Error(`${name}: checksum mismatch (expected ${entry.sha256}, got ${actual})`);
  }
  const tmp = join(downloads, `${name}-extract`);
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  execFileSync(tarExe(), ['-xf', archive, '-C', tmp], { stdio: 'inherit' });
  for (const [from, to] of Object.entries(entry.extract)) {
    const dest = join(vendor, to);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(join(tmp, from), dest);
  }
  rmSync(tmp, { recursive: true, force: true });
  writeFileSync(stamp, entry.sha256);
  console.log(`${name} ${entry.version}: installed into vendor/ (${entry.license})`);
}
