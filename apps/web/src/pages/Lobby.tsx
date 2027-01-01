import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { STYLE_PRESETS } from '@aiclip/core';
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

  const projects = data?.projects ?? [];
  return (
    <div className="h-full overflow-auto">
      <div className="max-w-[1280px] mx-auto px-10 py-10 grid gap-14" style={{ gridTemplateColumns: 'minmax(0,7fr) minmax(0,5fr)' }}>
        <section>
          <div className="kicker mb-3">AIClip · 个人 AI 剪辑台</div>
          <h1 className="h-display text-[34px] leading-tight mb-2">{t.newProject}</h1>
          <p className="text-mute mb-8">放进口播素材，AI 剪辑组先转写、标出可以删的地方；每一步都由你确认后再往下走。</p>

          <div
            className={`relative border rounded-sm px-6 py-9 cursor-pointer mb-6 transition-colors ${drag ? 'border-accent bg-accent/5' : 'border-line2 hover:border-mute'}`}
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
            <span className="absolute left-0 top-0 w-3 h-3 border-l border-t border-mute" />
            <span className="absolute right-0 top-0 w-3 h-3 border-r border-t border-mute" />
            <span className="absolute left-0 bottom-0 w-3 h-3 border-l border-b border-mute" />
            <span className="absolute right-0 bottom-0 w-3 h-3 border-r border-b border-mute" />
            <div className="text-ink text-[14px]">{t.drop}</div>
            <div className="text-faint text-xs mt-1.5">{t.dropHint}</div>
            <input ref={input} type="file" multiple hidden onChange={(e) => addFiles(e.target.files)} />
          </div>
          {files.length > 0 && (
            <ul className="mb-6 border-t border-line">
              {files.map((f, i) => (
                <li key={i} className="flex items-center gap-3 py-1.5 border-b border-line text-xs">
                  <span className="text-ink truncate flex-1">{f.name}</span>
                  <span className="tc text-faint">{(f.size / 1e6).toFixed(1)} MB</span>
                  <button className="text-faint hover:text-accent" onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                    移除
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="grid grid-cols-6 gap-x-4 gap-y-4">
            <label className="col-span-4">
              <span className="label">{t.name}</span>
              <input className="input" value={form.title} onChange={set('title')} placeholder="第 3 期 · AI 剪辑工作台" />
            </label>
            <label className="col-span-2">
              <span className="label">{t.aspect}</span>
              <select className="input" value={form.aspect} onChange={set('aspect')}>
                <option value="16:9">16:9 横屏</option>
                <option value="9:16">9:16 竖屏</option>
                <option value="1:1">1:1 方形</option>
              </select>
            </label>
            <label className="col-span-2">
              <span className="label">{t.style}</span>
              <select className="input" value={form.stylePreset} onChange={set('stylePreset')}>
                {STYLE_PRESETS.map((s) => (
                  <option key={s} value={s}>
                    {zh.styles[s]}
                  </option>
                ))}
              </select>
            </label>
            <label className="col-span-2">
              <span className="label">{t.duration}</span>
              <input className="input tc" type="number" min={10} value={form.targetDuration} onChange={set('targetDuration')} />
            </label>
            <label className="col-span-2">
              <span className="label">{t.budget}</span>
              <input className="input tc" type="number" min={0} value={form.budgetLimit} onChange={set('budgetLimit')} />
            </label>
            <label className="col-span-6">
              <span className="label">{t.director}</span>
              <input className="input" value={form.directorNote} onChange={set('directorNote')} placeholder={t.directorPh} />
            </label>
            <details className="col-span-6 group">
              <summary className="text-xs text-mute cursor-pointer select-none hover:text-ink">文案与平台（可选）</summary>
              <div className="grid grid-cols-6 gap-4 mt-3">
                <label className="col-span-6">
                  <span className="label">{t.platform}</span>
                  <input className="input" value={form.platform} onChange={set('platform')} placeholder="B 站 / 抖音 / 视频号" />
                </label>
                <label className="col-span-6">
                  <span className="label">{t.script}</span>
                  <textarea className="textarea h-24" value={form.script} onChange={set('script')} placeholder={t.scriptPh} />
                </label>
              </div>
            </details>
          </div>
          <div className="flex items-center gap-4 mt-7 pt-5 border-t border-line">
            <span className="text-faint text-xs truncate">
              {t.root} <span className="tc text-mute">{data?.projectsRoot}</span>
            </span>
            <span className="flex-1" />
            <button className="btn btn-primary h-9 px-5" disabled={busy} onClick={create}>
              {busy ? t.creating : t.create}
            </button>
          </div>
        </section>

        <section className="min-w-0">
          <div className="flex items-baseline gap-3 mb-4">
            <h2 className="h-title">{t.inProgress}</h2>
            <span className="tc text-faint text-xs">{projects.length}</span>
          </div>
          {projects.length === 0 && <div className="text-mute border-t border-line pt-4">{t.empty}</div>}
          <ul className="border-t border-line">
            {projects.map((p) => (
              <li key={p.project.id}>
                <button className="w-full flex gap-4 py-3 border-b border-line text-left group" onClick={() => navigate(`/p/${p.project.id}/roughcut`)}>
                  <div className="w-[104px] shrink-0 aspect-video bg-panel2 overflow-hidden">
                    {p.poster && <img src={fileUrl(p.project.id, p.poster)} className="w-full h-full object-cover opacity-80 group-hover:opacity-100 transition-opacity" />}
                  </div>
                  <div className="min-w-0 flex-1 flex flex-col justify-center gap-1">
                    <div className="text-ink truncate group-hover:underline underline-offset-4 decoration-line2">{p.project.title}</div>
                    <div className="flex items-center gap-3 text-[11px] text-mute">
                      <span>{zh.stage[p.project.stage]}</span>
                      <span className="tc">{p.project.currentVersion}</span>
                      <span>
                        {p.assetCount} {t.assets}
                      </span>
                      <span className="flex-1" />
                      <span className="tc text-faint">{new Date(p.project.updatedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
                    </div>
                  </div>
                </button>
              </li>
            ))}
          </ul>
          <div className="mt-8">
            <span className="label">{t.openFolder}</span>
            <div className="flex gap-2">
              <input className="input" value={openPath} onChange={(e) => setOpenPath(e.target.value)} placeholder={t.openPh} />
              <button className="btn" disabled={!openPath.trim()} onClick={openExisting}>
                {zh.common.open}
              </button>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
