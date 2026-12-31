import { create } from 'zustand';

interface UiState {
  lastProjectId: string | null;
  setLastProject: (id: string | null) => void;
  toast: { text: string; kind: 'info' | 'error' } | null;
  notify: (text: string, kind?: 'info' | 'error') => void;
}

export const useUi = create<UiState>((set) => ({
  lastProjectId: localStorage.getItem('vd.lastProject'),
  setLastProject: (id) => {
    if (id) localStorage.setItem('vd.lastProject', id);
    set({ lastProjectId: id });
  },
  toast: null,
  notify: (text, kind = 'info') => {
    set({ toast: { text, kind } });
    setTimeout(() => set((s) => (s.toast?.text === text ? { toast: null } : s)), kind === 'error' ? 7000 : 3500);
  },
}));
