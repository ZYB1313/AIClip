import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analyzeTrack } from '../src/audio/beats';

const bgm = 'D:\\VibeDeck Samples\\bgm-test-120bpm.wav';

describe.skipIf(!existsSync(bgm))('beat analysis on the synthetic 120 BPM track', () => {
  it('finds tempo, beats and the energy structure', async () => {
    const t = await analyzeTrack(bgm, 'bgm1');
    expect(Math.abs(t.bpm - 120)).toBeLessThan(3);
    const gaps = t.beats.slice(10, 60).map((b, i, a) => (i ? b - a[i - 1] : 0.5)).slice(1);
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    expect(Math.abs(mean - 0.5)).toBeLessThan(0.03);
    const drop = t.sections.find((s) => s.label === 'drop');
    expect(drop).toBeTruthy();
    expect(drop!.start).toBeGreaterThan(18);
    expect(drop!.start).toBeLessThan(30);
    expect(t.sections[0].label).toBe('intro');
    console.log(t.bpm, t.sections.map((s) => `${s.label} ${s.start}-${s.end} e=${s.energy}`).join(' | '));
  });
});
