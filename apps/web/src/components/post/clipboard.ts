// Clipboard for the editor (in memory, this window): picture shots copied on V2, pieces copied in a compound clip.
import { create } from 'zustand';
import type { TimelineOp } from '@aiclip/core';
import type { Piece } from './CompoundEditor';

export type ShotItem = Extract<TimelineOp, { op: 'shotPaste' }>['items'][number];

interface Clip {
  shots: ShotItem[] | null;
  pieces: Piece[] | null;
  setShots: (s: ShotItem[]) => void;
  setPieces: (p: Piece[]) => void;
}

export const useClipboard = create<Clip>((set) => ({
  shots: null,
  pieces: null,
  setShots: (shots) => set({ shots }),
  setPieces: (pieces) => set({ pieces }),
}));
