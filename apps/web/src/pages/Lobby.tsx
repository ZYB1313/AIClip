import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { STYLE_PRESETS } from '@vibedeck/core';
import { api, fileUrl, useProjects } from '../api';
import { zh } from '../i18n/zh';
import { useUi } from '../store';

const t = zh.lobby;

export function Lobby() {
  const { data } = useProjects();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const notify = useUi((s) => s.notify);
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const [openPath, setOpenPath] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const [form, setForm] = useState({ title: '', aspect: '16:9', targetDuration: 180, stylePreset: 'restrained-knowledge', platform: '', directorNote: '', budgetLimit: 20, script: '' });
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setForm({ ...form, [k]: e.target.type === 'number' ? Number(e.target.value) : e.target.value });

  const addFiles = (list: FileList | null) => {
    if (!list) return;
    const arr = Array.from(list);
    setFiles((f) => [...f, ...arr]);
    if (!form.title && arr[0]) setForm((x) => ({ ...x, title: arr[0].name.replace(/\.[^.]+$/, '') }));
  };

  const create = async () => {
    setBusy(true);
    try {
      const scriptFile = files.find((f) => /\.(md|txt)$/i.test(f.name));
      const script = form.script || (scriptFile ? await scriptFile.text() : '');
      const res = await api('POST', '/api/projects', { ...form, title: form.title || '未命名项目', script });
      const media = files.filter((f) => f !== scriptFile);
      if (media.length) {
        const fd = new FormData();
        fd.append('autoTranscribe', 'true');
        for (const f of media) fd.append('file', f, f.name);
        await api('POST', `/api/projects/${res.project.id}/assets`, fd);
      }
      await qc.invalidateQueries({ queryKey: ['projects'] });
      navigate(`/p/${res.project.id}/roughcut`);
    } catch (e) {
      notify((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const openExisting = async () => {
    try {
      const res = await api('POST', '/api/projects/open', { root: openPath.trim() });
      await qc.invalidateQueries({ queryKey: ['projects'] });
      navigate(`/p/${res.project.id}/roughcut`);
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  };

  return (
    <div className="h-full overflow-auto p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        <section className="panel p-5">
          <div className="flex items-center mb-4">
            <h2 className="h-title text-base">{t.newProject}</h2>
            <span className="flex-1" />
            <span className="text-mute text-xs">
              {t.root}：{data?.projectsRoot}
            </span>
          </div>
          <div
            className={`border-2 border-dashed rounded-lg p-6 text-center cursor-pointer mb-4 ${drag ? 'border-primary bg-primary/10' : 'border-line hover:border-mute'}`}
            onClick={() => input.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setDrag(true);
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDrag(false);
              addFiles(e.dataTransfer.files);
            }}
          >
            <div className="text-ink">{t.drop}</div>
            <div className="text-mute text-xs mt-1">{t.dropHint}</div>
            <input ref={input} type="file" multiple hidden onChange={(e) => addFiles(e.target.files)} />
          </div>
          {files.length > 0 && (
            <div className="mb-4 flex flex-wrap gap-2">
              {files.map((f, i) => (
                <span key={i} className="chip text-ink">
                  {f.name} · {(f.size / 1e6).toFixed(1)} MB
                  <button className="text-mute hover:text-accent" onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="grid grid-cols-4 gap-3">
            <label className="col-span-2">
              <span className="label">{t.name}</span>
              <input className="input" value={form.title} onChange={set('title')} placeholder="第 3 期 · AI 剪辑工作台" />
            </label>
            <label>
              <span className="label">{t.aspect}</span>
              <select className="input" value={form.aspect} onChange={set('aspect')}>
                <option value="16:9">16:9 横屏</option>
                <option value="9:16">9:16 竖屏</option>
                <option value="1:1">1:1 方形</option>
              </select>
            </label>
            <label>
              <span className="label">{t.duration}</span>
              <input className="input" type="number" min={10} value={form.targetDuration} onChange={set('targetDuration')} />
            </label>
            <label>
              <span className="label">{t.style}</span>
              <select className="input" value={form.stylePreset} onChange={set('stylePreset')}>
                {STYLE_PRESETS.map((s) => (
                  <option key={s} value={s}>
                    {zh.styles[s]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span className="label">{t.platform}</span>
              <input className="input" value={form.platform} onChange={set('platform')} placeholder="B 站 / 抖音 / 视频号" />
            </label>
            <label>
              <span className="label">{t.budget}</span>
              <input className="input" type="number" min={0} value={form.budgetLimit} onChange={set('budgetLimit')} />
            </label>
            <label className="col-span-4">
              <span className="label">{t.director}</span>
              <input className="input" value={form.directorNote} onChange={set('directorNote')} placeholder={t.directorPh} />
            </label>
            <label className="col-span-4">
              <span className="label">{t.script}</span>
              <textarea className="textarea h-20" value={form.script} onChange={set('script')} placeholder={t.scriptPh} />
            </label>
          </div>
          <div className="flex justify-end mt-4">
            <button className="btn btn-primary" disabled={busy} onClick={create}>
              {busy ? t.creating : t.create}
            </button>
          </div>
        </section>

        <section>
          <div className="flex items-center gap-2 mb-3">
            <h2 className="h-title">{t.inProgress}</h2>
            <span className="flex-1" />
            <input className="input max-w-md" value={openPath} onChange={(e) => setOpenPath(e.target.value)} placeholder={t.openPh} />
            <button className="btn" disabled={!openPath.trim()} onClick={openExisting}>
              {t.openFolder}
            </button>
          </div>
          {data?.projects.length === 0 && <div className="text-mute">{t.empty}</div>}
          <div className="grid grid-cols-3 gap-4">
            {data?.projects.map((p) => (
              <button key={p.project.id} className="panel text-left overflow-hidden hover:border-mute" onClick={() => navigate(`/p/${p.project.id}/roughcut`)}>
                <div className="aspect-video bg-bg flex items-center justify-center">
                  {p.poster ? <img src={fileUrl(p.project.id, p.poster)} className="w-full h-full object-cover" /> : <span className="text-mute text-2xl">▦</span>}
                </div>
                <div className="p-3">
                  <div className="font-medium truncate">{p.project.title}</div>
                  <div className="flex items-center gap-2 mt-1.5 text-xs text-mute">
                    <span className="chip">{zh.stage[p.project.stage]}</span>
                    <span>{p.project.currentVersion}</span>
                    <span>¥{p.cost.toFixed(2)}</span>
                    <span>
                      {p.assetCount} {t.assets}
                    </span>
                    <span className="flex-1" />
                    <span>{new Date(p.project.updatedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                  </div>
                </div>
              </button>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
