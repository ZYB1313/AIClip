import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { formatTimecode, needsHand, type Asset, type AudioPlan, type Caption, type Clip, type EffectManifest, type ShotPlan, type Timeline, type TimelineOp } from '@aiclip/core';
import { fileUrl } from '../../api';
import { zh } from '../../i18n/zh';
import { Waveform } from '../Waveform';
import { Icon } from '../Icon';
import { useClipboard } from './clipboard';

const t = zh.post;

export interface TlState {
  timeline: Timeline;
  captions: Caption[];
  shotPlan: ShotPlan | null;
  audioPlan: AudioPlan | null;
  history: { undo: number; redo: number };
}
/** `id` is the anchor (last plain click); `ids` the whole multi-selection on that track when there is one */
export type Sel = { track: 'v1' | 'v2' | 'sub' | 'bgm'; id: string; ids?: string[] } | null;
export const selIds = (s: Sel) => (s ? (s.ids?.length ? s.ids : [s.id]) : []);
/** drag payload from the media bin / source monitor: `in`/`out` seconds pick a piece of the clip */
export const ASSET_MIME = 'application/x-aiclip-asset';
export interface AssetDrag {
  id: string;
  duration: number;
  still: boolean;
  in?: number;
  out?: number;
  screen?: boolean;
}

type Drag =
  | { kind: 'scrub' }
  | { kind: 'v1-trim'; clip: Clip; edge: 'in' | 'out'; x0: number; d: number }
  | { kind: 'v1-move'; clip: Clip; ids: string[]; x0: number; f: number; moved: boolean }
  | { kind: 'v2-move'; id: string; ids: string[]; lo: number; hi: number; x0: number; d: number; moved: boolean; target: string | null; alt: boolean }
  | { kind: 'shot-edge'; id: string; edge: 'start' | 'end'; orig: number; f: number; x0: number }
  | { kind: 'cap-edge'; id: string; edge: 'start' | 'end'; orig: number; f: number; x0: number }
  | { kind: 'cap-move'; id: string; a: number; b: number; d: number; x0: number; moved: boolean }
  | { kind: 'bgm-move'; id: string; a: number; d: number; x0: number; moved: boolean }
  | { kind: 'bgm-edge'; id: string; edge: 'start' | 'end'; orig: number; f: number; x0: number };

const HEAD = 76; // track header column
const ROW = { ruler: 22, v2: 46, v1: 50, a1: 34, a2: 30, s1: 30 } as const;
const STEPS = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];

const isSpeaker = (s: { visualType: string; effectId?: string; customComponent?: string }) => s.visualType === 'speaker' && !s.effectId && !s.customComponent;

const SHOT_COLOR: Record<string, string> = { motion: '#3b5b7a', chart: '#3b5b7a', broll: '#3f6b55', screenshot: '#3f6b55', 'ai-visual': '#6a4f7a' };

