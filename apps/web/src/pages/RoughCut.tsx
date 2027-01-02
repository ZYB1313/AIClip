import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatTimecode, normalizeOrder, type Caption, type CutItem, type RoughcutPlan, type Segment, type Timeline, type Transcript, type Word } from '@aiclip/core';
import { api, fileUrl, isActive, latestJob, useProject, useProjectEvents } from '../api';
import { JobLine } from '../components/Jobs';
import { Waveform } from '../components/Waveform';
import { zh } from '../i18n/zh';
import { ask, useUi } from '../store';
import { TranscriptionSettings } from '../components/TranscriptionSettings';
import { Icon } from '../components/Icon';

const t = zh.roughcut;

interface RoughcutData {
  plan: RoughcutPlan | null;
  timeline: Timeline | null;
  captions: { captions: Caption[] } | null;
  preview: { timeline: Timeline; captions: Caption[] } | null;
}

interface PlayClip {
  assetId: string;
  srcIn: number;
  srcOut: number;
  tlStart: number;
  tlEnd: number;
}

const mid = (w: Word) => (w.start + w.end) / 2;

export function RoughCut() {
  const { id } = useParams() as { id: string };
  const qc = useQueryClient();
  const notify = useUi((s) => s.notify);
  const { data: proj } = useProject(id);
  const rcKey = ['roughcut', id];
  const trKey = ['transcript', id];
  const { data: rc } = useQuery({ queryKey: rcKey, queryFn: () => api<RoughcutData>('GET', `/api/projects/${id}/roughcut`) });
  const { data: tr } = useQuery({ queryKey: trKey, queryFn: () => api<{ transcript: Transcript | null }>('GET', `/api/projects/${id}/transcript`) });
  useProjectEvents(id, undefined, [rcKey, trKey]);

  const project = proj?.project;
  const locked = Boolean(project?.gates.roughcutLocked);
  const arolls = useMemo(() => (proj?.assets ?? []).filter((a) => a.kind === 'aroll').sort((a, b) => a.order - b.order), [proj?.assets]);
  const transcript = tr?.transcript ?? null;
  const plan = rc?.plan ?? null;
  const tl = locked && rc?.timeline ? rc.timeline : (rc?.preview?.timeline ?? null);
  const captions = locked && rc?.captions ? rc.captions.captions : (rc?.preview?.captions ?? []);
  const fps = tl?.fps ?? project?.fps ?? 30;

  const [mode, setMode] = useState<'raw' | 'cut'>('cut');
  const [assetId, setAssetId] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [instruction, setInstruction] = useState('');
  const [now, setNow] = useState(0); // source seconds of the current asset
  const video = useRef<HTMLVideoElement>(null);
  const transcriptBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!assetId && arolls[0]) setAssetId(arolls[0].id);
  }, [arolls, assetId]);
  const asset = arolls.find((a) => a.id === assetId) ?? arolls[0];

  const clips: PlayClip[] = useMemo(
    () => (tl?.tracks.find((x) => x.id === 'a_roll')?.clips ?? []).map((c) => ({ assetId: c.assetId, srcIn: c.srcInFrame / fps, srcOut: c.srcOutFrame / fps, tlStart: c.tlStartFrame / fps, tlEnd: c.tlEndFrame / fps })),
    [tl, fps],
  );

  // ---- playback in "cut" mode follows the timeline clip by clip (handles reordered and repeated sentences)
  const clipIdx = useRef(-1);
  const resume = useRef<{ t: number; play: boolean } | null>(null);
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const v = video.current;
      if (v && asset) {
        setNow(v.currentTime);
        if (mode === 'cut' && !v.paused && clips.length && !resume.current) {
          const cur = v.currentTime;
          let i = clipIdx.current;
          const c = clips[i];
          const valid = c && c.assetId === asset.id && cur >= c.srcIn - 0.08 && cur < c.srcOut + 0.08;
          if (!valid) {
            i = clips.findIndex((x) => x.assetId === asset.id && cur >= x.srcIn - 0.02 && cur < x.srcOut);
            if (i < 0) {
              i = clips.findIndex((x) => x.assetId === asset.id && x.srcIn > cur);
              if (i >= 0) v.currentTime = clips[i].srcIn;
              else v.pause();
            }
            clipIdx.current = i;
          } else if (cur >= c.srcOut - 0.01) {
            const n = clips[i + 1];
            if (!n) v.pause();
            else {
              clipIdx.current = i + 1;
              if (n.assetId !== asset.id) {
                resume.current = { t: n.srcIn, play: true };
                setAssetId(n.assetId);
              } else v.currentTime = n.srcIn;
            }
          }
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [mode, clips, asset, arolls]);

  const seek = (sec: number, aid = asset?.id, clipHint = -1) => {
    clipIdx.current = clipHint;
    if (aid && aid !== asset?.id) {
      resume.current = { t: Math.max(0, sec), play: false };
      setAssetId(aid);
      return;
    }
    requestAnimationFrame(() => {
      if (video.current) video.current.currentTime = Math.max(0, sec);
    });
  };
  const onLoaded = () => {
    const v = video.current;
    const r = resume.current;
    if (!v || !r) return;
    v.currentTime = r.t;
    resume.current = null;
    if (r.play) void v.play().catch(() => undefined);
  };

  const tlNow = useMemo(() => {
    const c = clips.find((x) => x.assetId === asset?.id && now >= x.srcIn && now <= x.srcOut);
    return c ? c.tlStart + (now - c.srcIn) : null;
  }, [clips, now, asset]);

  // ---- edits
  const edit = useCallback(
    async (body: object) => {
      try {
        const res = await api<{ plan: RoughcutPlan; preview: RoughcutData['preview'] }>('PUT', `/api/projects/${id}/roughcut`, body);
        qc.setQueryData(rcKey, (old: RoughcutData | undefined) => ({ ...(old as RoughcutData), plan: res.plan, preview: res.preview }));
      } catch (e) {
        notify((e as Error).message, 'error');
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [id],
  );

  const start = async (path: string, body: object = {}) => {
    try {
      await api('POST', `/api/projects/${id}${path}`, body);
      void qc.invalidateQueries({ queryKey: ['project', id] });
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  };

  const allWords = useMemo(() => (transcript?.segments ?? []).flatMap((s) => s.words.map((w) => ({ w, seg: s }))), [transcript]);
  const itemFor = useCallback(
    (seg: Segment, w: Word): CutItem | undefined => plan?.items.find((i) => i.kind !== 'pause' && i.assetId === seg.assetId && mid(w) >= i.start && mid(w) <= i.end && i.decision !== 'rejected') ??
      plan?.items.find((i) => i.kind !== 'pause' && i.assetId === seg.assetId && mid(w) >= i.start && mid(w) <= i.end),
    [plan],
  );

  const selectionRange = () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !transcriptBox.current?.contains(sel.anchorNode)) return null;
    const idOf = (n: Node | null) => (n instanceof Element ? n : n?.parentElement)?.closest('[data-wid]')?.getAttribute('data-wid');
    const a = idOf(sel.anchorNode);
    const b = idOf(sel.focusNode);
    if (!a || !b) return null;
    let ia = allWords.findIndex((x) => x.w.id === a);
    let ib = allWords.findIndex((x) => x.w.id === b);
    if (ia > ib) [ia, ib] = [ib, ia];
    const words = allWords.slice(ia, ib + 1);
    const byAsset = new Map<string, typeof words>();
    for (const x of words) byAsset.set(x.seg.assetId, [...(byAsset.get(x.seg.assetId) ?? []), x]);
    return [...byAsset.entries()].map(([aid, ws]) => ({ assetId: aid, start: ws[0].w.start, end: ws[ws.length - 1].w.end, text: ws.map((x) => x.w.text).join('') }));
  };

  const deleteSelection = () => {
    const r = selectionRange();
    if (!r || locked) return;
    void edit({ addManual: r });
    window.getSelection()?.removeAllRanges();
  };
  const restoreSelection = () => {
    const r = selectionRange();
    if (!r || !plan || locked) return;
    const hit = plan.items.filter((i) => r.some((x) => x.assetId === i.assetId && i.start < x.end && x.start < i.end));
    void edit({ remove: hit.filter((i) => i.kind === 'manual').map((i) => i.id), decisions: hit.filter((i) => i.kind !== 'manual').map((i) => ({ id: i.id, decision: 'rejected' })) });
    window.getSelection()?.removeAllRanges();
  };

  // ---- sentence arrangement (split / reorder / hook)
  const segments = transcript?.segments ?? [];
  const arrangement = plan?.arrangement;
  const order = useMemo(() => (arrangement?.order.length ? normalizeOrder(segments, arrangement.order) : segments.map((x) => x.id)), [arrangement, segments]);
  const hooks = arrangement?.hooks ?? [];
  const rows = useMemo(() => {
    const seen = new Map<string, number>();
    return order.map((sid, k) => {
      const nth = seen.get(sid) ?? 0;
      seen.set(sid, nth + 1);
      return { seg: segments.find((x) => x.id === sid)!, k, nth, hook: k < hooks.length && hooks[k] === sid };
    }).filter((r) => r.seg);
  }, [order, segments, hooks]);
  const arrange = (next: string[], nextHooks: string[], note = '手动调整') => void edit({ arrangement: { order: next, hooks: nextHooks.filter((h, i) => next[i] === h), note } });
  const hookCount = rows.filter((r) => r.hook).length;
  const moveRow = (k: number, to: number) => {
    if (to < hookCount && k >= hookCount) to = hookCount; // hooks stay on top
    if (to < 0 || to >= order.length) return;
    const next = order.slice();
    const [x] = next.splice(k, 1);
    next.splice(to, 0, x);
    arrange(next, hooks.slice(0, hookCount));
  };
  const toFront = (k: number) => {
    const next = order.slice();
    const [x] = next.splice(k, 1);
    next.splice(hookCount, 0, x);
    arrange(next, hooks.slice(0, hookCount));
  };
  const copyFront = (sid: string) => arrange([sid, ...order], [sid, ...hooks.slice(0, hookCount)], '手动爆点前置');
  const removeRow = (k: number) => {
    const next = order.filter((_, i) => i !== k);
    arrange(next, hooks.slice(0, hookCount).filter((_, i) => i !== k));
  };
  /** first timeline clip of the nth appearance of a segment */
  const clipOf = (seg: Segment, nth: number) => {
    const idx = clips.map((c, i) => (c.assetId === seg.assetId && c.srcOut > seg.start && c.srcIn < seg.end ? i : -1)).filter((i) => i >= 0);
    const groups: number[][] = [];
    for (const i of idx) {
      const g = groups[groups.length - 1];
      if (g && i === g[g.length - 1] + 1) g.push(i);
      else groups.push([i]);
    }
    return groups[nth]?.[0] ?? -1;
  };
  const PACES = {
    tight: { handleMs: 60, pauseKeepMs: 180, maxGapMs: 350 },
    normal: { handleMs: 80, pauseKeepMs: 300, maxGapMs: 800 },
    relaxed: { handleMs: 120, pauseKeepMs: 450, maxGapMs: 0 },
  } as const;
  const paceNow = plan ? (Object.entries(PACES).find(([, v]) => v.handleMs === plan.settings.handleMs && v.pauseKeepMs === plan.settings.pauseKeepMs && v.maxGapMs === (plan.settings.maxGapMs ?? 0))?.[0] ?? '') : '';

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input,textarea,select')) return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectionRange()) {
          e.preventDefault();
          deleteSelection();
        }
      } else if (e.key === ' ') {
        e.preventDefault();
        const v = video.current;
        if (v) (v.paused ? v.play() : v.pause())?.catch?.(() => undefined);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const pendingItems = plan?.items.filter((i) => i.decision === 'pending') ?? [];
  const reviewNext = () => {
    const next = pendingItems.find((i) => i.id !== selected) ?? pendingItems[0];
    if (!next) return;
    setSelected(next.id);
    seek(Math.max(0, next.start - 1), next.assetId);
    document.getElementById(`w-${next.id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };

  const lock = async () => {
    if (pendingItems.length && !(await ask(`${t.forceLock}（${pendingItems.length}）`))) return;
    await start('/roughcut/apply', { force: pendingItems.length > 0 });
  };

  const jobs = proj?.jobs;
  const jTranscribe = latestJob(jobs, 'transcribe');
  const jPlan = latestJob(jobs, 'roughcut_plan');
  const jIngest = latestJob(jobs, 'ingest');
  const jApply = latestJob(jobs, 'roughcut_apply');
  const jArrange = latestJob(jobs, 'roughcut_arrange');
  const jExport = latestJob(jobs, 'roughcut_export');
  const sel = plan?.items.find((i) => i.id === selected);
  const durRaw = arolls.reduce((s, a) => s + a.probe.duration, 0);
  const durCut = tl ? tl.durationFrames / fps : 0;

  if (!project) return <div className="p-6 text-mute">{zh.common.loading}</div>;

  return (
    <div className="h-full grid gap-3 p-3" style={{ gridTemplateColumns: 'minmax(280px, 1fr) minmax(340px, 1.3fr) 280px', gridTemplateRows: 'auto 1fr 150px' }}>
      {/* toolbar */}
      <div className="col-span-3 flex flex-wrap items-center gap-2">
        <h1 className="h-title text-base mr-2">{t.title}</h1>
        <span className="chip">
          {t.duration} {formatTimecode(durRaw)} → <b className="text-ink">{formatTimecode(durCut)}</b>
        </span>
        {plan && (
          <span className="chip">
            {t.pending} {pendingItems.length}
          </span>
        )}
        {locked && <span className="chip border-ok text-ok">{t.locked} {rc?.timeline?.version}</span>}
        <span className="flex-1" />
        {!locked && plan && (
          <>
            <button className="btn" onClick={() => void edit({ bulk: { colors: ['red'], decision: 'accepted' } })}>
              {t.acceptAll}
            </button>
            <button className="btn" onClick={() => void edit({ bulk: { colors: ['yellow'], decision: 'rejected' } })}>
              {t.rejectYellow}
            </button>
            <button className="btn" disabled={!pendingItems.length} onClick={reviewNext}>
              {t.reviewOne}
            </button>
            <button className="btn btn-primary" disabled={isActive(jApply)} onClick={lock}>
              {t.lock}
            </button>
          </>
        )}
        {locked && (
          <button className="btn" onClick={async () => (await ask('解锁后再次锁定会按逐字稿重新生成时间线，在「动画 / 特效 / 字幕」里对时间线做的手动修改会被替换（旧版本留档）。继续解锁？', { ok: t.unlock })) && void start('/roughcut/unlock')}>
            {t.unlock}
          </button>
        )}
        {locked && (
          <Link className="btn btn-accent" to={`/p/${id}/edit/motion`}>
            下一步：动画 →
          </Link>
        )}
        <button className="btn" disabled={!tl || isActive(jExport)} onClick={() => void start('/roughcut/export', { quality: 'draft' })}>
          {t.exportDraft}
        </button>
        <button className="btn btn-accent" disabled={!tl || isActive(jExport)} onClick={() => void start('/roughcut/export', { quality: 'full' })}>
          {t.export}
        </button>
      </div>

      {/* transcript */}
      <section className="panel flex flex-col min-h-0">
        <div className="px-3 h-9 flex items-center gap-2 border-b border-line">
          <span className="h-title">{t.transcript}</span>
          {transcript?.source.mock && <span className="chip border-warn text-warn">{zh.common.mockBadge} · {transcript.source.model}</span>}
          <span className="flex-1" />
          <span className="text-[11px] text-mute">
            <span className="text-accent">■</span> {t.legendRed} <span className="text-warn">■</span> {t.legendYellow} <span className="text-mute">■</span> {t.legendGray}
          </span>
        </div>
        <div className="px-3 py-1.5 text-[11px] text-mute border-b border-line flex items-center gap-2">
          {t.selectHint}
          <span className="flex-1" />
          <button className="btn btn-sm" disabled={locked} onMouseDown={(e) => e.preventDefault()} onClick={deleteSelection}>
            {t.deleteSel}
          </button>
          <button className="btn btn-sm" disabled={locked} onMouseDown={(e) => e.preventDefault()} onClick={restoreSelection}>
            {t.restoreSel}
          </button>
        </div>
        <div ref={transcriptBox} className="flex-1 overflow-auto p-3 leading-7 text-[14px] select-text">
          {!transcript && (
            <div className="text-mute space-y-2">
              <div>{arolls.length ? t.noTranscript : t.noVoice}</div>
              {!arolls.length && (
                <Link className="btn btn-sm" to={`/p/${id}/media`}>
                  {t.goTts}
                </Link>
              )}
            </div>
          )}
          {transcript && !plan && <div className="text-mute mb-3">{t.noPlan}</div>}
          {transcript && arrangement && (
            <div className="mb-2 px-2 py-1.5 text-[11px] border border-primary/40 bg-primary/5 flex items-center gap-2">
              <span className="chip border-primary text-primary">{t.arranged}</span>
              <span className="flex-1 text-mute truncate" title={arrangement.note}>
                {arrangement.note}
                {arrangement.source?.mock ? ` · ${zh.common.mockBadge}` : ''}
              </span>
              {!locked && (
                <button className="btn btn-sm" onClick={() => void edit({ arrangement: null })}>
                  {t.resetOrder}
                </button>
              )}
            </div>
          )}
          {transcript &&
            rows.map(({ seg, k, nth, hook }) => (
            <div key={`${seg.id}_${k}`} className={`group flex gap-3 py-1 hover:bg-panel2/40 rounded ${hook ? 'border-l-2 border-accent pl-1 bg-accent/5' : ''}`}>
              <button className="text-[11px] text-mute w-12 shrink-0 text-right pt-1 font-mono" onClick={() => seek(seg.start, seg.assetId, clipOf(seg, nth))}>
                {hook ? <span className="text-accent">{t.hookBadge}</span> : formatTimecode(seg.start, 0)}
              </button>
              <div className="flex-1 relative">
                {plan && !locked && (
                  <span className="absolute -top-1 right-0 hidden group-hover:flex gap-0.5 bg-panel border border-line px-1 z-10 text-[11px]">
                    {arrangement && (
                      <>
                        <button className="px-1 text-mute hover:text-ink" title={t.moveUp} onClick={() => moveRow(k, k - 1)}>
                          ↑
                        </button>
                        <button className="px-1 text-mute hover:text-ink" title={t.moveDown} onClick={() => moveRow(k, k + 1)}>
                          ↓
                        </button>
                      </>
                    )}
                    {!hook && (
                      <button className="px-1 text-mute hover:text-ink" title={t.toFront} onClick={() => toFront(k)}>
                        ⤒
                      </button>
                    )}
                    {!hook && (
                      <button className="px-1 text-mute hover:text-accent" title={t.copyFront} onClick={() => copyFront(seg.id)}>
                        ⧉
                      </button>
                    )}
                    {order.filter((x) => x === seg.id).length > 1 && (
                      <button className="px-1 text-mute hover:text-danger" title={t.removeOcc} onClick={() => removeRow(k)}>
                        <Icon name="close" size={11} />
                      </button>
                    )}
                  </span>
                )}
                {seg.words.map((w, wi) => {
                  const it = itemFor(seg, w);
                  const pause = plan?.items.find((i) => i.kind === 'pause' && i.assetId === seg.assetId && Math.abs(i.start - w.end) < 0.02);
                  const active = asset?.id === seg.assetId && now >= w.start && now < (seg.words[wi + 1]?.start ?? w.end);
                  let cls = '';
                  if (it?.decision === 'accepted') cls = 'line-through decoration-accent decoration-2 text-mute/60 bg-accent/10';
                  else if (it?.decision === 'pending') cls = it.color === 'red' ? 'bg-accent/25 underline decoration-accent' : it.color === 'yellow' ? 'bg-warn/25' : '';
                  else if (it?.decision === 'rejected') cls = 'underline decoration-dotted decoration-mute';
                  return (
                    <span key={w.id}>
                      <span
                        id={it && it.start === w.start ? `w-${it.id}` : undefined}
                        data-wid={w.id}
                        className={`cursor-pointer rounded-sm ${cls} ${active ? 'outline outline-1 outline-accent' : ''} ${it && it.id === selected ? 'ring-1 ring-ink' : ''}`}
                        onClick={() => {
                          if (window.getSelection()?.isCollapsed === false) return;
                          seek(w.start, seg.assetId, clipOf(seg, nth));
                          setSelected(it?.id ?? null);
                        }}
                      >
                        {w.text}
                      </span>
                      {pause && (
                        <button
                          className={`chip mx-1 align-middle ${pause.decision === 'accepted' ? 'border-accent text-accent line-through' : pause.color === 'red' ? 'border-accent text-accent' : ''} ${pause.id === selected ? 'ring-1 ring-ink' : ''}`}
                          onClick={() => {
                            setSelected(pause.id);
                            seek(pause.start - 0.5, seg.assetId);
                          }}
                        >
                          ⏸ {(pause.end - pause.start).toFixed(1)}s
                        </button>
                      )}
                      {/[a-zA-Z0-9]$/.test(w.text) && /^[a-zA-Z0-9]/.test(seg.words[wi + 1]?.text ?? '') ? ' ' : ''}
                    </span>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* player */}
      <section className="panel flex flex-col min-h-0">
        <div className="px-3 h-9 flex items-center gap-2 border-b border-line">
          <div className="flex border border-line2 rounded-sm overflow-hidden">
            {(['raw', 'cut'] as const).map((m) => (
              <button key={m} className={`px-3 h-7 text-xs ${mode === m ? 'bg-primary text-bg' : 'text-mute hover:text-ink'}`} onClick={() => setMode(m)}>
                {m === 'raw' ? t.raw : t.cut}
              </button>
            ))}
          </div>
          {arolls.length > 1 && (
            <select className="input w-48 h-7" value={asset?.id} onChange={(e) => setAssetId(e.target.value)}>
              {arolls.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.originalName}
                </option>
              ))}
            </select>
          )}
          <span className="flex-1" />
          <span className="font-mono text-xs text-mute">
            {mode === 'cut' && tlNow !== null ? `${formatTimecode(tlNow)} / ${formatTimecode(durCut)}` : `${formatTimecode(now)} / ${formatTimecode(asset?.probe.duration ?? 0)}`}
          </span>
        </div>
        <div className="flex-1 min-h-0 bg-black flex items-center justify-center relative">
          {asset?.proxyPath ? (
            <video ref={video} key={asset.id} src={fileUrl(id, asset.proxyPath)} className="max-w-full max-h-full" controls preload="auto" onLoadedMetadata={onLoaded} />
          ) : (
            <div className="text-mute text-xs">{isActive(jIngest) ? `${zh.jobType.ingest}… ${Math.round((jIngest?.progress ?? 0) * 100)}%` : t.noTranscript}</div>
          )}
          {mode === 'cut' && tlNow !== null && (
            <div className="absolute bottom-14 left-0 right-0 text-center pointer-events-none">
              <span className="bg-black/65 px-2.5 py-0.5 text-[15px]">{captions.find((c) => tlNow * fps >= c.startFrame && tlNow * fps < c.endFrame)?.text}</span>
            </div>
          )}
        </div>
      </section>

      {/* crew */}
      <aside className="panel flex flex-col min-h-0 row-span-2">
        <div className="px-3 h-9 flex items-center border-b border-line">
          <span className="h-title">{t.crew}</span>
        </div>
        <div className="flex-1 overflow-auto p-3 space-y-3">
          <div>
            <JobLine job={jIngest} />
            <JobLine job={jTranscribe} />
            <JobLine job={jPlan} />
            <JobLine job={jArrange} />
            <JobLine job={jApply} />
            <JobLine job={jExport} />
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="btn" disabled={!arolls.length || isActive(jTranscribe) || isActive(jIngest)} onClick={() => void start('/transcribe')}>
              {t.startTranscribe}
            </button>
            <button className="btn btn-primary" disabled={!transcript || locked || isActive(jPlan)} onClick={() => void start('/roughcut/plan', { instruction })}>
              {plan ? t.replan : t.plan}
            </button>
          </div>
          <TranscriptionSettings projectId={id} project={project} compact />
          {plan && transcript && (
            <div className="panel bg-panel2 p-2.5 space-y-2 text-xs">
              <div className="label !mb-0">{t.tricks}</div>
              <div className="flex items-center gap-1">
                <span className="text-mute w-8">{t.pace}</span>
                {(Object.keys(PACES) as (keyof typeof PACES)[]).map((k) => (
                  <button key={k} className={`btn btn-sm ${paceNow === k ? 'border-primary text-ink' : ''}`} disabled={locked} onClick={() => void edit({ settings: PACES[k] })}>
                    {t.paces[k]}
                  </button>
                ))}
              </div>
              <div className="text-[10px] text-faint">{t.paceHint}</div>
              <div className="flex flex-wrap gap-1">
                <button className="btn btn-sm btn-accent" title={t.hookHint} disabled={locked || isActive(jArrange)} onClick={() => void start('/roughcut/arrange', { op: 'hook', mode: 'copy', instruction })}>
                  <Icon name="bolt" /> {t.hook}
                </button>
                <button className="btn btn-sm" disabled={locked || isActive(jArrange)} onClick={() => void start('/roughcut/arrange', { op: 'hook', mode: 'move', instruction })}>
                  {t.hookMove}
                </button>
                <button className="btn btn-sm" title={t.restructureHint} disabled={locked || isActive(jArrange)} onClick={() => void start('/roughcut/arrange', { op: 'restructure', mode: 'copy', instruction })}>
                  {t.restructure}
                </button>
                {arrangement && (
                  <button className="btn btn-sm" disabled={locked} onClick={() => void edit({ arrangement: null })}>
                    {t.resetOrder}
                  </button>
                )}
              </div>
              <div className="text-[10px] text-faint">{t.hookHint}。逐字稿里悬停某句，可以 ⤒ 提到开头、⧉ 复制到开头当钩子。</div>
            </div>
          )}
          <label className="block">
            <span className="label">{t.instruction}</span>
            <textarea className="textarea h-16" value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder={t.instructionPh} />
          </label>

          {sel && (
            <div className="panel p-3 bg-panel2 space-y-2">
              <div className="flex items-center gap-2">
                <span className={`chip ${sel.color === 'red' ? 'border-accent text-accent' : sel.color === 'yellow' ? 'border-warn text-warn' : ''}`}>{sel.kind}</span>
                <span className="text-xs text-mute">
                  {formatTimecode(sel.start)}–{formatTimecode(sel.end)}
                </span>
                <span className="flex-1" />
                <span className="text-xs text-mute">
                  {t.confidence} {Math.round(sel.confidence * 100)}%
                </span>
              </div>
              {sel.text && <div className="text-ink">「{sel.text}」</div>}
              <div className="text-xs text-mute">
                {t.reason}：{sel.reason}
              </div>
              {!locked && (
                <div className="flex gap-2">
                  <button className={`btn btn-sm ${sel.decision === 'accepted' ? 'btn-primary' : ''}`} onClick={() => void edit({ decisions: [{ id: sel.id, decision: 'accepted' }] })}>
                    {zh.common.accept}（删）
                  </button>
                  <button className={`btn btn-sm ${sel.decision === 'rejected' ? 'btn-primary' : ''}`} onClick={() => void edit({ decisions: [{ id: sel.id, decision: 'rejected' }] })}>
                    {zh.common.reject}（留）
                  </button>
                  {sel.kind === 'manual' && (
                    <button className="btn btn-sm" onClick={() => void edit({ remove: [sel.id] })}>
                      {zh.common.delete}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {plan && (
            <details className="text-xs">
              <summary className="cursor-pointer text-mute">{t.settings}</summary>
              <div className="grid grid-cols-1 gap-2 mt-2">
                {(
                  [
                    ['handleMs', t.handle],
                    ['maxPauseMs', t.maxPause],
                    ['pauseKeepMs', t.pauseKeep],
                    ['maxGapMs', t.maxGap],
                  ] as const
                ).map(([k, label]) => (
                  <label key={k} className="flex items-center gap-2">
                    <span className="w-32 text-mute">{label}</span>
                    <input key={`${k}_${plan.settings[k] ?? 0}`} className="input h-7" type="number" disabled={locked} defaultValue={plan.settings[k] ?? 0} onBlur={(e) => void edit({ settings: { [k]: Number(e.target.value) } })} />
                  </label>
                ))}
              </div>
            </details>
          )}

          {jExport?.status === 'succeeded' && (
            <div>
              <div className="label">{t.outputs}</div>
              {jExport.artifacts.map((a) => (
                <a key={a} className="block text-primary hover:underline truncate text-xs" href={fileUrl(id, a)} target="_blank" rel="noreferrer">
                  {a}
                </a>
              ))}
            </div>
          )}
        </div>
      </aside>

      {/* timeline */}
      <section className="panel col-span-2 p-2 flex flex-col gap-1 min-h-0">
        <TimelineStrip mode={mode} clips={clips} captions={captions} fps={fps} durCut={durCut} asset={asset} projectId={id} plan={plan} now={now} tlNow={tlNow} onSeekSource={(s, a) => seek(s, a)} />
      </section>
    </div>
  );
}

function TimelineStrip(props: {
  mode: 'raw' | 'cut';
  clips: PlayClip[];
  captions: Caption[];
  fps: number;
  durCut: number;
  asset?: { id: string; probe: { duration: number }; peaksPath?: string; filmstripPath?: string };
  projectId: string;
  plan: RoughcutPlan | null;
  now: number;
  tlNow: number | null;
  onSeekSource: (sec: number, assetId?: string) => void;
}) {
  const { mode, clips, captions, fps, durCut, asset, plan, now, tlNow } = props;
  const total = mode === 'cut' ? durCut : (asset?.probe.duration ?? 0);
  const pct = (x: number) => `${total ? (x / total) * 100 : 0}%`;
  const onClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * total;
    if (mode === 'raw') return props.onSeekSource(x, asset?.id);
    const c = clips.find((cl) => x >= cl.tlStart && x < cl.tlEnd);
    if (c) props.onSeekSource(c.srcIn + (x - c.tlStart), c.assetId);
  };
  const head = mode === 'cut' ? tlNow : now;
  return (
    <div className="flex-1 flex flex-col gap-1 relative cursor-pointer select-none" onClick={onClick}>
      <div className="flex items-center gap-2 text-[11px] text-mute">
        <span className="w-10">{t.timelineTrack}</span>
        <div className="flex-1 h-14 relative bg-bg rounded overflow-hidden">
          {mode === 'cut'
            ? clips.map((c, i) => (
                <div key={i} className={`absolute top-0 bottom-0 border-r border-bg ${i % 2 ? 'bg-[#2c2c2f]' : 'bg-[#242427]'}`} style={{ left: pct(c.tlStart), width: pct(c.tlEnd - c.tlStart) }} title={`${formatTimecode(c.srcIn)}–${formatTimecode(c.srcOut)}`} />
              ))
            : asset && (
                <>
                  {asset.peaksPath && <Waveform projectId={props.projectId} path={asset.peaksPath} className="absolute inset-0 w-full h-full" />}
                  {plan?.items
                    .filter((i) => i.assetId === asset.id && i.decision !== 'rejected')
                    .map((i) => (
                      <div key={i.id} className={`absolute top-0 bottom-0 ${i.decision === 'accepted' ? 'bg-accent/45' : i.color === 'yellow' ? 'bg-warn/35' : 'bg-accent/25'}`} style={{ left: pct(i.start), width: pct(Math.max(0.05, i.end - i.start)) }} />
                    ))}
                </>
              )}
        </div>
      </div>
      <div className="flex items-center gap-2 text-[11px] text-mute">
        <span className="w-10">{t.subtitleTrack}</span>
        <div className="flex-1 h-6 relative bg-bg rounded overflow-hidden">
          {mode === 'cut' &&
            captions.map((c) => (
              <div key={c.id} className="absolute top-1 bottom-1 border-l border-mute/60 bg-panel2 text-[10px] text-mute px-1 truncate" style={{ left: pct(c.startFrame / fps), width: pct((c.endFrame - c.startFrame) / fps) }} title={c.text}>
                {c.text}
              </div>
            ))}
        </div>
      </div>
      {head !== null && total > 0 && <div className="absolute top-0 bottom-0 w-px bg-accent pointer-events-none" style={{ left: `calc(48px + (100% - 48px) * ${head / total})` }} />}
    </div>
  );
}
