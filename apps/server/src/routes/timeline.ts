// Manual timeline editing after the rough cut (精剪), undo/redo, and the props of the in-browser program monitor.
import type { FastifyInstance } from 'fastify';
import { join } from 'node:path';
import { z } from 'zod';
import { applyTimelineOp, BrollPrefsSchema, captionDisplayText, CaptionsFileSchema, EditError, emptyShotPlan, FILES, secToFrame, TimelineOpSchema, type EditState } from '@aiclip/core';
import { sentencesUnder } from '../workflows/footage';
import { nowIso, readJsonIf } from '../fsutil';
import type { ProjectHandle } from '../projects';
import { mediaUrl } from '../render';
import { loadSettings } from '../settings';
import { commitEdit, conflict, historyCounts, loadState, pop, push, restore } from '../timeline-state';
import { ensureBuiltinEffects } from '../workflows/library';
import { shotProps } from '../workflows/motion';
import { loadMusic } from '../workflows/music';
import { readTimeline } from '../workflows/roughcut';
import type { Services } from '../workflows/services';
import { loadShotPlan } from '../workflows/storyboard';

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
  shotMove: '平移画面',
  shotSwap: '画面换位置',
  shotPaste: '粘贴画面',
  captionEdit: '修改字幕',
  captionSplit: '拆分字幕',
  captionMerge: '合并字幕',
  captionDelete: '删除字幕',
  captionAdd: '新增字幕',
  bgm: '调整音乐',
};

export async function timelineRoutes(app: FastifyInstance, s: Services) {
  /**
   * A piece placed by hand under some sentences is the user's taste: kept in brollPrefs.examples (newest 200)
   * so the auto B-roll prefers it for similar sentences. Compound clips give one example per piece.
   */
  const rememberExample = (h: ProjectHandle, op: { assetId: string; startFrame: number; endFrame: number; effectId?: string; params?: Record<string, unknown> }, fps: number) => {
    const texts = sentencesUnder(h, op.startFrame, op.endFrame);
    if (!texts.length) return;
    const text = texts.join('').slice(0, 400);
    const p = op.params ?? {};
    const pieces: { assetId: string; start: number; end: number }[] = [];
    if (op.effectId === 'broll-compound' && Array.isArray(p.pieces)) {
      for (const x of p.pieces as { media?: unknown; in?: unknown; out?: unknown }[]) if (typeof x.media === 'string') pieces.push({ assetId: x.media, start: Number(x.in) || 0, end: Number(x.out) || 0 });
    } else {
      const start = Number(p.mediaStart) || 0;
      pieces.push({ assetId: op.assetId, start, end: Math.round((start + (op.endFrame - op.startFrame) / fps) * 100) / 100 });
    }
    s.projects.update(h, (proj) => {
      const prefs = BrollPrefsSchema.parse(proj.brollPrefs ?? {});
      prefs.examples = [...prefs.examples, ...pieces.slice(0, 6).map((x) => ({ ...x, text, at: nowIso() }))].slice(-200);
      proj.brollPrefs = prefs;
    });
  };
  const guard = (h: ProjectHandle) => {
    const p = s.projects.read(h);
    if (!p.gates.roughcutLocked) throw conflict('先在粗剪里锁定粗剪');
    if (p.gates.finalLocked) throw conflict('成片已锁定，不能再改时间线');
  };
  const history = historyCounts;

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
    const compound = op.op === 'placeMedia' && op.effectId === 'broll-compound';
    const version = commitEdit(h, before, after, compound ? '填入复合片段' : (OP_LABEL[op.op] ?? op.op));
    if (op.op === 'placeMedia' && op.note?.startsWith('手动')) rememberExample(h, op, before.timeline.fps);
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
    // captions as shown: the subtitle style's punctuation rule is applied here, the file keeps the text
    const captions = (readJsonIf(join(h.root, FILES.captions), CaptionsFileSchema)?.captions ?? []).map((c) => ({ ...c, text: captionDisplayText(c.text, project.subtitleStyle.punctuation) }));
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
