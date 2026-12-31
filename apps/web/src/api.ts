import { useEffect } from 'react';
import { useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import type { Asset, JobEvent, JobRecord, Project } from '@vibedeck/core';

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const isForm = body instanceof FormData;
  const res = await fetch(path, {
    method,
    headers: body && !isForm ? { 'content-type': 'application/json' } : undefined,
    body: body ? (isForm ? (body as FormData) : JSON.stringify(body)) : undefined,
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (!res.ok) throw new ApiError(res.status, json.error ?? res.statusText);
  return json as T;
}

export const fileUrl = (projectId: string, rel: string) => `/api/projects/${projectId}/files/${rel.split('/').map(encodeURIComponent).join('/')}`;

export interface ProjectSummary {
  project: Project;
  root: string;
  cost: number;
  poster: string | null;
  assetCount: number;
}
export interface ProjectDetail extends ProjectSummary {
  assets: Asset[];
  jobs: JobRecord[];
}

export const useProjects = () => useQuery({ queryKey: ['projects'], queryFn: () => api<{ projectsRoot: string; projects: ProjectSummary[] }>('GET', '/api/projects') });
export const useProject = (id?: string) =>
  useQuery({ queryKey: ['project', id], queryFn: () => api<ProjectDetail>('GET', `/api/projects/${id}`), enabled: Boolean(id) });

/** Subscribe to a project's job events; refresh affected queries when jobs change state. */
export function useProjectEvents(id: string | undefined, onEvent?: (e: JobEvent) => void, invalidate: QueryKey[] = []) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!id) return;
    const es = new EventSource(`/api/projects/${id}/events`);
    const handle = (ev: MessageEvent) => {
      const e = JSON.parse(ev.data) as JobEvent;
      onEvent?.(e);
      if (e.job) qc.setQueryData(['project', id], (old: ProjectDetail | undefined) => (old ? { ...old, jobs: upsert(old.jobs, e.job!) } : old));
      if (e.kind === 'state' && e.job && ['succeeded', 'failed', 'paused'].includes(e.job.status)) {
        void qc.invalidateQueries({ queryKey: ['project', id] });
        for (const k of invalidate) void qc.invalidateQueries({ queryKey: k });
      }
    };
    es.addEventListener('state', handle);
    es.addEventListener('progress', handle);
    es.addEventListener('log', handle);
    return () => es.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
}

function upsert(jobs: JobRecord[], j: JobRecord): JobRecord[] {
  const i = jobs.findIndex((x) => x.id === j.id);
  if (i < 0) return [j, ...jobs];
  const next = jobs.slice();
  next[i] = j;
  return next;
}

export const latestJob = (jobs: JobRecord[] | undefined, type: string) => jobs?.filter((j) => j.type === type).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
export const isActive = (j?: JobRecord) => Boolean(j && (j.status === 'queued' || j.status === 'running'));
