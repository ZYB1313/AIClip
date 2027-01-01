import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, copyFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { ZodType } from 'zod';

export async function hashFile(path: string): Promise<string> {
  const h = createHash('sha256');
  await pipeline(createReadStream(path), h);
  return h.digest('hex');
}

export const hashJson = (v: unknown): string => createHash('sha256').update(stableStringify(v)).digest('hex').slice(0, 16);
export const hashText = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 16);

export function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

export function readJson<T>(path: string, schema: ZodType<T>): T {
  return schema.parse(JSON.parse(readFileSync(path, 'utf8')));
}

export function readJsonIf<T>(path: string, schema: ZodType<T>): T | null {
  return existsSync(path) ? readJson(path, schema) : null;
}

/** Atomic write (tmp + rename). */
export function writeFileAtomic(path: string, data: string | Buffer): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

/**
 * Validate and write a project JSON artifact. If the file exists, the old copy is kept under
 * `.aiclip/versions/<rel path>/<timestamp>.json` so every AI change can be rolled back.
 */
export function writeJsonVersioned<T>(projectRoot: string, rel: string, schema: ZodType<T>, data: T): T {
  const parsed = schema.parse(data);
  const abs = projectPath(projectRoot, rel);
  if (existsSync(abs)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backup = join(projectRoot, '.aiclip', 'versions', rel.replace(/[\\/]/g, '__'), `${stamp}.json`);
    mkdirSync(dirname(backup), { recursive: true });
    copyFileSync(abs, backup);
  }
  writeFileAtomic(abs, `${JSON.stringify(parsed, null, 2)}\n`);
  return parsed;
}

/** Resolve a project-relative path and refuse anything that escapes the project root. */
export function projectPath(projectRoot: string, rel: string): string {
  const abs = resolve(projectRoot, rel);
  const r = relative(resolve(projectRoot), abs);
  if (r.startsWith('..') || resolve(r) === r) throw new Error(`path escapes project: ${rel}`);
  return abs;
}

export const toRel = (projectRoot: string, abs: string): string => relative(projectRoot, abs).split(sep).join('/');

export const nowIso = () => new Date().toISOString();

export function newId(prefix: string): string {
  const t = Date.now().toString(36);
  const r = Math.random().toString(36).slice(2, 7);
  return `${prefix}_${t}${r}`;
}
