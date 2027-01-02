import { useCallback, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { PlayerRef } from '@remotion/player';
import { captionDisplayText, FRAME_TRANSITIONS, formatTimecode, isAutoBroll, isVisualAsset, needsHand, SubtitleStyleSchema, TRANSITION_LABELS, TRANSITIONS, type Asset, type AudioPlan, type Project, type Beatmap, type EffectManifest, type Shot, type ShotPlan, type SubtitleStyle, type Timeline, type TimelineOp, type JobRecord, type Replacement } from '@aiclip/core';
import { api, fileUrl, isActive, latestJob, useProject, useProjectEvents } from '../api';
import { DeleteButton, useDeleteAsset } from '../components/AssetActions';
import { AnalysisButton, AnalysisLine, AssetPrefToggles, AutoBroll } from '../components/Footage';
import { SourceMonitor } from '../components/post/SourceMonitor';
import { CompoundMonitor, CompoundTimeline, insertAt, pieceKey, totalFrames, type CompoundDraft, type Piece, type VoiceRef } from '../components/post/CompoundEditor';
import { useClipboard } from '../components/post/clipboard';
import { FontPicker } from '../components/FontPicker';
import { ImportWizard } from '../components/ImportWizard';
import { ReplaceRows, useApplyReplacements } from '../components/TranscriptionSettings';
import { JobLine } from '../components/Jobs';
import { TransitionThumb } from '../components/motion/EffectPreview';
import { captionCss, ProgramMonitor, type ProgramData } from '../components/post/Program';
import { ASSET_MIME, selIds, TimelineEditor, type AssetDrag, type Sel, type TlState } from '../components/post/TimelineEditor';
import { zh } from '../i18n/zh';
import { ask, useUi } from '../store';
import { defaultsOf, Dictionary, Inspector, MusicBar } from './Director';
import { Icon } from '../components/Icon';

const t = zh.post;
type Panel = 'motion' | 'fx' | 'subs' | 'bin';
interface DirectorData {
  beatmap: Beatmap | null;
  audioPlan: AudioPlan | null;
  shotPlan: ShotPlan | null;
  effects: EffectManifest[];
  timeline: Timeline | null;
}

/**
 * The post-production workspace after the rough cut (动画 / 特效 / 字幕): program monitor, a panel per step,
 * and a Premiere-style timeline that stays editable in every step.
 */
export function Post() {
  const { id, panel: rawPanel } = useParams() as { id: string; panel?: string };
  const panel: Panel = (['motion', 'fx', 'subs', 'bin'] as const).includes(rawPanel as Panel) ? (rawPanel as Panel) : 'motion';
  const navigate = useNavigate();
  const qc = useQueryClient();
  const notify = useUi((s) => s.notify);
  const { data: proj } = useProject(id);
  const locked = Boolean(proj?.project.gates.roughcutLocked);
  const tlKey = ['tlstate', id];
  const progKey = ['program', id];
  const dirKey = ['director', id];
  const { data: st } = useQuery({ queryKey: tlKey, queryFn: () => api<TlState>('GET', `/api/projects/${id}/timeline/state`), enabled: locked });
  const { data: program } = useQuery({ queryKey: progKey, queryFn: () => api<ProgramData>('GET', `/api/projects/${id}/program`), enabled: locked });
  const { data: dir } = useQuery({ queryKey: dirKey, queryFn: () => api<DirectorData>('GET', `/api/projects/${id}/director`), enabled: locked });
  useProjectEvents(id, undefined, [tlKey, progKey, dirKey]);

  const player = useRef<PlayerRef>(null);
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [sel, setSel] = useState<Sel>(null);
  const [busy, setBusy] = useState(false);
  const [sub, setSub] = useState<'inspector' | 'dictionary'>('inspector');

  const refresh = useCallback(() => {
    void qc.invalidateQueries({ queryKey: progKey });
    void qc.invalidateQueries({ queryKey: dirKey });
    void qc.invalidateQueries({ queryKey: ['project', id] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  const seek = useCallback((f: number) => {
    setFrame(f);
    player.current?.seekTo(f);
  }, []);
  const onOp = async (op: TimelineOp): Promise<boolean> => {
    setBusy(true);
    try {
      const r = await api<TlState & { label: string }>('POST', `/api/projects/${id}/timeline/edit`, { op });
      qc.setQueryData(tlKey, r);
      refresh();
      return true;
    } catch (e) {
      notify((e as Error).message, 'error');
      return false;
    } finally {
      setBusy(false);
    }
  };

  // ---- 复合片段: a nested timeline for one gap of V2, edited in the monitor and the track area
  const [cmp, setCmpRaw] = useState<CompoundDraft | null>(() => {
    try {
      const raw = localStorage.getItem(`aiclip.compound.${id}`);
      return raw ? (JSON.parse(raw) as CompoundDraft) : null;
    } catch {
      return null;
    }
  });
  const setCmp = (d: CompoundDraft | null) => {
    setCmpRaw(d);
    try {
      if (d) localStorage.setItem(`aiclip.compound.${id}`, JSON.stringify({ ...d, past: d.past.slice(-30), future: d.future.slice(0, 30) }));
      else localStorage.removeItem(`aiclip.compound.${id}`);
    } catch {
      /* storage unavailable: the draft lives only in this page */
    }
  };
  const cplayer = useRef<PlayerRef>(null);
  const [cframe, setCframe] = useState(0);
  const [cplaying, setCplaying] = useState(false);
  const cseek = useCallback((f: number) => {
    setCframe(f);
    cplayer.current?.seekTo(f);
  }, []);
  const history = async (kind: 'undo' | 'redo') => {
    try {
      const r = await api<TlState & { label: string }>('POST', `/api/projects/${id}/timeline/${kind}`);
      qc.setQueryData(tlKey, r);
      refresh();
      notify(`${kind === 'undo' ? t.undone : t.redone}：${r.label}`);
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  };
  const call = async (method: string, path: string, body?: object) => {
    try {
      const r = await api(method, `/api/projects/${id}${path}`, body);
      void qc.invalidateQueries({ queryKey: tlKey });
      refresh();
      return r ?? true;
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  };

  const project = proj?.project;
  if (!project) return <div className="p-6 text-mute">{zh.common.loading}</div>;
  if (!locked)
    return (
      <div className="p-6 text-mute space-y-3">
        <div>{t.needLock}</div>
        <Link className="btn btn-primary" to={`/p/${id}/roughcut`}>
          {t.goRoughcut}
        </Link>
      </div>
    );

  const fps = st?.timeline.fps ?? 30;
  const shots = st?.shotPlan?.shots ?? [];
  const shot = sel?.track === 'v2' && selIds(sel).length === 1 ? (dir?.shotPlan?.shots.find((s) => s.id === sel.id) ?? null) : null;
  const tlShot = sel?.track === 'v2' && selIds(sel).length === 1 ? (st?.shotPlan?.shots.find((s) => s.id === sel.id) ?? null) : null;
  const jShot = latestJob(proj?.jobs, 'shot_generate');
  const jStory = latestJob(proj?.jobs, 'storyboard_plan');
  const jMusic = latestJob(proj?.jobs, 'music_plan');
  const jPreview = latestJob(proj?.jobs, 'preview_assemble');
  const assets = proj?.assets ?? [];

  const fpsOf = st?.timeline.fps ?? 30;
  /** what a shot already shows, as compound pieces (to refine it instead of starting over) */
  const piecesOfShot = (x: Shot): Piece[] => {
    if (x.effectId === 'broll-compound' && Array.isArray(x.params.pieces))
      return (x.params.pieces as { media: string; in: number; out: number; fit?: 'cover' | 'contain' }[]).map((p) => ({ key: pieceKey(), media: p.media, in: Number(p.in) || 0, out: Number(p.out) || 0, fit: p.fit }));
    const media = x.params.media;
    if (typeof media !== 'string') return [];
    const a = assets.find((y) => y.id === media);
    const len = (x.endFrame - x.startFrame) / fpsOf;
    const still = !a || ['image', 'screenshot'].includes(a.kind) || !a.probe.hasVideo || a.probe.duration < 0.3;
    const from = still ? 0 : Number(x.params.mediaStart ?? 0) || 0;
    return [{ key: pieceKey(), media, in: from, out: Math.round((still ? len : Math.min(a!.probe.duration, from + len)) * 100) / 100, fit: x.params.fit === 'contain' ? 'contain' : undefined }];
  };
  const openCompound = (ids: string[]) => {
    const all = [...(st?.shotPlan?.shots ?? [])].sort((a, b) => a.startFrame - b.startFrame);
    const list = all.filter((x) => ids.includes(x.id));
    if (!list.length) return;
    // slivers (under 8 frames) next to the slot join it, so no 1-frame gap is left behind
    const SLIVER = 8;
    for (let i = all.indexOf(list[0]) - 1; i >= 0 && all[i].endFrame - all[i].startFrame < SLIVER && !all[i].locked && all[i].endFrame === list[0].startFrame; i--) list.unshift(all[i]);
    for (let i = all.indexOf(list[list.length - 1]) + 1; i < all.length && all[i].endFrame - all[i].startFrame < SLIVER && !all[i].locked && all[i].startFrame === list[list.length - 1].endFrame; i++) list.push(all[i]);
    if (list.some((x, i) => i > 0 && list[i - 1].endFrame !== x.startFrame)) return notify(t.compound.notContiguous, 'error');
    if (list.some((x) => x.locked)) return notify(t.compound.lockedSlot, 'error');
    setCmp({ slot: { startFrame: list[0].startFrame, endFrame: list[list.length - 1].endFrame, shotIds: list.map((x) => x.id) }, pieces: list.filter((x) => x.endFrame - x.startFrame >= SLIVER).flatMap(piecesOfShot), past: [], future: [], sel: [] });
    cseek(0);
    if (panel !== 'bin') navigate(`/p/${id}/edit/bin`);
  };
  const cancelCompound = async () => {
    if (cmp && cmp.past.length && !(await ask(t.compound.discard, { ok: t.compound.discardOk, danger: true }))) return;
    setCmp(null);
  };
  const commitCompound = async () => {
    if (!cmp || !cmp.pieces.length) return;
    const slotLen = cmp.slot.endFrame - cmp.slot.startFrame;
    const total = totalFrames(cmp.pieces, fpsOf);
    const d = (Math.abs(total - slotLen) / fpsOf).toFixed(2);
    if (total < slotLen - 7 && !(await ask(t.compound.confirmShort(`${d}s`), { ok: t.compound.commit }))) return;
    if (total > slotLen + 1 && !(await ask(t.compound.confirmOver(`${d}s`), { ok: t.compound.commit }))) return;
    const ok = await onOp({
      op: 'placeMedia',
      assetId: cmp.pieces[0].media,
      startFrame: cmp.slot.startFrame,
      // under 8 frames short: the last piece holds to the end instead of leaving a sliver
      endFrame: slotLen - total < 8 ? cmp.slot.endFrame : cmp.slot.startFrame + total,
      effectId: 'broll-compound',
      params: { pieces: cmp.pieces.map((p) => ({ media: p.media, in: p.in, out: p.out, ...(p.fit ? { fit: p.fit } : {}) })), fit: 'cover', move: 'none' },
      note: '手动复合片段',
      intentNote: `复合片段：${cmp.pieces.length} 段素材`,
    });
    if (!ok) return;
    setCmp(null);
    notify(t.compound.filled);
    seek(cmp.slot.startFrame);
  };
  const addPiece = (p: Omit<Piece, 'key'>) => {
    if (!cmp) return;
    const { draft, end } = insertAt(cmp, [{ ...p, key: pieceKey() }], cframe, fpsOf);
    setCmp(draft);
    cseek(end);
  };
  const cmpCaptions = cmp && st ? st.captions.filter((c) => c.endFrame > cmp.slot.startFrame && c.startFrame < cmp.slot.endFrame).map((c) => ({ id: c.id, text: c.text, startFrame: Math.max(0, c.startFrame - cmp.slot.startFrame), endFrame: Math.min(cmp.slot.endFrame, c.endFrame) - cmp.slot.startFrame })) : [];
  const cmpVoice: VoiceRef[] =
    cmp && st
      ? (st.timeline.tracks.find((x) => x.id === 'a_roll')?.clips ?? []).flatMap((c) => {
          const a = Math.max(cmp.slot.startFrame, c.tlStartFrame);
          const b = Math.min(cmp.slot.endFrame, c.tlEndFrame);
          const peaks = assets.find((x) => x.id === c.assetId)?.peaksPath;
          if (b <= a || !peaks) return [];
          const s0 = (c.srcInFrame + (a - c.tlStartFrame)) / fpsOf;
          return [{ peaksPath: peaks, from: a - cmp.slot.startFrame, to: b - cmp.slot.startFrame, srcA: s0, srcB: s0 + (b - a) / fpsOf }];
        })
      : [];
  const cmpGapLeft = cmp ? Math.max(0, (cmp.slot.endFrame - cmp.slot.startFrame - totalFrames(cmp.pieces, fpsOf)) / fpsOf) : 0;

  const select = (s: Sel) => {
    setSel(s);
    if (s?.track === 'v2' && panel !== 'motion' && panel !== 'fx' && panel !== 'bin') navigate(`/p/${id}/edit/motion`);
    if (s?.track === 'sub' && panel !== 'subs') navigate(`/p/${id}/edit/subs`);
  };

  return (
    <div className="h-full grid gap-2 p-2 min-h-0" style={{ gridTemplateColumns: 'minmax(360px, 440px) minmax(0, 1fr)', gridTemplateRows: 'minmax(0, 1fr) 272px' }}>
      {/* panel */}
      <section className="panel flex flex-col min-h-0">
        <div className="flex border-b border-line shrink-0">
          {(['motion', 'fx', 'subs', 'bin'] as const).map((k) => (
            <button key={k} className={`flex-1 h-9 text-xs ${panel === k ? 'text-ink border-b-2 border-accent' : 'text-mute hover:text-ink'}`} onClick={() => navigate(`/p/${id}/edit/${k}`)}>
              {t.panels[k]}
            </button>
          ))}
        </div>
        <div className="flex-1 overflow-auto p-3 min-h-0">
          {panel === 'motion' && (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-1.5">
                <button
                  className="btn btn-sm btn-primary"
                  disabled={project.gates.storyboardLocked || isActive(jStory)}
                  onClick={async () => {
                    const force = !project.gates.musicLocked && (await ask(`${zh.director.musicFirst}\n仍然继续？`, { ok: '仍然继续' }));
                    if (!project.gates.musicLocked && !force) return;
                    void call('POST', '/storyboard/plan', { force });
                  }}
                >
                  {zh.director.planStoryboard}
                </button>
                <button className="btn btn-sm" disabled={!shots.length || isActive(jShot)} onClick={() => void call('POST', '/shots/generate', {})}>
                  生成全部动效
                </button>
                {dir?.shotPlan && (
                  <button className="btn btn-sm" onClick={() => void call('POST', `/storyboard/${project.gates.storyboardLocked ? 'unlock' : 'lock'}`)}>
                    {project.gates.storyboardLocked ? zh.director.unlockStoryboard : zh.director.lockStoryboard}
                  </button>
                )}
                <Link className="btn btn-sm" to={`/p/${id}/director`}>
                  {t.cards}
                </Link>
              </div>
              <JobLine job={jStory} />
              <JobLine job={jShot} />
              <details>
                <summary className="text-xs text-mute cursor-pointer">{zh.director.music}</summary>
                <div className="mt-2">
                  <MusicBar id={id} data={dir} musicLocked={project.gates.musicLocked} busy={isActive(jMusic)} job={jMusic} onCall={call} bgms={assets.filter((a) => a.kind === 'bgm')} />
                </div>
              </details>
              <div className="flex border-b border-line">
                {(['inspector', 'dictionary'] as const).map((k) => (
                  <button key={k} className={`flex-1 h-8 text-xs ${sub === k ? 'text-ink border-b-2 border-primary' : 'text-mute'}`} onClick={() => setSub(k)}>
                    {t[k]}
                  </button>
                ))}
              </div>
              {sub === 'inspector' && shot && isAutoBroll(shot) && <AutoShotBar shot={shot} fps={fps} onCall={call} onHand={() => openCompound([shot.id])} />}
              {sub === 'inspector' &&
                (shot ? (
                  <Inspector id={id} shot={shot} effects={dir?.effects ?? []} fps={fps} locked={project.gates.storyboardLocked} onCall={call} busy={isActive(jShot)} assets={assets} />
                ) : (
                  <div className="text-xs text-mute">{t.motionHint}</div>
                ))}
              {sub === 'dictionary' && (
                <Dictionary
                  effects={dir?.effects ?? []}
                  shot={shot}
                  projectId={id}
                  assets={assets}
                  onApply={(e, preset) => {
                    if (!shot) return;
                    void call('PATCH', `/shots/${shot.id}`, { effectId: e.id, layout: e.layouts[0], params: { ...defaultsOf(e), ...preset } }).then((ok) => ok && setSub('inspector'));
                  }}
                />
              )}
            </div>
          )}
          {panel === 'fx' && <FxPanel shot={shot} shots={dir?.shotPlan?.shots ?? []} fps={fps} locked={project.gates.storyboardLocked} onCall={call} />}
          {panel === 'subs' && st && <SubsPanel id={id} style={project.subtitleStyle} st={st} frame={frame} sel={sel} onSelect={setSel} onSeek={seek} onOp={onOp} defaultFont={program?.defaultFont ?? 'Microsoft YaHei'} onSaved={refresh} />}
          {panel === 'bin' && (
            <BinPanel
              id={id}
              assets={assets}
              jobs={proj?.jobs}
              locked={project.gates.storyboardLocked}
              frame={frame}
              fps={fps}
              duration={st?.timeline.durationFrames ?? 0}
              onOp={onOp}
              prefs={project.brollPrefs}
              target={tlShot}
              shots={st?.shotPlan?.shots ?? []}
              voiceOnly={Boolean(st && assets.length && (st.timeline.tracks.find((x) => x.id === 'a_roll')?.clips ?? []).every((c) => assets.find((a) => a.id === c.assetId)?.probe.hasVideo === false))}
              onPick={(sh) => {
                setSel({ track: 'v2', id: sh.id });
                seek(sh.startFrame);
              }}
              onCompound={(sh) => openCompound([sh.id])}
              onAddPiece={cmp ? addPiece : undefined}
              gapLeft={cmpGapLeft}
            />
          )}
        </div>
      </section>

      {/* monitor */}
      <section className="panel flex flex-col min-h-0">
        <div className="px-3 h-9 flex items-center gap-2 border-b border-line shrink-0">
          <span className="h-title">{cmp ? t.compoundMonitor : t.monitor}</span>
          <span className="text-[10px] text-faint truncate">{cmp ? t.compoundLive : t.live}</span>
          <span className="flex-1" />
          <span className="tc text-xs text-ink">{formatTimecode((cmp ? cframe : frame) / fps, 2)}</span>
          <button className="btn btn-sm btn-accent" disabled={isActive(jPreview)} onClick={() => void call('POST', '/previews', {}).then((ok) => ok && navigate(`/p/${id}/review`))}>
            {t.renderReview}
          </button>
        </div>
        <div className="flex-1 min-h-0 min-w-0 bg-black grid place-items-center p-1 overflow-hidden">
          {program ? (
            <div className="w-full h-full min-w-0 min-h-0">
              {cmp ? (
                <CompoundMonitor ref={cplayer} projectId={id} program={program} draft={cmp} assets={assets} onFrame={setCframe} onPlaying={setCplaying} />
              ) : (
                <ProgramMonitor ref={player} data={program} onFrame={setFrame} onPlaying={setPlaying} />
              )}
            </div>
          ) : (
            <span className="text-mute text-xs">{zh.common.loading}</span>
          )}
        </div>
        <JobLine job={jPreview} />
      </section>

      {/* timeline */}
      <section className="panel col-span-2 min-h-0 overflow-hidden">
        {st && cmp ? (
          <CompoundTimeline
            projectId={id}
            draft={cmp}
            onChange={setCmp}
            assets={assets}
            fps={fps}
            frame={cframe}
            playing={cplaying}
            onSeek={cseek}
            onTogglePlay={() => (cplayer.current?.isPlaying() ? cplayer.current.pause() : cplayer.current?.play())}
            captions={cmpCaptions}
            voice={cmpVoice}
            onCancel={() => void cancelCompound()}
            onCommit={() => void commitCompound()}
            onNotify={(m) => notify(m)}
            clipboard={{ get: () => useClipboard.getState().pieces, set: (p) => useClipboard.getState().setPieces(p) }}
            busy={busy}
          />
        ) : st ? (
          <TimelineEditor
            projectId={id}
            st={st}
            assets={assets}
            effects={dir?.effects ?? []}
            frame={frame}
            playing={playing}
            onSeek={seek}
            onTogglePlay={() => (player.current?.isPlaying() ? player.current.pause() : player.current?.play())}
            sel={sel}
            onSelect={select}
            onOp={onOp}
            onUndo={() => void history('undo')}
            onRedo={() => void history('redo')}
            onCompound={openCompound}
            onNotify={(m) => notify(m)}
            busy={busy}
          />
        ) : (
          <div className="p-4 text-mute text-xs">{zh.common.loading}</div>
        )}
      </section>
    </div>
  );
}

// ------------------------------------------------------------------ 特效: transitions and cut effects with previews
const CHOICES = TRANSITIONS.filter((x) => TRANSITION_LABELS[x]);

function FxPanel({ shot, shots, fps, locked, onCall }: { shot: Shot | null; shots: Shot[]; fps: number; locked: boolean; onCall: (m: string, p: string, b?: object) => Promise<unknown> }) {
  const [all, setAll] = useState<string>('dissolve');
  const [dur, setDur] = useState(Math.round(fps / 3));
  const ro = locked || !shot || shot.locked;
  const set = (k: 'transitionIn' | 'transitionOut', type: string) => shot && void onCall('PATCH', `/shots/${shot.id}`, { [k]: { type, durationFrames: type === 'cut' ? 0 : shot[k].durationFrames || dur } });
  return (
    <div className="space-y-4 text-xs">
      <div className="text-mute">{t.fxHint}</div>
      {shot && (
        <div className="flex items-center gap-2">
          <span className="h-title">{shot.id}</span>
          <span className="tc text-mute">
            {formatTimecode(shot.startFrame / fps)}–{formatTimecode(shot.endFrame / fps)}
          </span>
          {shot.locked && <span className="chip text-ok">已锁定</span>}
        </div>
      )}
      {(['transitionIn', 'transitionOut'] as const).map((k) => (
        <div key={k} className="space-y-1.5">
          <div className="flex items-center gap-2">
            <span className="label !mb-0">{k === 'transitionIn' ? t.fxIn : t.fxOut}</span>
            <span className="flex-1" />
            <span className="text-mute">{t.fxDur}</span>
            <input
              type="number"
              className="input !w-16 !h-7 tc"
              min={2}
              max={60}
              disabled={ro || !shot || shot[k].type === 'cut'}
              value={shot ? shot[k].durationFrames : dur}
              onChange={(e) => shot && void onCall('PATCH', `/shots/${shot.id}`, { [k]: { ...shot[k], durationFrames: Math.max(2, Number(e.target.value)) } })}
            />
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {CHOICES.map((x) => (
              <button key={x} disabled={ro} onClick={() => set(k, x)} className={`text-left border ${shot?.[k].type === x ? 'border-accent' : 'border-line hover:border-mute'} disabled:opacity-60`}>
                <TransitionThumb type={x} durationFrames={shot?.[k].durationFrames || dur} />
                <div className="px-1 py-0.5 text-[10px] truncate">
                  {TRANSITION_LABELS[x]}
                  {FRAME_TRANSITIONS.includes(x) ? ' · 整画面' : ''}
                </div>
              </button>
            ))}
          </div>
        </div>
      ))}
      <div className="border-t border-line pt-3 space-y-2">
        <div className="label">{t.fxAll}</div>
        <div className="flex items-center gap-2">
          <select className="input !h-8" value={all} onChange={(e) => setAll(e.target.value)}>
            {CHOICES.map((x) => (
              <option key={x} value={x}>
                {TRANSITION_LABELS[x]}
              </option>
            ))}
          </select>
          <input type="number" className="input !w-16 !h-8 tc" value={dur} min={2} max={60} onChange={(e) => setDur(Number(e.target.value))} title={t.fxDur} />
          <button
            className="btn btn-sm"
            disabled={locked || shots.length < 2}
            onClick={async () => {
              for (const s of shots.slice(1)) if (!s.locked) await onCall('PATCH', `/shots/${s.id}`, { transitionIn: { type: all, durationFrames: all === 'cut' ? 0 : dur } });
            }}
          >
            {t.fxAllBtn}
          </button>
        </div>
        <div className="text-[10px] text-faint">叠化、推入、擦除作用在动效层 / 整屏镜头；推近冲击、闪白、故障、震动作用在整个画面，人物镜头也能用。</div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ 字幕: style + caption list
function SubsPanel(props: { id: string; style: SubtitleStyle; st: TlState; frame: number; sel: Sel; onSelect: (s: Sel) => void; onSeek: (f: number) => void; onOp: (op: TimelineOp) => Promise<unknown>; defaultFont: string; onSaved: () => void }) {
  const { st, frame, onOp } = props;
  const qc = useQueryClient();
  const notify = useUi((s) => s.notify);
  const [style, setStyle] = useState<SubtitleStyle>(SubtitleStyleSchema.parse(props.style ?? {}));
  const [editing, setEditing] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [repl, setRepl] = useState<Replacement[]>([{ from: '', to: '' }]);
  const applyRepl = useApplyReplacements(props.id);
  const fps = st.timeline.fps;
  const dirty = JSON.stringify(style) !== JSON.stringify(SubtitleStyleSchema.parse(props.style ?? {}));
  const set = (p: Partial<SubtitleStyle>) => setStyle({ ...style, ...p });
  const save = async () => {
    try {
      await api('PATCH', `/api/projects/${props.id}`, { subtitleStyle: style });
      await qc.invalidateQueries({ queryKey: ['project', props.id] });
      props.onSaved();
      notify(t.subsSaved);
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  };
  const cur = st.captions.find((c) => frame >= c.startFrame && frame < c.endFrame);
  const css = captionCss(style, 160, props.defaultFont);
  return (
    <div className="space-y-4 text-xs">
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <span className="label !mb-0">{t.subsStyle}</span>
          <span className="flex-1" />
          <button className="btn btn-sm btn-primary" disabled={!dirty} onClick={() => void save()}>
            {zh.common.save}
          </button>
        </div>
        <div className="relative bg-[#333] overflow-hidden" style={{ height: 160 }}>
          <div className="absolute inset-0" style={{ background: 'linear-gradient(135deg,#3a4150,#1d2027)' }} />
          <div style={css.wrap}>
            <span style={css.text}>{captionDisplayText(cur?.text ?? '字幕示例：今天，聊聊剪辑！', style.punctuation)}</span>
          </div>
        </div>
        <label className="block">
          <span className="label">{t.font}</span>
          <FontPicker value={style.fontName || props.defaultFont} onChange={(f) => set({ fontName: f })} sample="字幕示例：今天聊聊剪辑" />
        </label>
        <div className="grid grid-cols-[70px_1fr_40px] items-center gap-x-2 gap-y-1.5">
          <span className="text-mute">{t.size}</span>
          <input type="range" min={8} max={40} step={0.5} value={style.fontSize} onChange={(e) => set({ fontSize: Number(e.target.value) })} className="accent-[var(--color-accent)]" />
          <span className="tc">{style.fontSize}</span>
          <span className="text-mute">{t.outline}</span>
          <input type="range" min={0} max={4} step={0.1} value={style.outline} disabled={style.box} onChange={(e) => set({ outline: Number(e.target.value) })} className="accent-[var(--color-accent)]" />
          <span className="tc">{style.outline}</span>
          <span className="text-mute">{t.margin}</span>
          <input type="range" min={0} max={120} step={1} value={style.marginV} onChange={(e) => set({ marginV: Number(e.target.value) })} className="accent-[var(--color-accent)]" />
          <span className="tc">{style.marginV}</span>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1">
            {t.color} <input type="color" value={style.color} onChange={(e) => set({ color: e.target.value.toUpperCase() })} />
          </label>
          <label className="flex items-center gap-1">
            {t.outlineColor} <input type="color" value={style.outlineColor} onChange={(e) => set({ outlineColor: e.target.value.toUpperCase() })} />
          </label>
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={style.bold} onChange={(e) => set({ bold: e.target.checked })} /> {t.bold}
          </label>
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={style.box} onChange={(e) => set({ box: e.target.checked })} /> {t.box}
          </label>
          {style.box && (
            <>
              <input type="color" value={style.boxColor} onChange={(e) => set({ boxColor: e.target.value.toUpperCase() })} title={t.boxColor} />
              <input type="range" min={0} max={1} step={0.05} value={style.boxOpacity} onChange={(e) => set({ boxOpacity: Number(e.target.value) })} title={t.boxOpacity} className="w-20" />
            </>
          )}
        </div>
        <div className="flex gap-1">
          <span className="text-mute mr-1 self-center">{t.position}</span>
          {(['bottom', 'middle', 'top'] as const).map((p) => (
            <button key={p} className={`btn btn-sm ${style.position === p ? 'border-accent text-ink' : ''}`} onClick={() => set({ position: p })}>
              {t.positions[p]}
            </button>
          ))}
        </div>
        <div className="flex gap-1">
          <span className="text-mute mr-1 self-center">{t.punct}</span>
          {(['keep', 'space', 'remove'] as const).map((p) => (
            <button key={p} className={`btn btn-sm ${style.punctuation === p ? 'border-accent text-ink' : ''}`} onClick={() => set({ punctuation: p })}>
              {t.puncts[p]}
            </button>
          ))}
        </div>
      </div>

      <details className="border-t border-line pt-3">
        <summary className="label !mb-0 cursor-pointer">{t.batchReplace}</summary>
        <div className="mt-2 space-y-2">
          <ReplaceRows rows={repl} onChange={setRepl} />
          <div className="text-[10px] text-faint">{zh.transcription.replacementsHint}</div>
          <button className="btn btn-sm btn-primary" disabled={!repl.some((r) => r.from.trim())} onClick={() => void applyRepl(repl).then(props.onSaved)}>
            {zh.transcription.applyNow}
          </button>
        </div>
      </details>

      <div className="space-y-2 border-t border-line pt-3">
        <div className="flex items-center gap-1 flex-wrap">
          <span className="label !mb-0 mr-1">
            {t.subsList} {st.captions.length}
          </span>
          <span className="flex-1" />
          <button className="btn btn-sm" onClick={() => void onOp({ op: 'captionAdd', startFrame: frame, endFrame: frame + 2 * fps, text: '新字幕' })}>
            {t.subsAdd}
          </button>
          <button className="btn btn-sm" disabled={!cur} onClick={() => cur && void onOp({ op: 'captionSplit', id: cur.id, frame })}>
            {t.subsSplit}
          </button>
        </div>
        <ol className="space-y-1">
          {st.captions.map((c, i) => {
            const active = cur?.id === c.id;
            const selected = props.sel?.track === 'sub' && props.sel.id === c.id;
            return (
              <li key={c.id} className={`border px-2 py-1.5 ${selected ? 'border-accent' : active ? 'border-mute' : 'border-line'} bg-panel2`}>
                <div className="flex items-center gap-2 text-[10px] text-mute">
                  <button
                    className="tc hover:text-ink"
                    onClick={() => {
                      props.onSeek(c.startFrame);
                      props.onSelect({ track: 'sub', id: c.id });
                    }}
                  >
                    {formatTimecode(c.startFrame / fps, 2)} → {formatTimecode(c.endFrame / fps, 2)}
                  </button>
                  <span className="flex-1" />
                  <button className="hover:text-ink" disabled={i === st.captions.length - 1} onClick={() => void onOp({ op: 'captionMerge', id: c.id })} title={t.subsMerge}>
                    <Icon name="merge" size={11} /> {t.subsMerge}
                  </button>
                  <button className="hover:text-danger" onClick={() => void onOp({ op: 'captionDelete', id: c.id })}>
                    <Icon name="close" size={11} />
                  </button>
                </div>
                {editing === c.id ? (
                  <textarea
                    autoFocus
                    className="textarea mt-1 h-14 text-[13px]"
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    onBlur={() => {
                      setEditing(null);
                      if (text.trim() && text.trim() !== c.text) void onOp({ op: 'captionEdit', id: c.id, text });
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) (e.preventDefault(), (e.target as HTMLTextAreaElement).blur());
                      if (e.key === 'Escape') setEditing(null);
                    }}
                  />
                ) : (
                  <div
                    className="text-[13px] text-ink mt-0.5 cursor-text"
                    onClick={() => {
                      setEditing(c.id);
                      setText(c.text);
                    }}
                  >
                    {c.text}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ 自动配的画面: why, how sure, turn it down
function AutoShotBar({ shot, fps, onCall, onHand }: { shot: Shot; fps: number; onCall: (m: string, p: string, b?: object) => Promise<unknown>; onHand: () => void }) {
  const notify = useUi((s) => s.notify);
  const hand = needsHand(shot);
  const conf = /把握 (\d+)%/.exec(shot.intentNote)?.[1];
  return (
    <div className={`border p-2 space-y-1.5 text-[11px] ${hand ? 'border-warn' : 'border-line'} bg-panel2`}>
      <div className="flex items-center gap-2">
        <span className="chip">{t.autoShot}</span>
        {hand && <span className="chip text-warn"><Icon name="warn" size={11} /> {t.needsHand}</span>}
        {conf && (
          <span className={`tc ${Number(conf) < 35 ? 'text-warn' : Number(conf) >= 70 ? 'text-ok' : 'text-mute'}`}>
            {t.confidence} {conf}%
          </span>
        )}
        <span className="flex-1" />
        <span className="tc text-faint">
          {formatTimecode(shot.startFrame / fps)}–{formatTimecode(shot.endFrame / fps)}
        </span>
      </div>
      <div className="text-mute leading-snug">{shot.intentNote.replace(/ · 把握 \d+%$/, '')}</div>
      <div className="flex flex-wrap gap-1.5">
        <button
          className="btn btn-sm"
          disabled={shot.locked}
          onClick={() =>
            void onCall('POST', '/broll/reject', { shotId: shot.id, rematch: true }).then((ok) => ok && notify(t.rejected))
          }
        >
          {t.rejectRematch}
        </button>
        <button className="btn btn-sm" onClick={onHand}>
          {t.handPick}
        </button>
        <button className="text-[10px] text-faint hover:text-ink" onClick={() => void onCall('POST', '/broll/reject', { shotId: shot.id, rematch: false }).then((ok) => ok && notify(t.prefsSaved))}>
          {t.rejectOnly}
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ 素材箱: drag B-roll onto V2, or pick a piece in the source monitor
function BinPanel(props: {
  id: string;
  assets: Asset[];
  jobs?: JobRecord[];
  locked: boolean;
  frame: number;
  fps: number;
  duration: number;
  onOp: (op: TimelineOp) => Promise<unknown>;
  prefs?: Project['brollPrefs'];
  target: Shot | null;
  shots: Shot[];
  voiceOnly: boolean;
  onPick: (s: Shot) => void;
  onCompound: (s: Shot) => void;
  /** set while the compound editor is open: the source monitor adds pieces to it */
  onAddPiece?: (p: { media: string; in: number; out: number; fit?: 'cover' | 'contain' }) => void;
  gapLeft: number;
}) {
  const { id, assets, jobs, locked, frame, fps, duration, onOp } = props;
  const visuals = assets.filter(isVisualAsset);
  const [pick, setPick] = useState<string | null>(null);
  const [wizard, setWizard] = useState(false);
  const del = useDeleteAsset(id);
  const still = (a: Asset) => ['image', 'screenshot'].includes(a.kind) || a.probe.duration < 0.3;
  const picked = visuals.find((a) => a.id === pick) ?? null;
  const handSlots = props.shots.filter((s) => needsHand(s) || (props.voiceOnly && s.visualType === 'speaker' && !s.effectId && !s.customComponent));
  return (
    <div className="space-y-3 text-xs">
      <div className="flex items-center gap-2">
        <button className="btn btn-sm btn-primary" onClick={() => setWizard(true)}>
          {t.importVisuals}
        </button>
        <span className="flex-1" />
        <AnalysisButton projectId={id} assets={visuals} jobs={jobs} />
      </div>
      <AutoBroll projectId={id} jobs={jobs} disabled={!visuals.length || locked} prefs={props.prefs} />
      {wizard && <ImportWizard projectId={id} assets={assets} initial={[]} preferVisuals onClose={() => setWizard(false)} />}
      {props.shots.length > 0 && (
        <details open={handSlots.length > 0}>
          <summary className="label !mb-0 cursor-pointer">
            {t.handList} {handSlots.length ? <span className="text-warn">{handSlots.length}</span> : ''}
          </summary>
          <div className="mt-1 space-y-0.5 max-h-32 overflow-auto">
            {!handSlots.length && <div className="text-faint text-[10px]">{t.handListEmpty}</div>}
            {handSlots.map((s) => (
              <div key={s.id} className={`flex items-center gap-1 px-1 py-0.5 border ${props.target?.id === s.id ? 'border-accent text-ink' : 'border-transparent text-mute hover:text-ink'}`}>
                <button className="flex-1 min-w-0 text-left truncate" onClick={() => props.onPick(s)} title={s.intentNote}>
                  <span className="tc text-faint mr-1">{formatTimecode(s.startFrame / fps)}</span>
                  <span className="text-warn mr-1">{needsHand(s) ? t.needsHand : t.gap}</span>
                  <span className="tc text-faint mr-1">{((s.endFrame - s.startFrame) / fps).toFixed(1)}s</span>
                  {s.text}
                </button>
                <button className="text-[10px] px-1 border border-line hover:border-accent hover:text-ink shrink-0" onClick={() => props.onCompound(s)} title={t.openCompoundHint}>
                  <Icon name="compound" size={11} /> {t.openCompound}
                </button>
              </div>
            ))}
          </div>
        </details>
      )}
      {picked ? (
        <SourceMonitor projectId={id} asset={picked} fps={fps} frame={frame} duration={duration} target={props.target} onOp={onOp} onAdd={props.onAddPiece} gapLeft={props.gapLeft} />
      ) : (
        <div className="text-mute">{t.binHint}</div>
      )}
      {!visuals.length && (
        <div className="text-faint">
          {t.noVisuals}{' '}
          <Link className="text-primary hover:underline" to={`/p/${id}/media`}>
            {zh.nav.media}
          </Link>
        </div>
      )}
      <div className="grid grid-cols-2 gap-2">
        {visuals.map((a) => (
          <div
            key={a.id}
            draggable
            onDragStart={(e) => {
              const d: AssetDrag = { id: a.id, duration: a.probe.duration, still: still(a), screen: a.kind === 'screenshot' };
              e.dataTransfer.setData(ASSET_MIME, JSON.stringify(d));
              e.dataTransfer.effectAllowed = 'copy';
            }}
            onClick={() => setPick(a.id)}
            className={`border cursor-grab bg-panel2 ${pick === a.id ? 'border-accent' : 'border-line hover:border-mute'} ${props.prefs?.avoidAssetIds.includes(a.id) ? 'opacity-50' : ''}`}
          >
            <div className="aspect-video bg-black relative group/bin">
              {a.posterPath && <img src={fileUrl(id, a.posterPath)} className="w-full h-full object-cover pointer-events-none" />}
              {!still(a) && <span className="absolute right-1 bottom-1 text-[10px] bg-black/70 px-1 tc">{formatTimecode(a.probe.duration)}</span>}
              <DeleteButton className="absolute right-1 top-1 bg-black/60 opacity-0 group-hover/bin:opacity-100" onClick={() => void del(a)} />
            </div>
            <div className="px-1.5 py-1 space-y-0.5">
              <div className="flex items-center gap-1">
                <div className="truncate text-[11px] flex-1" title={a.originalName}>
                  {a.originalName}
                </div>
                <AssetPrefToggles projectId={id} assetId={a.id} prefs={props.prefs} />
              </div>
              <AnalysisLine a={a} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
