// Searchable font picker: installed families (Chinese fonts first), each previewed in its own face,
// plus optional presets and the fonts picked most recently.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { zh } from '../i18n/zh';

const t = zh.fonts;

export interface FontInfo {
  family: string;
  local?: string;
  cjk: boolean;
  bundled: boolean;
}

const RECENT_KEY = 'aiclip.recentFonts';
const recent = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as string[];
  } catch {
    return [];
  }
};
const remember = (f: string) => localStorage.setItem(RECENT_KEY, JSON.stringify([f, ...recent().filter((x) => x !== f)].slice(0, 8)));

export const useFonts = () => useQuery({ queryKey: ['fonts'], queryFn: () => api<{ fonts: FontInfo[] }>('GET', '/api/system/fonts'), staleTime: 10 * 60_000 });

type Filter = 'all' | 'cjk' | 'latin';

export function FontPicker({
  value,
  onChange,
  presets = [],
  sample = t.sample,
  disabled,
  className = '',
}: {
  value?: string;
  onChange: (family: string) => void;
  /** extra choices shown first, e.g. the effect's built-in styles */
  presets?: { value: string; label: string }[];
  sample?: string;
  disabled?: boolean;
  className?: string;
}) {
  const { data } = useFonts();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('cjk');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);

  const fonts = data?.fonts ?? [];
  const list = useMemo(() => {
    const k = q.trim().toLowerCase();
    return fonts.filter((f) => (filter === 'all' || (filter === 'cjk' ? f.cjk : !f.cjk)) && (!k || f.family.toLowerCase().includes(k) || (f.local ?? '').toLowerCase().includes(k)));
  }, [fonts, q, filter]);
  const recents = recent().filter((r) => fonts.some((f) => f.family === r) && !presets.some((p) => p.value === r));
  const preset = presets.find((p) => p.value === value);
  const cur = fonts.find((f) => f.family === value);
  const label = preset?.label ?? (cur ? (cur.local ?? cur.family) : value || t.choose);
  const pick = (v: string, isPreset = false) => {
    if (!isPreset) remember(v);
    onChange(v);
    setOpen(false);
  };
  const Row = ({ f }: { f: FontInfo }) => (
    <button type="button" className={`w-full text-left px-2 py-1.5 hover:bg-panel2 flex items-baseline gap-2 ${f.family === value ? 'bg-panel2 text-ink' : ''}`} onClick={() => pick(f.family)}>
      <span className="w-32 shrink-0 truncate text-[11px] text-mute" title={f.family}>
        {f.local ?? f.family}
        {f.bundled && <span className="ml-1 text-ok">·{t.bundled}</span>}
      </span>
      <span className="truncate text-[15px] text-ink" style={{ fontFamily: `"${f.family}"` }}>
        {f.cjk ? sample : 'Aa Bb 123'}
      </span>
    </button>
  );

  return (
    <div ref={box} className={`relative ${className}`}>
      <button type="button" disabled={disabled} className="input text-left flex items-center gap-2" onClick={() => setOpen(!open)} title={value}>
        <span className="truncate flex-1" style={{ fontFamily: preset ? undefined : value ? `"${value}"` : undefined }}>
          {label}
        </span>
        <span className="text-faint text-[10px]">▾</span>
      </button>
      {open && (
        <div className="absolute z-50 mt-1 w-[360px] max-w-[90vw] panel bg-panel shadow-xl">
          <div className="p-2 flex gap-1 border-b border-line">
            <input autoFocus className="input !h-7 flex-1" placeholder={t.search} value={q} onChange={(e) => setQ(e.target.value)} />
            {(['cjk', 'latin', 'all'] as const).map((k) => (
              <button key={k} type="button" className={`btn btn-sm ${filter === k ? 'border-primary text-ink' : ''}`} onClick={() => setFilter(k)}>
                {t.filters[k]}
              </button>
            ))}
          </div>
          <div className="max-h-72 overflow-auto py-1">
            {presets.length > 0 && !q && (
              <>
                <div className="label px-2 pt-1">{t.presets}</div>
                {presets.map((p) => (
                  <button key={p.value} type="button" className={`w-full text-left px-2 py-1.5 hover:bg-panel2 text-[13px] ${p.value === value ? 'bg-panel2 text-ink' : ''}`} onClick={() => pick(p.value, true)}>
                    {p.label}
                  </button>
                ))}
              </>
            )}
            {recents.length > 0 && !q && (
              <>
                <div className="label px-2 pt-1">{t.recent}</div>
                {recents.map((r) => (
                  <Row key={`r-${r}`} f={fonts.find((f) => f.family === r)!} />
                ))}
              </>
            )}
            <div className="label px-2 pt-1">
              {t.installed}（{list.length}）
            </div>
            {!data && <div className="px-2 py-2 text-mute text-xs">{zh.common.loading}</div>}
            {list.slice(0, 400).map((f) => (
              <Row key={f.family} f={f} />
            ))}
            {data && !list.length && (
              <button type="button" className="w-full text-left px-2 py-1.5 text-xs text-mute hover:bg-panel2" onClick={() => q.trim() && pick(q.trim())}>
                {t.useTyped}「{q}」
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
