import { describe, expect, it } from 'vitest';
import {
  buildCaptions,
  buildTimeline,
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
