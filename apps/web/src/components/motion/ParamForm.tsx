import { useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Asset, EffectManifest, ParamSpec } from '@aiclip/core';
import { api, fileUrl } from '../../api';
import { zh } from '../../i18n/zh';
import { FontPicker } from '../FontPicker';

const m = zh.motion;
type Params = Record<string, unknown>;
export interface Keyframe {
  at: number;
  x?: number;
  y?: number;
  scale?: number;
  rotate?: number;
  opacity?: number;
}

/** Ready-made motions: each is a keyframe list on the shot's 0..1 timeline (positions as fractions of the frame). */
export const MOTION_PRESETS: Record<string, { kfs: Keyframe[]; ease: string }> = {
  none: { kfs: [], ease: 'out' },
  'fly-left': { kfs: [{ at: 0, x: -0.6, opacity: 0 }, { at: 0.22, x: 0, opacity: 1 }], ease: 'out' },
  'fly-right': { kfs: [{ at: 0, x: 0.6, opacity: 0 }, { at: 0.22, x: 0, opacity: 1 }], ease: 'out' },
  rise: { kfs: [{ at: 0, y: 0.25, opacity: 0 }, { at: 0.2, y: 0, opacity: 1 }], ease: 'out' },
  'pop-in': { kfs: [{ at: 0, scale: 0.5, opacity: 0 }, { at: 0.18, scale: 1, opacity: 1 }], ease: 'spring' },
  'push-in': { kfs: [{ at: 0, scale: 1 }, { at: 1, scale: 1.12 }], ease: 'linear' },
  float: { kfs: [{ at: 0, y: 0.015 }, { at: 0.5, y: -0.015 }, { at: 1, y: 0.015 }], ease: 'inOut' },
  fade: { kfs: [{ at: 0, opacity: 0 }, { at: 0.15, opacity: 1 }, { at: 0.85, opacity: 1 }, { at: 1, opacity: 0 }], ease: 'inOut' },
};
export const presetOf = (kfs: unknown): string => {
  if (!Array.isArray(kfs) || !kfs.length) return 'none';
  const j = JSON.stringify(kfs);
  return Object.entries(MOTION_PRESETS).find(([, p]) => JSON.stringify(p.kfs) === j)?.[0] ?? 'custom';
};

const MATERIAL_KINDS = ['broll', 'image', 'screenshot', 'aroll', 'generated'];
const isVideo = (a: Asset) => a.probe.hasVideo && a.probe.duration > 0.2 && !['image', 'screenshot'].includes(a.kind);

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="block text-[10px] text-faint mt-0.5">{hint}</span>}
    </label>
  );
}

export function Slider({ value, onChange, min, max, step, disabled, fmt }: { value: number; onChange: (v: number) => void; min: number; max: number; step: number; disabled?: boolean; fmt?: (v: number) => string }) {
  return (
    <div className="flex items-center gap-2">
      <input type="range" className="flex-1 accent-[var(--color-accent)]" min={min} max={max} step={step} value={value} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} />
      <input type="number" className="input w-16 !px-1 text-right font-mono text-[11px]" min={min} max={max} step={step} value={value} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} />
      {fmt && <span className="text-[10px] text-faint w-8">{fmt(value)}</span>}
    </div>
  );
}

