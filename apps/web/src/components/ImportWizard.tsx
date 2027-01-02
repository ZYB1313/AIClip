import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { FILES, formatTimecode, type Asset, type AssetKind } from '@aiclip/core';
import { api } from '../api';
import { zh } from '../i18n/zh';
import { useUi } from '../store';
import { Icon } from './Icon';

const t = zh.wizard;

export type Role = 'aroll-video' | 'voiceover' | 'broll' | 'image' | 'screenshot' | 'bgm' | 'sfx' | 'ref' | 'script';
export const ROLES: Role[] = ['aroll-video', 'voiceover', 'broll', 'image', 'screenshot', 'bgm', 'sfx', 'ref', 'script'];
const KIND_OF: Record<Role, AssetKind | null> = { 'aroll-video': 'aroll', voiceover: 'aroll', broll: 'broll', image: 'image', screenshot: 'screenshot', bgm: 'bgm', sfx: 'sfx', ref: 'ref', script: null };
export const ROLE_COLOR: Record<Role, string> = {
  'aroll-video': 'border-accent text-accent',
  voiceover: 'border-accent text-accent',
  broll: 'border-primary text-primary',
  image: 'border-primary text-primary',
  screenshot: 'border-primary text-primary',
  bgm: 'border-ok text-ok',
  sfx: 'border-ok text-ok',
  ref: 'border-line2 text-mute',
  script: 'border-warn text-warn',
};

type MediaType = 'video' | 'audio' | 'image' | 'text' | 'other';
interface Staged {
  key: string;
  file: File;
  type: MediaType;
  url: string;
  role: Role;
  /** role still chosen by the guesser (the user has not picked one) */
  auto: boolean;
  duration?: number;
}

const typeOf = (f: File): MediaType => {
  if (f.type.startsWith('video/') || /\.(mp4|mov|mkv|webm|avi|m4v|mts)$/i.test(f.name)) return 'video';
  if (f.type.startsWith('audio/') || /\.(wav|mp3|m4a|aac|flac|ogg|opus)$/i.test(f.name)) return 'audio';
  if (f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name)) return 'image';
  if (/\.(md|txt)$/i.test(f.name)) return 'text';
  return 'other';
};

/** First guess from name, type and length; re-run when durations arrive, only for rows the user has not touched. */
function guess(list: Staged[], hasVoice: boolean, preferVisuals = false): Staged[] {
  const videos = list.filter((x) => x.type === 'video' && !/参考|ref|reference/i.test(x.file.name) && !/b-?roll|空镜|录屏|screen|素材/i.test(x.file.name));
  const longest = Math.max(0, ...videos.map((v) => v.duration ?? 0));
  return list.map((x) => {
    if (!x.auto) return x;
    const n = x.file.name;
    let role: Role;
    if (x.type === 'text') role = 'script';
    else if (x.type === 'image') role = /截图|screenshot|屏幕|snip/i.test(n) ? 'screenshot' : /参考|ref/i.test(n) ? 'ref' : 'image';
    else if (x.type === 'audio' && preferVisuals) role = /sfx|音效|whoosh|swoosh|ding|click/i.test(n) ? 'sfx' : 'bgm';
    else if (x.type === 'audio') role = /bgm|music|音乐|配乐|伴奏|背景/i.test(n) ? 'bgm' : /sfx|音效|whoosh|swoosh|ding|click/i.test(n) ? 'sfx' : 'voiceover';
    else if (x.type === 'video') {
      if (preferVisuals) role = /参考|ref|reference/i.test(n) ? 'ref' : 'broll';
      else if (/参考|ref|reference/i.test(n)) role = 'ref';
      else if (/b-?roll|空镜|录屏|screen|素材/i.test(n)) role = 'broll';
      else if (/口播|录制|talk|aroll|a-roll|主讲/i.test(n)) role = 'aroll-video';
      else {
        const d = x.duration ?? 0;
        // the long recordings are the talking head; short clips are cutaways
        role = !hasVoice && videos.length <= 1 ? 'aroll-video' : longest > 0 && d >= Math.max(45, longest * 0.5) ? 'aroll-video' : 'broll';
      }
    } else role = 'broll';
    return { ...x, role };
  });
}

