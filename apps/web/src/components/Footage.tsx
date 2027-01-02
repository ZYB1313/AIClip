import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { BrollPrefsSchema, type Asset, type BrollPrefs, type JobRecord } from '@aiclip/core';
import { api, isActive, latestJob } from '../api';
import { zh } from '../i18n/zh';
import { useUi } from '../store';
import { JobLine } from './Jobs';
import { Icon } from './Icon';

const t = zh.post;

/** what the vision model saw in a clip (or that it has not looked yet); mock results show in warning colour */
export function AnalysisLine({ a }: { a: Asset }) {
  if (!a.analysis) return <div className="text-[10px] text-faint">{zh.media.notAnalyzed}</div>;
  const text = [a.analysis.summary, a.analysis.tags.join(' · ')].filter(Boolean).join(' — ');
  const moments = a.analysis.moments.map((m) => `${m.t}s ${m.text}`).join('\n');
  return (
    <div className={`text-[10px] leading-snug line-clamp-2 ${a.analysis.source.mock ? 'text-warn' : 'text-mute'}`} title={moments ? `${text}\n${moments}` : text}>
      {text}
    </div>
  );
}

/** 分析画面内容: vision model on a few frames of every clip not analysed yet */
export function AnalysisButton({ projectId, assets, jobs }: { projectId: string; assets: Asset[]; jobs?: JobRecord[] }) {
  const notify = useUi((s) => s.notify);
  const job = latestJob(jobs, 'footage_analyze');
  const todo = assets.filter((a) => !a.analysis).length;
  return (
    <span className="flex items-center gap-2">
      {isActive(job) && <span className="text-[11px] text-mute">{job?.message || zh.jobStatus.running}</span>}
      <button
        className="btn btn-sm"
        title={zh.media.analyzeHint}
        disabled={!assets.length || isActive(job)}
        onClick={() => void api('POST', `/api/projects/${projectId}/footage/analyze`, { force: todo === 0 }).catch((e: Error) => notify(e.message, 'error'))}
      >
        {zh.media.analyze}
        {todo ? ` (${todo})` : ''}
      </button>
    </span>
  );
}

