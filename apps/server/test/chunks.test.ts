import { describe, expect, it } from 'vitest';
import { planChunks } from '../src/workflows/transcribe';

describe('speech-to-text chunk planning', () => {
  it('keeps short audio whole', () => expect(planChunks(20, [], 28)).toEqual([{ start: 0, end: 20 }]));

  it('balances chunks instead of leaving a tiny tail (31.6 s with a 28 s limit)', () => {
    const c = planChunks(31.56, [{ start: 15.2, end: 15.9 }], 28);
    expect(c.length).toBe(2);
    expect(Math.min(...c.map((x) => x.end - x.start))).toBeGreaterThan(10);
    expect(c[0].end).toBeCloseTo(15.55, 2);
  });

  it('never exceeds the limit and covers the whole file without gaps', () => {
    const silences = Array.from({ length: 30 }, (_, i) => ({ start: i * 9 + 7.5, end: i * 9 + 8.2 }));
    const c = planChunks(270, silences, 28);
    expect(c.every((x) => x.end - x.start <= 28.0001)).toBe(true);
    expect(c[0].start).toBe(0);
    expect(c[c.length - 1].end).toBe(270);
    for (let i = 1; i < c.length; i++) expect(c[i].start).toBe(c[i - 1].end);
    expect(c.slice(0, -1).every((x) => silences.some((s) => x.end >= s.start && x.end <= s.end))).toBe(true);
    expect(Math.min(...c.map((x) => x.end - x.start))).toBeGreaterThan(5); // no tiny tail
  });

  it('cuts at the limit when there is no silence', () => {
    const c = planChunks(60, [], 28);
    expect(c.length).toBe(3);
    expect(c.every((x) => x.end - x.start <= 28)).toBe(true);
  });
});
