import { describe, expect, it } from 'vitest';
import {
  buildCaptions,
  buildCaptionsArranged,
  buildTimeline,
  hookScore,
  keptRegionsArranged,
  normalizeOrder,
  pickHooks,
  formatTimecode,
  invertRanges,
  keptRegionsForAsset,
  mergeRanges,
  RoughcutSettingsSchema,
  sourceToTimelineFrame,
  srtTimestamp,
  timelineToSource,
  type Asset,
  type CutItem,
  type Segment,
} from '../src';

const settings = RoughcutSettingsSchema.parse({});
const asset = { id: 'a1', probe: { duration: 10, hasAudio: true, hasVideo: true } } as Pick<Asset, 'id' | 'probe'>;

// "大家好 ，我是 嗯 我是小明" with a long pause before 今天
const seg: Segment = {
  id: 'seg_001',
  assetId: 'a1',
  start: 0.5,
  end: 8,
  text: '大家好我是嗯我是小明今天',
  speaker: 'S0',
  words: [
    { id: 'w1', text: '大家好', start: 0.5, end: 1.2, confidence: 1 },
    { id: 'w2', text: '我是', start: 1.3, end: 1.7, confidence: 1 },
    { id: 'w3', text: '嗯', start: 1.8, end: 2.2, confidence: 1 },
    { id: 'w4', text: '我是', start: 2.3, end: 2.7, confidence: 1 },
    { id: 'w5', text: '小明', start: 2.75, end: 3.3, confidence: 1 },
    { id: 'w6', text: '今天', start: 6.0, end: 6.5, confidence: 1 },
  ],
};

const cut = (p: Partial<CutItem>): CutItem => ({
  id: 'c', kind: 'filler', assetId: 'a1', start: 0, end: 0, text: '', reason: '', confidence: 1, color: 'red', decision: 'accepted', ...p,
});

describe('ranges and time', () => {
  it('merges and inverts', () => {
    expect(mergeRanges([{ start: 3, end: 4 }, { start: 1, end: 2 }, { start: 1.5, end: 3.2 }])).toEqual([{ start: 1, end: 4 }]);
    expect(invertRanges([{ start: 1, end: 2 }], 5)).toEqual([{ start: 0, end: 1 }, { start: 2, end: 5 }]);
  });
  it('formats timecodes', () => {
    expect(formatTimecode(65.25)).toBe('01:05.3');
    expect(srtTimestamp(3723.4567)).toBe('01:02:03,457');
  });
});

describe('kept regions', () => {
  it('keeps everything (minus outer silence) without decisions', () => {
    const r = keptRegionsForAsset([seg], [], asset, settings);
    expect(r).toHaveLength(1);
    expect(r[0].start).toBeCloseTo(0.42);
    expect(r[0].end).toBeCloseTo(6.58);
  });

  it('removes a filler + repeated phrase and splits the region', () => {
    const items = [cut({ id: 'c1', start: 1.75, end: 2.75 })]; // removes 嗯 + second 我是
    const r = keptRegionsForAsset([seg], items, asset, settings);
    expect(r).toHaveLength(2);
    expect(r[0].end).toBeCloseTo(1.75); // 1.7 + handle 0.08 → clipped by removed range start 1.75
    expect(r[1].start).toBeCloseTo(2.75);
  });

  it('shortens an accepted long pause to pauseKeepMs', () => {
    const items = [cut({ id: 'p1', kind: 'pause', start: 3.3, end: 6.0 })];
    const r = keptRegionsForAsset([seg], items, asset, settings);
    expect(r).toHaveLength(2);
    expect(r[0].end).toBeCloseTo(3.45);
    expect(r[1].start).toBeCloseTo(5.85);
  });

  it('ignores rejected and pending items', () => {
    const items = [cut({ start: 1.75, end: 2.75, decision: 'rejected' }), cut({ start: 0, end: 1.25, decision: 'pending' })];
    expect(keptRegionsForAsset([seg], items, asset, settings)).toHaveLength(1);
  });
});

