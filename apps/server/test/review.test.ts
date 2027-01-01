import { describe, expect, it } from 'vitest';
import type { Shot } from '@vibedeck/core';
import { heuristicFix } from '../src/workflows/review';

const shot = { id: 'S04', text: '它的速度比手工剪辑快三倍。', effectId: 'count-up', params: { to: 3, unit: '倍', label: '速度' }, layout: 'overlay', visualType: 'motion' } as unknown as Shot;
const effects = [{ id: 'kinetic-type', name: '逐字动态字幕', englishName: 'Kinetic Typography', paramsSchema: {} }] as never;

describe('rule-based review fixes (mock provider)', () => {
  it('explicit direction wins over face avoidance', () => {
    const f = heuristicFix({ text: '挡住脸了，往右一点', rect: { x: 0.35, y: 0.1, w: 0.3, h: 0.45 } }, shot, effects);
    expect(Number(f.params?._dx)).toBeGreaterThan(0);
  });
  it('face on the right → move left', () => {
    const f = heuristicFix({ text: '挡住脸了', rect: { x: 0.6, y: 0.1, w: 0.3, h: 0.4 } }, shot, effects);
    expect(Number(f.params?._dx)).toBeLessThan(0);
  });
  it('renames text params', () => {
    const f = heuristicFix({ text: '文字改成「效率翻三倍」' }, shot, effects);
    expect(f.params?.label).toBe('效率翻三倍');
  });
  it('speaker shot + "加字" → kinetic type', () => {
    const f = heuristicFix({ text: '这里加个金句强调' }, { ...shot, effectId: undefined, visualType: 'speaker', params: {} } as Shot, effects);
    expect(f.action).toBe('effect');
    expect(f.effectId).toBe('kinetic-type');
  });
  it('unknown notes are not faked', () => {
    expect(heuristicFix({ text: '感觉不太对劲' }, shot, effects).action).toBe('manual');
  });
});
