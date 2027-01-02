import { useEffect, useRef, useState } from 'react';
import { formatTimecode, type Asset, type Shot, type TimelineOp } from '@aiclip/core';
import { fileUrl } from '../../api';
import { zh } from '../../i18n/zh';
import { ASSET_MIME, type AssetDrag } from './TimelineEditor';
import { Icon } from '../Icon';

const t = zh.post;
const r2 = (x: number) => Math.round(x * 100) / 100;

/**
 * Source monitor (源监视器): play / scrub one clip of the bin, mark a piece with In / Out (I / O keys, or a
 * described moment), then fill the slot selected on V2 with it, put it at the playhead, or drag it onto V2.
 * This is the manual fallback where the auto B-roll could not find a fitting picture.
 */
export function SourceMonitor(props: { projectId: string; asset: Asset; fps: number; frame: number; duration: number; target: Shot | null; onOp: (op: TimelineOp) => Promise<unknown>; onDone?: () => void; onAdd?: (p: { media: string; in: number; out: number; fit?: 'cover' | 'contain' }) => void; gapLeft?: number }) {
  const { asset: a, fps } = props;
  const still = ['image', 'screenshot'].includes(a.kind) || !a.probe.hasVideo || a.probe.duration < 0.3;
  const dur = still ? 0 : a.probe.duration;
  const screen = a.kind === 'screenshot' || /录屏|屏幕|screen|截图|界面|演示/i.test(a.originalName);
  const video = useRef<HTMLVideoElement>(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [mIn, setIn] = useState<number | null>(null);
  const [mOut, setOut] = useState<number | null>(null);
  const hover = useRef(false);

  useEffect(() => {
    setIn(null);
    setOut(null);
    setTime(0);
  }, [a.id]);

  const seek = (x: number) => {
    const v = Math.max(0, Math.min(dur, x));
    setTime(v);
    if (video.current) video.current.currentTime = v;
  };
  const markIn = () => {
    setIn(r2(time));
    if (mOut !== null && mOut <= time) setOut(null);
  };
  const markOut = () => {
    if (mIn !== null && time <= mIn) return;
    setOut(r2(time));
  };
  // I / O / space / arrows while the pointer is over the monitor (the timeline keeps its own keys otherwise)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!hover.current || still) return;
      if ((e.target as HTMLElement).closest('input,textarea,select,[contenteditable]')) return;
      const k = e.key.toLowerCase();
      if (k === 'i') markIn();
      else if (k === 'o') markOut();
      else if (k === ' ') {
        if (video.current?.paused) void video.current.play();
        else video.current?.pause();
      } else if (k === 'arrowleft' || k === 'arrowright') seek(time + (k === 'arrowleft' ? -1 : 1) / (e.shiftKey ? 1 : fps));
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  });

  const from = still ? 0 : (mIn ?? time);
  const pieceSec = still ? null : mOut !== null ? mOut - from : null;
  const params = still ? { move: 'push-in' } : { mediaStart: r2(from), move: 'none', ...(screen ? { fit: 'contain' } : {}) };
  const slot = props.target;
  const slotLen = slot ? slot.endFrame - slot.startFrame : 0;
  const mediaLen = Math.round((pieceSec ?? (still ? Infinity : dur - from)) * fps);
  // a sliver of the slot left over (under ~0.3 s) is covered too, when the clip has the frames
  const canStretch = still || Math.round((dur - from) * fps) >= slotLen;
  const fillLen = slot ? Math.max(1, slotLen - mediaLen < 8 && canStretch ? slotLen : Math.min(slotLen, mediaLen)) : 0;
  const placeLen = Math.max(1, Math.round((pieceSec ?? (still ? 3 : Math.min(5, dur - from))) * fps));
  const drag: AssetDrag = { id: a.id, duration: a.probe.duration, still, in: still ? undefined : from, out: still || mOut === null ? undefined : mOut, screen };
  const pct = (x: number) => `${(100 * x) / Math.max(0.01, dur)}%`;

  return (
    <div className="panel bg-panel2 p-2 space-y-2" onMouseEnter={() => (hover.current = true)} onMouseLeave={() => (hover.current = false)}>
      <div className="flex items-center gap-2">
        <span className="label !mb-0">{t.source}</span>
        <span className="text-[10px] text-mute truncate flex-1" title={a.originalName}>
          {a.originalName}
        </span>
      </div>
      <div className="aspect-video bg-black relative">
        {still ? (
          <img src={fileUrl(props.projectId, a.path)} className="w-full h-full object-contain" />
        ) : (
          <video
            ref={video}
            src={fileUrl(props.projectId, a.proxyPath ?? a.path)}
            className="w-full h-full object-contain"
            muted
            preload="auto"
            onTimeUpdate={(e) => {
              const v = e.currentTarget.currentTime;
              setTime(v);
              if (mOut !== null && mIn !== null && v >= mOut && !e.currentTarget.paused) e.currentTarget.pause();
            }}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
          />
        )}
      </div>
      {!still && (
        <>
          <div
            className="relative h-5 bg-bg border border-line cursor-pointer"
            onPointerDown={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              const at = (x: number) => ((x - r.left) / r.width) * dur;
              seek(at(e.clientX));
              const move = (ev: PointerEvent) => seek(at(ev.clientX));
              window.addEventListener('pointermove', move);
              window.addEventListener('pointerup', () => window.removeEventListener('pointermove', move), { once: true });
            }}
          >
            {(mIn !== null || mOut !== null) && <div className="absolute top-0 bottom-0 bg-accent/30" style={{ left: pct(mIn ?? 0), width: pct((mOut ?? dur) - (mIn ?? 0)) }} />}
            {a.analysis?.moments.map((m) => <span key={m.t} className={`absolute top-0 h-1.5 w-px ${m.flaw ? 'bg-danger' : 'bg-mute'}`} style={{ left: pct(m.t) }} />)}
            <div className="absolute top-0 bottom-0 w-px bg-accent" style={{ left: pct(time) }} />
          </div>
          <div className="flex items-center gap-1.5 text-[11px] flex-wrap">
            <button className="btn btn-sm" onClick={() => (playing ? video.current?.pause() : void video.current?.play())}>
              <Icon name={playing ? 'pause' : 'play'} />
            </button>
            <span className="tc text-ink">{formatTimecode(time, 2)}</span>
            <span className="tc text-faint">/ {formatTimecode(dur, 1)}</span>
            <span className="flex-1" />
            <button className="btn btn-sm" onClick={markIn} title="I">
              {t.markIn} {mIn !== null ? formatTimecode(mIn, 1) : ''}
            </button>
            <button className="btn btn-sm" onClick={markOut} title="O">
              {t.markOut} {mOut !== null ? formatTimecode(mOut, 1) : ''}
            </button>
            {(mIn !== null || mOut !== null) && (
              <button className="text-faint hover:text-ink" onClick={() => (setIn(null), setOut(null))}>
                {t.clearMarks}
              </button>
            )}
          </div>
          {a.analysis?.moments.length ? (
            <div className="max-h-24 overflow-auto text-[10px] space-y-0.5 border-t border-line pt-1">
              {a.analysis.moments.map((m) => (
                <button key={m.t} className={`block w-full text-left truncate hover:text-ink ${m.flaw ? 'text-danger/80' : 'text-mute'}`} onClick={() => seek(m.t)} title={m.text}>
                  <span className="tc text-faint mr-1">{formatTimecode(m.t, 1)}</span>
                  {m.text}
                  {m.flaw ? ` 〔${m.flaw}〕` : ''}
                </button>
              ))}
            </div>
          ) : null}
        </>
      )}
      {props.onAdd && (
        <div className="flex items-center gap-2 flex-wrap border-t border-line pt-2">
          <button
            className="btn btn-sm btn-primary"
            onClick={() => {
              const left = props.gapLeft && props.gapLeft > 0.3 ? props.gapLeft : 3;
              const len = pieceSec ?? (still ? left : Math.min(dur - from, left));
              props.onAdd!({ media: a.id, in: r2(from), out: r2(from + Math.max(0.2, len)), ...(screen ? { fit: 'contain' as const } : {}) });
            }}
          >
            <Icon name="plus" /> {t.addToCompound}
            {pieceSec !== null ? ` (${pieceSec.toFixed(1)}s)` : ''}
          </button>
          <span className="text-[10px] text-faint">{props.gapLeft && props.gapLeft > 0.05 ? zh.post.compound.short(`${props.gapLeft.toFixed(2)}s`) : zh.post.compound.exact}</span>
        </div>
      )}
      <div className={`flex items-center gap-1.5 flex-wrap border-t border-line pt-2 ${props.onAdd ? 'hidden' : ''}`}>
        <button
          className="btn btn-sm btn-primary"
          disabled={!slot || slot.locked}
          title={t.fillSlotHint}
          onClick={() => slot && void props.onOp({ op: 'placeMedia', assetId: a.id, startFrame: slot.startFrame, endFrame: slot.startFrame + fillLen, params, note: '手动选段填入' }).then(props.onDone)}
        >
          {t.fillSlot(slot ? `${(fillLen / fps).toFixed(1)}s` : '先选 V2 上的一段')}
        </button>
        <button className="btn btn-sm" disabled={props.frame >= props.duration} onClick={() => void props.onOp({ op: 'placeMedia', assetId: a.id, startFrame: props.frame, endFrame: Math.min(props.duration, props.frame + placeLen), params, note: '手动选段填入' })}>
          {t.placeRange} {formatTimecode(props.frame / fps)}
        </button>
        <span
          draggable
          className="btn btn-sm cursor-grab"
          onDragStart={(e) => {
            e.dataTransfer.setData(ASSET_MIME, JSON.stringify(drag));
            e.dataTransfer.effectAllowed = 'copy';
          }}
        >
          <Icon name="grip" /> {t.dragRange}
        </span>
      </div>
      {!slot && <div className="text-[10px] text-faint">{t.sourceHint}</div>}
    </div>
  );
}
