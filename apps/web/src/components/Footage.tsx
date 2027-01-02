import { useState } from 'react';
import type { Asset, JobRecord } from '@aiclip/core';
import { api, isActive, latestJob } from '../api';
import { zh } from '../i18n/zh';
import { useUi } from '../store';
import { JobLine } from './Jobs';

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

/** 按口播自动配画面 */
export function AutoBroll({ projectId, jobs, disabled }: { projectId: string; jobs?: JobRecord[]; disabled?: boolean }) {
  const notify = useUi((s) => s.notify);
  const [mode, setMode] = useState<'auto' | 'all' | 'relevant'>('auto');
  const job = latestJob(jobs, 'broll_match');
  return (
    <div className="panel bg-panel2 p-2.5 space-y-2">
      <div className="flex items-center gap-2">
        <button
          className="btn btn-sm btn-accent"
          disabled={disabled || isActive(job)}
          onClick={() => void api('POST', `/api/projects/${projectId}/broll/match`, { mode }).catch((e: Error) => notify(e.message, 'error'))}
        >
          ⚡ {t.autoBroll}
        </button>
        <select className="input !h-7 !w-auto !text-[11px]" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
          {(['auto', 'all', 'relevant'] as const).map((m) => (
            <option key={m} value={m}>
              {t.autoMode[m]}
            </option>
          ))}
        </select>
      </div>
      <div className="text-[10px] text-faint leading-relaxed">{t.autoBrollHint}</div>
      <JobLine job={latestJob(jobs, 'footage_analyze')} />
      <JobLine job={job} />
    </div>
  );
}
