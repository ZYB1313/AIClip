// 复合片段剪辑器: build the picture for one gap of V2 from pieces of footage, in its own timeline shown in
// the main monitor and the main track area (like opening a nested sequence), then fill it into the gap.
import { forwardRef, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PlayerRef } from '@remotion/player';
import { formatTimecode, type Asset } from '@aiclip/core';
import { fileUrl } from '../../api';
import { zh } from '../../i18n/zh';
import { Icon } from '../Icon';
import { resolveForPreview } from '../motion/ParamForm';
import { Waveform } from '../Waveform';
import { ProgramMonitor, type ProgramData } from './Program';
import { ASSET_MIME, type AssetDrag } from './TimelineEditor';

const t = zh.post.compound;

export interface Piece {
  key: string;
  media: string;
  /** seconds in the source clip */
  in: number;
  out: number;
  fit?: 'cover' | 'contain';
}
export interface CompoundDraft {
  slot: { startFrame: number; endFrame: number; shotIds: string[] };
  pieces: Piece[];
  past: Piece[][];
  future: Piece[][];
  sel: string[];
}
/** what the voice says under the gap: waveform pieces (timeline → source seconds) */
export interface VoiceRef {
  peaksPath: string;
  from: number;
  to: number;
  srcA: number;
  srcB: number;
}

let seq = 0;
export const pieceKey = () => `p${Date.now().toString(36)}${(seq++).toString(36)}`;
const r2 = (x: number) => Math.round(x * 100) / 100;
export const piecesFrames = (p: Pick<Piece, 'in' | 'out'>, fps: number) => Math.max(1, Math.round((p.out - p.in) * fps));
export const totalFrames = (ps: Piece[], fps: number) => ps.reduce((n, p) => n + piecesFrames(p, fps), 0);
const isStill = (a?: Asset) => !a || ['image', 'screenshot'].includes(a.kind) || !a.probe.hasVideo || a.probe.duration < 0.3;
/** longest a piece may run: a video to its end, a still as long as wanted */
const maxOut = (a: Asset | undefined) => (isStill(a) ? 600 : (a?.probe.duration ?? 0));

/** one undoable change of the pieces */
export const editPieces = (d: CompoundDraft, pieces: Piece[], sel = d.sel): CompoundDraft => ({ ...d, pieces, past: [...d.past.slice(-60), d.pieces], future: [], sel });

/** insert pieces after the piece under `frame` (or at the start / end), returns the new draft and where they end */
export function insertAt(d: CompoundDraft, add: Piece[], frame: number, fps: number): { draft: CompoundDraft; end: number } {
  let acc = 0;
  let idx = d.pieces.length;
  for (let i = 0; i < d.pieces.length; i++) {
    const len = piecesFrames(d.pieces[i], fps);
    if (frame < acc + len / 2) {
      idx = i;
      break;
    }
    acc += len;
    if (frame < acc) {
      idx = i + 1;
      break;
    }
  }
  const pieces = [...d.pieces.slice(0, idx), ...add, ...d.pieces.slice(idx)];
  const end = totalFrames(pieces.slice(0, idx + add.length), fps);
  return { draft: editPieces(d, pieces, add.map((p) => p.key)), end };
}

