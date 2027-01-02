import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DICTIONARY_CATEGORIES, formatTimecode, FRAME_TRANSITIONS, INTENT_LABELS, INTENTS, TRANSITION_LABELS, TRANSITIONS, type Asset, type AudioPlan, type Beatmap, type EffectManifest, type Shot, type ShotPlan, type Timeline } from '@aiclip/core';
import { api, fileUrl, isActive, latestJob, useProject, useProjectEvents } from '../api';
import { JobLine } from '../components/Jobs';
import { Waveform } from '../components/Waveform';
import { LivePreview } from '../components/motion/LivePreview';
import { EffectThumb } from '../components/motion/EffectPreview';
import { MotionPicker, ParamForm, Slider, type Keyframe } from '../components/motion/ParamForm';
import { zh } from '../i18n/zh';
import { ask, useUi } from '../store';

const t = zh.director;
const m = zh.motion;

interface DirectorData {
  beatmap: Beatmap | null;
  audioPlan: AudioPlan | null;
  shotPlan: ShotPlan | null;
  effects: EffectManifest[];
  timeline: Timeline | null;
}

const STATUS_COLOR: Record<string, string> = {
  planned: 'text-mute',
  generating: 'text-primary',
  preview: 'text-ink',
  needs_review: 'text-warn',
  approved: 'text-ok',
  locked: 'text-ok',
  rendered: 'text-ok',
  draft: 'text-mute',
};
const STATUS_LABEL: Record<string, string> = { draft: '草稿', planned: '已规划', generating: '生成中', preview: '已预览', needs_review: '待审', approved: '已通过', locked: '已锁定', rendered: '已渲染' };
const VISUAL_LABEL: Record<string, string> = { speaker: '人物出镜', broll: 'B-roll', motion: '动效', chart: '图表', screenshot: '截图', 'ai-visual': 'AI 画面' };

