import { useEffect, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { formatTimecode, type Asset, type AssetKind } from '@aiclip/core';
import { api, fileUrl, isActive, latestJob, useProject, useProjectEvents } from '../api';
import { AnalysisButton, AnalysisLine } from '../components/Footage';
import { DeleteButton, Fold, useDeleteAsset } from '../components/AssetActions';
import { ImportWizard } from '../components/ImportWizard';
import { TranscriptionSettings } from '../components/TranscriptionSettings';
import { JobLine } from '../components/Jobs';
import { zh } from '../i18n/zh';
import { useUi } from '../store';
import { TtsPanel, VoiceOrder } from './Assets';

const t = zh.media;
const KIND_LABEL: Record<AssetKind, string> = {
  aroll: '口播 / 配音（转写）',
  broll: 'B-roll 画面',
  image: '图片',
  screenshot: '截图',
  bgm: '背景音乐',
  sfx: '音效',
  ref: '参考',
  generated: '生成的',
};

/** Step 01: bring material in, say what each file is, put the voice recordings in order. */
export function Media() {
  const { id } = useParams() as { id: string };
  const { data } = useProject(id);
  useProjectEvents(id);
  const [wizard, setWizard] = useState<File[] | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const { pendingImport, setPendingImport } = useUi();
  useEffect(() => {
    if (pendingImport.length) {
      setWizard(pendingImport);
      setPendingImport([]);
    }
  }, [pendingImport, setPendingImport]);
  const assets = data?.assets ?? [];
  const by = (...k: AssetKind[]) => assets.filter((a) => k.includes(a.kind)).sort((a, b) => a.order - b.order || a.importedAt.localeCompare(b.importedAt));
  const visuals = by('broll', 'image', 'screenshot', 'generated');
  const voices = by('aroll');
  const voiceOnly = voices.length > 0 && voices.every((a) => !a.probe.hasVideo);
  const jIngest = latestJob(data?.jobs, 'ingest');
  const jTr = latestJob(data?.jobs, 'transcribe');
  return (
    <div
      className="h-full overflow-auto relative"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setDragOver(false)}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragOver(false);
        setWizard(Array.from(e.dataTransfer.files));
      }}
    >
      <div className="max-w-[1280px] mx-auto p-4 space-y-4">
        <div className="flex items-center gap-4 flex-wrap">
          <h1 className="h-title text-base">{t.title}</h1>
          <ol className="flex items-center gap-3 text-[12px] text-mute">
            {t.steps.map((s, i) => (
              <li key={s} className="flex items-center gap-1.5">
                <span className="w-5 h-5 rounded-full border border-line2 grid place-items-center tc text-[10px] text-ink">{i + 1}</span>
                {s}
              </li>
            ))}
          </ol>
          <span className="flex-1" />
          <button className="btn btn-primary" onClick={() => setWizard([])}>
            ＋ {t.import}
          </button>
          <Link className={`btn ${by('aroll').length ? 'btn-accent' : ''}`} to={`/p/${id}/roughcut`}>
            {t.next} →
          </Link>
        </div>
        {(isActive(jIngest) || isActive(jTr)) && (
          <div className="panel p-2 px-3 text-xs">
            <JobLine job={jIngest} />
            <JobLine job={jTr} />
          </div>
        )}

        <div className="grid gap-4" style={{ gridTemplateColumns: 'minmax(0,1.1fr) minmax(0,1fr)' }}>
          <div className="space-y-2">
            <VoiceOrder id={id} assets={assets} />
            <div className="text-[11px] text-mute px-1">{t.voiceHint}</div>
            {data?.project && <TranscriptionSettings projectId={id} project={data.project} />}
          </div>
          <details className="panel p-3 self-start">
            <summary className="cursor-pointer text-[13px] text-ink">{t.noTts}</summary>
            <div className="mt-3">
              <TtsPanel id={id} jobs={data?.jobs} />
            </div>
          </details>
        </div>

        {voiceOnly && !visuals.length && <div className="panel p-3 text-xs text-warn border-warn/50">{t.voiceOnlyHint}</div>}
        <Bin id="visuals" title={t.visuals} hint={t.visualsHint} projectId={id} items={visuals} grid extra={<AnalysisButton projectId={id} assets={visuals} jobs={data?.jobs} />} />
        <div className="grid gap-4 grid-cols-2">
          <Bin id="audio" title={t.audio} hint={t.audioHint} projectId={id} items={by('bgm', 'sfx')} />
          <Bin id="refs" title={t.refs} hint={t.refsHint} projectId={id} items={by('ref')} />
        </div>
      </div>
      {dragOver && <div className="absolute inset-0 border-2 border-dashed border-accent bg-accent/5 grid place-items-center text-ink pointer-events-none z-30">{t.dropHere}</div>}
      {wizard && <ImportWizard projectId={id} assets={assets} initial={wizard} onClose={() => setWizard(null)} />}
    </div>
  );
}

