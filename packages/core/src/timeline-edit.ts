// Manual timeline editing after the rough cut (the 精剪 timeline): razor, ripple delete, ripple trim, reorder on
// the dialogue track (V1/A1), shot boundaries / split / B-roll placement on the picture track (V2), caption
// edits on the subtitle track. Pure functions: the server loads the files, applies one op, validates, saves.
//
// Dialogue ops rebuild the a_roll clip list (always contiguous, ripple) and then carry every other track along
// through a frame mapping old timeline → new timeline, so motion shots and captions stay on the words they belong to.
import { z } from 'zod';
import type { AudioPlan, Caption, Clip, Shot, ShotPlan, Timeline } from './schemas';

export const TimelineOpSchema = z.discriminatedUnion('op', [
  /** razor on the dialogue track at a timeline frame */
  z.object({ op: z.literal('split'), frame: z.number().int() }),
  /** ripple delete dialogue clips */
  z.object({ op: z.literal('delete'), clipIds: z.array(z.string()).min(1) }),
  /** ripple trim one edge of a dialogue clip to a new source frame */
  z.object({ op: z.literal('trim'), clipId: z.string(), edge: z.enum(['in', 'out']), srcFrame: z.number().int() }),
  /** move dialogue clips (one, or several keeping their order) to a position in the order of the other clips */
  z.object({ op: z.literal('move'), clipId: z.string().optional(), clipIds: z.array(z.string()).optional(), toIndex: z.number().int().min(0) }),
  z.object({ op: z.literal('gain'), clipId: z.string(), gainDb: z.number().min(-40).max(20) }),
  /** picture track: move the edges of a shot (neighbours give way) */
  z.object({ op: z.literal('shotBounds'), shotId: z.string(), startFrame: z.number().int(), endFrame: z.number().int() }),
  z.object({ op: z.literal('shotSplit'), frame: z.number().int() }),
  /** remove the motion/B-roll from a shot: it goes back to the speaker picture and merges with speaker neighbours */
  z.object({ op: z.literal('shotClear'), shotId: z.string().optional(), shotIds: z.array(z.string()).optional() }),
  /** slide picture shots (B-roll / motion) by `delta` frames, keeping their length: the old place shows the speaker again, the new place is covered */
  z.object({ op: z.literal('shotMove'), shotIds: z.array(z.string()).min(1), delta: z.number().int() }),
  /** swap what two shots show; each slot keeps its time, words and transitions */
  z.object({ op: z.literal('shotSwap'), a: z.string(), b: z.string() }),
  /** paste copied picture shots at a frame (each at its offset from the first, same length); covers what is there */
  z.object({
    op: z.literal('shotPaste'),
    frame: z.number().int(),
    items: z
      .array(
        z.object({
          offset: z.number().int().min(0),
          length: z.number().int().positive(),
          visualType: z.string(),
          layout: z.enum(['overlay', 'fullframe']).default('fullframe'),
          effectId: z.string().optional(),
          params: z.record(z.string(), z.unknown()).default({}),
          assetIds: z.array(z.string()).default([]),
          intentNote: z.string().default(''),
          transitionIn: z.object({ type: z.string(), durationFrames: z.number().int() }).optional(),
          transitionOut: z.object({ type: z.string(), durationFrames: z.number().int() }).optional(),
        }),
      )
      .min(1)
      .max(100),
  }),
  /** lay a B-roll / image over [startFrame, endFrame) of the picture track */
  z.object({
    op: z.literal('placeMedia'),
    assetId: z.string(),
    startFrame: z.number().int(),
    endFrame: z.number().int(),
    effectId: z.string().default('broll-full'),
    params: z.record(z.string(), z.unknown()).default({}),
    /** shown on the shot; AUTO_BROLL_NOTE marks shots the auto B-roll job may replace */
    note: z.string().optional(),
    intentNote: z.string().optional(),
  }),
  z.object({ op: z.literal('captionEdit'), id: z.string(), text: z.string().optional(), startFrame: z.number().int().optional(), endFrame: z.number().int().optional() }),
  z.object({ op: z.literal('captionSplit'), id: z.string(), frame: z.number().int() }),
  /** merge a caption with the next one */
  z.object({ op: z.literal('captionMerge'), id: z.string() }),
  z.object({ op: z.literal('captionDelete'), id: z.string() }),
  z.object({ op: z.literal('captionAdd'), startFrame: z.number().int(), endFrame: z.number().int(), text: z.string() }),
  /** background music cue: slide on the timeline / trim / level */
  z.object({ op: z.literal('bgm'), cueId: z.string(), tlStartFrame: z.number().int().optional(), tlEndFrame: z.number().int().optional(), gainDb: z.number().min(-60).max(12).optional() }),
]);
export type TimelineOp = z.input<typeof TimelineOpSchema>;