export function Director() {
  const { id } = useParams() as { id: string };
  const qc = useQueryClient();
  const notify = useUi((s) => s.notify);
  const key = ['director', id];
  const { data: proj } = useProject(id);
  const { data } = useQuery({ queryKey: key, queryFn: () => api<DirectorData>('GET', `/api/projects/${id}/director`) });
  useProjectEvents(id, undefined, [key]);
  const [sel, setSel] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<'inspector' | 'dictionary' | 'refs'>('inspector');
  const project = proj?.project;
  const fps = data?.timeline?.fps ?? 30;
  const shots = data?.shotPlan?.shots ?? [];
  const shot = shots.find((s) => s.id === sel) ?? null;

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

  const jobs = proj?.jobs;
  const jMusic = latestJob(jobs, 'music_plan');
  const jStory = latestJob(jobs, 'storyboard_plan');
  const jShot = latestJob(jobs, 'shot_generate');
  if (!project) return <div className="p-6 text-mute">{zh.common.loading}</div>;
  if (!project.gates.roughcutLocked) return <div className="p-6 text-mute">先在粗剪室锁定粗剪，导演室才会打开。</div>;

  return (
    <div className="h-full grid gap-3 p-3 grid-cols-1 content-start overflow-auto xl:content-stretch xl:overflow-hidden xl:grid-cols-[minmax(0,1fr)_400px] xl:grid-rows-[auto_minmax(0,1fr)]">
      <MusicBar id={id} data={data} musicLocked={project.gates.musicLocked} busy={isActive(jMusic)} job={jMusic} onCall={call} bgms={(proj?.assets ?? []).filter((a) => a.kind === 'bgm')} />

      <section className="panel flex flex-col min-h-[60vh] xl:min-h-0 xl:col-start-1">
        <div className="px-3 min-h-10 py-1.5 flex flex-wrap items-center gap-2 border-b border-line">
          <span className="h-title">{t.storyboard}</span>
          {data?.shotPlan?.source.mock && <span className="chip border-warn text-warn">{zh.common.mockBadge}</span>}
          {data?.shotPlan && (
            <span className="chip">
              {shots.filter((s) => s.visualType !== 'speaker').length} 动效 / {shots.length} 镜头
            </span>
          )}
          {project.gates.storyboardLocked && <span className="chip border-ok text-ok">{t.lockStoryboard}</span>}
          <span className="flex-1" />
          <button
            className="btn btn-primary"
            disabled={project.gates.storyboardLocked || isActive(jStory)}
            onClick={async () => {
              const force = !project.gates.musicLocked && (await ask(`${t.musicFirst}\n仍然继续？`, { ok: '仍然继续' }));
              if (!project.gates.musicLocked && !force) return;
              void call('POST', '/storyboard/plan', { force });
            }}
          >
            {t.planStoryboard}
          </button>
          <button className="btn" disabled={!data?.shotPlan || isActive(jShot)} onClick={() => void call('POST', '/shots/generate', {})}>
            生成全部动效预览
          </button>
          {data?.shotPlan && (
            <button className="btn" onClick={() => void call('POST', `/storyboard/${project.gates.storyboardLocked ? 'unlock' : 'lock'}`)}>
              {project.gates.storyboardLocked ? t.unlockStoryboard : t.lockStoryboard}
            </button>
          )}
        </div>
        <div className="px-3">
          {!project.gates.musicLocked && <div className="text-warn text-xs pt-1.5">{t.musicFirst}</div>}
          <JobLine job={jStory} />
          <JobLine job={jShot} />
        </div>
        <div className="flex-1 overflow-auto p-3">
          {!shots.length && <div className="text-mute">{t.noShots}</div>}
          <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))' }}>
            {shots.map((s) => (
              <ShotCard key={s.id} shot={s} fps={fps} projectId={id} poster={proj?.assets.find((a) => a.kind === 'aroll')?.posterPath} active={s.id === sel} onClick={() => setSel(s.id)} />
            ))}
          </div>
        </div>
      </section>

      <aside className="panel flex flex-col min-h-[80vh] xl:min-h-0 xl:row-start-2 xl:col-start-2">
        <div className="flex border-b border-line">
          {(['inspector', 'dictionary', 'refs'] as const).map((d) => (
            <button key={d} className={`flex-1 h-10 text-xs ${drawer === d ? 'text-ink border-b-2 border-primary' : 'text-mute'}`} onClick={() => setDrawer(d)}>
              {d === 'inspector' ? t.inspector : d === 'dictionary' ? t.dictionary : t.refs}
            </button>
          ))}
        </div>
        <div className="flex-1 overflow-auto p-3">
          {drawer === 'inspector' && <Inspector id={id} shot={shot} effects={data?.effects ?? []} fps={fps} locked={project.gates.storyboardLocked} onCall={call} busy={isActive(jShot)} assets={proj?.assets ?? []} />}
          {drawer === 'dictionary' && (
            <Dictionary
              effects={data?.effects ?? []}
              shot={shot}
              projectId={id}
              assets={proj?.assets ?? []}
              onApply={(e, preset) => {
                if (!shot) return;
                void call('PATCH', `/shots/${shot.id}`, { effectId: e.id, layout: e.layouts[0], params: { ...defaultsOf(e), ...preset } }).then((ok) => ok && setDrawer('inspector'));
              }}
            />
          )}
          {drawer === 'refs' && <Refs id={id} shot={shot} assets={(proj?.assets ?? []).filter((a) => a.kind === 'ref')} onCall={call} />}
        </div>
      </aside>
    </div>
  );
}

