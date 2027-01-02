import { create } from 'zustand';

export interface ConfirmRequest {
  text: string;
  /** label of the confirming button */
  ok?: string;
  danger?: boolean;
  resolve: (v: boolean) => void;
}

interface UiState {
  lastProjectId: string | null;
  setLastProject: (id: string | null) => void;
  toast: { text: string; kind: 'info' | 'error' } | null;
  notify: (text: string, kind?: 'info' | 'error') => void;
  /** files dropped in the lobby, handed to the import wizard of the new project */
  pendingImport: File[];
  setPendingImport: (f: File[]) => void;
  /** the open in-app confirmation dialog (see ask) */
  confirm: ConfirmRequest | null;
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
  confirm: null,
}));

/**
 * Asks the user to confirm, in an in-app dialog. Never use window.confirm: inside the desktop shell the
 * dialog plugin replaces it with an async version that returns a Promise (always truthy), so a
 * `confirm(...) && act()` would run without asking and a `{ force: confirm(...) }` would send `{}`.
 */
export function ask(text: string, opts: { ok?: string; danger?: boolean } = {}): Promise<boolean> {
  return new Promise((resolve) => {
    useUi.getState().confirm?.resolve(false);
    useUi.setState({ confirm: { text, ...opts, resolve } });
  });
}