export function TimelineEditor(props: {
  projectId: string;
  st: TlState;
  assets: Asset[];
  effects: EffectManifest[];
  frame: number;
  playing: boolean;
  onSeek: (f: number) => void;
  onTogglePlay: () => void;
  sel: Sel;
  onSelect: (s: Sel) => void;
  onOp: (op: TimelineOp) => Promise<unknown>;
  onUndo: () => void;
  onRedo: () => void;
  /** open the compound clip editor on these V2 shots */
  onCompound?: (shotIds: string[]) => void;
  onNotify?: (m: string) => void;
  busy?: boolean;
}) {
  const { st, frame, sel, onSelect, onOp, projectId, assets } = props;
  const tl = st.timeline;
  const fps = tl.fps;
  const D = Math.max(1, tl.durationFrames);
  const clips = useMemo(() => [...(tl.tracks.find((x) => x.id === 'a_roll')?.clips ?? [])].sort((a, b) => a.tlStartFrame - b.tlStartFrame), [tl]);
  const shots = useMemo(() => [...(st.shotPlan?.shots ?? [])].sort((a, b) => a.startFrame - b.startFrame), [st.shotPlan]);
  const caps = st.captions;
  const cues = st.audioPlan?.bgm ?? [];
  const assetOf = useCallback((id: string) => assets.find((a) => a.id === id), [assets]);
  const effectName = useCallback((id?: string) => props.effects.find((e) => e.id === id)?.name ?? id ?? '', [props.effects]);

  const [tool, setTool] = useState<'select' | 'razor'>('select');
  const [snap, setSnap] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [width, setWidth] = useState(800);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  dragRef.current = drag;
  const [hoverF, setHoverF] = useState<number | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const ppf = (Math.max(200, width - 30) / D) * zoom;
  const X = (f: number) => f * ppf;
  const frameAt = (clientX: number) => {
    const r = content.current!.getBoundingClientRect();
    return Math.max(0, Math.min(D, Math.round((clientX - r.left) / ppf)));
  };

  // snapping targets: playhead and every edge on every track
  const snapPoints = useMemo(() => {
    const s = new Set<number>([0, D, frame]);
    for (const c of clips) s.add(c.tlStartFrame), s.add(c.tlEndFrame);
    for (const x of shots) s.add(x.startFrame), s.add(x.endFrame);
    for (const c of caps) s.add(c.startFrame), s.add(c.endFrame);
    return [...s];
  }, [clips, shots, caps, frame, D]);
  const snapTo = (f: number, except?: number) => {
    if (!snap) return f;
    const tol = 8 / ppf;
    let best = f;
    let bd = tol;
    for (const p of snapPoints) {
      if (p === except) continue;
      const d = Math.abs(p - f);
      if (d < bd) (bd = d), (best = p);
    }
    return Math.round(best);
  };

  // keep the playhead in view while playing
  useEffect(() => {
    const el = scroller.current;
    if (!el || !props.playing) return;
    const x = X(frame);
    if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth - 40) el.scrollLeft = Math.max(0, x - 80);
  });

  // ---- pointer drags
  useEffect(() => {
    if (!drag) return;
    const move = (e: PointerEvent) => {
      const f = frameAt(e.clientX);
      setDrag((d) => {
        if (!d) return d;
        switch (d.kind) {
          case 'scrub':
            props.onSeek(f);
            return d;
          case 'v1-trim': {
            const edgeF = d.edge === 'in' ? d.clip.tlStartFrame : d.clip.tlEndFrame;
            const target = snapTo(edgeF + Math.round((e.clientX - d.x0) / ppf), edgeF);
            return { ...d, d: target - edgeF };
          }
          case 'v1-move':
            return { ...d, f, moved: d.moved || Math.abs(e.clientX - d.x0) > 4 };
          case 'v2-move': {
            const raw = Math.round((e.clientX - d.x0) / ppf);
            let dd = snapTo(d.lo + raw, d.lo) - d.lo;
            if (dd === raw) dd = snapTo(d.hi + raw, d.hi) - d.hi;
            dd = Math.max(-d.lo, Math.min(D - d.hi, dd));
            const alt = e.altKey;
            const under = shots.find((x) => f >= x.startFrame && f < x.endFrame);
            const target = !alt && d.ids.length === 1 && under && !d.ids.includes(under.id) && !isSpeaker(under) && !under.customComponent && !under.locked ? under.id : null;
            return { ...d, d: dd, alt, target, moved: d.moved || Math.abs(e.clientX - d.x0) > 4 };
          }
          case 'shot-edge':
          case 'cap-edge':
          case 'bgm-edge':
            return { ...d, f: snapTo(d.orig + Math.round((e.clientX - d.x0) / ppf), d.orig) };
          case 'cap-move': {
            const raw = Math.round((e.clientX - d.x0) / ppf);
            const s = snapTo(d.a + raw, d.a) - d.a;
            return { ...d, d: s, moved: d.moved || Math.abs(e.clientX - d.x0) > 3 };
          }
          case 'bgm-move': {
            const raw = Math.round((e.clientX - d.x0) / ppf);
            return { ...d, d: snapTo(d.a + raw, d.a) - d.a, moved: d.moved || Math.abs(e.clientX - d.x0) > 3 };
          }
        }
      });
    };
    const up = () => {
      const d = dragRef.current;
      setDrag(null);
      if (!d) return;
      if (d.kind === 'v1-trim' && d.d) {
        const src = d.edge === 'in' ? d.clip.srcInFrame + d.d : d.clip.srcOutFrame + d.d;
        void onOp({ op: 'trim', clipId: d.clip.id, edge: d.edge, srcFrame: src });
      } else if (d.kind === 'v1-move' && d.moved) {
        suppressClick.current = Date.now() + 250;
        const rest = clips.filter((c) => !d.ids.includes(c.id));
        const idx = rest.filter((c) => (c.tlStartFrame + c.tlEndFrame) / 2 < d.f).length;
        const now = clips.map((c) => c.id).join();
        const next = [...rest.slice(0, idx), ...clips.filter((c) => d.ids.includes(c.id)), ...rest.slice(idx)].map((c) => c.id).join();
        if (now !== next) void onOp(d.ids.length > 1 ? { op: 'move', clipIds: d.ids, toIndex: idx } : { op: 'move', clipId: d.ids[0], toIndex: idx });
      } else if (d.kind === 'v2-move' && d.moved) {
        suppressClick.current = Date.now() + 250;
        if (d.target) void onOp({ op: 'shotSwap', a: d.id, b: d.target });
        else if (d.d) void onOp({ op: 'shotMove', shotIds: d.ids, delta: d.d });
      } else if (d.kind === 'shot-edge' && d.f !== d.orig) {
        const s = shots.find((x) => x.id === d.id)!;
        void onOp({ op: 'shotBounds', shotId: d.id, startFrame: d.edge === 'start' ? d.f : s.startFrame, endFrame: d.edge === 'end' ? d.f : s.endFrame });
      } else if (d.kind === 'cap-edge' && d.f !== d.orig) {
        void onOp({ op: 'captionEdit', id: d.id, ...(d.edge === 'start' ? { startFrame: d.f } : { endFrame: d.f }) });
      } else if (d.kind === 'cap-move' && d.moved && d.d) {
        const i = caps.findIndex((c) => c.id === d.id);
        const lo = caps[i - 1]?.endFrame ?? 0;
        const hi = caps[i + 1]?.startFrame ?? D;
        const len = d.b - d.a;
        const a = Math.max(lo, Math.min(hi - len, d.a + d.d));
        void onOp({ op: 'captionEdit', id: d.id, startFrame: a, endFrame: a + len });
      } else if (d.kind === 'bgm-move' && d.moved && d.d) {
        void onOp({ op: 'bgm', cueId: d.id, tlStartFrame: Math.max(0, d.a + d.d) });
      } else if (d.kind === 'bgm-edge' && d.f !== d.orig) {
        void onOp({ op: 'bgm', cueId: d.id, ...(d.edge === 'start' ? { tlStartFrame: d.f } : { tlEndFrame: d.f }) });
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag?.kind, drag && 'clip' in drag ? drag.clip.id : drag && 'id' in drag ? drag.id : null, ppf]);

  // ---- selection: plain click selects one, Ctrl toggles, Shift selects the range from the anchor
  // the click that ends a drag is not a selection (it may not fire at all when the drag ends on another clip)
  const suppressClick = useRef(0);
  const orderOf = (track: NonNullable<Sel>['track']) =>
    track === 'v1' ? clips.map((c) => c.id) : track === 'v2' ? shots.filter((x) => !isSpeaker(x)).map((x) => x.id) : track === 'sub' ? caps.map((c) => c.id) : cues.map((c) => c.id);
  const pick = (track: NonNullable<Sel>['track'], id: string, e: React.MouseEvent) => {
    if (Date.now() < suppressClick.current) return;
    const cur = sel?.track === track ? selIds(sel) : [];
    if ((e.ctrlKey || e.metaKey) && sel?.track === track) {
      const ids = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
      onSelect(ids.length ? { track, id: cur.includes(id) ? ids[ids.length - 1] : id, ids } : null);
    } else if (e.shiftKey && sel?.track === track) {
      const order = orderOf(track).includes(id) ? orderOf(track) : [...orderOf(track), id];
      const a = order.indexOf(sel.id);
      const b = order.indexOf(id);
      const ids = a < 0 ? [id] : order.slice(Math.min(a, b), Math.max(a, b) + 1);
      onSelect({ track, id: sel.id, ids });
    } else onSelect({ track, id });
  };

  // ---- keyboard (Premiere-style)
  const selRef = useRef(sel);
  selRef.current = sel;
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input,textarea,select,[contenteditable]')) return;
      const s = selRef.current;
      const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && k === 'z') {
        e.preventDefault();
        if (e.shiftKey) props.onRedo();
        else props.onUndo();
      } else if ((e.ctrlKey || e.metaKey) && k === 'y') {
        e.preventDefault();
        props.onRedo();
      } else if ((e.ctrlKey || e.metaKey) && k === 'a') {
        e.preventDefault();
        const track = s?.track ?? 'v2';
        const ids = orderOf(track);
        if (ids.length) onSelect({ track, id: ids[0], ids });
      } else if ((e.ctrlKey || e.metaKey) && k === 'c') {
        if (s?.track === 'v2') (e.preventDefault(), copyShots());
      } else if ((e.ctrlKey || e.metaKey) && k === 'v') {
        if (useClipboard.getState().shots?.length) (e.preventDefault(), pasteShots());
      } else if ((e.ctrlKey || e.metaKey) && k === 'k') {
        e.preventDefault();
        splitAtPlayhead();
      } else if (e.ctrlKey || e.metaKey || e.altKey) return;
      else if (k === ' ') {
        e.preventDefault();
        props.onTogglePlay();
      } else if (k === 'arrowleft' || k === 'arrowright') {
        e.preventDefault();
        const step = e.shiftKey ? fps : 1;
        props.onSeek(Math.max(0, Math.min(D - 1, frame + (k === 'arrowleft' ? -step : step))));
      } else if (k === 'escape') onSelect(null);
      else if (k === 'home') props.onSeek(0);
      else if (k === 'end') props.onSeek(D - 1);
      else if (k === 'v') setTool('select');
      else if (k === 'c') setTool('razor');
      else if (k === 's') splitAtPlayhead();
      else if (k === '=' || k === '+') setZoom((z) => Math.min(80, z * 1.4));
      else if (k === '-') setZoom((z) => Math.max(1, z / 1.4));
      else if ((k === 'delete' || k === 'backspace') && s) {
        e.preventDefault();
        void deleteSel(s);
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });

  // ---- copy / paste of picture shots (V2): pasted at the playhead, spacing kept
  const clipShots = useClipboard((c) => c.shots);
  const copyShots = () => {
    const s = selRef.current;
    if (s?.track !== 'v2') return;
    const list = shots.filter((x) => selIds(s).includes(x.id) && !isSpeaker(x) && !x.customComponent);
    if (!list.length) return;
    const first = list[0].startFrame;
    useClipboard.getState().setShots(
      list.map((x) => ({ offset: x.startFrame - first, length: x.endFrame - x.startFrame, visualType: x.visualType, layout: x.layout, effectId: x.effectId, params: x.params, assetIds: x.assetIds, intentNote: x.intentNote, transitionIn: x.transitionIn, transitionOut: x.transitionOut })),
    );
    props.onNotify?.(t.copied(list.length));
  };
  const pasteShots = () => {
    const items = useClipboard.getState().shots;
    if (!items?.length || frame >= D) return;
    void onOp({ op: 'shotPaste', frame, items }).then(() => props.onNotify?.(t.pasted));
  };

  const splitAtPlayhead = () => {
    const s = selRef.current;
    if (s?.track === 'v2') void onOp({ op: 'shotSplit', frame });
    else if (s?.track === 'sub') {
      const c = caps.find((x) => frame > x.startFrame && frame < x.endFrame);
      if (c) void onOp({ op: 'captionSplit', id: c.id, frame });
    } else void onOp({ op: 'split', frame });
  };
  const deleteSel = async (s: NonNullable<Sel>) => {
    const ids = selIds(s);
    onSelect(null);
    if (s.track === 'v1') await onOp({ op: 'delete', clipIds: ids });
    else if (s.track === 'v2') {
      const media = ids.filter((id) => shots.some((x) => x.id === id && !isSpeaker(x)));
      if (media.length) await onOp({ op: 'shotClear', shotIds: media });
    } else if (s.track === 'sub') for (const id of ids) await onOp({ op: 'captionDelete', id });
  };

  // ---- ruler ticks
  const step = STEPS.find((x) => x * fps * ppf >= 70) ?? 600;
  const ticks: number[] = [];
  for (let s = 0; s <= D / fps; s += step) ticks.push(s);

  const edgeHandle = (onDown: (e: React.PointerEvent) => void, side: 'l' | 'r') => (
    <span
      className={`absolute top-0 bottom-0 w-[7px] ${side === 'l' ? 'left-0' : 'right-0'} cursor-ew-resize z-10 hover:bg-accent/60`}
      onPointerDown={(e) => {
        if (tool === 'razor') return;
        e.stopPropagation();
        e.preventDefault();
        onDown(e);
      }}
    />
  );
  const razorOr = (e: React.MouseEvent, fn: (f: number) => void) => {
    if (tool !== 'razor') return false;
    e.stopPropagation();
    fn(frameAt(e.clientX));
    return true;
  };

  // live positions while dragging
  const shotPos = (s: { id: string; startFrame: number; endFrame: number }, i: number) => {
    let a = s.startFrame;
    let b = s.endFrame;
    if (drag?.kind === 'shot-edge') {
      const d = drag;
      if (d.id === s.id) d.edge === 'start' ? (a = d.f) : (b = d.f);
      else if (d.edge === 'start' && shots[i + 1]?.id === d.id) b = d.f;
      else if (d.edge === 'end' && shots[i - 1]?.id === d.id) a = d.f;
    }
    return [a, b] as const;
  };
  const capPos = (c: Caption) => {
    if (drag?.kind === 'cap-edge' && drag.id === c.id) return drag.edge === 'start' ? [drag.f, c.endFrame] : [c.startFrame, drag.f];
    if (drag?.kind === 'cap-move' && drag.id === c.id) return [c.startFrame + drag.d, c.endFrame + drag.d];
    return [c.startFrame, c.endFrame];
  };
  const cuePos = (id: string, a: number, b: number) => {
    if (drag?.kind === 'bgm-move' && drag.id === id) return [a + drag.d, b + drag.d];
    if (drag?.kind === 'bgm-edge' && drag.id === id) return drag.edge === 'start' ? [drag.f, b] : [a, drag.f];
    return [a, b];
  };

  const voiceOnly = clips.length > 0 && clips.every((c) => assetOf(c.assetId)?.probe.hasVideo === false);
  const guide = drag?.kind === 'v1-trim' ? (drag.edge === 'in' ? drag.clip.tlStartFrame : drag.clip.tlEndFrame) + drag.d : null;
  const insertAt = (() => {
    if (drag?.kind !== 'v1-move' || !drag.moved) return null;
    const rest = clips.filter((c) => !drag.ids.includes(c.id));
    const idx = rest.filter((c) => (c.tlStartFrame + c.tlEndFrame) / 2 < drag.f).length;
    // position of that boundary in the current layout
    const before = rest[idx - 1];
    return before ? (clips.find((c) => c.id === before.id)?.tlEndFrame ?? 0) : idx === 0 ? 0 : D;
  })();

  const selCls = (track: string, id: string) => (sel?.track === track && selIds(sel).includes(id) ? 'ring-2 ring-accent z-[5]' : '');
  const v2Moving = drag?.kind === 'v2-move' && drag.moved ? drag : null;
  const totalW = X(D) + 40;

  return (
    <div className="flex flex-col h-full min-h-0 select-none">
      {/* toolbar */}
      <div className="flex items-center gap-1.5 px-2 h-9 border-b border-line text-[11px] shrink-0">
        {(['select', 'razor'] as const).map((k) => (
          <button key={k} className={`btn btn-sm ${tool === k ? 'border-accent text-ink' : ''}`} onClick={() => setTool(k)} title={t.tools[k]}>
            <Icon name={k} /> {t.tools[k]}
          </button>
        ))}
        <span className="w-px h-5 bg-line mx-1" />
        <button className="btn btn-sm" disabled={props.busy} onClick={splitAtPlayhead}>
          {t.split}
        </button>
        <button className="btn btn-sm" disabled={!sel || props.busy} onClick={() => sel && void deleteSel(sel)}>
          {t.del}
        </button>
        <button className="btn btn-sm" disabled={sel?.track !== 'v2' || props.busy} onClick={copyShots} title={`${t.copy}（Ctrl+C，V2 画面）`}>
          <Icon name="copy" />
        </button>
        <button className="btn btn-sm" disabled={!clipShots?.length || props.busy} onClick={pasteShots} title={`${t.paste}到播放头（Ctrl+V）`}>
          <Icon name="paste" />
        </button>
        {props.onCompound && (
          <button className="btn btn-sm" disabled={sel?.track !== 'v2' || props.busy} onClick={() => sel && props.onCompound!(selIds(sel))} title={t.openCompoundHint}>
            <Icon name="compound" /> {t.openCompound}
          </button>
        )}
        {selIds(sel).length > 1 && <span className="chip text-accent">{t.selected(selIds(sel).length)}</span>}
        {v2Moving && <span className="chip text-ok">{v2Moving.target ? t.swapHint : t.moveHint(`${v2Moving.d >= 0 ? '+' : ''}${(v2Moving.d / fps).toFixed(2)}s`)}</span>}
        <button className="btn btn-sm" disabled={!st.history.undo || props.busy} onClick={props.onUndo} title={t.undo}>
          <Icon name="undo" /> {st.history.undo || ''}
        </button>
        <button className="btn btn-sm" disabled={!st.history.redo || props.busy} onClick={props.onRedo} title={t.redo}>
          <Icon name="redo" /> {st.history.redo || ''}
        </button>
        <span className="w-px h-5 bg-line mx-1" />
        <label className="flex items-center gap-1 text-mute">
          <input type="checkbox" checked={snap} onChange={(e) => setSnap(e.target.checked)} />
          {t.snap}
        </label>
        <span className="text-mute ml-2">{t.zoom}</span>
        <input type="range" min={0} max={Math.log(80)} step={0.01} value={Math.log(zoom)} onChange={(e) => setZoom(Math.exp(Number(e.target.value)))} className="w-20 accent-[var(--color-accent)]" />
        <span className="flex-1" />
        <span className="text-faint truncate hidden xl:inline">{t.shortcuts}</span>
        <span className="tc text-ink ml-2 whitespace-nowrap">
          {formatTimecode(frame / fps, 2)} <span className="text-faint">/ {formatTimecode(D / fps, 2)}</span>
        </span>
        <span className="tc text-faint">{tl.version}</span>
      </div>

      <div className="flex-1 min-h-0 flex">
        {/* headers */}
        <div className="shrink-0 border-r border-line text-[10px] text-mute" style={{ width: HEAD }}>
          <div style={{ height: ROW.ruler }} />
          {(['v2', 'v1', 'a1', 'a2', 's1'] as const).map((k) => (
            <div key={k} className="px-2 flex items-center border-t border-line" style={{ height: ROW[k] }}>
              {t.tracks[k]}
            </div>
          ))}
        </div>
        {/* tracks */}
        <div
          ref={scroller}
          className="flex-1 min-w-0 overflow-x-auto overflow-y-hidden"
          onWheel={(e) => {
            if (!e.ctrlKey) return;
            e.preventDefault();
            setZoom((z) => Math.max(1, Math.min(80, z * (e.deltaY < 0 ? 1.15 : 1 / 1.15))));
          }}
        >
          <div ref={content} className="relative" style={{ width: totalW }} onMouseMove={(e) => tool === 'razor' && setHoverF(frameAt(e.clientX))} onMouseLeave={() => setHoverF(null)}>
            {/* ruler */}
            <div
              className="relative bg-panel2 cursor-text"
              style={{ height: ROW.ruler }}
              onPointerDown={(e) => {
                props.onSeek(frameAt(e.clientX));
                setDrag({ kind: 'scrub' });
              }}
            >
              {ticks.map((s) => (
                <div key={s} className="absolute top-0 bottom-0 border-l border-line2 pl-1 text-[9px] text-faint tc" style={{ left: X(s * fps) }}>
                  {formatTimecode(s, step < 1 ? 1 : 0)}
                </div>
              ))}
            </div>

            {/* V2: shots (motion / B-roll / speaker) */}
            <div
              className="relative border-t border-line bg-bg/60"
              style={{ height: ROW.v2 }}
              onDragOver={(e) => {
                if (e.dataTransfer.types.includes(ASSET_MIME)) e.preventDefault();
              }}
              onDrop={(e) => {
                const raw = e.dataTransfer.getData(ASSET_MIME);
                if (!raw) return;
                e.preventDefault();
                const a = JSON.parse(raw) as AssetDrag;
                const f = snapTo(frameAt(e.clientX));
                const from = a.still ? 0 : (a.in ?? 0);
                const sec = a.still || !a.duration ? 3 : a.out !== undefined ? a.out - from : Math.min(a.duration - from, 5);
                const len = Math.max(1, Math.round(sec * fps));
                void onOp({ op: 'placeMedia', assetId: a.id, startFrame: f, endFrame: Math.min(D, f + len), params: a.still ? {} : { mediaStart: Math.round(from * 100) / 100, move: 'none', ...(a.screen ? { fit: 'contain' } : {}) } });
              }}
            >
              {!shots.length && <div className="absolute inset-0 grid place-items-center text-[10px] text-faint pointer-events-none">{t.dropHint}</div>}
              {shots.map((s, i) => {
                const [a, b] = shotPos(s, i);
                const speaker = isSpeaker(s);
                const hand = needsHand(s);
                const moving = v2Moving && !v2Moving.target && v2Moving.ids.includes(s.id);
                return (
                  <div
                    key={s.id}
                    className={`absolute top-1 bottom-1 overflow-hidden text-[10px] leading-tight px-1.5 py-0.5 ${speaker ? `border border-dashed ${voiceOnly ? 'border-warn/60 text-warn/80' : 'border-line2 text-faint'}` : 'text-ink border border-black/40'} ${hand ? '!border-warn !border-2' : ''} ${selCls('v2', s.id)} ${v2Moving?.target === s.id ? 'ring-2 ring-ok z-[6]' : ''} ${moving ? 'opacity-30' : ''} ${tool === 'razor' ? 'cursor-crosshair' : speaker ? 'cursor-pointer' : 'cursor-grab'}`}
                    style={{ left: X(a), width: Math.max(2, X(b - a)), background: speaker ? 'transparent' : (SHOT_COLOR[s.visualType] ?? '#3b5b7a') }}
                    onPointerDown={(e) => {
                      if (tool === 'razor' || e.button !== 0 || speaker || s.locked) return;
                      const inSel = sel?.track === 'v2' && selIds(sel).includes(s.id);
                      const ids = inSel ? selIds(sel).filter((id) => shots.some((x) => x.id === id && !isSpeaker(x))) : [s.id];
                      const group = shots.filter((x) => ids.includes(x.id));
                      setDrag({ kind: 'v2-move', id: s.id, ids, lo: Math.min(...group.map((x) => x.startFrame)), hi: Math.max(...group.map((x) => x.endFrame)), x0: e.clientX, d: 0, moved: false, target: null, alt: e.altKey });
                    }}
                    onClick={(e) => {
                      if (razorOr(e, (f) => void onOp({ op: 'shotSplit', frame: f }))) return;
                      pick('v2', s.id, e);
                    }}
                    onDoubleClick={() => !s.locked && !s.customComponent && props.onCompound?.([s.id])}
                    title={`${s.id} · ${s.text}${s.intentNote ? `\n${s.intentNote}` : ''}`}
                  >
                    {i > 0 && edgeHandle((e) => setDrag({ kind: 'shot-edge', id: s.id, edge: 'start', orig: s.startFrame, f: s.startFrame, x0: e.clientX }), 'l')}
                    {i < shots.length - 1 && edgeHandle((e) => setDrag({ kind: 'shot-edge', id: s.id, edge: 'end', orig: s.endFrame, f: s.endFrame, x0: e.clientX }), 'r')}
                    {!speaker && typeof s.params.media === 'string' && assetOf(s.params.media)?.posterPath ? (
                      <img src={fileUrl(projectId, assetOf(s.params.media as string)!.posterPath!)} className="absolute inset-0 w-full h-full object-cover opacity-35 pointer-events-none" />
                    ) : null}
                    <div className="relative truncate">
                      {s.locked ? <Icon name="lock" size={10} className="mr-0.5" /> : null}
                      {hand ? <span className="text-warn"><Icon name="warn" size={10} /> {t.needsHand} · </span> : null}
                      {speaker ? (voiceOnly ? <span><Icon name="warn" size={10} /> {t.gap}</span> : t.speaker) : s.customComponent ? '自定义组件' : s.effectId === 'broll-compound' && Array.isArray(s.params.pieces) ? <span><Icon name="compound" size={10} /> {t.compoundLabel(s.params.pieces.length)}</span> : typeof s.params.media === 'string' ? (assetOf(s.params.media)?.originalName ?? effectName(s.effectId)) : effectName(s.effectId)}
                    </div>
                    <div className="relative truncate text-mute">
                      {s.id}
                      {!speaker && s.status === 'planned' ? ' · 待生成' : ''}
                    </div>
                    {s.transitionIn.type !== 'cut' && <span className="absolute left-0.5 bottom-0.5 text-warn"><Icon name="diamond" size={9} /></span>}
                    {s.transitionOut.type !== 'cut' && <span className="absolute right-1.5 bottom-0.5 text-warn"><Icon name="diamond" size={9} /></span>}
                  </div>
                );
              })}
              {v2Moving &&
                !v2Moving.target &&
                shots
                  .filter((x) => v2Moving.ids.includes(x.id))
                  .map((x) => <div key={`g${x.id}`} className="absolute top-1 bottom-1 border-2 border-dashed border-accent bg-accent/20 pointer-events-none z-20" style={{ left: X(x.startFrame + v2Moving.d), width: Math.max(2, X(x.endFrame - x.startFrame)) }} />)}
            </div>

            {/* V1: dialogue clips */}
            <div className="relative border-t border-line" style={{ height: ROW.v1 }}>
              {clips.map((c, i) => {
                const a = assetOf(c.assetId);
                const moving = drag?.kind === 'v1-move' && drag.moved && drag.ids.includes(c.id);
                return (
                  <div
                    key={c.id}
                    className={`absolute top-1 bottom-1 overflow-hidden border border-black/50 text-[10px] px-1.5 py-0.5 ${i % 2 ? 'bg-[#4a3b2c]' : 'bg-[#574431]'} ${selCls('v1', c.id)} ${moving ? 'opacity-40' : ''} ${tool === 'razor' ? 'cursor-crosshair' : 'cursor-grab'}`}
                    style={{ left: X(c.tlStartFrame), width: Math.max(2, X(c.tlEndFrame - c.tlStartFrame)) }}
                    onPointerDown={(e) => {
                      if (tool === 'razor' || e.button !== 0) return;
                      const ids = sel?.track === 'v1' && selIds(sel).includes(c.id) ? selIds(sel) : [c.id];
                      setDrag({ kind: 'v1-move', clip: c, ids, x0: e.clientX, f: frameAt(e.clientX), moved: false });
                    }}
                    onClick={(e) => {
                      if (razorOr(e, (f) => void onOp({ op: 'split', frame: f }))) return;
                      pick('v1', c.id, e);
                    }}
                    onDoubleClick={() => props.onSeek(c.tlStartFrame)}
                    title={`${a?.originalName ?? ''}  ${formatTimecode(c.srcInFrame / fps)}–${formatTimecode(c.srcOutFrame / fps)}`}
                  >
                    {edgeHandle((e) => setDrag({ kind: 'v1-trim', clip: c, edge: 'in', x0: e.clientX, d: 0 }), 'l')}
                    {edgeHandle((e) => setDrag({ kind: 'v1-trim', clip: c, edge: 'out', x0: e.clientX, d: 0 }), 'r')}
                    {a?.posterPath && X(c.tlEndFrame - c.tlStartFrame) > 60 && <img src={fileUrl(projectId, a.posterPath)} className="absolute left-0 top-0 h-full w-auto opacity-50 pointer-events-none" />}
                    <div className="relative truncate text-ink pl-0">{caps.find((x) => x.startFrame < c.tlEndFrame && x.endFrame > c.tlStartFrame)?.text ?? a?.originalName}</div>
                    <div className="relative truncate text-mute tc">{((c.tlEndFrame - c.tlStartFrame) / fps).toFixed(1)}s</div>
                  </div>
                );
              })}
              {guide !== null && <div className="absolute top-0 bottom-0 w-0.5 bg-accent z-20 pointer-events-none" style={{ left: X(guide) }} />}
              {insertAt !== null && <div className="absolute -top-1 -bottom-1 w-1 bg-ok z-20 pointer-events-none" style={{ left: X(insertAt) - 2 }} />}
            </div>

            {/* A1: dialogue waveform */}
            <div className="relative border-t border-line" style={{ height: ROW.a1 }}>
              {clips.map((c) => {
                const a = assetOf(c.assetId);
                return (
                  <div key={c.id} className="absolute top-0.5 bottom-0.5 bg-[#24302a] border border-black/40 overflow-hidden" style={{ left: X(c.tlStartFrame), width: Math.max(1, X(c.tlEndFrame - c.tlStartFrame)) }}>
                    {a?.peaksPath && <Waveform projectId={projectId} path={a.peaksPath} className="w-full h-full" color="#6f9a7f" range={[c.srcInFrame / fps, c.srcOutFrame / fps]} />}
                  </div>
                );
              })}
            </div>

            {/* A2: music */}
            <div className="relative border-t border-line" style={{ height: ROW.a2 }}>
              {cues.map((cue) => {
                const [a, b] = cuePos(cue.id, cue.tlStartFrame, cue.tlEndFrame);
                const asset = assetOf(cue.assetId);
                return (
                  <div
                    key={cue.id}
                    className={`absolute top-0.5 bottom-0.5 bg-[#2a2f3d] border border-black/40 overflow-hidden cursor-grab ${selCls('bgm', cue.id)}`}
                    style={{ left: X(a), width: Math.max(2, X(b - a)) }}
                    onPointerDown={(e) => e.button === 0 && tool === 'select' && setDrag({ kind: 'bgm-move', id: cue.id, a: cue.tlStartFrame, d: 0, x0: e.clientX, moved: false })}
                    onClick={(e) => pick('bgm', cue.id, e)}
                    title={`${asset?.originalName ?? ''} ${cue.gainDb} dB`}
                  >
                    {edgeHandle((e) => setDrag({ kind: 'bgm-edge', id: cue.id, edge: 'start', orig: cue.tlStartFrame, f: cue.tlStartFrame, x0: e.clientX }), 'l')}
                    {edgeHandle((e) => setDrag({ kind: 'bgm-edge', id: cue.id, edge: 'end', orig: cue.tlEndFrame, f: cue.tlEndFrame, x0: e.clientX }), 'r')}
                    {asset?.peaksPath && <Waveform projectId={projectId} path={asset.peaksPath} className="w-full h-full absolute inset-0" color="#5d6a8a" range={[cue.srcIn, cue.srcOut]} />}
                    <span className="relative text-[10px] text-mute px-1">{asset?.originalName}</span>
                  </div>
                );
              })}
            </div>

            {/* S1: captions */}
            <div className="relative border-t border-line" style={{ height: ROW.s1 }}>
              {caps.map((c) => {
                const [a, b] = capPos(c);
                return (
                  <div
                    key={c.id}
                    className={`absolute top-1 bottom-1 overflow-hidden bg-panel2 border border-line2 text-[10px] text-ink px-1 truncate ${selCls('sub', c.id)} ${tool === 'razor' ? 'cursor-crosshair' : 'cursor-grab'}`}
                    style={{ left: X(a), width: Math.max(2, X(b - a)) }}
                    onPointerDown={(e) => e.button === 0 && tool === 'select' && setDrag({ kind: 'cap-move', id: c.id, a: c.startFrame, b: c.endFrame, d: 0, x0: e.clientX, moved: false })}
                    onClick={(e) => {
                      if (razorOr(e, (f) => void onOp({ op: 'captionSplit', id: c.id, frame: f }))) return;
                      pick('sub', c.id, e);
                    }}
                    onDoubleClick={() => props.onSeek(c.startFrame)}
                    title={c.text}
                  >
                    {edgeHandle((e) => setDrag({ kind: 'cap-edge', id: c.id, edge: 'start', orig: c.startFrame, f: c.startFrame, x0: e.clientX }), 'l')}
                    {edgeHandle((e) => setDrag({ kind: 'cap-edge', id: c.id, edge: 'end', orig: c.endFrame, f: c.endFrame, x0: e.clientX }), 'r')}
                    {c.text}
                  </div>
                );
              })}
            </div>

            {/* playhead + razor guide */}
            <div className="absolute top-0 bottom-0 w-px bg-accent pointer-events-none z-30" style={{ left: X(frame) }}>
              <span className="absolute -left-[5px] top-0 w-[11px] h-[10px] bg-accent" style={{ clipPath: 'polygon(0 0,100% 0,50% 100%)' }} />
            </div>
            {tool === 'razor' && hoverF !== null && <div className="absolute top-0 bottom-0 w-px bg-warn/80 pointer-events-none z-30" style={{ left: X(hoverF) }} />}
          </div>
        </div>
      </div>
    </div>
  );
}
