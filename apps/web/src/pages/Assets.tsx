import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatTimecode, type AssetKind, type EffectManifest, type ShotPlan } from '@vibedeck/core';
import { api, fileUrl, useProject, useProjectEvents } from '../api';
import { zh } from '../i18n/zh';
import { useUi } from '../store';

const t = zh.assets;
type Tab = 'files' | 'effects' | 'rules' | 'skills';

export function Assets() {
  const { id } = useParams() as { id?: string };
  const [tab, setTab] = useState<Tab>(id ? 'files' : 'effects');
  const tabs: Tab[] = id ? ['files', 'effects', 'rules', 'skills'] : ['effects'];
  return (
    <div className="h-full flex flex-col p-3 gap-3 min-h-0">
      <div className="flex items-center gap-1">
        <span className="h-title mr-3">{t.title}</span>
        {tabs.map((k) => (
          <button key={k} className={`btn btn-sm ${tab === k ? 'border-primary text-ink' : ''}`} onClick={() => setTab(k)}>
            {t.tabs[k]}
          </button>
        ))}
      </div>
      <div className="flex-1 min-h-0 overflow-auto">
        {tab === 'files' && id && <Files id={id} />}
        {tab === 'effects' && <Effects id={id} />}
        {tab === 'rules' && id && <Rules id={id} />}
        {tab === 'skills' && id && <Skills id={id} />}
      </div>
    </div>
  );
}