/** Material picker: thumbnails of the project's B-roll, images and screenshots, plus upload. */
export function AssetPicker({ projectId, assets, value, accept, onChange, disabled, onUploaded }: { projectId: string; assets: Asset[]; value?: string; accept?: ('video' | 'image')[]; onChange: (id: string | undefined) => void; disabled?: boolean; onUploaded?: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const qc = useQueryClient();
  const list = assets.filter((a) => MATERIAL_KINDS.includes(a.kind) && (!accept || accept.includes(isVideo(a) ? 'video' : 'image')));
  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    const fd = new FormData();
    // the kind field must come before the file parts
    fd.append('kind', /\.(png|jpe?g|webp|gif|bmp)$/i.test(files[0].name) ? 'image' : 'broll');
    for (const f of Array.from(files)) fd.append('file', f, f.name);
    const r = await api<{ imported: { asset: Asset }[] }>('POST', `/api/projects/${projectId}/assets`, fd);
    void qc.invalidateQueries({ queryKey: ['project', projectId] });
    onUploaded?.();
    const id = r.imported[0]?.asset.id;
    if (id) onChange(id);
  };
  return (
    <div className="space-y-1">
      <div className="grid grid-cols-4 gap-1">
        <button type="button" disabled={disabled} className={`h-11 border text-[10px] text-mute ${!value ? 'border-accent text-ink' : 'border-line'}`} onClick={() => onChange(undefined)}>
          {m.noAsset}
        </button>
        {list.map((a) => (
          <button key={a.id} type="button" disabled={disabled} title={a.originalName} className={`h-11 border overflow-hidden relative bg-black ${value === a.id ? 'border-accent ring-1 ring-accent' : 'border-line'}`} onClick={() => onChange(a.id)}>
            {a.posterPath ? <img src={fileUrl(projectId, a.posterPath)} className="w-full h-full object-cover" /> : a.kind === 'image' || a.kind === 'screenshot' ? <img src={fileUrl(projectId, a.path)} className="w-full h-full object-cover" /> : <span className="text-[9px] text-mute p-0.5 break-all">{a.originalName}</span>}
            {isVideo(a) && <span className="absolute bottom-0 right-0 text-[9px] bg-black/70 px-0.5 font-mono">{a.probe.duration.toFixed(0)}s</span>}
          </button>
        ))}
      </div>
      {!list.length && <div className="text-[10px] text-faint">{m.noMaterials}</div>}
      <button type="button" className="btn btn-sm" disabled={disabled} onClick={() => input.current?.click()}>
        {m.upload}
      </button>
      <input ref={input} type="file" hidden accept="video/*,image/*" onChange={(e) => void upload(e.target.files)} />
    </div>
  );
}

/** Keyframe table: time point + position/scale/rotation/opacity. */
export function KeyframeEditor({ value, onChange, disabled }: { value: Keyframe[]; onChange: (k: Keyframe[]) => void; disabled?: boolean }) {
  const set = (i: number, patch: Partial<Keyframe>) => onChange(value.map((k, j) => (j === i ? { ...k, ...patch } : k)));
  const cols: [keyof Keyframe, string, number][] = [
    ['at', m.at, 0.05],
    ['x', 'X', 0.01],
    ['y', 'Y', 0.01],
    ['scale', m.scale, 0.05],
    ['rotate', m.rotate, 1],
    ['opacity', m.opacity, 0.1],
  ];
  return (
    <div className="space-y-1">
      <div className="grid gap-1 text-[10px] text-faint" style={{ gridTemplateColumns: 'repeat(6, 1fr) 20px' }}>
        {cols.map(([, l]) => (
          <span key={l}>{l}</span>
        ))}
        <span />
      </div>
      {value.map((k, i) => (
        <div key={i} className="grid gap-1" style={{ gridTemplateColumns: 'repeat(6, 1fr) 20px' }}>
          {cols.map(([key, , step]) => (
            <input
              key={key}
              type="number"
              step={step}
              disabled={disabled}
              className="input !px-1 font-mono text-[11px]"
              value={k[key] ?? ''}
              placeholder="–"
              onChange={(e) => set(i, { [key]: e.target.value === '' ? undefined : Number(e.target.value) })}
            />
          ))}
          <button type="button" className="text-faint hover:text-danger" disabled={disabled} onClick={() => onChange(value.filter((_, j) => j !== i))}>
            ×
          </button>
        </div>
      ))}
      <button type="button" className="btn btn-sm" disabled={disabled} onClick={() => onChange([...value, { at: Math.min(1, (value.at(-1)?.at ?? -0.5) + 0.5) }])}>
        {m.addKeyframe}
      </button>
      <div className="text-[10px] text-faint">时间点 0–1 是整个镜头的起止；X/Y 是相对画面宽高的偏移（0.1 = 一成）；空着表示沿用上一帧。</div>
    </div>
  );
}

