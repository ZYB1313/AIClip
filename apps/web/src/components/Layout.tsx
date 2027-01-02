import { useEffect } from 'react';
import { NavLink, Outlet, useMatch, useNavigate } from 'react-router';
import { useProject } from '../api';
import { zh } from '../i18n/zh';
import { useUi } from '../store';

const NAV = [
  { key: 'media', no: '01', to: (id: string | null) => (id ? `/p/${id}/media` : null) },
  { key: 'roughcut', no: '02', to: (id: string | null) => (id ? `/p/${id}/roughcut` : null) },
  { key: 'motion', no: '03', to: (id: string | null) => (id ? `/p/${id}/edit/motion` : null) },
  { key: 'fx', no: '04', to: (id: string | null) => (id ? `/p/${id}/edit/fx` : null) },
  { key: 'subs', no: '05', to: (id: string | null) => (id ? `/p/${id}/edit/subs` : null) },
  { key: 'review', no: '06', to: (id: string | null) => (id ? `/p/${id}/review` : null) },
] as const;

/** the workflow as the header shows it: stage values → step index */
const STEPS = ['素材', '粗剪', '动画', '特效', '字幕', '审片', '成片'];
const STEP_OF: Record<string, number> = { draft: 0, transcribing: 1, roughcut: 1, music: 2, storyboard: 2, generating: 2, reviewing: 5, finalizing: 6, done: 6 };

function Wordmark() {
  return (
    <div className="h-display text-[17px] leading-none select-none" title={zh.app.tagline}>
      AI<span className="text-accent">.</span>
      <br />
      Clip
    </div>
  );
}