function Thumb({ s, big = false }: { s: Staged; big?: boolean }) {
  const cls = big ? 'w-full max-h-[320px] bg-black' : 'w-16 h-9 object-cover bg-black rounded-sm shrink-0';
  if (s.type === 'video') return <video src={s.url} className={cls} muted preload="metadata" controls={big} />;
  if (s.type === 'image') return <img src={s.url} className={big ? 'w-full max-h-[320px] object-contain bg-black' : cls} />;
  if (s.type === 'audio') return big ? <audio src={s.url} controls className="w-full" /> : <div className={`${cls} grid place-items-center text-mute`}>♪</div>;
  return big ? <div className="text-mute text-xs">{s.file.name}</div> : <div className={`${cls} grid place-items-center text-faint text-[10px]`}>TXT</div>;
}

/**
 * Import wizard: files are staged first, each gets a role ("what is this?") and a place in the order, then
 * everything goes up in one request (kind before each file), voice recordings are put in the chosen order.
 */
/** preferVisuals: opened from the editing bin after the rough cut, so videos are B-roll unless told otherwise */
export function ImportWizard({ projectId, assets, initial, onClose, preferVisuals = false }: { projectId: string; assets: Asset[]; initial: File[]; onClose: () => void; preferVisuals?: boolean }) {
  const qc = useQueryClient();
  const notify = useUi((s) => s.notify);
  const hasVoice = assets.some((a) => a.kind === 'aroll');
  const [items, setItems] = useState<Staged[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [autoTranscribe, setAutoTranscribe] = useState(true);
  const [progress, setProgress] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const add = (files: File[]) => {
    const fresh: Staged[] = files
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))
      .map((file) => ({ key: `${file.name}_${file.size}_${Math.random().toString(36).slice(2, 7)}`, file, type: typeOf(file), url: URL.createObjectURL(file), role: 'broll' as Role, auto: true }));
    setItems((cur) => guess([...cur, ...fresh], hasVoice, preferVisuals));
    if (fresh[0]) setSel((s) => s ?? fresh[0].key);
    // read durations in the browser so the guess can tell a long talking head from a short cutaway
    for (const f of fresh) {
      if (f.type !== 'video' && f.type !== 'audio') continue;
      const el = document.createElement(f.type);
      el.preload = 'metadata';
      el.onloadedmetadata = () => setItems((cur) => guess(cur.map((x) => (x.key === f.key ? { ...x, duration: el.duration } : x)), hasVoice, preferVisuals));
      el.src = f.url;
    }
  };
  const seeded = useRef(false);
  useEffect(() => {
    // once only (StrictMode runs mount effects twice in development)
    if (seeded.current || !initial.length) return;
    seeded.current = true;
    add(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => () => items.forEach((x) => URL.revokeObjectURL(x.url)), []); // eslint-disable-line react-hooks/exhaustive-deps

  const setRole = (key: string, role: Role) => setItems((cur) => cur.map((x) => (x.key === key ? { ...x, role, auto: false } : x)));
  const move = (from: number, to: number) => {
    if (to < 0 || to >= items.length || from === to) return;
    const next = items.slice();
    const [x] = next.splice(from, 1);
    next.splice(to, 0, x);
    setItems(next);
  };
  const voiceNo = useMemo(() => {
    const m = new Map<string, number>();
    let n = assets.filter((a) => a.kind === 'aroll').length;
    for (const x of items) if (KIND_OF[x.role] === 'aroll') m.set(x.key, ++n);
    return m;
  }, [items, assets]);

  const start = async () => {
    const media = items.filter((x) => KIND_OF[x.role]);
    const scripts = items.filter((x) => x.role === 'script');
    try {
      setProgress(0);
      for (const sc of scripts) await api('PUT', `/api/projects/${projectId}/text`, { path: FILES.script, text: await sc.file.text() });
      if (media.length) {
        const fd = new FormData();
        fd.append('autoTranscribe', String(autoTranscribe));
        for (const x of media) {
          fd.append('kind', KIND_OF[x.role]!);
          fd.append('file', x.file, x.file.name);
        }
        const res = await new Promise<{ imported: { asset: Asset; duplicate: boolean }[] }>((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.open('POST', `/api/projects/${projectId}/assets`);
          xhr.upload.onprogress = (e) => e.lengthComputable && setProgress(e.loaded / e.total);
          xhr.onload = () => {
            const j = xhr.responseText ? JSON.parse(xhr.responseText) : {};
            if (xhr.status >= 200 && xhr.status < 300) resolve(j);
            else reject(new Error(j.error ?? xhr.statusText));
          };
          xhr.onerror = () => reject(new Error('上传失败'));
          xhr.send(fd);
        });
        // voice recordings in the order of the list, after the ones already in the project
        const newVoice = res.imported.map((r, i) => ({ r, x: media[i] })).filter(({ x }) => KIND_OF[x.role] === 'aroll').map(({ r }) => r.asset.id);
        if (newVoice.length) {
          const before = assets.filter((a) => a.kind === 'aroll' && !newVoice.includes(a.id)).sort((a, b) => a.order - b.order).map((a) => a.id);
          await api('POST', `/api/projects/${projectId}/assets/reorder`, { ids: [...before, ...newVoice] });
        }
        // other material keeps the list order too (bins sort by it)
        const base = assets.length;
        await Promise.all(res.imported.map((r, i) => (KIND_OF[media[i].role] === 'aroll' || r.duplicate ? null : api('PATCH', `/api/projects/${projectId}/assets/${r.asset.id}`, { order: base + i }))));
      }
      await qc.invalidateQueries({ queryKey: ['project', projectId] });
      void qc.invalidateQueries({ queryKey: ['roughcut', projectId] });
      notify(`${t.done}：${items.length}`);
      onClose();
    } catch (e) {
      notify((e as Error).message, 'error');
      setProgress(null);
    }
  };

  const cur = items.find((x) => x.key === sel);
  return (
    <div className="fixed inset-0 z-40 bg-black/70 grid place-items-center p-6" onClick={(e) => e.target === e.currentTarget && progress === null && onClose()}>
      <div
        className="panel bg-panel w-full max-w-[1100px] max-h-full flex flex-col"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          add(Array.from(e.dataTransfer.files));
        }}
      >
        <div className="px-4 h-12 flex items-center gap-3 border-b border-line">
          <span className="h-title text-base">{t.title}</span>
          <span className="text-xs text-mute">{t.intro}</span>
          <span className="flex-1" />
          <button className="btn btn-sm" onClick={() => input.current?.click()}>
            {items.length ? t.addMore : t.pick}
          </button>
          <input ref={input} type="file" multiple hidden onChange={(e) => add(Array.from(e.target.files ?? []))} />
        </div>
        <div className="flex-1 min-h-0 grid" style={{ gridTemplateColumns: 'minmax(0,1.6fr) minmax(280px,1fr)' }}>
          <div className="overflow-auto border-r border-line">
            {!items.length && (
              <button className="m-4 w-[calc(100%-2rem)] border border-dashed border-line2 py-16 text-mute hover:border-mute" onClick={() => input.current?.click()}>
                {t.drop}
              </button>
            )}
            <ol>
              {items.map((x, i) => (
                <li
                  key={x.key}
                  draggable={progress === null}
                  onDragStart={() => setDrag(i)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.stopPropagation();
                    if (drag !== null) move(drag, i);
                    setDrag(null);
                  }}
                  onClick={() => setSel(x.key)}
                  className={`flex items-center gap-2 px-3 py-2 border-b border-line cursor-grab ${sel === x.key ? 'bg-panel2' : 'hover:bg-panel2/50'} ${drag === i ? 'opacity-40' : ''}`}
                >
                  <span className="tc text-[11px] text-faint w-5 text-right">{i + 1}</span>
                  <span className="text-faint">⋮⋮</span>
                  <Thumb s={x} />
                  <div className="flex-1 min-w-0">
                    <div className="text-[13px] text-ink truncate" title={x.file.name}>
                      {x.file.name}
                    </div>
                    <div className="text-[11px] text-mute flex gap-2">
                      <span>{x.duration ? formatTimecode(x.duration) : x.type === 'image' ? '图片' : x.type === 'text' ? '文本' : '—'}</span>
                      <span>{(x.file.size / 1e6).toFixed(1)} MB</span>
                      {voiceNo.has(x.key) && <span className="text-accent">{t.voiceNo.replace('{n}', String(voiceNo.get(x.key)))}</span>}
                    </div>
                  </div>
                  <select className={`input !w-36 !h-8 ${ROLE_COLOR[x.role]}`} value={x.role} onClick={(e) => e.stopPropagation()} onChange={(e) => setRole(x.key, e.target.value as Role)}>
                    {ROLES.filter((r) => (r === 'script' ? x.type === 'text' : x.type !== 'text')).map((r) => (
                      <option key={r} value={r}>
                        {t.roles[r].label}
                      </option>
                    ))}
                  </select>
                  <button className="text-mute hover:text-ink px-1" title={zh.assets.up} onClick={(e) => (e.stopPropagation(), move(i, i - 1))}>
                    ↑
                  </button>
                  <button className="text-mute hover:text-ink px-1" title={zh.assets.down} onClick={(e) => (e.stopPropagation(), move(i, i + 1))}>
                    ↓
                  </button>
                  <button className="text-faint hover:text-danger px-1" onClick={(e) => (e.stopPropagation(), setItems(items.filter((y) => y.key !== x.key)))}>
                    <Icon name="close" size={11} />
                  </button>
                </li>
              ))}
            </ol>
          </div>
          <div className="overflow-auto p-4 space-y-4">
            {cur && (
              <div className="space-y-2">
                <div className="label">{t.preview}</div>
                <Thumb s={cur} big />
                <div className="text-xs text-ink break-all">{cur.file.name}</div>
              </div>
            )}
            <div className="space-y-1.5">
              <div className="label">{zh.media.role}</div>
              {ROLES.map((r) => (
                <button
                  key={r}
                  disabled={!cur || (r === 'script') !== (cur.type === 'text')}
                  onClick={() => cur && setRole(cur.key, r)}
                  className={`w-full text-left px-2.5 py-1.5 border text-xs disabled:opacity-35 ${cur?.role === r ? `${ROLE_COLOR[r]} bg-panel2` : 'border-line hover:border-mute'}`}
                >
                  <b className={cur?.role === r ? '' : 'text-ink'}>{t.roles[r].label}</b>
                  <span className="block text-[11px] text-mute">{t.roles[r].hint}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="px-4 h-14 flex items-center gap-3 border-t border-line">
          <label className="flex items-center gap-2 text-xs text-mute">
            <input type="checkbox" checked={autoTranscribe} onChange={(e) => setAutoTranscribe(e.target.checked)} />
            {t.autoTranscribe}
          </label>
          {progress !== null && (
            <div className="flex items-center gap-2 text-xs text-mute">
              {t.uploading}
              <div className="w-40 h-1 bg-line">
                <div className="h-1 bg-accent" style={{ width: `${Math.round(progress * 100)}%` }} />
              </div>
              {Math.round(progress * 100)}%
            </div>
          )}
          <span className="flex-1" />
          <button className="btn" disabled={progress !== null} onClick={onClose}>
            {t.cancel}
          </button>
          <button className="btn btn-primary" disabled={!items.length || progress !== null} onClick={() => void start()}>
            {t.start} {items.length || ''}
          </button>
        </div>
      </div>
    </div>
  );
}
