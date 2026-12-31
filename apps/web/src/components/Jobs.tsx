import type { JobRecord } from '@vibedeck/core';
import { api } from '../api';
import { zh } from '../i18n/zh';

export function JobLine({ job, label }: { job?: JobRecord; label?: string }) {
  if (!job) return null;
  const color = job.status === 'succeeded' ? 'text-ok' : job.status === 'failed' ? 'text-accent' : job.status === 'paused' ? 'text-warn' : 'text-ink';
  return (
    <div className="text-xs py-1.5 border-b border-line last:border-0">
      <div className="flex items-center gap-2">
        <span className="font-medium">{label ?? zh.jobType[job.type] ?? job.type}</span>
        <span className={color}>{zh.jobStatus[job.status]}</span>
        {job.mock && <span className="chip border-warn text-warn">{zh.common.mockBadge}</span>}
        <span className="flex-1" />
        {job.cost > 0 && <span className="text-mute">¥{job.cost.toFixed(3)}</span>}
        {(job.status === 'failed' || job.status === 'paused') && (
          <button className="btn btn-sm" onClick={() => void api('POST', `/api/jobs/${job.id}/retry`)}>
            {zh.common.retry}
          </button>
        )}
        {(job.status === 'running' || job.status === 'queued') && (
          <button className="btn btn-sm" onClick={() => void api('POST', `/api/jobs/${job.id}/cancel`)}>
            {zh.common.cancel}
          </button>
        )}
      </div>
      {(job.status === 'running' || job.status === 'queued') && (
        <div className="mt-1 h-1 bg-bg rounded overflow-hidden">
          <div className="h-full bg-primary transition-all" style={{ width: `${Math.round(job.progress * 100)}%` }} />
        </div>
      )}
      {job.message && <div className="text-mute mt-0.5 truncate" title={job.message}>{job.message}</div>}
      {job.error && <div className="text-accent mt-0.5 break-all">{job.error}</div>}
    </div>
  );
}
