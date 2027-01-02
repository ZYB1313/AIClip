import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { splitTerms, type Project, type Replacement } from '@aiclip/core';
import { api } from '../api';
import { zh } from '../i18n/zh';
import { useUi } from '../store';
import { usePersistentOpen } from './AssetActions';
import { Icon } from './Icon';

const t = zh.transcription;

/** Replacement rows editor (shared by the transcription settings and the subtitle panel). */
export function ReplaceRows({ rows, onChange }: { rows: Replacement[]; onChange: (r: Replacement[]) => void }) {
  const set = (i: number, p: Partial<Replacement>) => onChange(rows.map((r, k) => (k === i ? { ...r, ...p } : r)));
  return (
    <div className="space-y-1">
      {rows.map((r, i) => (
        <div key={i} className="flex items-center gap-1">
          <input className="input !h-7 text-xs flex-1" placeholder={t.from} value={r.from} onChange={(e) => set(i, { from: e.target.value })} />
          <span className="text-mute">→</span>
          <input className="input !h-7 text-xs flex-1" placeholder={t.to} value={r.to} onChange={(e) => set(i, { to: e.target.value })} />
          <button className="text-faint hover:text-danger px-1" onClick={() => onChange(rows.filter((_, k) => k !== i))}>
            <Icon name="close" size={11} />
          </button>
        </div>
      ))}
      <button className="btn btn-sm" onClick={() => onChange([...rows, { from: '', to: '' }])}>
        {t.add}
      </button>
    </div>
  );
}

/** Apply pairs to the existing transcript and captions now (and remember them for later transcriptions). */
export function useApplyReplacements(projectId: string) {
  const qc = useQueryClient();
  const notify = useUi((s) => s.notify);
  return async (pairs: Replacement[]) => {
    const clean = pairs.filter((p) => p.from.trim());
    if (!clean.length) return notify(t.nothing);
    try {
      const r = await api<{ inTranscript: number; inCaptions: number }>('POST', `/api/projects/${projectId}/transcript/replace`, { pairs: clean, remember: true });
      notify(r.inTranscript || r.inCaptions ? t.applied.replace('{a}', String(r.inTranscript)).replace('{b}', String(r.inCaptions)) : t.nothing);
      for (const k of [['project', projectId], ['roughcut', projectId], ['transcript', projectId], ['tlstate', projectId], ['program', projectId]]) void qc.invalidateQueries({ queryKey: k });
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  };
}

/** 转写设置：hot words for the speech-to-text provider + the project's find → replace list. */
export function TranscriptionSettings({ projectId, project, compact = false }: { projectId: string; project: Project; compact?: boolean }) {
  const qc = useQueryClient();
  const notify = useUi((s) => s.notify);
  const [open, setOpen] = usePersistentOpen('transcription', false);
  const [hot, setHot] = useState(project.transcription.hotwords.join('\n'));
  const [rows, setRows] = useState<Replacement[]>(project.transcription.replacements);
  const applyNow = useApplyReplacements(projectId);
  useEffect(() => {
    setHot(project.transcription.hotwords.join('\n'));
    setRows(project.transcription.replacements);
  }, [project.transcription]);
  const value = () => ({ hotwords: splitTerms(hot).slice(0, 200), replacements: rows.filter((r) => r.from.trim()).map((r) => ({ from: r.from.trim(), to: r.to.trim() })) });
  const dirty = JSON.stringify(value()) !== JSON.stringify({ hotwords: project.transcription.hotwords, replacements: project.transcription.replacements });
  const save = async (andTranscribe = false) => {
    try {
      await api('PATCH', `/api/projects/${projectId}`, { transcription: value() });
      await qc.invalidateQueries({ queryKey: ['project', projectId] });
      if (andTranscribe) await api('POST', `/api/projects/${projectId}/transcribe`);
      notify(t.saved);
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  };
  const n = project.transcription.hotwords.length + project.transcription.replacements.length;
  return (
    <div className={`panel ${compact ? 'bg-panel2' : ''} p-2.5 space-y-2 text-xs`}>
      <button className="flex items-center gap-2 w-full text-left" onClick={() => setOpen(!open)}>
        <span className={`text-mute inline-block transition-transform ${open ? 'rotate-90' : ''}`}><Icon name="play" size={9} /></span>
        <span className="text-[13px] text-ink">{t.title}</span>
        {n > 0 && <span className="chip">{n}</span>}
      </button>
      {open && (
        <div className="space-y-3">
          <label className="block space-y-1">
            <span className="label">{t.hotwords}</span>
            <textarea className="textarea h-20 text-xs" value={hot} onChange={(e) => setHot(e.target.value)} placeholder={'例如：\nAIClip\nRemotion\n智谱'} />
            <span className="block text-[10px] text-faint">{t.hotwordsHint}</span>
          </label>
          <div className="space-y-1">
            <span className="label">{t.replacements}</span>
            <ReplaceRows rows={rows} onChange={setRows} />
            <span className="block text-[10px] text-faint">{t.replacementsHint}</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button className="btn btn-sm btn-primary" disabled={!dirty} onClick={() => void save()}>
              {t.save}
            </button>
            <button className="btn btn-sm" onClick={() => void save(true)}>
              {t.retranscribe}
            </button>
            <button className="btn btn-sm" disabled={!rows.some((r) => r.from.trim())} onClick={() => void applyNow(rows)}>
              {t.applyNow}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