export interface EditState {
  timeline: Timeline;
  captions: Caption[];
  shotPlan: ShotPlan | null;
  audioPlan: AudioPlan | null;
}

export interface EditContext {
  /** source length of each asset in frames (trim limits) */
  assetFrames: Record<string, number>;
  now: string;
}

export class EditError extends Error {}

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

function aRoll(tl: Timeline) {
  const t = tl.tracks.find((x) => x.id === 'a_roll');
  if (!t) throw new EditError('时间线没有口播轨');
  return t;
}

/** lay clips end to end from frame 0 */
function relayout(clips: Clip[]): number {
  let t = 0;
  for (const c of clips) {
    const len = c.srcOutFrame - c.srcInFrame;
    c.tlStartFrame = t;
    c.tlEndFrame = t + len;
    t += len;
  }
  return t;
}

let seq = 0;
const newClipId = (base: string) => `${base.replace(/_s\d+$/, '')}_s${Date.now().toString(36)}${(seq++).toString(36)}`;

interface Piece {
  a: number;
  b: number;
}

/** Old→new frame mapping derived from how dialogue clips moved. `origin` maps new clip id → old clip id. */
class FrameMap {
  constructor(
    private readonly oldClips: Clip[],
    private readonly newClips: Clip[],
    private readonly origin: Map<string, string>,
    readonly oldDuration: number,
    readonly newDuration: number,
  ) {}

  private oldAt(f: number): Clip | undefined {
    return this.oldClips.find((c) => f >= c.tlStartFrame && f < c.tlEndFrame);
  }

  /** new frame of an old frame, or null when that frame was cut away */
  map(f: number): number | null {
    if (f >= this.oldDuration) return f === this.oldDuration ? this.newDuration : null;
    const c = this.oldAt(f);
    if (!c) return null;
    const src = c.srcInFrame + (f - c.tlStartFrame);
    const n = this.newClips.find((x) => this.origin.get(x.id) === c.id && src >= x.srcInFrame && src < x.srcOutFrame);
    return n ? n.tlStartFrame + (src - n.srcInFrame) : null;
  }

  /** where the old range [a,b) ends up: one piece per surviving part, in new timeline order */
  range(a: number, b: number): Piece[] {
    const out: Piece[] = [];
    for (const c of this.oldClips) {
      const x = Math.max(a, c.tlStartFrame);
      const y = Math.min(b, c.tlEndFrame);
      if (y <= x) continue;
      const s0 = c.srcInFrame + (x - c.tlStartFrame);
      const s1 = c.srcInFrame + (y - c.tlStartFrame);
      for (const n of this.newClips) {
        if (this.origin.get(n.id) !== c.id) continue;
        const p = Math.max(s0, n.srcInFrame);
        const q = Math.min(s1, n.srcOutFrame);
        if (q > p) out.push({ a: n.tlStartFrame + (p - n.srcInFrame), b: n.tlStartFrame + (q - n.srcInFrame) });
      }
    }
    out.sort((m, n) => m.a - n.a);
    // join touching pieces
    const merged: Piece[] = [];
    for (const p of out) {
      const last = merged[merged.length - 1];
      if (last && p.a <= last.b) last.b = Math.max(last.b, p.b);
      else merged.push({ ...p });
    }
    return merged;
  }

  /** first new frame at or after where the old frame f was (for boundaries that fell into a cut) */
  forward(f: number): number {
    const direct = this.map(f);
    if (direct !== null) return direct;
    const pieces = this.range(f, this.oldDuration);
    return pieces.length ? pieces[0].a : this.newDuration;
  }
}

