// SQLite-backed job queue with lanes, progress, logs, retries, cost and SSE fan-out.
import { EventEmitter } from 'node:events';
import type { JobEvent, JobRecord, JobStatus, JobType, Source } from '@vibedeck/core';
import { costOf, type ProviderConfig, type Usage } from '@vibedeck/ai';
import { projectDb } from './db';
import { newId, nowIso } from './fsutil';

export type Lane = 'media' | 'ai' | 'render';

export interface JobProject {
  id: string;
  root: string;
  budgetLimit: () => number;
}

export interface JobContext {
  job: JobRecord;
  project: JobProject;
  params: Record<string, unknown>;
  signal: AbortSignal;
  log(text: string, level?: 'info' | 'warn' | 'error'): void;
  progress(p: number, message?: string): void;
  /** record AI usage + cost against this job */
  usage(u: Usage, source: Source, cfg?: ProviderConfig): void;
  /** throws BudgetError when the project's API spend already exceeds its cap */
  ensureBudget(): void;
  setInputHash(h: string): void;
}

export interface JobOutcome {
  artifacts?: string[];
  message?: string;
}

export type JobHandler = (ctx: JobContext) => Promise<JobOutcome | void>;

export class BudgetError extends Error {}

interface Registered {
  lane: Lane;
  handler: JobHandler;
}

const row2job = (r: any): JobRecord => ({
  id: r.id,
  projectId: r.project_id,
  type: r.type,
  status: r.status,
  progress: r.progress,
  message: r.message,
  params: JSON.parse(r.params),
  inputHash: r.input_hash,
  provider: r.provider,
  model: r.model,
  mock: Boolean(r.mock),
  tokensIn: r.tokens_in,
  tokensOut: r.tokens_out,
  calls: r.calls,
  cost: r.cost,
  retries: r.retries,
  artifacts: JSON.parse(r.artifacts),
  error: r.error,
  createdAt: r.created_at,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
});

export class JobQueue {
  private handlers = new Map<JobType, Registered>();
  private queue: { jobId: string; project: JobProject }[] = [];
  private running = new Map<string, AbortController>();
  private laneBusy: Record<Lane, number> = { media: 0, ai: 0, render: 0 };
  private where = new Map<string, JobProject>();
  private events = new EventEmitter();
  private recovered = new Set<string>();

  constructor(private limits: Record<Lane, number>) {
    this.events.setMaxListeners(200);
  }

  setLimit(lane: Lane, n: number) {
    this.limits[lane] = n;
    this.pump();
  }

  register(type: JobType, lane: Lane, handler: JobHandler) {
    this.handlers.set(type, { lane, handler });
  }

  private db(p: JobProject) {
    const db = projectDb(p.root);
    if (!this.recovered.has(p.root)) {
      this.recovered.add(p.root);
      db.prepare("UPDATE jobs SET status='failed', error='interrupted: the app was closed while this job ran', finished_at=? WHERE status IN ('running','queued')").run(nowIso());
    }
    return db;
  }