export function MusicBar(props: { id: string; data?: DirectorData; musicLocked: boolean; busy: boolean; job?: Parameters<typeof JobLine>[0]['job']; bgms: { id: string; originalName: string; peaksPath?: string }[]; onCall: (m: string, p: string, b?: object) => Promise<unknown> }) {
  const { data, musicLocked, bgms } = props;
  const track = data?.beatmap?.tracks[0];
  const cue = data?.audioPlan?.bgm[0];
  const bgm = bgms.find((b) => b.id === (cue?.assetId ?? track?.assetId)) ?? bgms[0];
  const fps = data?.timeline?.fps ?? 30;
  const total = (data?.timeline?.durationFrames ?? 1) / fps;
  const pct = (sec: number) => `${Math.max(0, Math.min(100, (sec / total) * 100))}%`;
  const srcToTl = (src: number) => (cue ? cue.tlStartFrame / fps + (src - cue.srcIn) : src);
  return (
    <section className="panel xl:col-span-2 p-3">
      <div className="flex items-center gap-2 mb-2">
        <span className="h-title">{t.music}</span>
        {track && <span className="chip">{track.bpm} BPM</span>}
        {data?.audioPlan?.source.mock && <span className="chip border-warn text-warn">{zh.common.mockBadge}</span>}
        {musicLocked && <span className="chip border-ok text-ok">已锁定</span>}
        <span className="text-xs text-mute truncate">{data?.audioPlan?.notes}</span>
        <span className="flex-1" />
        <button className="btn" disabled={musicLocked || props.busy} onClick={() => void props.onCall('POST', '/music/plan')}>
          {t.analyze}
        </button>
        <button className="btn" disabled={!data?.audioPlan} onClick={() => void props.onCall('POST', `/music/${musicLocked ? 'unlock' : 'lock'}`)}>
          {musicLocked ? t.unlockMusic : t.lockMusic}
        </button>
      </div>
      {!bgms.length && <div className="text-mute text-xs">{t.noBgm}</div>}
      {bgm && (
        <div className="relative h-16 bg-bg rounded overflow-hidden">
          {cue && bgm.peaksPath && (
            <div className="absolute top-0 bottom-0 bg-accent/10" style={{ left: pct(cue.tlStartFrame / fps), width: pct((cue.tlEndFrame - cue.tlStartFrame) / fps) }}>
              <Waveform projectId={props.id} path={bgm.peaksPath} className="w-full h-full" color="#7a766d" range={[cue.srcIn, cue.srcOut]} />
            </div>
          )}
          {track?.sections.map((s, i) => {
            const a = srcToTl(s.start);
            const b = srcToTl(s.end);
            if (b < 0 || a > total) return null;
            return (
              <div key={i} className={`absolute top-0 h-4 text-[10px] px-1 border-l border-line ${s.label === 'drop' ? 'text-accent' : 'text-mute'}`} style={{ left: pct(a), width: pct(b - a) }}>
                {t.sections[s.label]}
              </div>
            );
          })}
          {track?.downbeats.map((b, i) => {
            const x = srcToTl(b);
            return x >= 0 && x <= total ? <div key={i} className="absolute bottom-0 h-2 w-px bg-mute/50" style={{ left: pct(x) }} /> : null;
          })}
          {data?.audioPlan?.silences.map((s, i) => (
            <div key={i} className="absolute top-0 bottom-0 bg-bg/80 border-x border-warn/40" style={{ left: pct(s.startFrame / fps), width: pct((s.endFrame - s.startFrame) / fps) }} title={s.reason} />
          ))}
          {data?.audioPlan?.highlights.map((h, i) => (
            <div key={i} className="absolute top-0 bottom-0 w-0.5 bg-accent" style={{ left: pct(h.frame / fps) }} title={h.note} />
          ))}
        </div>
      )}
      <JobLine job={props.job} />
    </section>
  );
}