function remapCaptions(captions: Caption[], m: FrameMap): Caption[] {
  const out: Caption[] = [];
  for (const c of captions) {
    const pieces = m.range(c.startFrame, c.endFrame);
    if (!pieces.length) continue;
    const main = pieces.reduce((best, p) => (p.b - p.a > best.b - best.a ? p : best), pieces[0]);
    const words = c.words
      .map((w) => {
        const s = m.map(w.startFrame);
        if (s === null || s < main.a || s >= main.b) return null;
        return { text: w.text, startFrame: s, endFrame: Math.min(main.b, s + Math.max(1, w.endFrame - w.startFrame)) };
      })
      .filter((w): w is NonNullable<typeof w> => w !== null);
    if (c.words.length && !words.length) continue;
    const text = c.words.length && words.length !== c.words.length ? words.map((w) => w.text).join('') : c.text;
    if (!text.trim()) continue;
    out.push({ ...c, startFrame: main.a, endFrame: main.b, text, words });
  }
  return tidyCaptions(out);
}

/** sort and remove overlaps (a caption ends where the next begins) */
export function tidyCaptions(list: Caption[]): Caption[] {
  const s = list.filter((c) => c.endFrame > c.startFrame).sort((a, b) => a.startFrame - b.startFrame);
  for (let i = 0; i < s.length - 1; i++) if (s[i].endFrame > s[i + 1].startFrame) s[i].endFrame = s[i + 1].startFrame;
  return s.filter((c) => c.endFrame > c.startFrame);
}

/** notes of a shot placed by the auto B-roll job (配音自动配画面); such shots may be re-matched */
export const AUTO_BROLL_NOTE = '按口播自动配的画面';
/** an auto B-roll shot the matcher was not sure about: shown as 待人工补 so the user fills it by hand */
export const AUTO_BROLL_LOW_NOTE = `${AUTO_BROLL_NOTE} · 待人工补`;
export const isAutoBroll = (s: Pick<Shot, 'notes'>) => s.notes.startsWith(AUTO_BROLL_NOTE);
export const needsHand = (s: Pick<Shot, 'notes'>) => s.notes === AUTO_BROLL_LOW_NOTE;

export const isSpeakerShot = (s: Shot) => s.visualType === 'speaker' && !s.effectId && !s.customComponent;

/** Shots tile [0, duration): sort, close gaps, drop empty ones. */
function retile(shots: Shot[], duration: number): Shot[] {
  const s = shots.filter((x) => x.endFrame > x.startFrame).sort((a, b) => a.startFrame - b.startFrame);
  if (!s.length) return s;
  s[0].startFrame = 0;
  for (let i = 0; i < s.length - 1; i++) s[i].endFrame = s[i + 1].startFrame;
  s[s.length - 1].endFrame = duration;
  return s.filter((x) => x.endFrame > x.startFrame);
}

/** A shot whose timing changed must be rendered again; a locked one may not change at all. */
function markChanged(before: Shot[], after: Shot[]) {
  const old = new Map(before.map((x) => [x.id, x]));
  for (const s of after) {
    const o = old.get(s.id);
    if (!o) continue;
    const moved = o.startFrame !== s.startFrame || o.endFrame !== s.endFrame;
    if (!moved) continue;
    const lenChanged = o.endFrame - o.startFrame !== s.endFrame - s.startFrame;
    if (o.locked && lenChanged) throw new EditError(`镜头 ${s.id} 已锁定，这次修改会改变它的长度。先在动画面板解锁它。`);
    if (lenChanged && !isSpeakerShot(s) && s.status !== 'planned' && s.status !== 'draft') s.status = 'planned';
  }
  for (const o of before) if (o.locked && !after.some((x) => x.id === o.id)) throw new EditError(`镜头 ${o.id} 已锁定，这次修改会删掉它。先解锁。`);
}

function remapShots(plan: ShotPlan, m: FrameMap): Shot[] {
  const shots = plan.shots
    .map((s) => {
      const pieces = m.range(s.startFrame, s.endFrame);
      if (!pieces.length) return null;
      return { ...clone(s), startFrame: pieces[0].a, endFrame: pieces[0].a + 1 };
    })
    .filter((x): x is Shot => x !== null);
  return retile(shots, m.newDuration);
}

