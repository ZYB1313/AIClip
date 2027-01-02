// Line icons drawn inline (stroke = currentColor), so buttons never depend on emoji fonts.
const PATHS: Record<string, string> = {
  select: 'M5 3l13 7-6 1.6L9.6 18z',
  razor: 'M6 4a2.5 2.5 0 100 5 2.5 2.5 0 000-5zM6 15a2.5 2.5 0 100 5 2.5 2.5 0 000-5zM8.2 7.6L20 18M8.2 16.4L20 6',
  undo: 'M9 7L4 12l5 5M4 12h10a6 6 0 010 12h-2',
  redo: 'M15 7l5 5-5 5M20 12H10a6 6 0 000 12h2',
  play: 'M7 4.5v15l12-7.5z',
  pause: 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 017 0v3',
  warn: 'M12 3.5l9.5 16.5h-19zM12 10v4.5M12 17.2v.3',
  like: 'M7 11v9H4v-9zM7 11l4-7a2 2 0 012.6 2.4L12.5 10H19a1.5 1.5 0 011.5 1.8l-1.6 7A1.5 1.5 0 0117.4 20H7',
  ban: 'M12 3.5a8.5 8.5 0 100 17 8.5 8.5 0 000-17zM6 6l12 12',
  reject: 'M17 13V4h3v9zM17 13l-4 7a2 2 0 01-2.6-2.4L11.5 14H5a1.5 1.5 0 01-1.5-1.8l1.6-7A1.5 1.5 0 016.6 4H17',
  grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
  bolt: 'M13 3L5 13.5h6L10 21l8-10.5h-6z',
  close: 'M6 6l12 12M18 6L6 18',
  merge: 'M12 4v10M7.5 9.5L12 14l4.5-4.5M5 19h14',
  compound: 'M4 7h9v10H4zM9 4h11v10',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  fill: 'M4 12h16M14 7l5 5-5 5M4 6v12',
  split: 'M12 3v18M5 8l-2 4 2 4M19 8l2 4-2 4',
  plus: 'M12 5v14M5 12h14',
  diamond: 'M12 5l6 7-6 7-6-7z',
  back: 'M15 5l-7 7 7 7',
  copy: 'M8 8h11v12H8zM5 16V4h11',
  paste: 'M7 5h10v15H7zM10 3h4v3h-4zM10 11h4M10 15h4',
};

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 13, className = '' }: { name: IconName; size?: number; className?: string }) {
  const round = name === 'grip';
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={round ? 3.2 : 1.7} strokeLinecap="round" strokeLinejoin="round" className={`inline-block shrink-0 align-[-2px] ${className}`} aria-hidden>
      <path d={PATHS[name]} />
    </svg>
  );
}
