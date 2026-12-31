import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DICTIONARY_CATEGORIES, formatTimecode, INTENT_LABELS, INTENTS, type AudioPlan, type Beatmap, type EffectManifest, type Shot, type ShotPlan, type Timeline } from '@vibedeck/core';
import { api, fileUrl, isActive, latestJob, useProject, useProjectEvents } from '../api';
import { JobLine } from '../components/Jobs';
import { Waveform } from '../components/Waveform';
import { zh } from '../i18n/zh';
import { useUi } from '../store';

const t = zh.director;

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
    <div className="h-full grid gap-3 p-3" style={{ gridTemplateColumns: '1fr 340px', gridTemplateRows: 'auto 1fr' }}>
      <MusicBar id={id} data={data} musicLocked={project.gates.musicLocked} busy={isActive(jMusic)} job={jMusic} onCall={call} bgms={(proj?.assets ?? []).filter((a) => a.kind === 'bgm')} />

      <section className="panel flex flex-col min-h-0 col-start-1">
        <div className="px-3 h-10 flex items-center gap-2 border-b border-line">
          <span className="h-title">{t.storyboard}</span>
          {data?.shotPlan?.source.mock && <span className="chip border-warn text-warn">{zh.common.mockBadge}</span>}
          {data?.shotPlan && (
            <span className="chip">
              {shots.filter((s) => s.visualType !== 'speaker').length} 动效 / {shots.length} 镜头
            </span>
          )}
          {project.gates.storyboardLocked && <span className="chip border-ok text-ok">🔒 {t.lockStoryboard}</span>}
          <span className="flex-1" />
          {!project.gates.musicLocked && <span className="text-warn text-xs">{t.musicFirst}</span>}
          <button
            className="btn btn-primary"
            disabled={project.gates.storyboardLocked || isActive(jStory)}
            onClick={() => void call('POST', '/storyboard/plan', { force: !project.gates.musicLocked && confirm(`${t.musicFirst}\n仍然继续？`) })}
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

      <aside className="panel flex flex-col min-h-0 row-start-2 col-start-2">
        <div className="flex border-b border-line">
          {(['inspector', 'dictionary', 'refs'] as const).map((d) => (
            <button key={d} className={`flex-1 h-10 text-xs ${drawer === d ? 'text-ink border-b-2 border-primary' : 'text-mute'}`} onClick={() => setDrawer(d)}>
              {d === 'inspector' ? t.inspector : d === 'dictionary' ? t.dictionary : t.refs}
            </button>
          ))}
        </div>
        <div className="flex-1 overflow-auto p-3">
          {drawer === 'inspector' && <Inspector id={id} shot={shot} effects={data?.effects ?? []} fps={fps} locked={project.gates.storyboardLocked} onCall={call} busy={isActive(jShot)} />}
          {drawer === 'dictionary' && <Dictionary effects={data?.effects ?? []} shot={shot} onApply={(e) => shot && void call('PATCH', `/shots/${shot.id}`, { effectId: e.id, layout: e.layouts[0], params: Object.fromEntries(Object.entries(e.paramsSchema).filter(([, v]) => v.default !== undefined).map(([k, v]) => [k, v.default])) })} />}
          {drawer === 'refs' && <Refs id={id} shot={shot} assets={(proj?.assets ?? []).filter((a) => a.kind === 'ref')} onCall={call} />}
        </div>
      </aside>
    </div>
  );
}