/** 按口播自动配画面, with the user's taste: what to show, what never to show, pieces turned down */
export function AutoBroll({ projectId, jobs, disabled, prefs }: { projectId: string; jobs?: JobRecord[]; disabled?: boolean; prefs?: BrollPrefs }) {
  const notify = useUi((s) => s.notify);
  const qc = useQueryClient();
  const [mode, setMode] = useState<'auto' | 'all' | 'relevant'>('auto');
  const [verify, setVerify] = useState(true);
  const base = BrollPrefsSchema.parse(prefs ?? {});
  const [draft, setDraft] = useState<BrollPrefs>(base);
  useEffect(() => setDraft(BrollPrefsSchema.parse(prefs ?? {})), [JSON.stringify(prefs)]);
  const dirty = draft.want !== base.want || draft.avoid !== base.avoid || draft.minConfidence !== base.minConfidence || draft.repeat !== base.repeat;
  const save = async (next: BrollPrefs, msg = t.prefsSaved) => {
    try {
      await api('PATCH', `/api/projects/${projectId}`, { brollPrefs: next });
      await qc.invalidateQueries({ queryKey: ['project', projectId] });
      notify(msg);
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  };
  const job = latestJob(jobs, 'broll_match');
  return (
    <div className="panel bg-panel2 p-2.5 space-y-2">
      <div className="flex items-center gap-2 flex-wrap">
        <button
          className="btn btn-sm btn-accent"
          disabled={disabled || isActive(job)}
          onClick={async () => {
            if (dirty) await save(draft);
            void api('POST', `/api/projects/${projectId}/broll/match`, { mode, verify }).catch((e: Error) => notify(e.message, 'error'));
          }}
        >
          <Icon name="bolt" /> {t.autoBroll}
        </button>
        <select className="input !h-7 !w-auto !text-[11px]" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
          {(['auto', 'all', 'relevant'] as const).map((m) => (
            <option key={m} value={m}>
              {t.autoMode[m]}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-1 text-[10px] text-mute" title={t.verify}>
          <input type="checkbox" checked={verify} onChange={(e) => setVerify(e.target.checked)} />
          看图核对
        </label>
      </div>
      <div className="text-[10px] text-faint leading-relaxed">{t.autoBrollHint}</div>
      <details open={Boolean(base.want || base.avoid)}>
        <summary className="text-[11px] text-mute cursor-pointer">{t.prefs}</summary>
        <div className="mt-2 space-y-2">
          <label className="block">
            <span className="label">{t.prefsWant}</span>
            <textarea className="textarea h-16 text-[12px]" placeholder={t.prefsWantPh} value={draft.want} onChange={(e) => setDraft({ ...draft, want: e.target.value })} />
          </label>
          <label className="block">
            <span className="label">{t.prefsAvoid}</span>
            <textarea className="textarea h-16 text-[12px]" placeholder={t.prefsAvoidPh} value={draft.avoid} onChange={(e) => setDraft({ ...draft, avoid: e.target.value })} />
          </label>
          <div className="flex items-center gap-2 text-[11px]">
            <span className="text-mute">{t.prefsRepeat}</span>
            <select className="input !h-7 !w-auto !text-[11px]" value={draft.repeat} onChange={(e) => setDraft({ ...draft, repeat: e.target.value as BrollPrefs['repeat'] })} title={t.prefsRepeatHint[draft.repeat]}>
              {(['avoid', 'some', 'free'] as const).map((r) => (
                <option key={r} value={r}>
                  {t.prefsRepeatOpt[r]}
                </option>
              ))}
            </select>
            <span className="text-faint text-[10px] truncate">{t.prefsRepeatHint[draft.repeat]}</span>
          </div>
          <div className="flex items-center gap-2 text-[11px]">
            <span className="text-mute">{t.prefsMin}</span>
            <input type="range" min={0} max={0.9} step={0.05} value={draft.minConfidence} onChange={(e) => setDraft({ ...draft, minConfidence: Number(e.target.value) })} className="w-24 accent-[var(--color-accent)]" />
            <span className="tc">{Math.round(draft.minConfidence * 100)}%</span>
            <span className="flex-1" />
            <button className="btn btn-sm btn-primary" disabled={!dirty} onClick={() => void save(draft)}>
              {zh.common.save}
            </button>
          </div>
          {base.rejects.length > 0 && (
            <div className="flex items-center gap-2 text-[10px] text-mute">
              <span title={base.rejects.map((r) => `「${r.text.slice(0, 24)}」 ✕ ${r.start}–${r.end}s`).join('\n')}>{t.prefsRejects(base.rejects.length)}</span>
              <button className="hover:text-danger" onClick={() => void save({ ...base, rejects: [] }, t.prefsClear)}>
                {t.prefsClear}
              </button>
            </div>
          )}
        </div>
      </details>
      <JobLine job={latestJob(jobs, 'footage_analyze')} />
      <JobLine job={job} />
    </div>
  );
}

/** 优先用 / 不用 toggles for one clip (auto B-roll only; placing by hand still works) */
export function AssetPrefToggles({ projectId, assetId, prefs }: { projectId: string; assetId: string; prefs?: BrollPrefs }) {
  const qc = useQueryClient();
  const notify = useUi((s) => s.notify);
  const p = BrollPrefsSchema.parse(prefs ?? {});
  const prefer = p.preferAssetIds.includes(assetId);
  const avoid = p.avoidAssetIds.includes(assetId);
  const set = async (kind: 'prefer' | 'avoid') => {
    const on = kind === 'prefer' ? !prefer : !avoid;
    const next = {
      ...p,
      preferAssetIds: kind === 'prefer' ? (on ? [...p.preferAssetIds, assetId] : p.preferAssetIds.filter((x) => x !== assetId)) : p.preferAssetIds.filter((x) => x !== assetId || !on),
      avoidAssetIds: kind === 'avoid' ? (on ? [...p.avoidAssetIds, assetId] : p.avoidAssetIds.filter((x) => x !== assetId)) : p.avoidAssetIds.filter((x) => x !== assetId || !on),
    };
    try {
      await api('PATCH', `/api/projects/${projectId}`, { brollPrefs: next });
      await qc.invalidateQueries({ queryKey: ['project', projectId] });
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  };
  return (
    <span className="flex gap-1" onClick={(e) => e.stopPropagation()}>
      <button className={`text-[10px] px-1 leading-4 border ${prefer ? 'border-ok text-ok' : 'border-line text-faint hover:text-ink'}`} title={t.preferHint} onClick={() => void set('prefer')}>
        {t.prefer}
      </button>
      <button className={`text-[10px] px-1 leading-4 border ${avoid ? 'border-danger text-danger' : 'border-line text-faint hover:text-ink'}`} title={t.avoidAssetHint} onClick={() => void set('avoid')}>
        {t.avoidAsset}
      </button>
    </span>
  );
}
