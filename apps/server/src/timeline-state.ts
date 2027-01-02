// The editable state of the 精剪 timeline (timeline + captions + shot plan + music) and its undo/redo
// history. Shared by the manual-edit routes and the jobs that edit the timeline (auto B-roll), so every
// change — human or AI — can be undone the same way.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { AudioPlanSchema, CaptionsFileSchema, DIRS, FILES, ShotPlanSchema, TimelineSchema, type EditState } from '@aiclip/core';
import { nowIso, readJsonIf, writeFileAtomic, writeJsonVersioned } from './fsutil';
import type { ProjectHandle } from './projects';
import { savePlan, writeShotRegistry } from './workflows/motion';
import { loadMusic } from './workflows/music';
import { readTimeline } from './workflows/roughcut';
import { loadShotPlan } from './workflows/storyboard';

export const conflict = (m: string) => Object.assign(new Error(m), { statusCode: 409 });
const UNDO_LIMIT = 60;

export const stackDir = (h: ProjectHandle, kind: 'undo' | 'redo') => join(h.root, DIRS.state, 'timeline-history', kind);
export const entries = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')).sort() : []);

export function loadState(h: ProjectHandle): EditState {
  const timeline = readTimeline(h);
  if (!timeline) throw conflict('先在粗剪里锁定粗剪，时间线才会生成');
  return {
    timeline,
    captions: readJsonIf(join(h.root, FILES.captions), CaptionsFileSchema)?.captions ?? [],
    shotPlan: loadShotPlan(h),
    audioPlan: loadMusic(h).audioPlan,
  };
}

export function push(h: ProjectHandle, kind: 'undo' | 'redo', st: EditState, label: string) {
  const dir = stackDir(h, kind);
  mkdirSync(dir, { recursive: true });
  const list = entries(dir);
  const n = list.length ? Number(list[list.length - 1].slice(0, 6)) + 1 : 1;
  writeFileAtomic(join(dir, `${String(n).padStart(6, '0')}.json`), JSON.stringify({ label, state: st }));
  for (const old of list.slice(0, Math.max(0, list.length + 1 - UNDO_LIMIT))) rmSync(join(dir, old), { force: true });
}

export function pop(h: ProjectHandle, kind: 'undo' | 'redo'): { label: string; state: EditState } | null {
  const dir = stackDir(h, kind);
  const list = entries(dir);
  if (!list.length) return null;
  const f = join(dir, list[list.length - 1]);
  const v = JSON.parse(readFileSync(f, 'utf8')) as { label: string; state: EditState };
  rmSync(f, { force: true });
  return v;
}

/** v1 → v1.1 → v1.2 … (the next locked rough cut becomes v2) */
const bump = (v: string) => {
  const m = /^v(\d+)(?:\.(\d+))?$/.exec(v);
  return m ? `v${m[1]}.${Number(m[2] ?? 0) + 1}` : `${v}.1`;
};

export function saveState(h: ProjectHandle, st: EditState, prev: EditState) {
  const tl = { ...st.timeline, version: bump(prev.timeline.version), createdAt: nowIso() };
  writeJsonVersioned(h.root, FILES.timeline, TimelineSchema, tl);
  writeFileAtomic(join(h.root, DIRS.edit, 'versions', `timeline.${tl.version}.json`), JSON.stringify(tl, null, 2));
  writeJsonVersioned(h.root, FILES.captions, CaptionsFileSchema, { version: tl.version, fps: tl.fps, captions: st.captions });
  if (st.shotPlan && JSON.stringify(st.shotPlan) !== JSON.stringify(prev.shotPlan)) {
    const plan = ShotPlanSchema.parse({ ...st.shotPlan, timelineVersion: tl.version });
    savePlan(h, plan);
    writeShotRegistry(h.root, plan);
  }
  if (st.audioPlan && JSON.stringify(st.audioPlan) !== JSON.stringify(prev.audioPlan)) writeJsonVersioned(h.root, FILES.audioPlan, AudioPlanSchema, st.audioPlan);
  return tl.version;
}

/** restore a snapshot as it was (undo/redo): same files, the version keeps counting up */
export function restore(h: ProjectHandle, st: EditState, cur: EditState) {
  const tl = { ...st.timeline, version: bump(cur.timeline.version), createdAt: nowIso() };
  writeJsonVersioned(h.root, FILES.timeline, TimelineSchema, tl);
  writeJsonVersioned(h.root, FILES.captions, CaptionsFileSchema, { version: tl.version, fps: tl.fps, captions: st.captions });
  if (st.shotPlan) {
    const plan = ShotPlanSchema.parse({ ...st.shotPlan, timelineVersion: tl.version });
    savePlan(h, plan);
    writeShotRegistry(h.root, plan);
  } else if (cur.shotPlan && cur.shotPlan.source.provider === 'user') {
    // the manual picture track made by the undone edit: drop it again
    rmSync(join(h.root, FILES.shotPlan), { force: true });
  }
  if (st.audioPlan) writeJsonVersioned(h.root, FILES.audioPlan, AudioPlanSchema, st.audioPlan);
}

export const historyCounts = (h: ProjectHandle) => ({ undo: entries(stackDir(h, 'undo')).length, redo: entries(stackDir(h, 'redo')).length });

/** Save an edited state as one undoable step (clears the redo stack). Returns the new timeline version. */
export function commitEdit(h: ProjectHandle, before: EditState, after: EditState, label: string): string {
  push(h, 'undo', before, label);
  rmSync(stackDir(h, 'redo'), { recursive: true, force: true });
  return saveState(h, after, before);
}