describe('timeline and captions', () => {
  const items = [cut({ id: 'c1', start: 1.75, end: 2.75 }), cut({ id: 'p1', kind: 'pause', start: 3.3, end: 6.0 })];
  const regions = keptRegionsForAsset([seg], items, asset, settings).map((r) => ({ ...r }));
  const tl = buildTimeline(regions, { fps: 30, width: 1920, height: 1080, version: 'v1', locked: true, planHash: 'h', now: 'now' });

  it('builds contiguous frame-snapped clips', () => {
    const clips = tl.tracks[0].clips;
    expect(clips).toHaveLength(3);
    for (let i = 1; i < clips.length; i++) expect(clips[i].tlStartFrame).toBe(clips[i - 1].tlEndFrame);
    expect(tl.durationFrames).toBe(clips[clips.length - 1].tlEndFrame);
  });

  it('maps source ↔ timeline', () => {
    expect(sourceToTimelineFrame(tl, 'a1', 2.0)).toBeNull(); // 嗯 was cut
    const f = sourceToTimelineFrame(tl, 'a1', 6.2)!;
    expect(f).toBeGreaterThan(0);
    expect(timelineToSource(tl, f)!.sec).toBeCloseTo(6.2, 1);
  });

  it('captions contain only kept words, in order', () => {
    const caps = buildCaptions(tl, [seg], items, { language: 'zh' });
    const all = caps.map((c) => c.text).join('');
    expect(all).toBe('大家好我是小明今天');
    for (let i = 1; i < caps.length; i++) expect(caps[i].startFrame).toBeGreaterThanOrEqual(caps[i - 1].endFrame);
  });
});

describe('arranged rough cut (split, reorder, hook)', () => {
  const full = { id: 'a1', kind: 'aroll', order: 0, probe: { duration: 20, hasAudio: true, hasVideo: true } } as unknown as Asset;
  const mk = (id: string, text: string, t0: number): Segment => ({
    id,
    assetId: 'a1',
    start: t0,
    end: t0 + 2,
    text,
    speaker: 'S0',
    words: [
      { id: `${id}_w1`, text: text.slice(0, 2), start: t0, end: t0 + 0.9, confidence: 1 },
      { id: `${id}_w2`, text: text.slice(2), start: t0 + 1, end: t0 + 2, confidence: 1 },
    ],
  });
  const segs = [mk('s1', '大家好呀。', 1), mk('s2', '今天聊聊剪辑。', 5), mk('s3', '为什么99%的人都剪错了？', 9), mk('s4', '我们下期见。', 13)];

  it('puts a copied hook first and keeps every sentence', () => {
    const regions = keptRegionsArranged(segs, [], [full], settings, { order: ['s3', 's1', 's2', 's3', 's4'] });
    expect(regions.map((r) => r.segmentId)).toEqual(['s3', 's1', 's2', 's3', 's4']);
    // breath never reaches into neighbouring sentences
    for (const r of regions) {
      const seg = segs.find((s) => s.id === r.segmentId)!;
      expect(r.start).toBeLessThanOrEqual(seg.words[0].start);
      expect(r.end).toBeGreaterThanOrEqual(seg.words[1].end);
      for (const other of segs.filter((s) => s !== seg)) for (const w of other.words) expect(w.end <= r.start || w.start >= r.end).toBe(true);
    }
    const tl = buildTimeline(regions, { fps: 30, width: 1920, height: 1080, version: 'p', locked: false, planHash: 'x', now: '2027-01-01T00:00:00Z' });
    const caps = buildCaptionsArranged(tl, regions, segs, [], { language: 'zh' });
    expect(caps[0].text).toContain('为什么');
    expect(caps.filter((c) => c.text.includes('为什么')).length).toBe(2);
  });

  it('appends segments missing from the order and drops unknown ids', () => {
    expect(normalizeOrder(segs, ['s4', 'zzz', 's2'])).toEqual(['s4', 's2', 's1', 's3']);
  });

  it('respects cut items inside an arranged sentence', () => {
    const regions = keptRegionsArranged(segs, [cut({ start: 9, end: 9.9 })], [full], settings, { order: ['s3'] });
    const r3 = regions.filter((r) => r.segmentId === 's3');
    expect(r3[0].start).toBeGreaterThanOrEqual(9.9);
  });

  it('scores a numeric question as the hook, never the opening line', () => {
    expect(pickHooks(segs)).toEqual(['s3']);
    expect(hookScore(segs[0], 0, 4)).toBe(0);
  });

  it('pacing: maxGapMs shortens long pauses without pause items', () => {
    const tight = RoughcutSettingsSchema.parse({ maxGapMs: 500, pauseKeepMs: 200 });
    const normal = keptRegionsForAsset([seg], [], asset, settings);
    const paced = keptRegionsForAsset([seg], [], asset, tight);
    const len = (rs: { start: number; end: number }[]) => rs.reduce((a, r) => a + r.end - r.start, 0);
    expect(len(paced)).toBeLessThan(len(normal) - 2);
  });
});