function MusicBar(props: { id: string; data?: DirectorData; musicLocked: boolean; busy: boolean; job?: Parameters<typeof JobLine>[0]['job']; bgms: { id: string; originalName: string; peaksPath?: string }[]; onCall: (m: string, p: string, b?: object) => Promise<unknown> }) {
  const { data, musicLocked, bgms } = props;
  const track = data?.beatmap?.tracks[0];
  const cue = data?.audioPlan?.bgm[0];
  const bgm = bgms.find((b) => b.id === (cue?.assetId ?? track?.assetId)) ?? bgms[0];
  const fps = data?.timeline?.fps ?? 30;
  const total = (data?.timeline?.durationFrames ?? 1) / fps;
  const pct = (sec: number) => `${Math.max(0, Math.min(100, (sec / total) * 100))}%`;
  const srcToTl = (src: number) => (cue ? cue.tlStartFrame / fps + (src - cue.srcIn) : src);
  return (
    <section className="panel col-span-2 p-3">
      <div className="flex items-center gap-2 mb-2">
        <span className="h-title">{t.music}</span>
        {track && <span className="chip">{track.bpm} BPM</span>}
        {data?.audioPlan?.source.mock && <span className="chip border-warn text-warn">{zh.common.mockBadge}</span>}
        {musicLocked && <span className="chip border-ok text-ok">🔒 已锁定</span>}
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
            <div className="absolute top-0 bottom-0 bg-primary/10" style={{ left: pct(cue.tlStartFrame / fps), width: pct((cue.tlEndFrame - cue.tlStartFrame) / fps) }}>
              <Waveform projectId={props.id} path={bgm.peaksPath} className="w-full h-full" color="#2d4e8f" range={[cue.srcIn, cue.srcOut]} />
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
        {shot.locked && <span className="absolute top-1.5 right-1.5 chip bg-bg/80 text-ok">🔒</span>}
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

function Inspector({ id, shot, effects, fps, locked, onCall, busy }: { id: string; shot: Shot | null; effects: EffectManifest[]; fps: number; locked: boolean; onCall: (m: string, p: string, b?: object) => Promise<unknown>; busy: boolean }) {
  const [tab, setTab] = useState<'content' | 'visual' | 'audio' | 'acceptance'>('content');
  const [params, setParams] = useState('');
  const [feedback, setFeedback] = useState('');
  useEffect(() => setParams(shot ? JSON.stringify(shot.params, null, 2) : ''), [shot]);
  const effect = effects.find((e) => e.id === shot?.effectId);
  if (!shot) return <div className="text-mute">{t.selectShot}</div>;
  const ro = shot.locked || locked;
  const patch = (body: object) => void onCall('PATCH', `/shots/${shot.id}`, body);
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <span className="h-title">{shot.id}</span>
        <span className={`text-xs ${STATUS_COLOR[shot.status]}`}>{STATUS_LABEL[shot.status]}</span>
        <span className="text-xs text-mute">r{shot.revision}</span>
        <span className="flex-1" />
        <span className="font-mono text-[11px] text-mute">{((shot.endFrame - shot.startFrame) / fps).toFixed(1)}s</span>
      </div>
      {shot.preview && <video key={shot.preview.path} src={fileUrl(id, shot.preview.path)} className="w-full rounded bg-black" controls loop autoPlay muted />}
      {shot.preview && (
        <div className="grid grid-cols-4 gap-1">
          {shot.preview.stills.map((s) => (
            <img key={s} src={fileUrl(id, s)} className="w-full rounded" />
          ))}
        </div>
      )}
      <div className="flex gap-1 flex-wrap">
        <button className="btn btn-primary btn-sm" disabled={ro || busy || shot.visualType === 'speaker'} onClick={() => void onCall('POST', `/shots/${shot.id}/generate`, { feedback })}>
          {shot.preview ? t.regenerate : t.generate}
        </button>
        <button className="btn btn-sm" disabled={ro || !shot.preview} onClick={() => void onCall('POST', `/shots/${shot.id}/approve`)}>
          {t.approve}
        </button>
        <button className="btn btn-sm" onClick={() => void onCall('POST', `/shots/${shot.id}/${shot.locked ? 'unlock' : 'lock'}`)}>
          {shot.locked ? t.unlockShot : t.lockShot}
        </button>
      </div>
      {shot.notes && <div className="text-xs text-warn">{shot.notes}</div>}
      <div className="flex border-b border-line">
        {(['content', 'visual', 'audio', 'acceptance'] as const).map((k) => (
          <button key={k} className={`flex-1 h-8 text-xs ${tab === k ? 'border-b-2 border-primary text-ink' : 'text-mute'}`} onClick={() => setTab(k)}>
            {t[k]}
          </button>
        ))}
      </div>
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
            <span className="label">修改意见（重新生成时交给动效设计师）</span>
            <textarea className="textarea h-14" value={feedback} onChange={(e) => setFeedback(e.target.value)} />
          </label>
        </div>
      )}
      {tab === 'visual' && (
        <div className="space-y-2 text-xs">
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
            <span className="label">{t.effect}</span>
            <select className="input" disabled={ro} value={shot.customComponent ? '__custom' : (shot.effectId ?? '')} onChange={(e) => (e.target.value === '__custom' ? patch({ custom: true }) : patch({ effectId: e.target.value || null }))}>
              <option value="">（无）</option>
              {effects.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name} · {e.englishName}
                </option>
              ))}
              <option value="__custom">自定义组件（没有合适模板时）</option>
            </select>
          </label>
          {effect && (
            <label className="block">
              <span className="label">{t.layout}</span>
              <select className="input" disabled={ro} value={shot.layout} onChange={(e) => patch({ layout: e.target.value })}>
                {effect.layouts.map((l) => (
                  <option key={l} value={l}>
                    {l === 'overlay' ? '叠加在人物画面上' : '整屏替换画面'}
                  </option>
                ))}
              </select>
            </label>
          )}
          {effect && (
            <label className="block">
              <span className="label">
                {t.params}（{Object.entries(effect.paramsSchema).map(([k, v]) => `${k}: ${v.description}`).join('；')}）
              </span>
              <textarea className="textarea h-36 font-mono text-[11px]" disabled={ro} value={params} onChange={(e) => setParams(e.target.value)} />
              <button
                className="btn btn-sm mt-1"
                disabled={ro}
                onClick={() => {
                  try {
                    patch({ params: JSON.parse(params) });
                  } catch {
                    alert('参数不是合法的 JSON');
                  }
                }}
              >
                {zh.common.save}
              </button>
            </label>
          )}
        </div>
      )}
      {tab === 'audio' && (
        <div className="space-y-2 text-xs">
          <div>
            {t.transitionIn}：{shot.transitionIn.type} · {t.transitionOut}：{shot.transitionOut.type}
          </div>
          <label className="block">
            <span className="label">{t.transitionOut}</span>
            <select className="input" disabled={ro} value={shot.transitionOut.type} onChange={(e) => patch({ transitionOut: { type: e.target.value, durationFrames: e.target.value === 'cut' ? 0 : 8 } })}>
              {['cut', 'dissolve', 'match-cut', 'whip-pan'].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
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

function Dictionary({ effects, shot, onApply }: { effects: EffectManifest[]; shot: Shot | null; onApply: (e: EffectManifest) => void }) {
  const groups = useMemo(() => DICTIONARY_CATEGORIES.map((c) => ({ c, items: effects.filter((e) => e.category === c) })), [effects]);
  return (
    <div className="space-y-4">
      <div className="text-[11px] text-mute">知道效果的名字，AI 就能实现它。先在这里找模板，没有合适的再让动效设计师写新组件。</div>
      {groups.map((g) => (
        <div key={g.c}>
          <div className="label">{g.c}</div>
          {!g.items.length && <div className="text-[11px] text-mute/60 mb-2">（暂无模板）</div>}
          {g.items.map((e) => (
            <div key={e.id} className="panel bg-panel2 p-2.5 mb-2 text-xs space-y-1">
              <div className="flex items-center gap-2">
                <b>{e.name}</b>
                <span className="text-mute">{e.englishName}</span>
                <span className="flex-1" />
                <button className="btn btn-sm" disabled={!shot || shot.locked} onClick={() => onApply(e)}>
                  {t.applyEffect}
                </button>
              </div>
              <div className="text-mute">适用：{e.useCases.join('、')}</div>
              <div className="text-ink/80">{e.prompt}</div>
            </div>
          ))}
        </div>
      ))}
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