function KindSelect({ projectId, a }: { projectId: string; a: Asset }) {
  const qc = useQueryClient();
  const notify = useUi((s) => s.notify);
  return (
    <select
      className="input !h-7 !text-[11px]"
      value={a.kind}
      title={zh.media.role}
      onChange={(e) =>
        void api('PATCH', `/api/projects/${projectId}/assets/${a.id}`, { kind: e.target.value })
          .then(() => qc.invalidateQueries({ queryKey: ['project', projectId] }))
          .catch((err: Error) => notify(err.message, 'error'))
      }
    >
      {(Object.keys(KIND_LABEL) as AssetKind[]).map((k) => (
        <option key={k} value={k}>
          {KIND_LABEL[k]}
        </option>
      ))}
    </select>
  );
}

function Bin({ id: binId, title, hint, items, projectId, grid = false, extra }: { id: string; title: string; hint: string; items: Asset[]; projectId: string; grid?: boolean; extra?: ReactNode }) {
  const del = useDeleteAsset(projectId);
  return (
    <Fold id={`media.${binId}`} title={title} count={items.length} extra={extra}>
      <div className="text-[11px] text-mute">{hint}</div>
      {!items.length && <div className="text-faint text-xs py-3">{zh.media.empty}</div>}
      {grid ? (
        <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))' }}>
          {items.map((a) => (
            <div key={a.id} className="border border-line bg-panel2 group/card">
              <div className="aspect-video bg-black relative group">
                {a.posterPath && <img src={fileUrl(projectId, a.posterPath)} className="w-full h-full object-cover" />}
                {a.proxyPath && a.probe.hasVideo && a.probe.duration > 0.3 && (
                  <video src={fileUrl(projectId, a.proxyPath)} className="absolute inset-0 w-full h-full object-cover opacity-0 group-hover:opacity-100" muted loop preload="none" onMouseEnter={(e) => void e.currentTarget.play().catch(() => undefined)} onMouseLeave={(e) => e.currentTarget.pause()} />
                )}
                {a.probe.duration > 0.3 && <span className="absolute right-1 bottom-1 text-[10px] bg-black/70 px-1 tc">{formatTimecode(a.probe.duration)}</span>}
                <DeleteButton className="absolute right-1 top-1 bg-black/60 opacity-0 group-hover/card:opacity-100" onClick={() => void del(a)} />
              </div>
              <div className="p-1.5 space-y-1">
                <div className="text-[11px] text-ink truncate" title={a.originalName}>
                  {a.originalName}
                </div>
                <AnalysisLine a={a} />
                <KindSelect projectId={projectId} a={a} />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <ul className="space-y-1">
          {items.map((a) => (
            <li key={a.id} className="flex items-center gap-2 px-2 py-1 bg-panel2 border border-line text-xs">
              <span className="flex-1 truncate text-ink" title={a.originalName}>
                {a.originalName}
              </span>
              <span className="tc text-mute">{a.probe.duration ? formatTimecode(a.probe.duration) : ''}</span>
              <div className="w-36">
                <KindSelect projectId={projectId} a={a} />
              </div>
              <DeleteButton onClick={() => void del(a)} />
            </li>
          ))}
        </ul>
      )}
    </Fold>
  );
}