function remapAudio(ap: AudioPlan, m: FrameMap, fps: number): AudioPlan {
  const a = clone(ap);
  const D = m.newDuration;
  // music runs on under the dialogue edit; it only gets shorter when the cut does
  for (const cue of a.bgm) {
    const start = Math.min(cue.tlStartFrame, Math.max(0, D - 1));
    const end = Math.max(start + 1, Math.min(D, cue.tlEndFrame));
    cue.srcIn += (start - cue.tlStartFrame) / fps;
    cue.tlStartFrame = start;
    cue.tlEndFrame = end;
    cue.srcOut = cue.srcIn + (end - start) / fps;
  }
  a.highlights = a.highlights.map((h) => ({ ...h, frame: m.map(h.frame) ?? -1 })).filter((h) => h.frame >= 0);
  a.silences = a.silences
    .map((s) => {
      const p = m.range(s.startFrame, s.endFrame)[0];
      return p ? { ...s, startFrame: p.a, endFrame: p.b } : null;
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
  a.voiceSections = a.voiceSections
    .map((s) => {
      const p = m.range(s.startFrame, s.endFrame);
      return p.length ? { ...s, startFrame: p[0].a, endFrame: p[p.length - 1].b } : null;
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
  return a;
}

function nextShotId(shots: Shot[], reserved: Shot[] = []): string {
  const n = [...shots, ...reserved].reduce((mx, s) => Math.max(mx, Number(/^S(\d+)$/.exec(s.id)?.[1] ?? 0)), 0) + 1;
  return `S${String(n).padStart(2, '0')}`;
}

export function speakerShot(id: string, startFrame: number, endFrame: number, text = ''): Shot {
  return {
    id,
    startFrame,
    endFrame,
    text,
    intent: 'continue',
    intentNote: '',
    visualType: 'speaker',
    layout: 'overlay',
    params: {},
    assetIds: [],
    refs: [],
    transitionIn: { type: 'cut', durationFrames: 0 },
    transitionOut: { type: 'cut', durationFrames: 0 },
    sfx: [],
    acceptance: [],
    status: 'planned',
    locked: false,
    revision: 0,
    notes: '',
  };
}

/** A picture track to edit on when no storyboard exists yet: one speaker shot over the whole cut. */
export function emptyShotPlan(tl: Timeline, now: string): ShotPlan {
  return { version: 1, locked: false, source: { provider: 'user', model: 'manual', mock: false }, timelineVersion: tl.version, shots: [speakerShot('S01', 0, Math.max(1, tl.durationFrames))], createdAt: now, updatedAt: now };
}

/** Split the shot under `frame` (strictly inside it). Returns the right half. */
function splitShotAt(shots: Shot[], frame: number, reserved: Shot[] = []): Shot | null {
  const s = shots.find((x) => frame > x.startFrame && frame < x.endFrame);
  if (!s) return null;
  if (s.locked) throw new EditError(`镜头 ${s.id} 已锁定，不能切开`);
  const right: Shot = { ...clone(s), id: nextShotId(shots, reserved), startFrame: frame, revision: 0, preview: undefined, locked: false };
  if (right.customComponent) {
    // a custom component is registered under its own shot id; the right half starts as plain picture
    right.customComponent = undefined;
    right.visualType = 'speaker';
    right.layout = 'overlay';
    right.params = {};
  }
  if (!isSpeakerShot(right)) right.status = 'planned';
  right.transitionIn = { type: 'cut', durationFrames: 0 };
  s.transitionOut = { type: 'cut', durationFrames: 0 };
  s.endFrame = frame;
  if (!isSpeakerShot(s)) s.status = 'planned';
  shots.push(right);
  shots.sort((a, b) => a.startFrame - b.startFrame);
  return right;
}

function mergeSpeakers(shots: Shot[]): Shot[] {
  const out: Shot[] = [];
  for (const s of shots.sort((a, b) => a.startFrame - b.startFrame)) {
    const last = out[out.length - 1];
    if (last && isSpeakerShot(last) && isSpeakerShot(s) && !last.locked && !s.locked) {
      last.endFrame = s.endFrame;
      last.text = [last.text, s.text].filter(Boolean).join('');
    } else out.push(s);
  }
  return out;
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** Apply one manual edit. Returns a new state; the input is not modified. Throws EditError with a readable message. */
export function applyTimelineOp(input: EditState, rawOp: TimelineOp, ctx: EditContext): EditState {
  const op = TimelineOpSchema.parse(rawOp);
  const st = clone(input);
  const tl = st.timeline;
  const D = tl.durationFrames;
  const fps = tl.fps;

  // ---------------------------------------------------------------- dialogue track (ripple)
  if (op.op === 'split' || op.op === 'delete' || op.op === 'trim' || op.op === 'move' || op.op === 'gain') {
    const track = aRoll(tl);
    const oldClips = clone(track.clips).sort((a, b) => a.tlStartFrame - b.tlStartFrame);
    const clips = clone(oldClips);
    const origin = new Map(clips.map((c) => [c.id, c.id]));
    if (op.op === 'gain') {
      const c = clips.find((x) => x.id === op.clipId);
      if (!c) throw new EditError('找不到这个片段');
      c.gainDb = op.gainDb;
      track.clips = clips;
      return st;
    }
    if (op.op === 'split') {
      const i = clips.findIndex((c) => op.frame > c.tlStartFrame && op.frame < c.tlEndFrame);
      if (i < 0) return st; // on a cut already: nothing to do
      const c = clips[i];
      const at = c.srcInFrame + (op.frame - c.tlStartFrame);
      const right: Clip = { ...c, id: newClipId(c.id), srcInFrame: at };
      c.srcOutFrame = at;
      origin.set(right.id, origin.get(c.id)!);
      clips.splice(i + 1, 0, right);
      relayout(clips);
      track.clips = clips;
      return st; // nothing moves
    }
    if (op.op === 'delete') {
      // (clip.locked marks the locked rough cut for AI tools; these are the user's own manual edits)
      const del = new Set(op.clipIds);
      const keep = clips.filter((c) => !del.has(c.id));
      if (!keep.length) throw new EditError('不能删掉全部片段');
      if (keep.length === clips.length) throw new EditError('找不到要删除的片段');
      clips.length = 0;
      clips.push(...keep);
    } else if (op.op === 'trim') {
      const c = clips.find((x) => x.id === op.clipId);
      if (!c) throw new EditError('找不到这个片段');
      const max = ctx.assetFrames[c.assetId] ?? c.srcOutFrame;
      if (op.edge === 'in') c.srcInFrame = clamp(op.srcFrame, 0, c.srcOutFrame - 1);
      else c.srcOutFrame = clamp(op.srcFrame, c.srcInFrame + 1, max);
    } else if (op.op === 'move') {
      const ids = new Set(op.clipIds?.length ? op.clipIds : op.clipId ? [op.clipId] : []);
      const moving = clips.filter((x) => ids.has(x.id));
      if (!moving.length) throw new EditError('找不到这个片段');
      const rest = clips.filter((x) => !ids.has(x.id));
      rest.splice(clamp(op.toIndex, 0, rest.length), 0, ...moving);
      clips.length = 0;
      clips.push(...rest);
    }
    const newD = relayout(clips);
    track.clips = clips;
    tl.durationFrames = newD;
    const m = new FrameMap(oldClips, clips, origin, D, newD);
    st.captions = remapCaptions(st.captions, m);
    if (st.shotPlan) {
      const before = st.shotPlan.shots;
      const after = remapShots(st.shotPlan, m);
      markChanged(before, after);
      st.shotPlan.shots = after;
    }
    if (st.audioPlan) st.audioPlan = remapAudio(st.audioPlan, m, fps);
    // clamp other tracks (subtitle / motion tracks inside timeline.json are informational)
    for (const t of tl.tracks) if (t.id !== 'a_roll') t.clips = t.clips.filter((c) => c.tlStartFrame < newD).map((c) => ({ ...c, tlEndFrame: Math.min(c.tlEndFrame, newD) }));
    return st;
  }

  // ---------------------------------------------------------------- picture track (shots tile the timeline)
  if (op.op === 'shotBounds' || op.op === 'shotSplit' || op.op === 'shotClear' || op.op === 'placeMedia' || op.op === 'shotMove' || op.op === 'shotSwap' || op.op === 'shotPaste') {
    if (!st.shotPlan) st.shotPlan = emptyShotPlan(tl, ctx.now);
    const plan = st.shotPlan;
    const before = clone(plan.shots);
    let shots = plan.shots.sort((a, b) => a.startFrame - b.startFrame);
    if (op.op === 'shotSplit') {
      if (!splitShotAt(shots, op.frame)) return st;
    } else if (op.op === 'shotBounds') {
      const i = shots.findIndex((x) => x.id === op.shotId);
      if (i < 0) throw new EditError('找不到这个镜头');
      const s = shots[i];
      const prev = shots[i - 1];
      const next = shots[i + 1];
      const start = prev ? clamp(op.startFrame, prev.startFrame + 1, s.endFrame - 1) : 0;
      const end = next ? clamp(op.endFrame, Math.max(start, s.startFrame) + 1, next.endFrame - 1) : D;
      s.startFrame = start;
      s.endFrame = Math.max(start + 1, end);
      if (prev) prev.endFrame = s.startFrame;
      if (next) next.startFrame = s.endFrame;
    } else if (op.op === 'shotClear') {
      const ids = op.shotIds?.length ? op.shotIds : op.shotId ? [op.shotId] : [];
      const list = shots.filter((x) => ids.includes(x.id));
      if (!list.length) throw new EditError('找不到这个镜头');
      const lockedOne = list.find((x) => x.locked);
      if (lockedOne) throw new EditError(`镜头 ${lockedOne.id} 已锁定`);
      for (const s of list) Object.assign(s, { visualType: 'speaker', effectId: undefined, customComponent: undefined, layout: 'overlay', params: {}, preview: undefined, status: 'planned', revision: s.revision, assetIds: [], notes: '', intentNote: '' });
      shots = mergeSpeakers(shots);
    } else if (op.op === 'shotMove') {
      const ids = new Set(op.shotIds);
      const moving = shots.filter((x) => ids.has(x.id) && !isSpeakerShot(x));
      if (!moving.length) throw new EditError('选中的镜头里没有可以移动的画面');
      const lockedOne = moving.find((x) => x.locked);
      if (lockedOne) throw new EditError(`镜头 ${lockedOne.id} 已锁定，不能移动`);
      const lo = Math.min(...moving.map((x) => x.startFrame));
      const hi = Math.max(...moving.map((x) => x.endFrame));
      const delta = clamp(op.delta, -lo, D - hi);
      if (!delta) return st;
      const contents = moving.map((x) => clone(x));
      // the old places show the speaker again, under new ids (the moved shots keep theirs)
      shots = shots.map((x) => (ids.has(x.id) && !isSpeakerShot(x) ? speakerShot(`__v${x.id}`, x.startFrame, x.endFrame, x.text) : x));
      for (const x of shots) if (x.id.startsWith('__v')) x.id = nextShotId(shots.filter((y) => !y.id.startsWith('__v')), contents);
      shots = mergeSpeakers(shots);
      for (const c of contents.sort((x, y) => x.startFrame - y.startFrame)) {
        const a = c.startFrame + delta;
        const b = c.endFrame + delta;
        splitShotAt(shots, a, contents);
        splitShotAt(shots, b, contents);
        const inside = shots.filter((x) => x.startFrame >= a && x.endFrame <= b);
        const hit = inside.find((x) => x.locked);
        if (hit) throw new EditError(`镜头 ${hit.id} 已锁定，不能被盖住`);
        shots = shots.filter((x) => !inside.includes(x));
        shots.push({ ...c, startFrame: a, endFrame: b, text: inside.map((x) => x.text).join('') });
      }
    } else if (op.op === 'shotPaste') {
      for (const it of [...op.items].sort((x, y) => x.offset - y.offset)) {
        const a = clamp(op.frame + it.offset, 0, D - 1);
        const b = clamp(a + it.length, a + 1, D);
        if (a >= D - 1 && it.offset > 0) break;
        splitShotAt(shots, a);
        splitShotAt(shots, b);
        const inside = shots.filter((x) => x.startFrame >= a && x.endFrame <= b);
        const hit = inside.find((x) => x.locked);
        if (hit) throw new EditError(`镜头 ${hit.id} 已锁定，不能粘贴到这里`);
        const id = inside[0]?.id ?? nextShotId(shots);
        const text = inside.map((x) => x.text).join('');
        shots = shots.filter((x) => !inside.includes(x));
        const shot: Shot = {
          ...speakerShot(id, a, b, text),
          intent: 'space',
          visualType: it.visualType as Shot['visualType'],
          layout: it.layout,
          effectId: it.effectId,
          params: clone(it.params),
          assetIds: [...it.assetIds],
          intentNote: it.intentNote,
          notes: '粘贴的画面',
        };
        if (it.transitionIn) shot.transitionIn = it.transitionIn as Shot['transitionIn'];
        if (it.transitionOut) shot.transitionOut = it.transitionOut as Shot['transitionOut'];
        shots.push(shot);
        shots.sort((x, y) => x.startFrame - y.startFrame);
      }
    } else if (op.op === 'shotSwap') {
      const A = shots.find((x) => x.id === op.a);
      const B = shots.find((x) => x.id === op.b);
      if (!A || !B) throw new EditError('找不到这个镜头');
      if (A === B) return st;
      for (const x of [A, B]) {
        if (x.locked) throw new EditError(`镜头 ${x.id} 已锁定，不能换位置`);
        if (x.customComponent) throw new EditError(`镜头 ${x.id} 是自定义组件，不能换位置`);
      }
      // what is shown moves (shot id and content), the slot keeps its time, words and transitions
      const slot = (s: Shot) => ({ startFrame: s.startFrame, endFrame: s.endFrame, text: s.text, transitionIn: s.transitionIn, transitionOut: s.transitionOut });
      const a2 = { ...clone(B), ...slot(A) };
      const b2 = { ...clone(A), ...slot(B) };
      shots = mergeSpeakers(shots.map((x) => (x === A ? a2 : x === B ? b2 : x)));
    } else if (op.op === 'placeMedia') {
      const a = clamp(op.startFrame, 0, D - 1);
      const b = clamp(op.endFrame, a + 1, D);
      splitShotAt(shots, a);
      splitShotAt(shots, b);
      const inside = shots.filter((x) => x.startFrame >= a && x.endFrame <= b);
      const lockedOne = inside.find((x) => x.locked);
      if (lockedOne) throw new EditError(`镜头 ${lockedOne.id} 已锁定，不能盖上画面`);
      const text = inside.map((x) => x.text).join('');
      const keepId = inside[0]?.id ?? nextShotId(shots);
      shots = shots.filter((x) => !inside.includes(x));
      const shot: Shot = {
        ...speakerShot(keepId, a, b, text),
        intent: 'space',
        visualType: 'broll',
        layout: 'fullframe',
        effectId: op.effectId,
        params: { media: op.assetId, ...op.params },
        assetIds: [op.assetId],
        intentNote: op.intentNote ?? '',
        notes: op.note ?? '手动放到时间线上',
      };
      shots.push(shot);
    }
    shots = retile(shots, D);
    markChanged(before, shots);
    plan.shots = shots;
    plan.updatedAt = ctx.now;
    return st;
  }

  // ---------------------------------------------------------------- subtitle track
  if (op.op === 'captionEdit' || op.op === 'captionSplit' || op.op === 'captionMerge' || op.op === 'captionDelete' || op.op === 'captionAdd') {
    const caps = st.captions.sort((a, b) => a.startFrame - b.startFrame);
    if (op.op === 'captionAdd') {
      const a = clamp(op.startFrame, 0, D - 1);
      const b = clamp(op.endFrame, a + 1, D);
      // a new caption takes its room: earlier ones end before it, later ones start after it
      for (const c of caps) {
        if (c.startFrame < a && c.endFrame > a) c.endFrame = a;
        else if (c.startFrame >= a && c.startFrame < b) c.startFrame = b;
      }
      caps.push({ id: `cap_m${Date.now().toString(36)}${(seq++).toString(36)}`, startFrame: a, endFrame: b, text: op.text.trim() || '新字幕', words: [] });
      st.captions = tidyCaptions(caps);
      return st;
    }
    const i = caps.findIndex((c) => c.id === op.id);
    if (i < 0) throw new EditError('找不到这条字幕');
    const c = caps[i];
    if (op.op === 'captionEdit') {
      if (op.text !== undefined) {
        const t = op.text.trim();
        if (!t) throw new EditError('字幕不能为空（要删掉请用删除）');
        if (t !== c.text) {
          c.text = t;
          c.words = []; // timing of the old words no longer matches the text
        }
      }
      const lo = caps[i - 1]?.endFrame ?? 0;
      const hi = caps[i + 1]?.startFrame ?? D;
      if (op.startFrame !== undefined) c.startFrame = clamp(op.startFrame, lo, c.endFrame - 1);
      if (op.endFrame !== undefined) c.endFrame = clamp(op.endFrame, c.startFrame + 1, hi);
      c.words = c.words.filter((w) => w.startFrame >= c.startFrame && w.startFrame < c.endFrame);
    } else if (op.op === 'captionDelete') {
      caps.splice(i, 1);
    } else if (op.op === 'captionMerge') {
      const n = caps[i + 1];
      if (!n) throw new EditError('后面没有字幕可以合并');
      c.endFrame = n.endFrame;
      c.text = `${c.text}${/[a-zA-Z0-9]$/.test(c.text) && /^[a-zA-Z0-9]/.test(n.text) ? ' ' : ''}${n.text}`;
      c.words = [...c.words, ...n.words];
      caps.splice(i + 1, 1);
    } else if (op.op === 'captionSplit') {
      if (op.frame <= c.startFrame || op.frame >= c.endFrame) return st;
      let left: string;
      let right: string;
      const lw = c.words.filter((w) => w.startFrame < op.frame);
      const rw = c.words.filter((w) => w.startFrame >= op.frame);
      if (lw.length && rw.length) {
        left = lw.map((w) => w.text).join('');
        right = rw.map((w) => w.text).join('');
      } else {
        // no word timing: cut the text proportionally
        const chars = [...c.text];
        const k = clamp(Math.round((chars.length * (op.frame - c.startFrame)) / (c.endFrame - c.startFrame)), 1, Math.max(1, chars.length - 1));
        left = chars.slice(0, k).join('');
        right = chars.slice(k).join('');
      }
      if (!right.trim()) return st;
      caps.splice(i + 1, 0, { id: `${c.id}_b${(seq++).toString(36)}`, startFrame: op.frame, endFrame: c.endFrame, text: right, segmentId: c.segmentId, words: rw });
      c.endFrame = op.frame;
      c.text = left;
      c.words = lw;
    }
    st.captions = tidyCaptions(caps);
    return st;
  }

  // ---------------------------------------------------------------- music
  if (op.op === 'bgm') {
    if (!st.audioPlan) throw new EditError('还没有音乐方案');
    const cue = st.audioPlan.bgm.find((x) => x.id === op.cueId);
    if (!cue) throw new EditError('找不到这段音乐');
    const len = cue.tlEndFrame - cue.tlStartFrame;
    if (op.tlStartFrame !== undefined && op.tlEndFrame === undefined) {
      // slide: keep the length
      const a = clamp(op.tlStartFrame, 0, Math.max(0, D - 1));
      cue.tlStartFrame = a;
      cue.tlEndFrame = Math.min(D, a + len);
      cue.srcOut = cue.srcIn + (cue.tlEndFrame - a) / fps;
    } else {
      if (op.tlStartFrame !== undefined) {
        const a = clamp(op.tlStartFrame, 0, cue.tlEndFrame - 1);
        cue.srcIn = Math.max(0, cue.srcIn + (a - cue.tlStartFrame) / fps);
        cue.tlStartFrame = a;
      }
      if (op.tlEndFrame !== undefined) {
        const srcMax = (ctx.assetFrames[cue.assetId] ?? Infinity) / fps;
        const b = clamp(op.tlEndFrame, cue.tlStartFrame + 1, Math.min(D, cue.tlStartFrame + Math.floor((srcMax - cue.srcIn) * fps)));
        cue.srcOut = cue.srcIn + (b - cue.tlStartFrame) / fps;
        cue.tlEndFrame = b;
      }
    }
    if (op.gainDb !== undefined) cue.gainDb = op.gainDb;
    return st;
  }
  return st;
}