/** Motion chooser: a named preset or custom keyframes, plus easing. */
export function MotionPicker({ kfs, ease, onChange, disabled }: { kfs: Keyframe[] | undefined; ease: string | undefined; onChange: (kfs: Keyframe[] | undefined, ease: string | undefined) => void; disabled?: boolean }) {
  const preset = presetOf(kfs);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1">
        {Object.keys(m.motionPresets).map((k) => (
          <button
            key={k}
            type="button"
            disabled={disabled}
            className={`chip ${preset === k ? 'border-accent text-ink' : ''}`}
            onClick={() => (k === 'custom' ? onChange(kfs?.length ? kfs : [{ at: 0 }, { at: 1 }], ease) : k === 'none' ? onChange(undefined, undefined) : onChange(MOTION_PRESETS[k].kfs, MOTION_PRESETS[k].ease))}
          >
            {m.motionPresets[k]}
          </button>
        ))}
      </div>
      {preset !== 'none' && (
        <Field label={m.ease}>
          <select className="input" disabled={disabled} value={ease ?? 'out'} onChange={(e) => onChange(kfs, e.target.value)}>
            {Object.entries(m.eases).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </Field>
      )}
      {preset === 'custom' && <KeyframeEditor value={kfs ?? []} onChange={(k) => onChange(k, ease)} disabled={disabled} />}
    </div>
  );
}

interface Layer {
  type: 'text' | 'image' | 'video' | 'shape';
  text?: string;
  media?: string;
  shape?: string;
  color?: string;
  size?: number;
  font?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  keyframes?: Keyframe[];
  ease?: string;
}

const LAYER_FONT_PRESETS = [
  { value: 'serif', label: '宋体 / 致宋（默认）' },
  { value: 'sans', label: '黑体 / 思源黑体' },
  { value: 'kai', label: '楷体 / 霞鹜文楷' },
  { value: 'display', label: '粗黑 / 标题' },
  { value: 'number', label: '数字 / Inter' },
];

