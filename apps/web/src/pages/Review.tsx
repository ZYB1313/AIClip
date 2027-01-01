import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatTimecode, type Comment, type PreviewManifest, type QaReport, type Reviews, type ShotPlan } from '@aiclip/core';
import { api, fileUrl, isActive, latestJob, useProject, useProjectEvents } from '../api';
import { JobLine } from '../components/Jobs';
import { zh } from '../i18n/zh';
import { useUi } from '../store';
import { FinalPanel } from './FinalPanel';

const t = zh.review;

interface ReviewData {
  previews: PreviewManifest[];
  reviews: Reviews;
  qa: QaReport | null;
  shotPlan: ShotPlan | null;
}
type Rect = { x: number; y: number; w: number; h: number };

export function Review() {
  const { id } = useParams() as { id: string };
  const [search] = useSearchParams();
  const qc = useQueryClient();
  const notify = useUi((s) => s.notify);
  const key = ['review', id];
  const { data: proj } = useProject(id);
  const { data } = useQuery({ queryKey: key, queryFn: () => api<ReviewData>('GET', `/api/projects/${id}/review`) });
  useProjectEvents(id, undefined, [key]);
  const [ver, setVer] = useState<string | null>(null);
  const [tab, setTab] = useState<'comments' | 'qa' | 'final'>(search.get('render') ? 'final' : 'comments');
  const [ab, setAb] = useState<Comment | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [time, setTime] = useState(0);
  const previews = data?.previews ?? [];
  const pv = previews.find((p) => p.version === ver) ?? previews.at(-1);
  const fps = pv?.fps ?? 30;
  const shots = data?.shotPlan?.shots ?? [];
  const comments = data?.reviews.comments ?? [];
  const stale = pv && pv === previews.at(-1) && shots.some((s) => pv.shots.find((x) => x.id === s.id)?.revision !== s.revision);

  const call = async (method: string, path: string, body?: object) => {
    try {
      const r = await api(method, `/api/projects/${id}${path}`, body);
      void qc.invalidateQueries({ queryKey: key });
      void qc.invalidateQueries({ queryKey: ['project', id] });
      return r;
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  };
  const seek = (sec: number) => {
    if (videoRef.current) {
      videoRef.current.currentTime = sec;
      videoRef.current.pause();
    }
  };

  const jobs = proj?.jobs;
  const jPrev = latestJob(jobs, 'preview_assemble');
  const jFix = latestJob(jobs, 'review_fix');
  const jQa = latestJob(jobs, 'vlm_qa');
  if (!proj) return <div className="p-6 text-mute">{zh.common.loading}</div>;

  return (
    <div className="h-full grid gap-3 p-3" style={{ gridTemplateColumns: 'minmax(0,1fr) 360px', gridTemplateRows: 'minmax(0,1fr)' }}>
      <section className="panel flex flex-col min-h-0">
        <div className="px-3 h-10 flex items-center gap-2 border-b border-line">
          <span className="h-title">{t.title}</span>
          {previews.length > 0 && (
            <select className="input !w-auto !h-7 text-xs" value={pv?.version} onChange={(e) => setVer(e.target.value)}>
              {previews.map((p) => (
                <option key={p.version} value={p.version}>
                  {t.versions} {p.version} · {new Date(p.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
                </option>
              ))}
            </select>
          )}
          {stale && <span className="text-warn text-xs">{t.stale}</span>}
          <span className="flex-1" />
          <button className="btn" disabled={isActive(jPrev) || !shots.length} onClick={() => void call('POST', '/previews', {})}>
            {t.makePreview}
          </button>
        </div>
        <div className="px-3">
          <JobLine job={jPrev} />
        </div>
        {!pv ? (
          <div className="p-6 text-mute text-sm">{t.noPreview}</div>
        ) : (
          <div className="flex-1 min-h-0 flex flex-col p-3 gap-3">
            <Player
              key={pv.file}
              src={fileUrl(id, pv.file)}
              videoRef={videoRef}
              onTime={setTime}
              marks={comments.filter((c) => c.version === pv.version && c.time !== undefined && Math.abs((c.time ?? 0) - time) < 0.6 && c.rect)}
              onDraw={(rect) => {
                const text = prompt(rect.w < 0.02 && rect.h < 0.02 ? `${formatTimecode(time)} 时间点批注` : `${formatTimecode(time)} 框选区域批注`);
                if (text) void call('POST', '/comments', { type: rect.w < 0.02 && rect.h < 0.02 ? 'point' : 'region', time, rect, text });
              }}
            />
            <ShotStrip pv={pv} time={time} comments={comments} qa={data?.qa ?? null} onSeek={seek} />
          </div>
        )}
      </section>

      <aside className="panel flex flex-col min-h-0">
        <div className="flex border-b border-line">
          {(['comments', 'qa', 'final'] as const).map((k) => (
            <button key={k} className={`flex-1 h-10 text-xs ${tab === k ? 'text-ink border-b-2 border-primary' : 'text-mute'}`} onClick={() => setTab(k)}>
              {k === 'comments' ? `${t.comments} ${comments.filter((c) => c.status !== 'fixed' && c.status !== 'rejected').length || ''}` : k === 'qa' ? t.qa : t.renderFinal}
            </button>
          ))}
        </div>
        <div className="flex-1 overflow-auto p-3">
          {tab === 'comments' && (
            <Comments
              id={id}
              title={proj.project.title}
              comments={comments}
              shots={shots}
              fps={fps}
              time={time}
              onSeek={seek}
              onCall={call}
              busy={isActive(jFix)}
              job={jFix}
              onAb={setAb}
              hasPreview={Boolean(pv)}
            />
          )}
          {tab === 'qa' && <Qa id={id} qa={data?.qa ?? null} fps={fps} onSeek={seek} onCall={call} job={jQa} hasPreview={Boolean(pv)} />}
          {tab === 'final' && <FinalPanel id={id} />}
        </div>
      </aside>
      {ab && <AbModal id={id} c={ab} onClose={() => setAb(null)} onCall={call} />}
    </div>
  );
}

function Player({ src, videoRef, onTime, marks, onDraw }: { src: string; videoRef: React.RefObject<HTMLVideoElement | null>; onTime: (t: number) => void; marks: Comment[]; onDraw: (r: Rect) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x: number; y: number } | null>(null);
  const pos = (e: React.MouseEvent) => {
    const r = box.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  const rect = drag ? { x: Math.min(drag.x0, drag.x), y: Math.min(drag.y0, drag.y), w: Math.abs(drag.x - drag.x0), h: Math.abs(drag.y - drag.y0) } : null;
  return (
    <div className="flex-1 min-h-0 flex flex-col items-center justify-center bg-black/40 rounded">
      <div className="relative max-h-full" style={{ aspectRatio: '16 / 9', height: '100%', maxWidth: '100%' }}>
        <video ref={videoRef} src={src} className="w-full h-full bg-black" controls onTimeUpdate={(e) => onTime(e.currentTarget.currentTime)} onSeeked={(e) => onTime(e.currentTarget.currentTime)} />
        <div
          ref={box}
          className="absolute inset-x-0 top-0 bottom-12 cursor-crosshair"
          title={t.drawHint}
          onMouseDown={(e) => {
            const p = pos(e);
            videoRef.current?.pause();
            setDrag({ x0: p.x, y0: p.y, ...p });
          }}
          onMouseMove={(e) => drag && setDrag({ ...drag, ...pos(e) })}
          onMouseUp={() => {
            if (rect) onDraw({ x: +rect.x.toFixed(3), y: +rect.y.toFixed(3), w: +rect.w.toFixed(3), h: +rect.h.toFixed(3) });
            setDrag(null);
          }}
          onMouseLeave={() => setDrag(null)}
        >
          {rect && <div className="absolute border-2 border-accent" style={{ left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.w * 100}%`, height: `${rect.h * 100}%` }} />}
          {marks.map((m) =>
            m.rect && m.rect.w > 0.02 ? (
              <div key={m.id} className="absolute border border-accent/80 bg-accent/10" style={{ left: `${m.rect.x * 100}%`, top: `${m.rect.y * 100}%`, width: `${m.rect.w * 100}%`, height: `${m.rect.h * 100}%` }}>
                <span className="absolute -top-5 left-0 text-[10px] bg-accent text-white px-1 whitespace-nowrap">{m.text.slice(0, 14)}</span>
              </div>
            ) : m.rect ? (
              <div key={m.id} className="absolute w-3 h-3 -ml-1.5 -mt-1.5 rounded-full bg-accent ring-2 ring-white/70" style={{ left: `${m.rect.x * 100}%`, top: `${m.rect.y * 100}%` }} title={m.text} />
            ) : null,
          )}
        </div>
      </div>
    </div>
  );
}

function ShotStrip({ pv, time, comments, qa, onSeek }: { pv: PreviewManifest; time: number; comments: Comment[]; qa: QaReport | null; onSeek: (s: number) => void }) {
  const total = pv.durationFrames;
  const pct = (f: number) => `${(f / total) * 100}%`;
  return (
    <div className="relative h-14 select-none" onClick={(e) => {
      const r = e.currentTarget.getBoundingClientRect();
      onSeek(((e.clientX - r.left) / r.width) * (total / pv.fps));
    }}>
      <div className="absolute inset-x-0 top-0 h-8 flex rounded overflow-hidden">
        {pv.shots.map((s) => (
          <div key={s.id} className={`h-full border-r border-bg text-[10px] px-1 pt-0.5 truncate ${s.motion ? 'bg-[#26251f] text-ink border-t-2 border-accent/80' : 'bg-panel2 text-faint border-t-2 border-transparent'}`} style={{ width: pct(s.endFrame - s.startFrame) }}>
            {s.id}
            {s.motion ? ` r${s.revision}` : ''}
          </div>
        ))}
      </div>
      {comments
        .filter((c) => c.frame !== undefined && c.version === pv.version)
        .map((c) => (
          <div key={c.id} className={`absolute top-9 w-2 h-2 -ml-1 rounded-full ${c.status === 'fixed' ? 'bg-ok' : 'bg-accent'}`} style={{ left: pct(c.frame!) }} title={c.text} />
        ))}
      {qa?.version === pv.version &&
        qa.findings
          .filter((f) => !f.passed && f.startFrame !== undefined)
          .map((f) => <div key={f.id} className={`absolute top-11 h-1.5 ${f.severity === 'error' ? 'bg-danger' : 'bg-warn'}`} style={{ left: pct(f.startFrame!), width: pct(Math.max(6, (f.endFrame ?? f.startFrame!) - f.startFrame!)) }} title={f.message} />)}
      <div className="absolute top-0 h-12 w-px bg-white pointer-events-none" style={{ left: pct(time * pv.fps) }} />
    </div>
  );
}

function Comments(p: {
  id: string;
  title: string;
  comments: Comment[];
  shots: ShotPlan['shots'];
  fps: number;
  time: number;
  onSeek: (s: number) => void;
  onCall: (m: string, path: string, b?: object) => Promise<unknown>;
  busy: boolean;
  job?: Parameters<typeof JobLine>[0]['job'];
  onAb: (c: Comment) => void;
  hasPreview: boolean;
}) {
  const [type, setType] = useState<'point' | 'global'>('point');
  const [text, setText] = useState('');
  const [sev, setSev] = useState<Comment['severity']>('must_fix');
  const notify = useUi((s) => s.notify);
  const sorted = useMemo(() => [...p.comments].sort((a, b) => (a.frame ?? 1e9) - (b.frame ?? 1e9)), [p.comments]);
  const open = p.comments.filter((c) => c.status === 'open' && c.shotId).length;
  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <div className="flex gap-1">
          {(['point', 'global'] as const).map((k) => (
            <button key={k} className={`btn btn-sm ${type === k ? 'border-primary text-ink' : ''}`} onClick={() => setType(k)}>
              {k === 'point' ? `${t.point} ${formatTimecode(p.time)}` : t.global}
            </button>
          ))}
          <span className="flex-1" />
          <select className="input !w-auto !h-7 text-xs" value={sev} onChange={(e) => setSev(e.target.value as Comment['severity'])}>
            {Object.entries(t.severity).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </div>
        <textarea className="textarea h-16" placeholder={t.placeholder} value={text} onChange={(e) => setText(e.target.value)} />
        <div className="flex gap-1">
          <button
            className="btn btn-primary btn-sm"
            disabled={!text.trim() || !p.hasPreview}
            onClick={() => {
              void p.onCall('POST', '/comments', { type, time: type === 'global' ? undefined : p.time, text, severity: sev });
              setText('');
            }}
          >
            {t.add}
          </button>
          <span className="text-[11px] text-mute self-center">{t.drawHint}</span>
        </div>
      </div>
      <div className="flex gap-1 flex-wrap">
        <button className="btn btn-accent btn-sm" disabled={!open || p.busy} onClick={() => void p.onCall('POST', '/comments/fix', {})}>
          {t.fixAll}（{open}）
        </button>
        <button
          className="btn btn-sm"
          disabled={!p.comments.length}
          onClick={async () => {
            const md = await fetch(`/api/projects/${p.id}/reviews.md`).then((r) => r.text());
            await navigator.clipboard.writeText(md);
            notify(zh.common.copied, 'info');
          }}
        >
          {t.copyMd}
        </button>
      </div>
      <JobLine job={p.job} />
      {!sorted.length && <div className="text-mute text-xs">{t.noComments}</div>}
      {sorted.map((c) => {
        const shot = p.shots.find((s) => s.id === c.shotId);
        return (
          <div key={c.id} className={`panel bg-panel2 p-2.5 text-xs space-y-1.5 ${c.status === 'fixed' || c.status === 'rejected' ? 'opacity-60' : ''}`}>
            <div className="flex items-center gap-1.5">
              <button className="font-mono text-primary" onClick={() => c.time !== undefined && p.onSeek(c.time)}>
                {c.time !== undefined ? formatTimecode(c.time) : '全片'}
              </button>
              {c.shotId ? (
                <select className="bg-transparent text-mute" value={c.shotId} onChange={(e) => void p.onCall('PATCH', `/comments/${c.id}`, { shotId: e.target.value })}>
                  {p.shots.map((s) => (
                    <option key={s.id}>{s.id}</option>
                  ))}
                </select>
              ) : (
                <select className="bg-transparent text-mute" value="" onChange={(e) => void p.onCall('PATCH', `/comments/${c.id}`, { shotId: e.target.value })}>
                  <option value="">指定镜头…</option>
                  {p.shots.map((s) => (
                    <option key={s.id}>{s.id}</option>
                  ))}
                </select>
              )}
              {shot?.locked && <span className="text-ok">锁定</span>}
              <span className="chip">{t.severity[c.severity]}</span>
              {c.author === 'vlm' && <span className="chip border-primary text-ink">{t.machine}</span>}
              <span className="flex-1" />
              <span className={c.status === 'proposed' ? 'text-warn' : c.status === 'fixed' ? 'text-ok' : 'text-mute'}>{t.commentStatus[c.status]}</span>
            </div>
            <div className="text-ink text-[13px]">{c.text}</div>
            {c.fix && <div className="text-mute">→ {c.fix.summary}</div>}
            <div className="flex gap-1">
              {c.status === 'open' && c.shotId && (
                <button className="btn btn-sm" disabled={p.busy} onClick={() => void p.onCall('POST', '/comments/fix', { commentIds: [c.id] })}>
                  {t.fix}
                </button>
              )}
              {c.status === 'proposed' && (
                <>
                  {c.fix?.before && c.fix?.after && (
                    <button className="btn btn-sm" onClick={() => p.onAb(c)}>
                      {t.ab}
                    </button>
                  )}
                  <button className="btn btn-sm btn-primary" onClick={() => void p.onCall('POST', `/comments/${c.id}/accept`)}>
                    {t.acceptFix}
                  </button>
                  <button className="btn btn-sm" onClick={() => void p.onCall('POST', `/comments/${c.id}/reject`)}>
                    {t.rejectFix}
                  </button>
                </>
              )}
              <span className="flex-1" />
              <button className="text-mute hover:text-ink" onClick={() => void p.onCall('DELETE', `/comments/${c.id}`)}>
                {zh.common.delete}
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function Qa({ id, qa, fps, onSeek, onCall, job, hasPreview }: { id: string; qa: QaReport | null; fps: number; onSeek: (s: number) => void; onCall: (m: string, p: string, b?: object) => Promise<unknown>; job?: Parameters<typeof JobLine>[0]['job']; hasPreview: boolean }) {
  const label: Record<string, string> = {
    text_safe_area: '文字安全区',
    subtitle_face_overlap: '字幕遮挡',
    black_frame: '黑场',
    frozen_frame: '冻帧',
    empty_frame: '空画面',
    missing_asset: '缺素材',
    subtitle_missing: '字幕缺失',
    audio_clipping: '爆音',
    audio_loudness: '响度',
    style_drift: '风格不统一',
  };
  const findings = [...(qa?.findings ?? [])].sort((a, b) => Number(a.passed) - Number(b.passed) || (a.severity === 'error' ? -1 : 1));
  return (
    <div className="space-y-3 text-xs">
      <div className="flex items-center gap-2">
        <button className="btn btn-primary btn-sm" disabled={!hasPreview || Boolean(job && (job.status === 'running' || job.status === 'queued'))} onClick={() => void onCall('POST', '/qa')}>
          {t.runQa}
        </button>
        {qa && <span className="text-mute">版本 {qa.version}</span>}
        {qa?.source.mock && <span className="chip border-warn text-warn">视觉模型：{zh.common.mockBadge}</span>}
      </div>
      <JobLine job={job} />
      <div className="text-[11px] text-mute">先测量（黑场、冻帧、响度、动效实际边界 vs 安全区和字幕区），再让视觉模型看接触表。它只查可验证的布局与遮挡，不替你判断好不好看。</div>
      {findings.map((f) => (
        <div key={f.id} className="panel bg-panel2 p-2 space-y-1">
          <div className="flex items-center gap-1.5">
            <span className={f.passed ? 'text-ok' : f.severity === 'error' ? 'text-danger' : 'text-warn'}>{f.passed ? '✓' : '●'}</span>
            <b>{label[f.check]}</b>
            <span className="chip">{f.method === 'measure' ? t.measured : t.vision}</span>
            {f.shotId && <span className="text-mute">{f.shotId}</span>}
            <span className="flex-1" />
            {f.startFrame !== undefined && (
              <button className="font-mono text-primary" onClick={() => onSeek(f.startFrame! / fps)}>
                {formatTimecode(f.startFrame / fps)}
              </button>
            )}
          </div>
          <div className="text-ink/90">{f.message}</div>
          {!f.passed && (
            <button className="btn btn-sm" onClick={() => void onCall('POST', `/qa/${f.id}/comment`)}>
              {t.toComment}
            </button>
          )}
        </div>
      ))}
      {qa?.sheets.length ? (
        <div>
          <div className="label">{t.sheets}</div>
          {qa.sheets.map((s) => (
            <a key={s} href={fileUrl(id, s)} target="_blank" rel="noreferrer">
              <img src={fileUrl(id, s)} className="w-full rounded mb-2" />
            </a>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function AbModal({ id, c, onClose, onCall }: { id: string; c: Comment; onClose: () => void; onCall: (m: string, p: string, b?: object) => Promise<unknown> }) {
  const a = useRef<HTMLVideoElement>(null);
  const b = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const play = () => {
    for (const v of [a.current, b.current]) {
      if (!v) continue;
      v.currentTime = 0;
      void v.play();
    }
  };
  return (
    <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-8" onClick={onClose}>
      <div className="panel p-4 w-full max-w-5xl space-y-3" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2">
          <span className="h-title">
            {t.ab} · {c.shotId}
          </span>
          <span className="text-xs text-mute">{c.text}</span>
          <span className="flex-1" />
          <button className="btn btn-sm" onClick={play}>
            同步播放
          </button>
          <button className="btn btn-sm" onClick={onClose}>
            {zh.common.close}
          </button>
        </div>
        <div className="grid grid-cols-2 gap-3">
          {[
            [t.before, c.fix!.before!, a],
            [t.after, c.fix!.after!, b],
          ].map(([l, src, ref]) => (
            <div key={l as string}>
              <div className="label">{l as string}</div>
              <video ref={ref as React.RefObject<HTMLVideoElement>} src={fileUrl(id, src as string)} className="w-full rounded bg-black" muted loop playsInline />
            </div>
          ))}
        </div>
        <div className="text-xs text-mute">→ {c.fix?.summary}</div>
        <div className="flex gap-2 justify-end">
          <button className="btn" onClick={() => void onCall('POST', `/comments/${c.id}/reject`).then(onClose)}>
            {t.rejectFix}
          </button>
          <button className="btn btn-primary" onClick={() => void onCall('POST', `/comments/${c.id}/accept`).then(onClose)}>
            {t.acceptFix}
          </button>
        </div>
      </div>
    </div>
  );
}
