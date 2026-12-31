import { useEffect } from 'react';
import { NavLink, Outlet, useMatch, useNavigate } from 'react-router';
import { useProject } from '../api';
import { zh } from '../i18n/zh';
import { useUi } from '../store';

const NAV = [
  { key: 'lobby', icon: '▦', to: () => '/' },
  { key: 'roughcut', icon: '✂', to: (id: string | null) => (id ? `/p/${id}/roughcut` : null) },
  { key: 'director', icon: '◈', to: (id: string | null) => (id ? `/p/${id}/director` : null) },
  { key: 'review', icon: '◉', to: (id: string | null) => (id ? `/p/${id}/review` : null) },
  { key: 'assets', icon: '▤', to: (id: string | null) => (id ? `/p/${id}/assets` : '/assets') },
  { key: 'settings', icon: '⚙', to: () => '/settings' },
] as const;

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

  return (
    <div className="h-full grid" style={{ gridTemplateColumns: '64px 1fr', gridTemplateRows: '48px 1fr' }}>
      <div className="row-span-2 bg-panel border-r border-line flex flex-col items-center py-2 gap-1">
        <div className="w-10 h-10 rounded-lg bg-primary flex items-center justify-center font-bold text-base mb-2" title={zh.app.tagline}>V</div>
        {NAV.map((n) => {
          const to = n.to(pid);
          const label = zh.nav[n.key];
          return to ? (
            <NavLink key={n.key} to={to} end={n.key === 'lobby'} className={({ isActive }) => `w-14 py-1.5 rounded-md flex flex-col items-center text-[11px] ${isActive ? 'bg-primary/20 text-ink' : 'text-mute hover:text-ink'}`}>
              <span className="text-lg leading-5">{n.icon}</span>
              {label}
            </NavLink>
          ) : (
            <span key={n.key} className="w-14 py-1.5 flex flex-col items-center text-[11px] text-mute/40" title="先打开一个项目">
              <span className="text-lg leading-5">{n.icon}</span>
              {label}
            </span>
          );
        })}
      </div>
      <header className="bg-panel border-b border-line flex items-center px-4 gap-4">
        <span className="font-semibold">{p ? p.title : zh.top.noProject}</span>
        {p && (
          <>
            <span className="chip">{zh.stage[p.stage]}</span>
            <span className="text-mute">
              {zh.top.version} <b className="text-ink">{p.currentVersion}</b>
            </span>
            <span className="text-ok">✓ {zh.top.saved}</span>
            <span className="text-mute">
              {zh.top.cost} <b className="text-ink">¥{(data?.cost ?? 0).toFixed(2)}</b> / {p.budgetLimit}
            </span>
            {mockJobs && <span className="chip border-warn text-warn">{zh.top.mock}</span>}
            <div className="flex-1" />
            <button className="btn btn-accent" onClick={() => navigate(`/p/${p.id}/review?render=1`)}>
              {zh.top.render}
            </button>
          </>
        )}
      </header>
      <main className="overflow-hidden min-h-0">
        <Outlet />
      </main>
      {toast && (
        <div className={`fixed bottom-4 right-4 max-w-md px-4 py-3 rounded-lg border shadow-lg z-50 ${toast.kind === 'error' ? 'bg-[#3a1d1d] border-[#7a2e2e]' : 'bg-panel2 border-line'}`}>{toast.text}</div>
      )}
    </div>
  );
}
