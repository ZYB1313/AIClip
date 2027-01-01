// Per-project SQLite (.aiclip/state.db): job queue, logs, cache, asset index. Rebuildable; never synced.
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { FILES } from '@aiclip/core';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, type TEXT NOT NULL, status TEXT NOT NULL,
  progress REAL NOT NULL DEFAULT 0, message TEXT NOT NULL DEFAULT '', params TEXT NOT NULL DEFAULT '{}',
  input_hash TEXT, provider TEXT, model TEXT, mock INTEGER NOT NULL DEFAULT 0,
  tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0, calls INTEGER NOT NULL DEFAULT 0,
  cost REAL NOT NULL DEFAULT 0, retries INTEGER NOT NULL DEFAULT 0, artifacts TEXT NOT NULL DEFAULT '[]',
  error TEXT, created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT
);
CREATE INDEX IF NOT EXISTS jobs_created ON jobs(created_at);
CREATE TABLE IF NOT EXISTS job_logs (job_id TEXT NOT NULL, at TEXT NOT NULL, level TEXT NOT NULL, text TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS job_logs_job ON job_logs(job_id);
CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, kind TEXT NOT NULL, value TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS assets_index (id TEXT PRIMARY KEY, kind TEXT NOT NULL, path TEXT NOT NULL, hash TEXT NOT NULL, json TEXT NOT NULL);
`;

const open = new Map<string, DatabaseSync>();

export function projectDb(projectRoot: string): DatabaseSync {
  const file = join(projectRoot, FILES.stateDb);
  let db = open.get(file);
  if (!db) {
    mkdirSync(dirname(file), { recursive: true });
    db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    db.exec(SCHEMA);
    open.set(file, db);
  }
  return db;
}

export function closeAll(): void {
  for (const db of open.values()) db.close();
  open.clear();
}

export function cacheGet<T>(db: DatabaseSync, key: string): T | null {
  const row = db.prepare('SELECT value FROM cache WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? (JSON.parse(row.value) as T) : null;
}

export function cachePut(db: DatabaseSync, key: string, kind: string, value: unknown): void {
  db.prepare('INSERT OR REPLACE INTO cache (key, kind, value, created_at) VALUES (?, ?, ?, ?)').run(key, kind, JSON.stringify(value), new Date().toISOString());
}