function LayersEditor({ projectId, assets, value, onChange, disabled }: { projectId: string; assets: Asset[]; value: Layer[]; onChange: (l: Layer[]) => void; disabled?: boolean }) {
  const set = (i: number, patch: Partial<Layer>) => onChange(value.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const add = (l: Layer) => onChange([...value, l]);
  return (
    <div className="space-y-2">
      {value.map((l, i) => (
        <div key={i} className="border border-line p-2 space-y-2">
          <div className="flex items-center gap-2 text-[11px]">
            <b className="text-ink">
              {i + 1}. {m.layerTypes[l.type]}
            </b>
            <span className="flex-1" />
            {i > 0 && (
              <button type="button" className="text-mute hover:text-ink" disabled={disabled} onClick={() => onChange(value.map((x, j) => (j === i - 1 ? value[i] : j === i ? value[i - 1] : x)))}>
                {m.up}
              </button>
            )}
            <button type="button" className="text-mute hover:text-danger" disabled={disabled} onClick={() => onChange(value.filter((_, j) => j !== i))}>
              {m.remove}
            </button>
          </div>
          {l.type === 'text' && (
            <>
              <div className="grid grid-cols-[1fr_70px_36px] gap-1">
                <input className="input" disabled={disabled} value={l.text ?? ''} onChange={(e) => set(i, { text: e.target.value })} />
                <input type="number" className="input !px-1" disabled={disabled} value={l.size ?? 72} onChange={(e) => set(i, { size: Number(e.target.value) })} title="字号" />
                <input type="color" className="w-full h-full bg-transparent" disabled={disabled} value={l.color ?? '#f4f2ec'} onChange={(e) => set(i, { color: e.target.value })} />
              </div>
              <FontPicker disabled={disabled} value={l.font ?? 'serif'} sample={l.text || undefined} presets={LAYER_FONT_PRESETS} onChange={(f) => set(i, { font: f })} />
            </>
          )}
          {(l.type === 'image' || l.type === 'video') && <AssetPicker projectId={projectId} assets={assets} value={l.media} disabled={disabled} onChange={(id) => set(i, { media: id })} />}
          {l.type === 'shape' && (
            <div className="grid grid-cols-[1fr_36px] gap-1">
              <select className="input" disabled={disabled} value={l.shape ?? 'rect'} onChange={(e) => set(i, { shape: e.target.value })}>
                {Object.entries(m.shapes).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
              <input type="color" className="w-full h-full bg-transparent" disabled={disabled} value={l.color ?? '#f05a28'} onChange={(e) => set(i, { color: e.target.value })} />
            </div>
          )}
          <div className="grid grid-cols-2 gap-x-2 gap-y-1 text-[10px] text-faint">
            {(['x', 'y', 'w', 'h'] as const).map((k) => (
              <div key={k}>
                {{ x: '中心 X', y: '中心 Y', w: '宽', h: '高' }[k]}
                <Slider min={0} max={1} step={0.01} disabled={disabled} value={l[k] ?? (k === 'x' || k === 'y' ? 0.5 : l.type === 'text' ? (k === 'w' ? 0.8 : 0.2) : 0.3)} onChange={(v) => set(i, { [k]: v })} />
              </div>
            ))}
          </div>
          <MotionPicker kfs={l.keyframes} ease={l.ease} disabled={disabled} onChange={(kfs, ease) => set(i, { keyframes: kfs, ease })} />
        </div>
      ))}
      <div className="flex gap-1">
        <button type="button" className="btn btn-sm" disabled={disabled} onClick={() => add({ type: 'text', text: '新文字', x: 0.5, y: 0.5, keyframes: MOTION_PRESETS.rise.kfs, ease: 'out' })}>
          {m.addText}
        </button>
        <button type="button" className="btn btn-sm" disabled={disabled} onClick={() => add({ type: 'image', x: 0.5, y: 0.5, w: 0.4, h: 0.4, keyframes: MOTION_PRESETS['pop-in'].kfs, ease: 'spring' })}>
          {m.addImage}
        </button>
        <button type="button" className="btn btn-sm" disabled={disabled} onClick={() => add({ type: 'shape', shape: 'arrow', x: 0.6, y: 0.55, w: 0.2, h: 0.08, keyframes: MOTION_PRESETS['fly-left'].kfs, ease: 'out' })}>
          {m.addShape}
        </button>
      </div>
    </div>
  );
}

/** One input per manifest param, chosen by type: no JSON needed. */
export function ParamForm({ effect, params, onChange, projectId, assets, disabled }: { effect: EffectManifest; params: Params; onChange: (p: Params) => void; projectId: string; assets: Asset[]; disabled?: boolean }) {
  const set = (k: string, v: unknown) => {
    const next = { ...params };
    if (v === undefined || v === '') delete next[k];
    else next[k] = v;
    onChange(next);
  };
  const input = (k: string, spec: ParamSpec) => {
    const v = params[k] ?? spec.default;
    switch (spec.type) {
      case 'text':
        return <textarea className="textarea h-16" disabled={disabled} value={String(v ?? '')} onChange={(e) => set(k, e.target.value)} />;
      case 'number': {
        const has = spec.min !== undefined && spec.max !== undefined;
        return has ? (
          <Slider min={spec.min!} max={spec.max!} step={spec.step ?? (spec.max! - spec.min! <= 2 ? 0.01 : 1)} disabled={disabled} value={Number(v ?? spec.min)} onChange={(n) => set(k, n)} />
        ) : (
          <input type="number" className="input" step={spec.step ?? 'any'} disabled={disabled} value={v === undefined ? '' : Number(v)} onChange={(e) => set(k, e.target.value === '' ? undefined : Number(e.target.value))} />
        );
      }
      case 'boolean':
        return (
          <button type="button" disabled={disabled} className={`chip ${v ? 'border-accent text-ink' : ''}`} onClick={() => set(k, !v)}>
            {v ? '开' : '关'}
          </button>
        );
      case 'color':
        return (
          <div className="flex items-center gap-2">
            <input type="color" disabled={disabled} className="w-9 h-7 bg-transparent" value={typeof v === 'string' && v.startsWith('#') ? v : '#f4f2ec'} onChange={(e) => set(k, e.target.value)} />
            <span className="font-mono text-[11px] text-mute">{v ? String(v) : '默认'}</span>
            {v !== undefined && (
              <button type="button" className="text-[10px] text-faint hover:text-ink" onClick={() => set(k, undefined)}>
                恢复默认
              </button>
            )}
          </div>
        );
      case 'enum': {
        const opts = spec.options ?? [];
        // font parameters: built-in styles plus every installed font, previewed
        if (k === 'font' || /font/i.test(k)) return <FontPicker disabled={disabled} value={String(v ?? spec.default ?? '')} presets={opts.map((o) => ({ value: String(o.value), label: o.label }))} onChange={(f) => set(k, f)} />;
        return opts.length <= 4 ? (
          <div className="flex flex-wrap gap-1">
            {opts.map((o) => (
              <button key={o.value} type="button" disabled={disabled} className={`chip ${v === o.value ? 'border-accent text-ink' : ''}`} onClick={() => set(k, o.value)}>
                {o.label}
              </button>
            ))}
          </div>
        ) : (
          <select className="input" disabled={disabled} value={String(v ?? '')} onChange={(e) => set(k, e.target.value)}>
            {opts.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        );
      }
      case 'string[]':
        return <textarea className="textarea h-16" disabled={disabled} placeholder={m.onePerLine} value={Array.isArray(v) ? v.join('\n') : ''} onChange={(e) => set(k, e.target.value.split('\n').filter((x, i, a) => x.trim() || i === a.length - 1))} />;
      case 'number[]':
        return <input className="input font-mono" disabled={disabled} placeholder={m.commaSeparated} value={Array.isArray(v) ? v.join(', ') : ''} onChange={(e) => set(k, e.target.value.split(/[,，\s]+/).filter(Boolean).map(Number).filter((n) => !Number.isNaN(n)))} />;
      case 'asset':
        return <AssetPicker projectId={projectId} assets={assets} accept={spec.accept} value={typeof v === 'string' ? v : undefined} disabled={disabled} onChange={(id) => set(k, id)} />;
      case 'keyframes':
        return <KeyframeEditor value={Array.isArray(v) ? (v as Keyframe[]) : []} onChange={(x) => set(k, x)} disabled={disabled} />;
      case 'clips': {
        const list = Array.isArray(v) ? (v as { media?: string; in?: number; out?: number }[]) : [];
        return (
          <div className="text-[11px] text-mute space-y-0.5">
            {list.map((x, i) => (
              <div key={i} className="truncate">
                {i + 1}. {assets.find((a) => a.id === x.media)?.originalName ?? x.media} · {Number(x.in ?? 0).toFixed(1)}–{Number(x.out ?? 0).toFixed(1)}s
              </div>
            ))}
            <div className="text-faint">在时间线上选中这个镜头，点「复合片段剪辑」修改。</div>
          </div>
        );
      }
      case 'layers':
        return <LayersEditor projectId={projectId} assets={assets} value={Array.isArray(v) ? (v as Layer[]) : []} onChange={(x) => set(k, x)} disabled={disabled} />;
      default:
        return <input className="input" disabled={disabled} value={String(v ?? '')} onChange={(e) => set(k, e.target.value)} />;
    }
  };
  return (
    <div className="space-y-2.5">
      {Object.entries(effect.paramsSchema).map(([k, spec]) => (
        <Field key={k} label={spec.label ?? k} hint={spec.label && spec.description ? spec.description : undefined}>
          {input(k, spec)}
        </Field>
      ))}
    </div>
  );
}

/** Replace assetIds in params with { src, kind } for the in-browser preview (proxies when available). */
export function resolveForPreview(projectId: string, assets: Asset[], params: Params): Params {
  const byId = new Map(assets.map((a) => [a.id, a]));
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      const a = byId.get(v);
      return a ? { src: fileUrl(projectId, a.proxyPath ?? a.path), kind: isVideo(a) ? 'video' : 'image', durationSec: a.probe.duration } : v;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(params) as Params;
}
