import { create } from 'zustand';

interface UiState {
  lastProjectId: string | null;
  setLastProject: (id: string | null) => void;
  toast: { text: string; kind: 'info' | 'error' } | null;
  notify: (text: string, kind?: 'info' | 'error') => void;
  /** files dropped in the lobby, handed to the import wizard of the new project */
  pendingImport: File[];
  setPendingImport: (f: File[]) => void;
}

export const useUi = create<UiState>((set) => ({
  lastProjectId: localStorage.getItem('vd.lastProject'),
  setLastProject: (id) => {
    if (id) localStorage.setItem('vd.lastProject', id);
    set({ lastProjectId: id });
  },
  toast: null,
  pendingImport: [],
  setPendingImport: (f) => set({ pendingImport: f }),
  notify: (text, kind = 'info') => {
    set({ toast: { text, kind } });
    setTimeout(() => set((s) => (s.toast?.text === text ? { toast: null } : s)), kind === 'error' ? 7000 : 3500);
  },
}));
