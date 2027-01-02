import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { FontPicker } from '../components/FontPicker';
import { zh } from '../i18n/zh';
import { useUi } from '../store';

const t = zh.settings;

interface Provider {
  id: string;
  kind: 'mock' | 'openai-compatible' | 'anthropic';
  label: string;
  baseUrl?: string;
  models: { llm?: string; vlm?: string; stt?: string; tts?: string; embed?: string };
  sttDialect?: 'openai' | 'glm';
  ttsVoice?: string;
  ttsVoices?: string[];
  prices?: { inPerM?: number; outPerM?: number; perAudioMin?: number; perImage?: number; perKChars?: number };
  httpProxy?: string;
}

interface UpdateInfo {
  current: string;
  latest: string | null;
  available: boolean;
  desktop: boolean;
  notes?: string;
  error?: string;
}

function UpdatePanel() {
  const notify = useUi((s) => s.notify);
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [started, setStarted] = useState(false);
  const check = async () => {
    setBusy(true);
    try {
      setInfo(await api<UpdateInfo>('GET', '/api/system/update'));
    } catch (e) {
      notify((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => void check(), []);
  const install = async () => {
    try {
      await api('POST', '/api/system/update/install');
      setStarted(true);
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  };
  return (
    <section className="panel p-4 space-y-2">
      <div className="flex items-center gap-3">
        <h2 className="h-title">{t.update}</h2>
        <span className="text-xs text-mute">
          {t.version} v{info?.current ?? '…'}
        </span>
        <span className="flex-1" />
        <button className="btn btn-sm" disabled={busy} onClick={() => void check()}>
          {t.checkUpdate}
        </button>
      </div>
      {info?.error && <div className="text-xs text-warn">{info.error}</div>}
      {info && !info.error && !info.available && <div className="text-xs text-ok">{t.latest}（GitHub 最新 v{info.latest}）</div>}
      {info?.available && (
        <div className="text-xs space-y-2">
          <div className="text-ink">
            {t.newVersion} v{info.latest}
          </div>
          {info.notes && <div className="text-mute whitespace-pre-wrap">{info.notes}</div>}
          {info.desktop ? (
            started ? (
              <div className="text-primary">{t.updating}</div>
            ) : (
              <button className="btn btn-primary btn-sm" onClick={() => void install()}>
                {t.installUpdate}
              </button>
            )
          ) : (
            <div className="text-mute">{t.devUpdate}</div>
          )}
        </div>
      )}
    </section>
  );
}
interface SettingsData {
  projectsRoot: string;
  recentProjects: string[];
  ai: { providers: Provider[]; routes: Record<string, string | undefined> };
  render: { concurrency: number; proxyEncoder: 'libx264' | 'h264_qsv'; finalCrf: number };
  defaults: { fps: number; subtitleFont: string; titleFont: string };
}

export function Settings() {
  const qc = useQueryClient();
  const notify = useUi((s) => s.notify);
  const { data } = useQuery({ queryKey: ['settings'], queryFn: () => api<{ settings: SettingsData; keys: Record<string, boolean> }>('GET', '/api/settings') });
  const { data: sys } = useQuery({ queryKey: ['system'], queryFn: () => api<Record<string, string>>('GET', '/api/system') });
  const [s, setS] = useState<SettingsData | null>(null);
  const [keys, setKeys] = useState<Record<string, string>>({});
  useEffect(() => {
    if (data && !s) setS(structuredClone(data.settings));
  }, [data, s]);
  if (!s) return <div className="p-6 text-mute">{zh.common.loading}</div>;

  const save = async () => {
    try {
      const res = await api<{ settings: SettingsData }>('PUT', '/api/settings', s);
      setS(res.settings);
      await qc.invalidateQueries({ queryKey: ['settings'] });
      notify(zh.common.saved);
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  };
  const saveKey = async (id: string) => {
    try {
      await api('PUT', `/api/settings/secrets/${id}`, { key: keys[id] });
      setKeys({ ...keys, [id]: '' });
      await qc.invalidateQueries({ queryKey: ['settings'] });
      notify(t.keyStored);
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  };
  const upd = (i: number, patch: Partial<Provider>) => setS({ ...s, ai: { ...s.ai, providers: s.ai.providers.map((p, j) => (j === i ? { ...p, ...patch } : p)) } });

  return (
    <div className="h-full overflow-auto p-6">
      <div className="max-w-5xl mx-auto space-y-5">
        <div className="flex items-center">
          <h1 className="h-title text-base">{t.title}</h1>
          <span className="flex-1" />
          <button className="btn btn-primary" onClick={save}>
            {zh.common.save}
          </button>
        </div>

        <section className="panel p-4 space-y-3">
          <div className="flex items-center">
            <h2 className="h-title">{t.providers}</h2>
            <span className="text-mute text-xs ml-3">{t.mockNote}</span>
            <span className="flex-1" />
            <button
              className="btn btn-sm"
              onClick={() => setS({ ...s, ai: { ...s.ai, providers: [...s.ai.providers, { id: `p${s.ai.providers.length}`, kind: 'openai-compatible', label: '新服务', baseUrl: '', models: {} }] } })}
            >
              + {t.addProvider}
            </button>
          </div>
          {s.ai.providers.map((p, i) => (
            <div key={i} className="panel bg-panel2 p-3 grid grid-cols-6 gap-2 items-end">
              <label>
                <span className="label">ID</span>
                <input className="input" value={p.id} disabled={p.kind === 'mock'} onChange={(e) => upd(i, { id: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })} />
              </label>
              <label>
                <span className="label">{t.kind}</span>
                <select className="input" value={p.kind} disabled={p.kind === 'mock'} onChange={(e) => upd(i, { kind: e.target.value as Provider['kind'] })}>
                  {p.kind === 'mock' && <option value="mock">mock</option>}
                  <option value="openai-compatible">OpenAI 兼容</option>
                  <option value="anthropic">Anthropic</option>
                </select>
              </label>
              <label className="col-span-2">
                <span className="label">{t.label}</span>
                <input className="input" value={p.label} onChange={(e) => upd(i, { label: e.target.value })} />
              </label>
              <label className="col-span-2">
                <span className="label">{t.baseUrl}</span>
                <input className="input" value={p.baseUrl ?? ''} disabled={p.kind === 'mock'} placeholder={p.kind === 'anthropic' ? '留空使用官方地址' : 'https://…/v1'} onChange={(e) => upd(i, { baseUrl: e.target.value || undefined })} />
              </label>
              {p.kind !== 'mock' && (
                <>
                  {(['llm', 'vlm', 'stt', 'tts', 'embed'] as const).map((m) => (
                    <label key={m}>
                      <span className="label">{t[m]}</span>
                      <input
                        className="input"
                        value={p.models[m] ?? ''}
                        disabled={(m === 'stt' || m === 'tts' || m === 'embed') && p.kind === 'anthropic'}
                        placeholder={m === 'stt' ? 'glm-asr-2512 / whisper-1' : m === 'tts' ? 'glm-tts / tts-1' : m === 'embed' ? 'embedding-3 / text-embedding-3-small' : ''}
                        onChange={(e) => upd(i, { models: { ...p.models, [m]: e.target.value || undefined } })}
                      />
                    </label>
                  ))}
                  {p.kind === 'openai-compatible' && (
                    <>
                      <label>
                        <span className="label">{t.sttDialect}</span>
                        <select className="input" value={p.sttDialect ?? ''} onChange={(e) => upd(i, { sttDialect: (e.target.value || undefined) as Provider['sttDialect'] })}>
                          {(['', 'openai', 'glm'] as const).map((d) => (
                            <option key={d} value={d}>
                              {t.sttDialects[d || 'auto']}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        <span className="label">{t.ttsVoice}</span>
                        <input className="input" value={p.ttsVoice ?? ''} placeholder="tongtong / alloy" onChange={(e) => upd(i, { ttsVoice: e.target.value || undefined })} />
                      </label>
                      <label className="col-span-2">
                        <span className="label">{t.ttsVoices}</span>
                        <input
                          className="input"
                          value={(p.ttsVoices ?? []).join(', ')}
                          placeholder="tongtong, chuichui, xiaochen"
                          onChange={(e) => upd(i, { ttsVoices: e.target.value.split(/[,，\s]+/).filter(Boolean) })}
                        />
                      </label>
                    </>
                  )}
                  <label>
                    <span className="label">{t.proxy}</span>
                    <input className="input" value={p.httpProxy ?? ''} placeholder="http://127.0.0.1:7890" onChange={(e) => upd(i, { httpProxy: e.target.value || undefined })} />
                  </label>
                  <label className="col-span-2">
                    <span className="label">
                      {t.key} · {data?.keys[p.id] ? <span className="text-ok">{t.keyStored}</span> : <span className="text-warn">{t.keyMissing}</span>}
                    </span>
                    <div className="flex gap-2">
                      <input className="input" type="password" autoComplete="off" value={keys[p.id] ?? ''} onChange={(e) => setKeys({ ...keys, [p.id]: e.target.value })} />
                      <button className="btn" disabled={(keys[p.id] ?? '').length < 8} onClick={() => void saveKey(p.id)}>
                        {t.setKey}
                      </button>
                    </div>
                  </label>
                  <div className="col-span-5 grid grid-cols-5 gap-2">
                    {(
                      [
                        ['inPerM', '输入 / 百万 token'],
                        ['outPerM', '输出 / 百万 token'],
                        ['perAudioMin', '转写 / 分钟'],
                        ['perImage', '每张图片'],
                        ['perKChars', '配音 / 千字'],
                      ] as const
                    ).map(([k, label]) => (
                      <label key={k}>
                        <span className="label">{label}</span>
                        <input className="input" type="number" step="0.01" value={p.prices?.[k] ?? ''} onChange={(e) => upd(i, { prices: { ...p.prices, [k]: e.target.value === '' ? undefined : Number(e.target.value) } })} />
                      </label>
                    ))}
                  </div>
                  <button className="btn btn-sm self-end" onClick={() => setS({ ...s, ai: { ...s.ai, providers: s.ai.providers.filter((_, j) => j !== i) } })}>
                    {zh.common.delete}
                  </button>
                </>
              )}
            </div>
          ))}
          <div>
            <h3 className="label mt-2">{t.routes}</h3>
            <div className="grid grid-cols-5 gap-2">
              {(['stt', 'tts', 'llm.plan', 'llm.bulk', 'vlm', 'embed'] as const).map((r) => (
                <label key={r}>
                  <span className="label">{t.routeNames[r]}</span>
                  <select className="input" value={s.ai.routes[r] ?? 'mock'} onChange={(e) => setS({ ...s, ai: { ...s.ai, routes: { ...s.ai.routes, [r]: e.target.value } } })}>
                    {s.ai.providers
                      .filter((p) => (r !== 'stt' && r !== 'tts') || p.kind !== 'anthropic')
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                  </select>
                </label>
              ))}
            </div>
          </div>
        </section>

        <section className="panel p-4 grid grid-cols-3 gap-3">
          <h2 className="h-title col-span-3">{t.render}</h2>
          <label className="col-span-3">
            <span className="label">{t.projectsRoot}</span>
            <input className="input" value={s.projectsRoot} onChange={(e) => setS({ ...s, projectsRoot: e.target.value })} />
          </label>
          <label>
            <span className="label">{t.concurrency}</span>
            <input className="input" type="number" min={1} max={4} value={s.render.concurrency} onChange={(e) => setS({ ...s, render: { ...s.render, concurrency: Number(e.target.value) } })} />
          </label>
          <label>
            <span className="label">{t.encoder}</span>
            <select className="input" value={s.render.proxyEncoder} onChange={(e) => setS({ ...s, render: { ...s.render, proxyEncoder: e.target.value as 'libx264' } })}>
              <option value="libx264">libx264（CPU）</option>
              <option value="h264_qsv">h264_qsv（Intel 核显）</option>
            </select>
          </label>
          <label>
            <span className="label">成片 CRF</span>
            <input className="input" type="number" min={14} max={30} value={s.render.finalCrf} onChange={(e) => setS({ ...s, render: { ...s.render, finalCrf: Number(e.target.value) } })} />
          </label>
          <label>
            <span className="label">{t.subtitleFont}</span>
            <FontPicker value={s.defaults.subtitleFont} onChange={(f) => setS({ ...s, defaults: { ...s.defaults, subtitleFont: f } })} sample="字幕示例：今天聊聊剪辑" />
          </label>
          <label>
            <span className="label">{t.titleFont}</span>
            <FontPicker value={s.defaults.titleFont} onChange={(f) => setS({ ...s, defaults: { ...s.defaults, titleFont: f } })} sample="标题示例：爆点前置" />
          </label>
        </section>

        <UpdatePanel />

        <section className="panel p-4">
          <h2 className="h-title mb-2">{t.system}</h2>
          <dl className="grid grid-cols-[140px_1fr] gap-y-1 text-xs">
            {sys &&
              Object.entries(sys).map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="text-mute">{k}</dt>
                  <dd className="font-mono break-all">{String(v)}</dd>
                </div>
              ))}
          </dl>
        </section>
      </div>
    </div>
  );
}