function ShotCard({ shot, fps, projectId, active, onClick, poster }: { shot: Shot; fps: number; projectId: string; active: boolean; onClick: () => void; poster?: string }) {
  return (
    <button onClick={onClick} className={`panel text-left overflow-hidden ${active ? 'border-primary' : 'hover:border-mute'}`}>
      <div className="aspect-video bg-bg relative">
        {shot.preview ? (
          <video src={fileUrl(projectId, shot.preview.path)} className="w-full h-full object-cover" muted loop autoPlay playsInline />
        ) : poster ? (
          <img src={fileUrl(projectId, poster)} className="w-full h-full object-cover opacity-40" />
        ) : null}
        <span className="absolute top-1.5 left-1.5 chip bg-bg/80 text-ink">{shot.id}</span>
        {shot.locked && <span className="absolute top-1.5 right-1.5 chip bg-bg/80 text-ok">锁定</span>}
      </div>
      <div className="p-2.5 space-y-1">
        <div className="flex items-center gap-1.5 text-[11px]">
          <span className="font-mono text-mute">
            {formatTimecode(shot.startFrame / fps)}–{formatTimecode(shot.endFrame / fps)}
          </span>
          <span className="flex-1" />
          <span className={STATUS_COLOR[shot.status]}>{STATUS_LABEL[shot.status]}</span>
        </div>
        <div className="text-xs truncate" title={shot.text}>
          {shot.text}
        </div>
        <div className="flex flex-wrap gap-1">
          <span className="chip">{INTENT_LABELS[shot.intent]}</span>
          <span className="chip">{VISUAL_LABEL[shot.visualType]}</span>
          {shot.effectId && <span className="chip border-primary text-ink">{shot.effectId}</span>}
          {shot.customComponent && <span className="chip border-accent text-ink">自定义组件</span>}
        </div>
      </div>
    </button>
  );
}

type Draft = { effectId?: string; layout: Shot['layout']; params: Record<string, unknown>; transitionIn: Shot['transitionIn']; transitionOut: Shot['transitionOut'] };
const draftOf = (s: Shot): Draft => ({ effectId: s.effectId, layout: s.layout, params: s.params, transitionIn: s.transitionIn, transitionOut: s.transitionOut });
export const defaultsOf = (e: EffectManifest) => Object.fromEntries(Object.entries(e.paramsSchema).filter(([, v]) => v.default !== undefined).map(([k, v]) => [k, v.default]));
const UNIVERSAL = ['_scale', '_dx', '_dy', '_keyframes', '_ease'];
const TRANSITION_CHOICES = TRANSITIONS.filter((x) => TRANSITION_LABELS[x]);

