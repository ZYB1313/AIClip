import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { RenderReport, Retro } from '@vibedeck/core';
import { api, fileUrl, isActive, latestJob, useProject, useProjectEvents } from '../api';
import { JobLine } from '../components/Jobs';
import { zh } from '../i18n/zh';
import { useUi } from '../store';

interface FinalData {
  report: RenderReport | null;
  retro: Retro | null;
  rulesDiff: string;
  costByJob: Record<string, number>;
  agentsVersions: number;
}

export function FinalPanel({ id }: { id: string }) {
  const qc = useQueryClient();
  const notify = useUi((s) => s.notify);
  const key = ['final', id];
  const { data: proj } = useProject(id);
  const { data } = useQuery({ queryKey: key, queryFn: () => api<FinalData>('GET', `/api/projects/${id}/final`) });
  useProjectEvents(id, undefined, [key]);
  const [burn, setBurn] = useState(true);
  const [picked, setPicked] = useState<string[] | null>(null);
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
  const jRender = latestJob(proj?.jobs, 'final_render');
  const jRetro = latestJob(proj?.jobs, 'retro');
  const r = data?.report;
  const retro = data?.retro;
  const proposed = retro?.rules.filter((x) => x.status === 'proposed') ?? [];
  const sel = picked ?? proposed.map((x) => x.id);
  const finalLocked = proj?.project.gates.finalLocked;
  return (
    <div className="space-y-4 text-xs">
      <section className="space-y-2">
        <div className="label">成片</div>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={burn} onChange={(e) => setBurn(e.target.checked)} /> 字幕烧进画面（另外总会导出 SRT）
        </label>
        <div className="flex gap-1">
          <button className="btn btn-accent" disabled={isActive(jRender) || finalLocked} onClick={() => void call('POST', '/final/render', { burnSubtitles: burn })}>
            {zh.review.renderFinal}
          </button>
          {r && (
            <button className="btn" onClick={() => void call('POST', `/final/${finalLocked ? 'reopen' : 'approve'}`)}>
              {finalLocked ? '重新打开' : zh.review.finalApprove}
            </button>
          )}
        </div>
        <JobLine job={jRender} />
        {finalLocked && <div className="text-ok">已终审：全部镜头锁定，AI 工具不会再改动这个版本。</div>}
        {r && (
          <div className="space-y-2">
            <video src={fileUrl(id, r.file)} poster={r.cover ? fileUrl(id, r.cover) : undefined} controls className="w-full rounded bg-black" />
            <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-mute">
              <span>尺寸</span>
              <span className="text-ink">
                {r.width}×{r.height} · {r.fps} fps
              </span>
              <span>时长</span>
              <span className="text-ink">{r.durationSec.toFixed(1)} 秒</span>
              <span>响度</span>
              <span className="text-ink">
                {r.audio.integratedLufs?.toFixed(1)} LUFS · 峰值 {r.audio.truePeakDb?.toFixed(1)} dB
              </span>
              <span>动效镜头</span>
              <span className="text-ink">{r.shots.filter((x) => x.motion).length} 个</span>
              <span>渲染用时</span>
              <span className="text-ink">{r.renderSec.toFixed(0)} 秒</span>
            </div>
            <div className="font-mono text-[11px] text-mute break-all">{r.file}</div>
            <div className="flex gap-1">
              <a className="btn btn-sm" href={fileUrl(id, r.file)} download>
                下载 MP4
              </a>
              <a className="btn btn-sm" href={fileUrl(id, r.srt)} download>
                下载 SRT
              </a>
              {r.cover && (
                <a className="btn btn-sm" href={fileUrl(id, r.cover)} download>
                  封面
                </a>
              )}
            </div>
          </div>
        )}
      </section>

      <section className="space-y-2 border-t border-line pt-3">
        <div className="label">{zh.review.retro}</div>
        <button className="btn btn-sm" disabled={isActive(jRetro)} onClick={() => void call('POST', '/retro')}>
          {zh.review.runRetro}
        </button>
        <JobLine job={jRetro} />
        {retro && (
          <>
            {retro.source.mock && <span className="chip border-warn text-warn">{zh.common.mockBadge}</span>}
            <ul className="list-disc pl-4 space-y-1">
              {retro.learnings.map((l, i) => (
                <li key={i}>{l}</li>
              ))}
            </ul>
            {proposed.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-mute">建议写入 AGENTS.md（勾选后确认）：</div>
                {proposed.map((rule) => (
                  <label key={rule.id} className="flex gap-2 items-start">
                    <input type="checkbox" checked={sel.includes(rule.id)} onChange={(e) => setPicked(e.target.checked ? [...sel, rule.id] : sel.filter((x) => x !== rule.id))} />
                    <span>
                      <span className="text-mute">[{rule.section}]</span> {rule.text}
                      <span className="block text-mute/80">依据：{rule.evidence.join('；')}</span>
                    </span>
                  </label>
                ))}
                <pre className="bg-bg rounded p-2 text-[11px] overflow-auto max-h-40 whitespace-pre-wrap">
                  {data?.rulesDiff.split('\n').map((l, i) => (
                    <div key={i} className={l.startsWith('+') ? 'text-ok' : 'text-mute'}>
                      {l}
                    </div>
                  ))}
                </pre>
                <div className="flex gap-1">
                  <button className="btn btn-primary btn-sm" disabled={!sel.length} onClick={() => void call('POST', '/retro/rules', { accept: sel, reject: proposed.filter((x) => !sel.includes(x.id)).map((x) => x.id) }).then(() => setPicked(null))}>
                    写入选中规则
                  </button>
                  <button className="btn btn-sm" onClick={() => void call('POST', '/retro/rules', { reject: proposed.map((x) => x.id) })}>
                    全部不要
                  </button>
                </div>
              </div>
            )}
            {retro.rules.some((x) => x.status === 'accepted') && <div className="text-ok">已写入 {retro.rules.filter((x) => x.status === 'accepted').length} 条规则（AGENTS.md 历史版本 {data?.agentsVersions} 个）。</div>}
          </>
        )}
        <button
          className="btn btn-sm"
          onClick={async () => {
            const res = (await call('POST', '/skill-export')) as { path: string } | undefined;
            if (res) notify(`已导出 Skill：${res.path}`, 'info');
          }}
        >
          导出为 Skill
        </button>
      </section>

      <section className="space-y-1 border-t border-line pt-3">
        <div className="label">花费</div>
        {Object.entries(data?.costByJob ?? {}).map(([k, v]) => (
          <div key={k} className="flex justify-between">
            <span className="text-mute">{zh.jobType[k] ?? k}</span>
            <span className="font-mono">¥{v.toFixed(3)}</span>
          </div>
        ))}
      </section>
    </div>
  );
}