function Files({ id }: { id: string }) {
  const { data } = useProject(id);
  useProjectEvents(id);
  const qc = useQueryClient();
  const notify = useUi((s) => s.notify);
  const input = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<AssetKind | ''>('');
  const assets = data?.assets ?? [];
  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    const fd = new FormData();
    if (kind) fd.append('kind', kind);
    for (const f of Array.from(files)) fd.append('file', f, f.name);
    try {
      await fetch(`/api/projects/${id}/assets`, { method: 'POST', body: fd }).then((r) => (r.ok ? r.json() : r.json().then((j) => Promise.reject(new Error(j.error)))));
      void qc.invalidateQueries({ queryKey: ['project', id] });
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  };
  return (
    <div className="panel">
      <div
        className="p-3 flex items-center gap-2 border-b border-line"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          void upload(e.dataTransfer.files);
        }}
      >
        <select className="input !w-auto !h-8" value={kind} onChange={(e) => setKind(e.target.value as AssetKind)}>
          <option value="">按扩展名自动分类</option>
          {Object.entries(t.kinds).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <button className="btn btn-primary" onClick={() => input.current?.click()}>
          {t.import}
        </button>
        <span className="text-xs text-mute">也可以把文件拖到这一栏。原始文件导入后只读，所有修改都在副本和工程文件上进行。</span>
        <input ref={input} type="file" multiple hidden onChange={(e) => void upload(e.target.files)} />
      </div>
      <table className="w-full text-xs">
        <thead className="text-mute">
          <tr className="text-left">
            <th className="p-2 w-24"></th>
            <th className="p-2">文件</th>
            <th className="p-2 w-32">{t.kind}</th>
            <th className="p-2 w-24">时长</th>
            <th className="p-2 w-28">规格</th>
            <th className="p-2">位置</th>
          </tr>
        </thead>
        <tbody>
          {assets.map((a) => (
            <tr key={a.id} className="border-t border-line">
              <td className="p-2">{a.posterPath ? <img src={fileUrl(id, a.posterPath)} className="w-20 rounded" /> : <div className="w-20 h-11 bg-bg rounded" />}</td>
              <td className="p-2 text-ink">{a.originalName}</td>
              <td className="p-2">
                <select
                  className="input !h-7"
                  value={a.kind}
                  onChange={(e) =>
                    void api('PATCH', `/api/projects/${id}/assets/${a.id}`, { kind: e.target.value }).then(() => qc.invalidateQueries({ queryKey: ['project', id] }))
                  }
                >
                  {Object.entries(t.kinds).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </td>
              <td className="p-2 font-mono">{a.probe.duration ? formatTimecode(a.probe.duration) : '—'}</td>
              <td className="p-2 text-mute">{a.probe.hasVideo ? `${a.probe.width}×${a.probe.height} ${a.probe.fps ? Math.round(a.probe.fps) + 'fps' : ''}` : a.probe.hasAudio ? `${a.probe.sampleRate ?? ''} Hz` : '—'}</td>
              <td className="p-2 font-mono text-[11px] text-mute break-all">{a.path}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!assets.length && <div className="p-6 text-mute text-sm">还没有素材。</div>}
    </div>
  );
}

function EffectRow({ e, children }: { e: EffectManifest; children?: React.ReactNode }) {
  return (
    <div className="panel bg-panel2 p-3 text-xs space-y-1">
      <div className="flex items-center gap-2">
        <b className="text-[13px]">{e.name}</b>
        <span className="text-mute">{e.englishName}</span>
        <span className="chip">{e.category}</span>
        {e.status === 'candidate' && <span className="chip border-warn text-warn">候选</span>}
        <span className="flex-1" />
        {children}
      </div>
      <div className="text-mute">适用：{e.useCases.join('、')} · 来源：{e.source}</div>
      <div className="text-ink/80">{e.prompt}</div>
    </div>
  );
}

function Effects({ id }: { id?: string }) {
  const qc = useQueryClient();
  const notify = useUi((s) => s.notify);
  const lib = useQuery({ queryKey: ['library'], queryFn: () => api<{ effects: EffectManifest[] }>('GET', '/api/library/effects') });
  const dir = useQuery({ queryKey: ['director', id], enabled: Boolean(id), queryFn: () => api<{ effects: EffectManifest[]; shotPlan: ShotPlan | null }>('GET', `/api/projects/${id}/director`) });
  const projectEffects = dir.data?.effects ?? [];
  const customShots = dir.data?.shotPlan?.shots.filter((s) => s.customComponent) ?? [];
  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      void qc.invalidateQueries({ queryKey: ['library'] });
      void qc.invalidateQueries({ queryKey: ['director', id] });
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  };
  return (
    <div className="grid gap-4" style={{ gridTemplateColumns: id ? '1fr 1fr' : '1fr' }}>
      {id && (
        <section className="space-y-2">
          <div className="label">本项目可用的模板（{projectEffects.length}）</div>
          {projectEffects.map((e) => (
            <EffectRow key={e.id} e={e} />
          ))}
          {customShots.length > 0 && (
            <>
              <div className="label pt-2">本项目写出来的自定义组件：通过审片后可以入库，留给以后的项目</div>
              {customShots.map((s) => (
                <div key={s.id} className="panel bg-panel2 p-3 text-xs flex items-center gap-2">
                  <b>{s.id}</b>
                  <span className="truncate flex-1">{s.text}</span>
                  <button
                    className="btn btn-sm"
                    onClick={() => {
                      const name = prompt('模板名称（中文）', s.intentNote.slice(0, 10) || s.id);
                      if (!name) return;
                      const eid = prompt('模板 id（小写字母、数字、连字符）', `custom-${s.id.toLowerCase()}`);
                      if (!eid) return;
                      void act(() => api('POST', `/api/projects/${id}/shots/${s.id}/promote`, { id: eid, name }));
                    }}
                  >
                    入库为候选
                  </button>
                </div>
              ))}
            </>
          )}
        </section>
      )}
      <section className="space-y-2">
        <div className="label">跨项目动效库（{lib.data?.effects.length ?? 0}）：候选要人工通过后，新项目才会带上</div>
        {!lib.data?.effects.length && <div className="text-mute text-xs">库里还没有东西。项目里好用的自定义组件可以在左边入库。</div>}
        {lib.data?.effects.map((e) => (
          <EffectRow key={e.id} e={e}>
            {e.status === 'candidate' ? (
              <button className="btn btn-sm btn-primary" onClick={() => void act(() => api('POST', `/api/library/effects/${e.id}/approve`))}>
                通过
              </button>
            ) : (
              <button className="btn btn-sm" onClick={() => void act(() => api('POST', `/api/library/effects/${e.id}/demote`))}>
                退回候选
              </button>
            )}
            {id && !projectEffects.some((x) => x.id === e.id) && (
              <button className="btn btn-sm" onClick={() => void act(() => api('POST', `/api/projects/${id}/effects/${e.id}/install`))}>
                加到本项目
              </button>
            )}
            <button className="btn btn-sm" onClick={() => confirm(`从库里删除 ${e.name}？`) && void act(() => api('POST', `/api/library/effects/${e.id}/remove`))}>
              {zh.common.delete}
            </button>
          </EffectRow>
        ))}
      </section>
    </div>
  );
}

function Rules({ id }: { id: string }) {
  const notify = useUi((s) => s.notify);
  const { data, refetch } = useQuery({ queryKey: ['text', id, 'AGENTS.md'], queryFn: () => api<{ text: string }>('GET', `/api/projects/${id}/text?path=AGENTS.md`) });
  const [text, setText] = useState('');
  useEffect(() => setText(data?.text ?? ''), [data]);
  return (
    <div className="panel p-3 h-full flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <span className="label !mb-0">{t.agents}</span>
        <span className="text-xs text-mute">AI 团队每次工作前都会读它。保存时旧版本自动留档（.vibe/versions）。</span>
        <span className="flex-1" />
        <button
          className="btn btn-primary btn-sm"
          disabled={text === data?.text}
          onClick={() =>
            void api('PUT', `/api/projects/${id}/text`, { path: 'AGENTS.md', text }).then(() => {
              notify(zh.common.saved, 'info');
              void refetch();
            })
          }
        >
          {zh.common.save}
        </button>
      </div>
      <textarea className="textarea flex-1 font-mono text-[12px] leading-relaxed" value={text} onChange={(e) => setText(e.target.value)} />
    </div>
  );
}

function Skills({ id }: { id: string }) {
  const notify = useUi((s) => s.notify);
  const [path, setPath] = useState('');
  return (
    <div className="panel p-4 space-y-3 text-sm max-w-2xl">
      <div className="text-ink">把这个项目的做法导出成 Skill</div>
      <div className="text-mute text-xs leading-relaxed">导出的文件夹包含 SKILL.md（流程、项目规则、动效模板表、复盘结论）和每个模板的 manifest / prompt / 组件，可以复制到 Claude Code 或其他支持 Skill 的工具里，让它按同样的方式做下一条视频。</div>
      <button
        className="btn btn-primary"
        onClick={() =>
          void api<{ path: string }>('POST', `/api/projects/${id}/skill-export`)
            .then((r) => setPath(r.path))
            .catch((e: Error) => notify(e.message, 'error'))
        }
      >
        导出 Skill
      </button>
      {path && <div className="font-mono text-xs text-ok break-all">已导出：{path}</div>}
    </div>
  );
}