// ------------------------------------------------------------------ monitor
export const CompoundMonitor = forwardRef<PlayerRef, { projectId: string; program: ProgramData; draft: CompoundDraft; assets: Asset[]; onFrame: (f: number) => void; onPlaying: (p: boolean) => void }>(function CompoundMonitor(props, ref) {
  const { program, draft, assets, projectId } = props;
  const data = useMemo<ProgramData>(() => {
    const fps = program.fps;
    const { startFrame: A, endFrame: B } = draft.slot;
    const D = Math.max(1, B - A, totalFrames(draft.pieces, fps));
    const params = resolveForPreview(projectId, assets, { pieces: draft.pieces.map(({ media, in: i, out, fit }) => ({ media, in: i, out, fit })), fit: 'cover', move: 'none', hold: false });
    const voice = program.voice
      .map((v) => {
        const a = Math.max(A, v.from);
        const b = Math.min(B, v.from + v.durationInFrames);
        return b > a ? { ...v, from: a - A, startFrom: v.startFrom + (a - v.from), durationInFrames: b - a } : null;
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    const captions = program.captions.filter((c) => c.endFrame > A && c.startFrame < B).map((c) => ({ ...c, startFrame: Math.max(0, c.startFrame - A), endFrame: Math.min(B, c.endFrame) - A }));
    return {
      ...program,
      durationInFrames: D,
      shots: [{ id: 'compound', from: 0, durationInFrames: D, custom: false, props: { width: program.width, height: program.height, fps, durationInFrames: D, effectId: 'broll-compound', params, layout: 'fullframe', background: { volume: 0, segments: [] } } }],
      voice,
      bgm: [],
      captions,
    };
  }, [program, draft.pieces, draft.slot, assets, projectId]);
  return <ProgramMonitor ref={ref} data={data} onFrame={props.onFrame} onPlaying={props.onPlaying} />;
});

// ------------------------------------------------------------------ timeline
type Drag =
  | { kind: 'scrub' }
  | { kind: 'trim'; key: string; edge: 'in' | 'out'; x0: number; orig: number; v: number }
  | { kind: 'move'; keys: string[]; x0: number; f: number; moved: boolean };

const HEAD = 76;

export function CompoundTimeline(props: {
  projectId: string;
  draft: CompoundDraft;
  onChange: (d: CompoundDraft) => void;
  assets: Asset[];
  fps: number;
  frame: number;
  playing: boolean;
  onSeek: (f: number) => void;
  onTogglePlay: () => void;
  captions: { id: string; startFrame: number; endFrame: number; text: string }[];
  voice: VoiceRef[];
  onCancel: () => void;
  onCommit: () => void;
  onNotify: (m: string) => void;
  clipboard: { get: () => Piece[] | null; set: (p: Piece[]) => void };
  busy?: boolean;
}) {
  const { draft, onChange, fps, frame, assets, projectId } = props;
  const slotLen = draft.slot.endFrame - draft.slot.startFrame;
  const assetOf = (id: string) => assets.find((a) => a.id === id);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  dragRef.current = drag;
  const [zoom, setZoom] = useState(1);
  const [width, setWidth] = useState(800);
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

  // pieces as shown (with the trim being dragged applied)
  const shown = useMemo(() => {
    if (drag?.kind !== 'trim') return draft.pieces;
    return draft.pieces.map((p) => (p.key === drag.key ? { ...p, [drag.edge]: drag.v } : p));
  }, [draft.pieces, drag]);
  const lay = useMemo(() => {
    let acc = 0;
    return shown.map((p) => {
      const a = acc;
      acc += piecesFrames(p, fps);
      return { p, a, b: acc };
    });
  }, [shown, fps]);
  const total = lay.length ? lay[lay.length - 1].b : 0;
  const span = Math.max(slotLen, total, fps) * 1.12;
  const ppf = (Math.max(200, width - 30) / span) * zoom;
  const X = (f: number) => f * ppf;
  const frameAt = (clientX: number) => Math.max(0, Math.round((clientX - content.current!.getBoundingClientRect().left) / ppf));
  const diff = total - slotLen;

  const sel = draft.sel;
  const setSel = (ids: string[]) => onChange({ ...draft, sel: ids });

  // ---- edits
  const undo = () => draft.past.length && onChange({ ...draft, pieces: draft.past[draft.past.length - 1], past: draft.past.slice(0, -1), future: [draft.pieces, ...draft.future] });
  const redo = () => draft.future.length && onChange({ ...draft, pieces: draft.future[0], future: draft.future.slice(1), past: [...draft.past, draft.pieces] });
  const del = () => sel.length && onChange(editPieces(draft, draft.pieces.filter((p) => !sel.includes(p.key)), []));
  const split = () => {
    const l = lay.find((x) => frame > x.a && frame < x.b);
    if (!l) return;
    const at = r2(l.p.in + (frame - l.a) / fps);
    const right = { ...l.p, key: pieceKey(), in: at };
    onChange(editPieces(draft, draft.pieces.flatMap((p) => (p.key === l.p.key ? [{ ...p, out: at }, right] : [p])), [right.key]));
  };
  /** lengthen the selected (or last) piece so the compound ends exactly at the end of the gap */
  const fillGap = () => {
    const key = sel[sel.length - 1] ?? draft.pieces[draft.pieces.length - 1]?.key;
    const p = draft.pieces.find((x) => x.key === key);
    if (!p || diff === 0) return;
    const out = r2(p.out - diff / fps);
    const lim = maxOut(assetOf(p.media));
    if (out > lim + 0.01) {
      props.onNotify(t.notEnough(((out - lim) * 1).toFixed(1)));
      return;
    }
    if (out <= p.in + 0.1) {
      props.onNotify(t.tooShort);
      return;
    }
    onChange(editPieces(draft, draft.pieces.map((x) => (x.key === key ? { ...x, out } : x))));
  };
  const copy = () => {
    const ps = draft.pieces.filter((p) => sel.includes(p.key));
    if (!ps.length) return;
    props.clipboard.set(ps);
    props.onNotify(t.copied(ps.length));
  };
  const paste = () => {
    const ps = props.clipboard.get();
    if (!ps?.length) return;
    const { draft: d, end } = insertAt(draft, ps.map((p) => ({ ...p, key: pieceKey() })), frame, fps);
    onChange(d);
    props.onSeek(end);
  };

  // ---- drags
  useEffect(() => {
    if (!drag) return;
    const move = (e: PointerEvent) => {
      setDrag((d) => {
        if (!d) return d;
        if (d.kind === 'scrub') {
          props.onSeek(Math.min(Math.round(span), frameAt(e.clientX)));
          return d;
        }
        if (d.kind === 'move') return { ...d, f: frameAt(e.clientX), moved: d.moved || Math.abs(e.clientX - d.x0) > 4 };
        const p = draft.pieces.find((x) => x.key === d.key)!;
        let v = d.orig + (e.clientX - d.x0) / ppf / fps;
        if (d.edge === 'in') v = Math.max(0, Math.min(p.out - 0.2, v));
        else {
          v = Math.max(p.in + 0.2, Math.min(maxOut(assetOf(p.media)), v));
          // snap the compound's end to the end of the gap
          const l = lay.find((x) => x.p.key === d.key)!;
          const endF = l.a + Math.round((v - p.in) * fps);
          if (Math.abs(X(endF) - X(slotLen)) < 8) v = p.in + (slotLen - l.a) / fps;
        }
        return { ...d, v: r2(v) };
      });
    };
    const up = () => {
      const d = dragRef.current;
      setDrag(null);
      if (!d) return;
      if (d.kind === 'trim' && d.v !== d.orig) onChange(editPieces(draft, draft.pieces.map((p) => (p.key === d.key ? { ...p, [d.edge]: d.v } : p))));
      if (d.kind === 'move' && d.moved) {
        const moving = draft.pieces.filter((p) => d.keys.includes(p.key));
        const rest = draft.pieces.filter((p) => !d.keys.includes(p.key));
        let acc = 0;
        let idx = rest.length;
        for (let i = 0; i < rest.length; i++) {
          const len = piecesFrames(rest[i], fps);
          if (d.f < acc + len / 2) {
            idx = i;
            break;
          }
          acc += len;
        }
        const next = [...rest.slice(0, idx), ...moving, ...rest.slice(idx)];
        if (next.map((p) => p.key).join() !== draft.pieces.map((p) => p.key).join()) onChange(editPieces(draft, next));
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag?.kind, ppf, draft]);

  // ---- keys
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input,textarea,select,[contenteditable]')) return;
      const k = e.key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;
      if (mod && k === 'z') e.shiftKey ? redo() : undo();
      else if (mod && k === 'y') redo();
      else if (mod && k === 'c') copy();
      else if (mod && k === 'v') paste();
      else if (mod && k === 'a') setSel(draft.pieces.map((p) => p.key));
      else if (mod || e.altKey) return;
      else if (k === ' ') props.onTogglePlay();
      else if (k === 's') split();
      else if (k === 'delete' || k === 'backspace') del();
      else if (k === 'arrowleft' || k === 'arrowright') props.onSeek(Math.max(0, frame + (k === 'arrowleft' ? -1 : 1) * (e.shiftKey ? fps : 1)));
      else if (k === 'home') props.onSeek(0);
      else if (k === 'end') props.onSeek(total);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });

  const pick = (key: string, e: React.MouseEvent) => {
    if (e.ctrlKey || e.metaKey) setSel(sel.includes(key) ? sel.filter((x) => x !== key) : [...sel, key]);
    else if (e.shiftKey && sel.length) {
      const order = draft.pieces.map((p) => p.key);
      const a = order.indexOf(sel[0]);
      const b = order.indexOf(key);
      setSel(order.slice(Math.min(a, b), Math.max(a, b) + 1));
    } else setSel([key]);
  };

  const step = [0.25, 0.5, 1, 2, 5, 10, 30].find((x) => x * fps * ppf >= 60) ?? 30;
  const ticks: number[] = [];
  for (let s = 0; s <= span / fps; s += step) ticks.push(s);
  const insertLine = (() => {
    if (drag?.kind !== 'move' || !drag.moved) return null;
    const rest = lay.filter((l) => !drag.keys.includes(l.p.key));
    const before = rest.filter((l) => (l.a + l.b) / 2 < drag.f);
    return before.length ? before[before.length - 1].b : 0;
  })();
  const diffCls = Math.abs(diff) < 1 ? 'text-ok' : diff < 0 ? 'text-warn' : 'text-danger';
  const sec = (f: number) => `${(f / fps).toFixed(2)}s`;

  return (
    <div className="flex flex-col h-full min-h-0 select-none">
      <div className="flex items-center gap-2 px-2 h-9 border-b border-line text-[11px] shrink-0">
        <button className="btn btn-sm" onClick={props.onCancel} title={t.cancelHint}>
          <Icon name="back" /> {t.main}
        </button>
        <span className="text-faint">›</span>
        <span className="chip border-accent text-ink whitespace-nowrap">
          <Icon name="compound" /> {t.title} · {formatTimecode(draft.slot.startFrame / fps, 1)}–{formatTimecode(draft.slot.endFrame / fps, 1)}
        </span>
        <span className="flex-1" />
        <span className="tc whitespace-nowrap text-[12px]">
          {t.gap} <b className="text-ink">{sec(slotLen)}</b>
          <span className="text-faint mx-1.5">|</span>
          {t.cut} <b className="text-ink">{sec(total)}</b>
          <span className="text-faint mx-1.5">|</span>
          <b className={diffCls}>{Math.abs(diff) < 1 ? t.exact : diff < 0 ? t.short(sec(-diff)) : t.over(sec(diff))}</b>
        </span>
        <span className="relative w-24 h-1.5 bg-line overflow-hidden" title={`${Math.round((100 * total) / Math.max(1, slotLen))}%`}>
          <span className={`absolute left-0 top-0 bottom-0 ${Math.abs(diff) < 1 ? 'bg-ok' : diff < 0 ? 'bg-warn' : 'bg-danger'}`} style={{ width: `${Math.min(100, (100 * total) / Math.max(1, slotLen))}%` }} />
        </span>
        <button className="btn btn-sm" onClick={props.onCancel}>
          {t.cancel}
        </button>
        <button className="btn btn-sm btn-primary whitespace-nowrap" disabled={!draft.pieces.length || props.busy} onClick={props.onCommit}>
          <Icon name="check" /> {t.commit}
        </button>
      </div>
      <div className="flex items-center gap-1.5 px-2 h-9 border-b border-line text-[11px] shrink-0">
        <button className="btn btn-sm" onClick={split} title="S">
          <Icon name="split" /> {t.split}
        </button>
        <button className="btn btn-sm" disabled={!sel.length} onClick={del} title="Delete">
          <Icon name="close" /> {t.del}
        </button>
        <button className="btn btn-sm" disabled={!sel.length} onClick={copy} title="Ctrl+C">
          <Icon name="copy" /> {t.copy}
        </button>
        <button className="btn btn-sm" disabled={!props.clipboard.get()?.length} onClick={paste} title="Ctrl+V">
          <Icon name="paste" /> {t.paste}
        </button>
        <button className="btn btn-sm" disabled={!draft.past.length} onClick={undo} title="Ctrl+Z">
          <Icon name="undo" />
        </button>
        <button className="btn btn-sm" disabled={!draft.future.length} onClick={redo} title="Ctrl+Shift+Z">
          <Icon name="redo" />
        </button>
        <span className="w-px h-5 bg-line mx-1" />
        <button className="btn btn-sm" disabled={!draft.pieces.length || Math.abs(diff) < 1} onClick={fillGap} title={t.fitHint}>
          <Icon name="fill" /> {t.fit}
        </button>
        <span className="flex-1" />
        <span className="text-faint truncate hidden xl:inline">{t.keys}</span>
        <span className="tc text-ink ml-2 whitespace-nowrap">
          {formatTimecode(frame / fps, 2)} <span className="text-faint">/ {formatTimecode(slotLen / fps, 2)}</span>
        </span>
      </div>
      <div className="flex-1 min-h-0 flex">
        <div className="shrink-0 border-r border-line text-[10px] text-mute" style={{ width: HEAD }}>
          <div style={{ height: 22 }} />
          <div className="px-2 flex items-center border-t border-line h-[58px]">{t.trackV}</div>
          <div className="px-2 flex items-center border-t border-line h-[30px]">{t.trackSub}</div>
          <div className="px-2 flex items-center border-t border-line h-[34px]">{t.trackVoice}</div>
        </div>
        <div
          ref={scroller}
          className="flex-1 min-w-0 overflow-x-auto overflow-y-hidden"
          onWheel={(e) => {
            if (!e.ctrlKey) return;
            e.preventDefault();
            setZoom((z) => Math.max(1, Math.min(40, z * (e.deltaY < 0 ? 1.15 : 1 / 1.15))));
          }}
        >
          <div ref={content} className="relative" style={{ width: X(span) + 40 }}>
            <div
              className="relative h-[22px] bg-panel2 cursor-text"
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
            {/* the gap to fill: its end is the reference for the cut */}
            <div className="absolute top-[22px] bottom-0 bg-accent/5 pointer-events-none" style={{ left: 0, width: X(slotLen) }} />
            <div className="absolute top-0 bottom-0 w-0 border-l-2 border-dashed border-accent pointer-events-none z-20" style={{ left: X(slotLen) }}>
              <span className="absolute top-0 left-1 text-[9px] text-accent whitespace-nowrap bg-bg/80 px-1">{t.gapEnd(sec(slotLen))}</span>
            </div>
            {total > slotLen && <div className="absolute top-[22px] h-[58px] pointer-events-none z-[4]" style={{ left: X(slotLen), width: X(total - slotLen), background: 'repeating-linear-gradient(45deg, rgba(220,80,70,.28) 0 6px, transparent 6px 12px)' }} />}
            <div
              className="relative h-[58px] border-t border-line"
              onDragOver={(e) => e.dataTransfer.types.includes(ASSET_MIME) && e.preventDefault()}
              onDrop={(e) => {
                const raw = e.dataTransfer.getData(ASSET_MIME);
                if (!raw) return;
                e.preventDefault();
                const a = JSON.parse(raw) as AssetDrag;
                const rest = Math.max(0.5, (slotLen - total) / fps);
                const from = a.still ? 0 : (a.in ?? 0);
                const len = a.out !== undefined ? a.out - from : a.still ? Math.min(3, rest) : Math.min(a.duration - from, rest > 0.5 ? rest : 3);
                const { draft: d, end } = insertAt(draft, [{ key: pieceKey(), media: a.id, in: r2(from), out: r2(from + Math.max(0.2, len)), fit: a.screen ? 'contain' : undefined }], frameAt(e.clientX), fps);
                onChange(d);
                props.onSeek(end);
              }}
            >
              {!lay.length && <div className="absolute inset-0 grid place-items-center text-[10px] text-faint pointer-events-none">{t.empty}</div>}
              {lay.map(({ p, a, b }, i) => {
                const asset = assetOf(p.media);
                const moving = drag?.kind === 'move' && drag.moved && drag.keys.includes(p.key);
                return (
                  <div
                    key={p.key}
                    className={`absolute top-1 bottom-1 overflow-hidden border text-[10px] leading-tight px-1.5 py-0.5 cursor-grab ${i % 2 ? 'bg-[#3f6b55]' : 'bg-[#46735c]'} ${sel.includes(p.key) ? 'border-accent ring-2 ring-accent z-[5]' : 'border-black/40'} ${moving ? 'opacity-40' : ''}`}
                    style={{ left: X(a), width: Math.max(2, X(b - a)) }}
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      const keys = sel.includes(p.key) ? sel : [p.key];
                      setDrag({ kind: 'move', keys, x0: e.clientX, f: frameAt(e.clientX), moved: false });
                    }}
                    onClick={(e) => pick(p.key, e)}
                    onDoubleClick={() => props.onSeek(a)}
                    title={`${asset?.originalName ?? p.media}  ${p.in.toFixed(2)}–${p.out.toFixed(2)}s`}
                  >
                    {(['in', 'out'] as const).map((edge) => (
                      <span
                        key={edge}
                        className={`absolute top-0 bottom-0 w-[7px] ${edge === 'in' ? 'left-0' : 'right-0'} cursor-ew-resize z-10 hover:bg-accent/60`}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          e.preventDefault();
                          setDrag({ kind: 'trim', key: p.key, edge, x0: e.clientX, orig: p[edge], v: p[edge] });
                        }}
                      />
                    ))}
                    {asset?.posterPath && <img src={fileUrl(projectId, asset.posterPath)} className="absolute inset-0 w-full h-full object-cover opacity-35 pointer-events-none" />}
                    <div className="relative truncate text-ink">{asset?.originalName ?? p.media}</div>
                    <div className="relative truncate text-mute tc">
                      {p.in.toFixed(1)}–{p.out.toFixed(1)}s · {sec(b - a)}
                    </div>
                  </div>
                );
              })}
              {insertLine !== null && <div className="absolute -top-1 -bottom-1 w-1 bg-ok z-20 pointer-events-none" style={{ left: X(insertLine) - 2 }} />}
            </div>
            <div className="relative h-[30px] border-t border-line">
              {props.captions.map((c) => (
                <div key={c.id} className="absolute top-1 bottom-1 overflow-hidden bg-panel2 border border-line2 text-[10px] text-ink px-1 truncate" style={{ left: X(c.startFrame), width: Math.max(2, X(c.endFrame - c.startFrame)) }} title={c.text} onDoubleClick={() => props.onSeek(c.startFrame)}>
                  {c.text}
                </div>
              ))}
            </div>
            <div className="relative h-[34px] border-t border-line">
              {props.voice.map((v, i) => (
                <div key={i} className="absolute top-0.5 bottom-0.5 bg-[#24302a] border border-black/40 overflow-hidden" style={{ left: X(v.from), width: Math.max(1, X(v.to - v.from)) }}>
                  <Waveform projectId={projectId} path={v.peaksPath} className="w-full h-full" color="#6f9a7f" range={[v.srcA, v.srcB]} />
                </div>
              ))}
            </div>
            <div className="absolute top-0 bottom-0 w-px bg-accent pointer-events-none z-30" style={{ left: X(frame) }}>
              <span className="absolute -left-[5px] top-0 w-[11px] h-[10px] bg-accent" style={{ clipPath: 'polygon(0 0,100% 0,50% 100%)' }} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