export function Inspector({ id, shot, effects, fps, locked, onCall, busy, assets }: { id: string; shot: Shot | null; effects: EffectManifest[]; fps: number; locked: boolean; onCall: (m: string, p: string, b?: object) => Promise<unknown>; busy: boolean; assets: Asset[] }) {
  const [tab, setTab] = useState<'visual' | 'content' | 'audio' | 'acceptance'>('visual');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [view, setView] = useState<'live' | 'rendered'>('live');
  const [json, setJson] = useState('');
  const [feedback, setFeedback] = useState('');
  useEffect(() => {
    setDraft(shot ? draftOf(shot) : null);
    setJson(shot ? JSON.stringify(shot.params, null, 2) : '');
  }, [shot]);
  if (!shot || !draft) return <div className="text-mute">{t.selectShot}</div>;
  const ro = shot.locked || locked;
  const effect = effects.find((e) => e.id === draft.effectId);
  const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(shot));
  const custom = !!shot.customComponent && !draft.effectId;
  const patch = (body: object) => void onCall('PATCH', `/shots/${shot.id}`, body);
  const set = (p: Partial<Draft>) => setDraft({ ...draft, ...p });
  const setParam = (k: string, v: unknown) => {
    const params = { ...draft.params };
    if (v === undefined) delete params[k];
    else params[k] = v;
    set({ params });
  };
  const save = async (render: boolean) => {
    const ok = await onCall('PATCH', `/shots/${shot.id}`, { effectId: draft.effectId ?? null, layout: draft.layout, params: draft.params, transitionIn: draft.transitionIn, transitionOut: draft.transitionOut });
    if (ok && render) {
      await onCall('POST', `/shots/${shot.id}/generate`, { feedback });
      setView('rendered');
    }
  };
  const chooseEffect = (eid: string) => {
    if (eid === '__custom') return patch({ custom: true });
    const e = effects.find((x) => x.id === eid);
    const keep = Object.fromEntries(Object.entries(draft.params).filter(([k]) => UNIVERSAL.includes(k)));
    set({ effectId: e?.id, layout: e ? (e.layouts.includes(draft.layout) ? draft.layout : e.layouts[0]) : draft.layout, params: e ? { ...defaultsOf(e), ...keep } : keep });
  };
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <span className="h-title">{shot.id}</span>
        <span className={`text-xs ${STATUS_COLOR[shot.status]}`}>{STATUS_LABEL[shot.status]}</span>
        <span className="text-xs text-mute">r{shot.revision}</span>
        {dirty && <span className="chip border-warn text-warn">{m.unsaved}</span>}
        <span className="flex-1" />
        <span className="font-mono text-[11px] text-mute">{((shot.endFrame - shot.startFrame) / fps).toFixed(1)}s</span>
      </div>
      <div className="flex gap-3 text-[11px]">
        <button className={view === 'live' ? 'text-ink border-b border-accent' : 'text-mute'} onClick={() => setView('live')}>
          {m.live}
        </button>
        <button className={view === 'rendered' ? 'text-ink border-b border-accent' : 'text-mute'} disabled={!shot.preview} onClick={() => setView('rendered')}>
          {m.rendered}
        </button>
      </div>
      {view === 'live' && !custom && <LivePreview projectId={id} shot={shot} draft={draft} assets={assets} />}
      {view === 'live' && custom && <div className="aspect-video bg-black grid place-items-center text-[11px] text-mute px-4 text-center">{m.customNoLive}</div>}
      {view === 'rendered' && shot.preview && (
        <>
          <video key={shot.preview.path} src={fileUrl(id, shot.preview.path)} className="w-full bg-black" controls loop autoPlay muted />
          <div className="grid grid-cols-4 gap-1">
            {shot.preview.stills.map((s) => (
              <img key={s} src={fileUrl(id, s)} className="w-full" />
            ))}
          </div>
        </>
      )}
      {view === 'live' && !custom && <div className="text-[10px] text-faint">{m.liveHint}</div>}
      <div className="flex gap-1 flex-wrap">
        {dirty ? (
          <>
            <button className="btn btn-primary btn-sm" disabled={ro || busy} onClick={() => void save(true)}>
              {m.saveAndRender}
            </button>
            <button className="btn btn-sm" disabled={ro} onClick={() => void save(false)}>
              {m.save}
            </button>
            <button className="btn btn-sm" onClick={() => setDraft(draftOf(shot))}>
              {m.reset}
            </button>
          </>
        ) : (
          <button className="btn btn-primary btn-sm" disabled={ro || busy || (!draft.effectId && !shot.customComponent)} onClick={() => void onCall('POST', `/shots/${shot.id}/generate`, { feedback }).then(() => setView('rendered'))}>
            {shot.preview ? t.regenerate : t.generate}
          </button>
        )}
        <button className="btn btn-sm" disabled={ro || !shot.preview || dirty} onClick={() => void onCall('POST', `/shots/${shot.id}/approve`)}>
          {t.approve}
        </button>
        <button className="btn btn-sm" onClick={() => void onCall('POST', `/shots/${shot.id}/${shot.locked ? 'unlock' : 'lock'}`)}>
          {shot.locked ? t.unlockShot : t.lockShot}
        </button>
      </div>
      {shot.notes && <div className="text-xs text-warn">{shot.notes}</div>}
      <div className="flex border-b border-line">
        {(['visual', 'content', 'audio', 'acceptance'] as const).map((k) => (
          <button key={k} className={`flex-1 h-8 text-xs ${tab === k ? 'border-b-2 border-accent text-ink' : 'text-mute'}`} onClick={() => setTab(k)}>
            {t[k]}
          </button>
        ))}
      </div>
      {tab === 'visual' && (
        <div className="space-y-3 text-xs">
          <label className="block">
            <span className="label">{t.effect}</span>
            <select className="input" disabled={ro} value={custom ? '__custom' : (draft.effectId ?? '')} onChange={(e) => chooseEffect(e.target.value)}>
              <option value="">（不加动效，人物画面）</option>
              {DICTIONARY_CATEGORIES.map((c) => {
                const list = effects.filter((e) => e.category === c);
                return list.length ? (
                  <optgroup key={c} label={c}>
                    {list.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.name}
                      </option>
                    ))}
                  </optgroup>
                ) : null;
              })}
              <option value="__custom">自定义组件（没有合适模板时让 AI 写）</option>
            </select>
          </label>
          {effect && effect.layouts.length > 1 && (
            <div className="flex gap-1">
              {effect.layouts.map((l) => (
                <button key={l} className={`chip ${draft.layout === l ? 'border-accent text-ink' : ''}`} disabled={ro} onClick={() => set({ layout: l })}>
                  {l === 'overlay' ? '叠在人物画面上' : '整屏替换'}
                </button>
              ))}
            </div>
          )}
          {effect && effect.presets.length > 0 && (
            <div>
              <span className="label">{m.presets}</span>
              <div className="flex flex-wrap gap-1">
                {effect.presets.map((p) => (
                  <button key={p.name} className="chip hover:border-accent" disabled={ro} onClick={() => set({ params: { ...draft.params, ...p.params } })}>
                    {p.name}
                  </button>
                ))}
              </div>
            </div>
          )}
          {effect && <ParamForm effect={effect} params={draft.params} onChange={(params) => set({ params })} projectId={id} assets={assets} disabled={ro} />}
          {(effect || custom) && (
            <details className="border-t border-line pt-2" open={draft.params._keyframes !== undefined || draft.params._scale !== undefined}>
              <summary className="label cursor-pointer">{m.placement}</summary>
              <div className="space-y-2 mt-1">
                <div className="grid grid-cols-[44px_1fr] items-center gap-x-2 gap-y-1 text-[11px] text-mute">
                  <span>{m.scale}</span>
                  <Slider min={0.3} max={2} step={0.01} disabled={ro} value={Number(draft.params._scale ?? 1)} onChange={(v) => setParam('_scale', v === 1 ? undefined : v)} />
                  <span>{m.dx}</span>
                  <Slider min={-0.5} max={0.5} step={0.01} disabled={ro} value={Number(draft.params._dx ?? 0)} onChange={(v) => setParam('_dx', v || undefined)} />
                  <span>{m.dy}</span>
                  <Slider min={-0.5} max={0.5} step={0.01} disabled={ro} value={Number(draft.params._dy ?? 0)} onChange={(v) => setParam('_dy', v || undefined)} />
                </div>
                <span className="label">{m.motionPreset}</span>
                <MotionPicker
                  kfs={draft.params._keyframes as Keyframe[] | undefined}
                  ease={draft.params._ease as string | undefined}
                  disabled={ro}
                  onChange={(kfs, ease) => {
                    const params = { ...draft.params, _keyframes: kfs, _ease: ease };
                    if (!kfs) delete params._keyframes;
                    if (!ease || !kfs) delete params._ease;
                    set({ params });
                  }}
                />
              </div>
            </details>
          )}
          <div className="border-t border-line pt-2 space-y-2">
            <span className="label">{m.transitions}</span>
            {(['transitionIn', 'transitionOut'] as const).map((k) => (
              <div key={k} className="grid grid-cols-[44px_1fr_90px] items-center gap-2">
                <span className="text-[11px] text-mute">{k === 'transitionIn' ? '入场' : '出场'}</span>
                <select className="input" disabled={ro} value={TRANSITION_LABELS[draft[k].type as keyof typeof TRANSITION_LABELS] ? draft[k].type : 'cut'} onChange={(e) => set({ [k]: { type: e.target.value, durationFrames: e.target.value === 'cut' ? 0 : draft[k].durationFrames || Math.round(fps / 3) } })}>
                  {TRANSITION_CHOICES.map((x) => (
                    <option key={x} value={x}>
                      {TRANSITION_LABELS[x]}
                      {FRAME_TRANSITIONS.includes(x) ? '（整画面）' : ''}
                    </option>
                  ))}
                </select>
                <input type="number" className="input font-mono" min={0} max={60} disabled={ro || draft[k].type === 'cut'} value={draft[k].durationFrames} onChange={(e) => set({ [k]: { ...draft[k], durationFrames: Math.max(0, Number(e.target.value)) } })} title={`${m.duration}（${m.frames}）`} />
              </div>
            ))}
            <div className="text-[10px] text-faint">叠化、推入、擦除等作用在动效层（整屏镜头作用在整屏）；推近冲击、闪白、故障、震动作用在整个画面，人物镜头也能用。</div>
          </div>
          {effect && (
            <details className="border-t border-line pt-2">
              <summary className="label cursor-pointer">{m.advanced}</summary>
              <textarea className="textarea h-36 font-mono text-[11px] mt-1" disabled={ro} value={json} onFocus={() => setJson(JSON.stringify(draft.params, null, 2))} onChange={(e) => setJson(e.target.value)} />
              <button
                className="btn btn-sm mt-1"
                disabled={ro}
                onClick={() => {
                  try {
                    set({ params: JSON.parse(json) });
                  } catch {
                    alert('不是合法的 JSON');
                  }
                }}
              >
                应用到表单
              </button>
            </details>
          )}
        </div>
      )}
      {tab === 'content' && (
        <div className="space-y-2 text-xs">
          <div className="text-ink text-[13px]">{shot.text}</div>
          <label className="block">
            <span className="label">{t.intent}</span>
            <select className="input" disabled={ro} value={shot.intent} onChange={(e) => patch({ intent: e.target.value })}>
              {INTENTS.map((i) => (
                <option key={i} value={i}>
                  {INTENT_LABELS[i]}
                </option>
              ))}
            </select>
          </label>
          <div className="text-mute">{shot.intentNote}</div>
          <label className="block">
            <span className="label">{t.visualType}</span>
            <select className="input" disabled={ro} value={shot.visualType} onChange={(e) => patch({ visualType: e.target.value, ...(e.target.value === 'speaker' ? { effectId: null } : {}) })}>
              {Object.entries(VISUAL_LABEL).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="label">一句话说想怎么改（重新生成时交给动效设计师）</span>
            <textarea className="textarea h-14" placeholder="例如：字再大一点，放到左边，别挡脸" value={feedback} onChange={(e) => setFeedback(e.target.value)} />
          </label>
        </div>
      )}
      {tab === 'audio' && (
        <div className="space-y-2 text-xs">
          <div>
            {t.sfx}：{shot.sfx.length ? shot.sfx.map((s) => s.file.split('/').pop()).join('、') : '无'}
          </div>
        </div>
      )}
      {tab === 'acceptance' && (
        <ul className="text-xs space-y-1 list-disc pl-4">
          {shot.acceptance.map((a, i) => (
            <li key={i}>{a}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Dictionary({ effects, shot, onApply, projectId, assets }: { effects: EffectManifest[]; shot: Shot | null; onApply: (e: EffectManifest, preset?: Record<string, unknown>) => void; projectId?: string; assets?: Asset[] }) {
  const [hoverPreset, setHoverPreset] = useState<Record<string, Record<string, unknown> | undefined>>({});
  const [q, setQ] = useState('');
  const groups = useMemo(() => {
    const k = q.trim().toLowerCase();
    const hit = (e: EffectManifest) => !k || [e.name, e.englishName, e.prompt, ...e.useCases].join(' ').toLowerCase().includes(k);
    return DICTIONARY_CATEGORIES.map((c) => ({ c, items: effects.filter((e) => e.category === c && hit(e)) }));
  }, [effects, q]);
  return (
    <div className="space-y-4">
      <div className="text-[11px] text-mute">知道效果的名字，AI 就能实现它。选中一个镜头，点"应用"或某个预设；参数在检查器里改，改完立即能看到。</div>
      <input className="input" placeholder={m.search} value={q} onChange={(e) => setQ(e.target.value)} />
      {groups.map((g) =>
        !g.items.length ? null : (
          <div key={g.c}>
            <div className="label">{g.c}</div>
            <div className="grid grid-cols-2 gap-2">
            {g.items.map((e) => (
              <div key={e.id} className="border border-line bg-panel2 text-xs flex flex-col">
                <EffectThumb effect={e} preset={hoverPreset[e.id]} projectId={projectId} assets={assets} />
                <div className="p-2 space-y-1.5 flex-1 flex flex-col">
                  <div className="flex items-center gap-1">
                    <b className="text-ink truncate" title={e.englishName}>
                      {e.name}
                    </b>
                    <span className="flex-1" />
                    <button className="btn btn-sm" disabled={!shot || shot.locked} onClick={() => onApply(e)} title={t.applyEffect}>
                      {zh.common.apply}
                    </button>
                  </div>
                  <div className="text-mute line-clamp-2" title={e.prompt}>
                    {e.prompt}
                  </div>
                  {e.presets.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {e.presets.map((p) => (
                        <button key={p.name} className="chip hover:border-accent" disabled={!shot || shot.locked} onMouseEnter={() => setHoverPreset((h) => ({ ...h, [e.id]: p.params }))} onClick={() => onApply(e, p.params)}>
                          {p.name}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ))}
            </div>
          </div>
        ),
      )}
    </div>
  );
}

function Refs({ id, shot, assets, onCall }: { id: string; shot: Shot | null; assets: { id: string; path: string; originalName: string; posterPath?: string }[]; onCall: (m: string, p: string, b?: object) => Promise<unknown> }) {
  const [borrow, setBorrow] = useState('运动节奏, 构图');
  const [avoid, setAvoid] = useState('内容, 配色');
  return (
    <div className="space-y-3 text-xs">
      <div className="text-mute">参考只借视觉语言（运动、构图、节奏、字体），不抄内容。参考文件放在"03-参考资料"（素材库导入时选"参考"）。</div>
      {!assets.length && <div className="text-mute/70">还没有参考素材。</div>}
      {shot && (
        <div className="grid grid-cols-2 gap-2">
          <label>
            <span className="label">{t.borrow}</span>
            <input className="input" value={borrow} onChange={(e) => setBorrow(e.target.value)} />
          </label>
          <label>
            <span className="label">{t.avoid}</span>
            <input className="input" value={avoid} onChange={(e) => setAvoid(e.target.value)} />
          </label>
        </div>
      )}
      {assets.map((a) => (
        <div key={a.id} className="panel bg-panel2 p-2 flex gap-2 items-center">
          {a.posterPath && <img src={fileUrl(id, a.posterPath)} className="w-20 rounded" />}
          <div className="flex-1 truncate">{a.originalName}</div>
          <button
            className="btn btn-sm"
            disabled={!shot || shot.locked}
            onClick={() =>
              shot &&
              void onCall('PATCH', `/shots/${shot.id}`, {
                refs: [...shot.refs, { file: a.path, borrow: borrow.split(/[,，]/).map((x) => x.trim()).filter(Boolean), avoid: avoid.split(/[,，]/).map((x) => x.trim()).filter(Boolean) }],
              })
            }
          >
            用于 {shot?.id ?? '…'}
          </button>
        </div>
      ))}
      {shot?.refs.map((r, i) => (
        <div key={i} className="chip text-ink">
          {r.file.split('/').pop()} · 借鉴 {r.borrow.join('/')} · 避免 {r.avoid.join('/')}
        </div>
      ))}
    </div>
  );
}
