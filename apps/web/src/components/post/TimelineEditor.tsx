import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { formatTimecode, type Asset, type AudioPlan, type Caption, type Clip, type EffectManifest, type ShotPlan, type Timeline, type TimelineOp } from '@aiclip/core';
import { fileUrl } from '../../api';
import { zh } from '../../i18n/zh';
import { Waveform } from '../Waveform';

const t = zh.post;

export interface TlState {
  timeline: Timeline;
  captions: Caption[];
  shotPlan: ShotPlan | null;
  audioPlan: AudioPlan | null;
  history: { undo: number; redo: number };
}
export type Sel = { track: 'v1' | 'v2' | 'sub' | 'bgm'; id: string } | null;
export const ASSET_MIME = 'application/x-aiclip-asset';

type Drag =
  | { kind: 'scrub' }
  | { kind: 'v1-trim'; clip: Clip; edge: 'in' | 'out'; x0: number; d: number }
  | { kind: 'v1-move'; clip: Clip; x0: number; f: number; moved: boolean }
  | { kind: 'shot-edge'; id: string; edge: 'start' | 'end'; orig: number; f: number; x0: number }
  | { kind: 'cap-edge'; id: string; edge: 'start' | 'end'; orig: number; f: number; x0: number }
  | { kind: 'cap-move'; id: string; a: number; b: number; d: number; x0: number; moved: boolean }
  | { kind: 'bgm-move'; id: string; a: number; d: number; x0: number; moved: boolean }
  | { kind: 'bgm-edge'; id: string; edge: 'start' | 'end'; orig: number; f: number; x0: number };