  enqueue(project: JobProject, type: JobType, params: Record<string, unknown> = {}): JobRecord {
    if (!this.handlers.has(type)) throw new Error(`no handler for job type ${type}`);
    const id = newId('job');
    this.db(project)
      .prepare('INSERT INTO jobs (id, project_id, type, status, params, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, project.id, type, 'queued', JSON.stringify(params), nowIso());
    this.where.set(id, project);
    this.queue.push({ jobId: id, project });
    const job = this.get(id)!;
    this.emit({ jobId: id, kind: 'state', at: nowIso(), job });
    setImmediate(() => this.pump());
    return job;
  }

  get(jobId: string, project?: JobProject): JobRecord | null {
    const p = project ?? this.where.get(jobId);
    if (!p) return null;
    const r = this.db(p).prepare('SELECT * FROM jobs WHERE id = ?').get(jobId);
    return r ? row2job(r) : null;
  }

  list(project: JobProject, limit = 100): JobRecord[] {
    return (this.db(project).prepare('SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?').all(limit) as any[]).map(row2job);
  }

  logs(jobId: string): { at: string; level: string; text: string }[] {
    const p = this.where.get(jobId);
    if (!p) return [];
    return this.db(p).prepare('SELECT at, level, text FROM job_logs WHERE job_id = ? ORDER BY rowid').all(jobId) as any[];
  }

  remember(project: JobProject) {
    for (const j of this.list(project, 500)) this.where.set(j.id, project);
  }

  projectCost(project: JobProject): number {
    const r = this.db(project).prepare('SELECT COALESCE(SUM(cost),0) AS c FROM jobs').get() as { c: number };
    return r.c;
  }

  costByType(project: JobProject): Record<string, number> {
    const rows = this.db(project).prepare('SELECT type, COALESCE(SUM(cost),0) AS c FROM jobs GROUP BY type').all() as { type: string; c: number }[];
    return Object.fromEntries(rows.map((r) => [r.type, +r.c.toFixed(4)]));
  }

  subscribe(jobId: string, fn: (e: JobEvent) => void): () => void {
    const h = (e: JobEvent) => e.jobId === jobId && fn(e);
    this.events.on('event', h);
    return () => this.events.off('event', h);
  }

  subscribeAll(fn: (e: JobEvent) => void): () => void {
    this.events.on('event', fn);
    return () => this.events.off('event', fn);
  }

  retry(jobId: string): JobRecord {
    const job = this.get(jobId);
    const p = this.where.get(jobId);
    if (!job || !p) throw new Error('job not found');
    if (!['failed', 'canceled', 'paused'].includes(job.status)) throw new Error(`job is ${job.status}`);
    this.update(p, jobId, { status: 'queued', error: null, progress: 0, message: '', retries: job.retries + 1, finished_at: null });
    this.queue.push({ jobId, project: p });
    setImmediate(() => this.pump());
    return this.get(jobId)!;
  }

  cancel(jobId: string): void {
    const p = this.where.get(jobId);
    if (!p) throw new Error('job not found');
    const ctl = this.running.get(jobId);
    if (ctl) ctl.abort();
    this.queue = this.queue.filter((q) => q.jobId !== jobId);
    const job = this.get(jobId);
    if (job && (job.status === 'queued' || job.status === 'running')) this.finish(p, jobId, 'canceled', { error: 'canceled by user' });
  }

  /** Resolve when a job reaches a terminal state (used by acceptance scripts and chained jobs). */
  wait(jobId: string): Promise<JobRecord> {
    return new Promise((resolve) => {
      const check = () => {
        const j = this.get(jobId);
        if (j && ['succeeded', 'failed', 'canceled', 'paused'].includes(j.status)) {
          off();
          resolve(j);
        }
      };
      const off = this.subscribe(jobId, check);
      check();
    });
  }

  private update(p: JobProject, id: string, fields: Record<string, unknown>) {
    const keys = Object.keys(fields);
    this.db(p)
      .prepare(`UPDATE jobs SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`)
      .run(...(keys.map((k) => (fields[k] === undefined ? null : (fields[k] as never))) as never[]), id);
  }

  private emit(e: JobEvent) {
    this.events.emit('event', e);
  }

  private log(p: JobProject, id: string, text: string, level: 'info' | 'warn' | 'error' = 'info') {
    const at = nowIso();
    this.db(p).prepare('INSERT INTO job_logs (job_id, at, level, text) VALUES (?, ?, ?, ?)').run(id, at, level, text);
    this.emit({ jobId: id, kind: 'log', at, level, text });
  }

  private finish(p: JobProject, id: string, status: JobStatus, fields: Record<string, unknown> = {}) {
    this.update(p, id, { status, finished_at: nowIso(), ...fields });
    this.emit({ jobId: id, kind: 'state', at: nowIso(), job: this.get(id)! });
  }

  private pump() {
    for (let i = 0; i < this.queue.length; i++) {
      const item = this.queue[i];
      const job = this.get(item.jobId, item.project);
      if (!job) {
        this.queue.splice(i--, 1);
        continue;
      }
      const reg = this.handlers.get(job.type)!;
      if (this.laneBusy[reg.lane] >= this.limits[reg.lane]) continue;
      this.queue.splice(i--, 1);
      this.laneBusy[reg.lane]++;
      void this.execute(item.project, job, reg).finally(() => {
        this.laneBusy[reg.lane]--;
        this.pump();
      });
    }
  }

  private async execute(p: JobProject, job: JobRecord, reg: Registered) {
    const ctl = new AbortController();
    this.running.set(job.id, ctl);
    this.update(p, job.id, { status: 'running', started_at: nowIso() });
    this.emit({ jobId: job.id, kind: 'state', at: nowIso(), job: this.get(job.id)! });
    let lastEmit = 0;
    const ctx: JobContext = {
      job,
      project: p,
      params: job.params,
      signal: ctl.signal,
      log: (t, l) => this.log(p, job.id, t, l),
      progress: (x, message) => {
        const now = Date.now();
        const fields: Record<string, unknown> = { progress: Math.max(0, Math.min(1, x)) };
        if (message !== undefined) fields.message = message;
        this.update(p, job.id, fields);
        if (now - lastEmit > 250 || x >= 1 || message !== undefined) {
          lastEmit = now;
          this.emit({ jobId: job.id, kind: 'progress', at: nowIso(), job: this.get(job.id)! });
        }
      },
      usage: (u, source, cfg) => {
        const cur = this.get(job.id)!;
        this.update(p, job.id, {
          provider: source.provider,
          model: source.model,
          mock: source.mock ? 1 : 0,
          tokens_in: cur.tokensIn + u.tokensIn,
          tokens_out: cur.tokensOut + u.tokensOut,
          calls: cur.calls + u.calls,
          cost: cur.cost + (source.mock ? 0 : costOf(u, cfg?.prices)),
        });
      },
      ensureBudget: () => {
        const spent = this.projectCost(p);
        if (spent >= p.budgetLimit()) throw new BudgetError(`项目 API 花费已达上限（${spent.toFixed(2)} / ${p.budgetLimit()}）。请在项目设置里提高预算后重试。`);
      },
      setInputHash: (h) => this.update(p, job.id, { input_hash: h }),
    };
    try {
      const out = (await reg.handler(ctx)) ?? {};
      if (ctl.signal.aborted) return;
      this.finish(p, job.id, 'succeeded', { progress: 1, message: out.message ?? '完成', artifacts: JSON.stringify(out.artifacts ?? []) });
    } catch (e) {
      if (ctl.signal.aborted) return;
      const err = e as Error;
      this.log(p, job.id, err.stack ?? err.message, 'error');
      if (e instanceof BudgetError) this.finish(p, job.id, 'paused', { error: err.message, message: err.message });
      else this.finish(p, job.id, 'failed', { error: err.message });
    } finally {
      this.running.delete(job.id);
    }
  }
}
