// Manual timeline editing after the rough cut (精剪), undo/redo, and the props of the in-browser program monitor.
import type { FastifyInstance } from 'fastify';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  applyTimelineOp,
  AudioPlanSchema,
  CaptionsFileSchema,
  DIRS,
  EditError,
  emptyShotPlan,
  FILES,
  secToFrame,
  ShotPlanSchema,
  TimelineOpSchema,
  TimelineSchema,
  type EditState,
} from '@aiclip/core';
import { nowIso, readJsonIf, writeFileAtomic, writeJsonVersioned } from '../fsutil';
import type { ProjectHandle } from '../projects';
import { mediaUrl } from '../render';
import { loadSettings } from '../settings';
import { ensureBuiltinEffects } from '../workflows/library';
import { savePlan, shotProps, writeShotRegistry } from '../workflows/motion';
import { loadMusic } from '../workflows/music';
import { readTimeline } from '../workflows/roughcut';
import type { Services } from '../workflows/services';
import { loadShotPlan } from '../workflows/storyboard';

const conflict = (m: string) => Object.assign(new Error(m), { statusCode: 409 });
const UNDO_LIMIT = 60;

const stackDir = (h: ProjectHandle, kind: 'undo' | 'redo') => join(h.root, DIRS.state, 'timeline-history', kind);
const entries = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')).sort() : []);

function loadState(h: ProjectHandle): EditState {
  const timeline = readTimeline(h);
  if (!timeline) throw conflict('先在粗剪里锁定粗剪，时间线才会生成');
  return {
    timeline,
    captions: readJsonIf(join(h.root, FILES.captions), CaptionsFileSchema)?.captions ?? [],
    shotPlan: loadShotPlan(h),
    audioPlan: loadMusic(h).audioPlan,
  };
}

function push(h: ProjectHandle, kind: 'undo' | 'redo', st: EditState, label: string) {
  const dir = stackDir(h, kind);
  mkdirSync(dir, { recursive: true });
  const list = entries(dir);
  const n = list.length ? Number(list[list.length - 1].slice(0, 6)) + 1 : 1;
  writeFileAtomic(join(dir, `${String(n).padStart(6, '0')}.json`), JSON.stringify({ label, state: st }));
  for (const old of list.slice(0, Math.max(0, list.length + 1 - UNDO_LIMIT))) rmSync(join(dir, old), { force: true });
}