export function Layout() {
  const m = useMatch('/p/:id/*');
  const routeId = m?.params.id ?? null;
  const { lastProjectId, setLastProject, toast } = useUi();
  useEffect(() => {
    if (routeId) setLastProject(routeId);
  }, [routeId, setLastProject]);
  const pid = routeId ?? lastProjectId;
  const { data } = useProject(pid ?? undefined);
  const navigate = useNavigate();
  const p = data?.project;
  const mockJobs = data?.jobs.some((j) => j.mock);
  // the step the user is looking at wins over the stage the project has reached
  const path = m?.params['*'] ?? '';
  const ROUTE_STEP: [RegExp, number][] = [[/^media/, 0], [/^roughcut/, 1], [/^(edit\/motion|edit$|director)/, 2], [/^edit\/fx/, 3], [/^edit\/(subs|bin)/, 4], [/^review/, 5]];
  const routeStep = ROUTE_STEP.find(([r]) => r.test(path))?.[1];
  const step = p ? (routeStep ?? STEP_OF[p.stage] ?? -1) : -1;

  const item = (to: string | null, label: string, no: string | null, end = false) =>
    to ? (
      <NavLink
        key={label}
        to={to}
        end={end}
        className={({ isActive }) => `relative w-full pl-4 pr-2 py-2.5 flex flex-col gap-0.5 ${isActive ? 'text-ink' : 'text-mute hover:text-ink'}`}
      >
        {({ isActive }) => (
          <>
            {isActive && <span className="absolute left-0 top-2 bottom-2 w-[2px] bg-accent" />}
            {no && <span className="tc text-[10px] text-faint">{no}</span>}
            <span className="text-[13px]">{label}</span>
          </>
        )}
      </NavLink>
    ) : (
      <span key={label} className="w-full pl-4 pr-2 py-2.5 flex flex-col gap-0.5 text-faint/60 cursor-default" title="先打开一个项目">
        {no && <span className="tc text-[10px]">{no}</span>}
        <span className="text-[13px]">{label}</span>
      </span>
    );

  return (
    <div className="h-full grid" style={{ gridTemplateColumns: '84px 1fr', gridTemplateRows: '52px 1fr' }}>
      <nav className="row-span-2 border-r border-line flex flex-col">
        <div className="h-[52px] flex items-center pl-4 border-b border-line">
          <Wordmark />
        </div>
        <div className="pt-3">{item('/', zh.nav.lobby, null, true)}</div>
        <div className="mt-2 border-t border-line pt-2">{NAV.map((n) => item(n.to(pid), zh.nav[n.key], n.no))}</div>
        <div className="flex-1" />
        <div className="border-t border-line py-2">
          {item(pid ? `/p/${pid}/assets` : '/assets', zh.nav.library, null)}
          {item('/settings', zh.nav.settings, null)}
        </div>
      </nav>

      <header className="border-b border-line flex items-center px-5 gap-5 min-w-0">
        {p ? (
          <>
            <div className="min-w-0 flex items-baseline gap-3">
              <span className="h-display text-[16px] truncate max-w-[280px]" title={p.title}>
                {p.title}
              </span>
              <span className="tc text-[11px] text-faint">{p.currentVersion}</span>
            </div>
            <ol className="hidden lg:flex items-center gap-0 text-[11px]">
              {STEPS.map((s, i) => (
                <li key={s} className="flex items-center">
                  {i > 0 && <span className={`w-5 h-px mx-1 ${i <= step ? 'bg-mute' : 'bg-line2'}`} />}
                  <span className={i === step ? 'text-ink' : i < step ? 'text-mute' : 'text-faint'}>
                    {i === step && <span className="inline-block w-1.5 h-1.5 rounded-full bg-accent mr-1.5 -translate-y-px" />}
                    {s}
                  </span>
                </li>
              ))}
            </ol>
            <div className="flex-1" />
            {mockJobs && (
              <span className="text-[11px] text-warn border border-warn/40 px-1.5 h-5 inline-flex items-center rounded-sm whitespace-nowrap shrink-0" title="开发用模拟服务：结果来自规则，不是模型">
                {zh.top.mock}
              </span>
            )}
            <span className="text-[11px] text-mute whitespace-nowrap">
              {zh.top.cost} <span className="tc text-ink">¥{(data?.cost ?? 0).toFixed(2)}</span>
              <span className="text-faint"> / {p.budgetLimit}</span>
            </span>
            <button className="btn btn-accent" onClick={() => navigate(`/p/${p.id}/review?render=1`)}>
              {zh.top.render}
            </button>
          </>
        ) : (
          <span className="text-mute">{zh.top.noProject}</span>
        )}
      </header>
      <main className="overflow-hidden min-h-0">
        <Outlet />
      </main>
      {toast && (
        <div className={`fixed bottom-5 right-5 max-w-md px-4 py-3 border z-50 text-[13px] ${toast.kind === 'error' ? 'bg-[#1e1311] border-danger/60 text-ink' : 'bg-panel2 border-line2'}`}>
          {toast.kind === 'error' && <span className="kicker text-danger block mb-1">出错了</span>}
          {toast.text}
        </div>
      )}
      <ConfirmDialog />
    </div>
  );
}

/** The in-app replacement for window.confirm (see ask in store.ts). */
function ConfirmDialog() {
  const req = useUi((s) => s.confirm);
  useEffect(() => {
    if (!req) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close(false);
      if (e.key === 'Enter') close(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  if (!req) return null;
  function close(v: boolean) {
    req!.resolve(v);
    useUi.setState({ confirm: null });
  }
  return (
    <div className="fixed inset-0 z-[60] bg-black/60 grid place-items-center p-6" onClick={(e) => e.target === e.currentTarget && close(false)}>
      <div className="panel bg-panel w-full max-w-md p-4 space-y-4">
        <div className="text-[13px] text-ink whitespace-pre-wrap leading-relaxed">{req.text}</div>
        <div className="flex justify-end gap-2">
          <button className="btn" onClick={() => close(false)}>
            {zh.common.cancel}
          </button>
          <button autoFocus className={`btn ${req.danger ? 'border-danger text-danger' : 'btn-primary'}`} onClick={() => close(true)}>
            {req.ok ?? zh.common.confirm}
          </button>
        </div>
      </div>
    </div>
  );
}