const HEAD = 76; // track header column
const ROW = { ruler: 22, v2: 46, v1: 50, a1: 34, a2: 30, s1: 30 } as const;
const STEPS = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];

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
  onOp: (op: TimelineOp) => Promise<void>;
  onUndo: () => void;
  onRedo: () => void;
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
        const rest = clips.filter((c) => c.id !== d.clip.id);
        const idx = rest.filter((c) => (c.tlStartFrame + c.tlEndFrame) / 2 < d.f).length;
        if (idx !== clips.findIndex((c) => c.id === d.clip.id)) void onOp({ op: 'move', clipId: d.clip.id, toIndex: idx });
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
      } else if (k === 'home') props.onSeek(0);
      else if (k === 'end') props.onSeek(D - 1);
      else if (k === 'v') setTool('select');
      else if (k === 'c') setTool('razor');
      else if (k === 's') splitAtPlayhead();
      else if (k === '=' || k === '+') setZoom((z) => Math.min(80, z * 1.4));
      else if (k === '-') setZoom((z) => Math.max(1, z / 1.4));
      else if ((k === 'delete' || k === 'backspace') && s) {
        e.preventDefault();
        deleteSel(s);
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });

  const splitAtPlayhead = () => {
    const s = selRef.current;
    if (s?.track === 'v2') void onOp({ op: 'shotSplit', frame });
    else if (s?.track === 'sub') {
      const c = caps.find((x) => frame > x.startFrame && frame < x.endFrame);
      if (c) void onOp({ op: 'captionSplit', id: c.id, frame });
    } else void onOp({ op: 'split', frame });
  };
  const deleteSel = (s: NonNullable<Sel>) => {
    if (s.track === 'v1') void onOp({ op: 'delete', clipIds: [s.id] });
    else if (s.track === 'v2') void onOp({ op: 'shotClear', shotId: s.id });
    else if (s.track === 'sub') void onOp({ op: 'captionDelete', id: s.id });
    onSelect(null);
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

  const guide = drag?.kind === 'v1-trim' ? (drag.edge === 'in' ? drag.clip.tlStartFrame : drag.clip.tlEndFrame) + drag.d : null;
  const insertAt = (() => {
    if (drag?.kind !== 'v1-move' || !drag.moved) return null;
    const rest = clips.filter((c) => c.id !== drag.clip.id);
    const idx = rest.filter((c) => (c.tlStartFrame + c.tlEndFrame) / 2 < drag.f).length;
    // position of that boundary in the current layout
    const before = rest[idx - 1];
    return before ? (clips.find((c) => c.id === before.id)?.tlEndFrame ?? 0) : idx === 0 ? 0 : D;
  })();

  const selCls = (track: string, id: string) => (sel?.track === track && sel.id === id ? 'ring-2 ring-accent z-[5]' : '');
  const totalW = X(D) + 40;

  return (
    <div className="flex flex-col h-full min-h-0 select-none">
      {/* toolbar */}
      <div className="flex items-center gap-1.5 px-2 h-9 border-b border-line text-[11px] shrink-0">
        {(['select', 'razor'] as const).map((k) => (
          <button key={k} className={`btn btn-sm ${tool === k ? 'border-accent text-ink' : ''}`} onClick={() => setTool(k)} title={t.tools[k]}>
            {k === 'select' ? '↖' : '✂'} {t.tools[k]}
          </button>
        ))}
        <span className="w-px h-5 bg-line mx-1" />
        <button className="btn btn-sm" disabled={props.busy} onClick={splitAtPlayhead}>
          {t.split}
        </button>
        <button className="btn btn-sm" disabled={!sel || props.busy} onClick={() => sel && deleteSel(sel)}>
          {t.del}
        </button>
        <button className="btn btn-sm" disabled={!st.history.undo || props.busy} onClick={props.onUndo} title={t.undo}>
          ↶ {st.history.undo || ''}
        </button>
        <button className="btn btn-sm" disabled={!st.history.redo || props.busy} onClick={props.onRedo} title={t.redo}>
          ↷ {st.history.redo || ''}
        </button>
        <span className="w-px h-5 bg-line mx-1" />
        <label className="flex items-center gap-1 text-mute">
          <input type="checkbox" checked={snap} onChange={(e) => setSnap(e.target.checked)} />
          {t.snap}
        </label>
        <span className="text-mute ml-2">{t.zoom}</span>
        <input type="range" min={0} max={Math.log(80)} step={0.01} value={Math.log(zoom)} onChange={(e) => setZoom(Math.exp(Number(e.target.value)))} className="w-28 accent-[var(--color-accent)]" />
        <span className="flex-1" />
        <span className="text-faint truncate hidden xl:inline">{t.shortcuts}</span>
        <span className="tc text-ink ml-2">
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
                const a = JSON.parse(raw) as { id: string; duration: number; still: boolean };
                const f = frameAt(e.clientX);
                const len = Math.round((a.still || !a.duration ? 3 : Math.min(a.duration, 5)) * fps);
                void onOp({ op: 'placeMedia', assetId: a.id, startFrame: f, endFrame: Math.min(D, f + len) });
              }}
            >
              {!shots.length && <div className="absolute inset-0 grid place-items-center text-[10px] text-faint pointer-events-none">{t.dropHint}</div>}
              {shots.map((s, i) => {
                const [a, b] = shotPos(s, i);
                const speaker = s.visualType === 'speaker' && !s.effectId && !s.customComponent;
                return (
                  <div
                    key={s.id}
                    className={`absolute top-1 bottom-1 overflow-hidden text-[10px] leading-tight px-1.5 py-0.5 ${speaker ? 'border border-dashed border-line2 text-faint' : 'text-ink border border-black/40'} ${selCls('v2', s.id)} ${tool === 'razor' ? 'cursor-crosshair' : 'cursor-pointer'}`}
                    style={{ left: X(a), width: Math.max(2, X(b - a)), background: speaker ? 'transparent' : (SHOT_COLOR[s.visualType] ?? '#3b5b7a') }}
                    onClick={(e) => {
                      if (razorOr(e, (f) => void onOp({ op: 'shotSplit', frame: f }))) return;
                      onSelect({ track: 'v2', id: s.id });
                    }}
                    title={`${s.id} · ${s.text}`}
                  >
                    {i > 0 && edgeHandle((e) => setDrag({ kind: 'shot-edge', id: s.id, edge: 'start', orig: s.startFrame, f: s.startFrame, x0: e.clientX }), 'l')}
                    {i < shots.length - 1 && edgeHandle((e) => setDrag({ kind: 'shot-edge', id: s.id, edge: 'end', orig: s.endFrame, f: s.endFrame, x0: e.clientX }), 'r')}
                    {!speaker && typeof s.params.media === 'string' && assetOf(s.params.media)?.posterPath ? (
                      <img src={fileUrl(projectId, assetOf(s.params.media as string)!.posterPath!)} className="absolute inset-0 w-full h-full object-cover opacity-35 pointer-events-none" />
                    ) : null}
                    <div className="relative truncate">
                      {s.locked ? '🔒 ' : ''}
                      {speaker ? t.speaker : s.customComponent ? '自定义组件' : effectName(s.effectId)}
                    </div>
                    <div className="relative truncate text-mute">
                      {s.id}
                      {!speaker && s.status === 'planned' ? ' · 待生成' : ''}
                    </div>
                    {s.transitionIn.type !== 'cut' && <span className="absolute left-0.5 bottom-0.5 text-[9px] text-warn">◆</span>}
                    {s.transitionOut.type !== 'cut' && <span className="absolute right-1.5 bottom-0.5 text-[9px] text-warn">◆</span>}
                  </div>
                );
              })}
            </div>

            {/* V1: dialogue clips */}
            <div className="relative border-t border-line" style={{ height: ROW.v1 }}>
              {clips.map((c, i) => {
                const a = assetOf(c.assetId);
                const moving = drag?.kind === 'v1-move' && drag.moved && drag.clip.id === c.id;
                return (
                  <div
                    key={c.id}
                    className={`absolute top-1 bottom-1 overflow-hidden border border-black/50 text-[10px] px-1.5 py-0.5 ${i % 2 ? 'bg-[#4a3b2c]' : 'bg-[#574431]'} ${selCls('v1', c.id)} ${moving ? 'opacity-40' : ''} ${tool === 'razor' ? 'cursor-crosshair' : 'cursor-grab'}`}
                    style={{ left: X(c.tlStartFrame), width: Math.max(2, X(c.tlEndFrame - c.tlStartFrame)) }}
                    onPointerDown={(e) => {
                      if (tool === 'razor' || e.button !== 0) return;
                      setDrag({ kind: 'v1-move', clip: c, x0: e.clientX, f: frameAt(e.clientX), moved: false });
                    }}
                    onClick={(e) => {
                      if (razorOr(e, (f) => void onOp({ op: 'split', frame: f }))) return;
                      onSelect({ track: 'v1', id: c.id });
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
                    onClick={() => onSelect({ track: 'bgm', id: cue.id })}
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
                      onSelect({ track: 'sub', id: c.id });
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
