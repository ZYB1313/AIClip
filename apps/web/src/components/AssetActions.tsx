import { useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Asset } from '@aiclip/core';
import { api } from '../api';
import { zh } from '../i18n/zh';
import { ask, useUi } from '../store';
import { Icon } from './Icon';

/** Delete an asset after asking; the server refuses while the timeline, a shot or the music still uses it. */
export function useDeleteAsset(projectId: string) {
  const qc = useQueryClient();
  const notify = useUi((s) => s.notify);
  return async (a: Asset) => {
    if (!(await ask(zh.media.delAsk.replace('{name}', a.originalName), { danger: true, ok: zh.media.del }))) return;
    try {
      const r = await api<{ assets: Asset[]; trashedTo: string | null }>('DELETE', `/api/projects/${projectId}/assets/${a.id}`);
      qc.setQueryData(['project', projectId], (old: object | undefined) => (old ? { ...old, assets: r.assets } : old));
      void qc.invalidateQueries({ queryKey: ['project', projectId] });
      void qc.invalidateQueries({ queryKey: ['roughcut', projectId] });
      notify(r.trashedTo ? zh.media.delDone.replace('{path}', r.trashedTo) : zh.media.delDoneNoFile);
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  };
}

export function DeleteButton({ onClick, className = '' }: { onClick: () => void; className?: string }) {
  return (
    <button
      className={`text-faint hover:text-danger px-1 ${className}`}
      title={zh.media.del}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      <Icon name="close" size={11} />
    </button>
  );
}

/** open/closed state that survives reloads (per key) */
export function usePersistentOpen(key: string, initial = true): [boolean, (v: boolean) => void] {
  const k = `vd.open.${key}`;
  const [open, setOpen] = useState(() => {
    const v = localStorage.getItem(k);
    return v === null ? initial : v === '1';
  });
  return [
    open,
    (v) => {
      localStorage.setItem(k, v ? '1' : '0');
      setOpen(v);
    },
  ];
}

/** A panel section with a header that folds its body away. */
export function Fold({ id, title, count, extra, children, initial = true, className = '' }: { id: string; title: ReactNode; count?: number; extra?: ReactNode; children: ReactNode; initial?: boolean; className?: string }) {
  const [open, setOpen] = usePersistentOpen(id, initial);
  return (
    <section className={`panel p-3 ${open ? 'space-y-2' : ''} ${className}`}>
      <div className="flex items-center gap-2">
        <button className="flex items-baseline gap-2 text-left" onClick={() => setOpen(!open)} title={open ? zh.media.collapse : zh.media.expand}>
          <span className={`text-mute inline-block transition-transform ${open ? 'rotate-90' : ''}`}><Icon name="play" size={9} /></span>
          <span className="h-title">{title}</span>
          {count !== undefined && <span className="text-[11px] text-mute">{count}</span>}
        </button>
        <span className="flex-1" />
        {extra}
        <button className="btn btn-sm" onClick={() => setOpen(!open)}>
          {open ? zh.media.collapse : zh.media.expand}
        </button>
      </div>
      {open && children}
    </section>
  );
}