function pop(h: ProjectHandle, kind: 'undo' | 'redo'): { label: string; state: EditState } | null {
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

function saveState(h: ProjectHandle, st: EditState, prev: EditState) {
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
function restore(h: ProjectHandle, st: EditState, cur: EditState) {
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

const OP_LABEL: Record<string, string> = {
  split: '切开片段',
  delete: '波纹删除',
  trim: '波纹修剪',
  move: '移动片段',
  gain: '调整音量',
  shotBounds: '调整镜头边界',
  shotSplit: '切开镜头',
  shotClear: '移除画面/动效',
  placeMedia: '放入画面素材',
  captionEdit: '修改字幕',
  captionSplit: '拆分字幕',
  captionMerge: '合并字幕',
  captionDelete: '删除字幕',
  captionAdd: '新增字幕',
  bgm: '调整音乐',
};

export async function timelineRoutes(app: FastifyInstance, s: Services) {
  const guard = (h: ProjectHandle) => {
    const p = s.projects.read(h);
    if (!p.gates.roughcutLocked) throw conflict('先在粗剪里锁定粗剪');
    if (p.gates.finalLocked) throw conflict('成片已锁定，不能再改时间线');
  };
  const history = (h: ProjectHandle) => ({ undo: entries(stackDir(h, 'undo')).length, redo: entries(stackDir(h, 'redo')).length });

  app.get('/api/projects/:id/timeline/state', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    ensureBuiltinEffects(h.root);
    const st = loadState(h);
    return { ...st, history: history(h) };
  });

  app.post('/api/projects/:id/timeline/edit', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    guard(h);
    const { op } = z.object({ op: TimelineOpSchema }).parse(req.body);
    const before = loadState(h);
    const assetFrames = Object.fromEntries(s.projects.assets(h).assets.map((a) => [a.id, secToFrame(a.probe.duration, before.timeline.fps)]));
    let after: EditState;
    try {
      after = applyTimelineOp(before, op, { assetFrames, now: nowIso() });
    } catch (e) {
      if (e instanceof EditError) throw Object.assign(new Error(e.message), { statusCode: 409 });
      throw e;
    }
    push(h, 'undo', before, OP_LABEL[op.op] ?? op.op);
    rmSync(stackDir(h, 'redo'), { recursive: true, force: true });
    const version = saveState(h, after, before);
    req.log.info({ project: h.id, op: op.op, version }, 'timeline edit');
    return { ...loadState(h), history: history(h), label: OP_LABEL[op.op] };
  });

  for (const kind of ['undo', 'redo'] as const) {
    app.post(`/api/projects/:id/timeline/${kind}`, async (req) => {
      const h = s.projects.get((req.params as { id: string }).id);
      guard(h);
      const snap = pop(h, kind);
      if (!snap) throw conflict(kind === 'undo' ? '没有可以撤销的修改' : '没有可以重做的修改');
      const cur = loadState(h);
      push(h, kind === 'undo' ? 'redo' : 'undo', cur, snap.label);
      restore(h, snap.state, cur);
      return { ...loadState(h), history: history(h), label: snap.label };
    });
  }

  /** Everything the in-browser program monitor needs: every shot's props, voice-only audio, music, captions. */
  app.get('/api/projects/:id/program', async (req) => {
    const h = s.projects.get((req.params as { id: string }).id);
    const tl = readTimeline(h);
    if (!tl) throw conflict('先锁定粗剪');
    const project = s.projects.read(h);
    const plan = loadShotPlan(h) ?? emptyShotPlan(tl, nowIso());
    const assets = s.projects.assets(h).assets;
    const shots = plan.shots.map((sh) => ({ id: sh.id, from: sh.startFrame, durationInFrames: sh.endFrame - sh.startFrame, custom: Boolean(sh.customComponent), props: shotProps(s, h, tl, sh, 'proxy', 1, true) }));
    const voice = (tl.tracks.find((t) => t.id === 'a_roll')?.clips ?? [])
      .map((c) => ({ c, a: assets.find((x) => x.id === c.assetId) }))
      .filter((x) => x.a && !x.a.probe.hasVideo && x.a.probe.hasAudio)
      .map(({ c, a }) => ({ src: mediaUrl(h.id, a!.proxyPath ?? a!.path, true), from: c.tlStartFrame, startFrom: c.srcInFrame, durationInFrames: c.tlEndFrame - c.tlStartFrame, volume: 10 ** (c.gainDb / 20) }));
    const audioPlan = loadMusic(h).audioPlan;
    const bgm = (audioPlan?.bgm ?? [])
      .map((cue) => ({ cue, a: assets.find((x) => x.id === cue.assetId) }))
      .filter((x) => x.a)
      .map(({ cue, a }) => ({ id: cue.id, src: mediaUrl(h.id, a!.proxyPath ?? a!.path, true), from: cue.tlStartFrame, startFrom: secToFrame(cue.srcIn, tl.fps), durationInFrames: cue.tlEndFrame - cue.tlStartFrame, volume: Math.min(1, 10 ** (cue.gainDb / 20)) }));
    const captions = readJsonIf(join(h.root, FILES.captions), CaptionsFileSchema)?.captions ?? [];
    return {
      width: tl.width,
      height: tl.height,
      fps: tl.fps,
      durationInFrames: Math.max(1, tl.durationFrames),
      version: tl.version,
      shots,
      voice,
      bgm,
      captions,
      subtitleStyle: project.subtitleStyle,
      defaultFont: loadSettings().defaults.subtitleFont,
    };
  });
}
