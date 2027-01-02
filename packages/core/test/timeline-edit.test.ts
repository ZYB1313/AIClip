import { describe, expect, it } from 'vitest';
import { applyTimelineOp, emptyShotPlan, speakerShot, type Caption, type EditState, type Shot, type Timeline } from '../src';

const now = '2027-01-01T00:00:00.000Z';
const ctx = { assetFrames: { A: 3000, M: 9000 }, now };

/** three dialogue clips of 100 frames from asset A: src 0-100, 200-300, 400-500 */
function state(): EditState {
  const clips = [0, 200, 400].map((s, i) => ({ id: `c${i}`, assetId: 'A', srcInFrame: s, srcOutFrame: s + 100, tlStartFrame: i * 100, tlEndFrame: i * 100 + 100, speed: 1, gainDb: 0, locked: false }));
  const timeline: Timeline = { version: 'v1', locked: true, fps: 30, width: 1920, height: 1080, durationFrames: 300, tracks: [{ id: 'a_roll', type: 'video', clips }], createdAt: now };
  const captions: Caption[] = [
    { id: 'k0', startFrame: 0, endFrame: 100, text: '第一句', words: [{ text: '第一', startFrame: 0, endFrame: 50 }, { text: '句', startFrame: 50, endFrame: 100 }] },
    { id: 'k1', startFrame: 100, endFrame: 200, text: '第二句', words: [] },
    { id: 'k2', startFrame: 200, endFrame: 300, text: '第三句', words: [] },
  ];
  const motion: Shot = { ...speakerShot('S02', 100, 200, '第二句'), visualType: 'motion', effectId: 'art-title', status: 'preview' };
  const shotPlan = { ...emptyShotPlan(timeline, now), shots: [speakerShot('S01', 0, 100), motion, speakerShot('S03', 200, 300)] };
  return { timeline, captions, shotPlan, audioPlan: null };
}
const clipsOf = (s: EditState) => s.timeline.tracks[0].clips.map((c) => [c.srcInFrame, c.srcOutFrame, c.tlStartFrame, c.tlEndFrame]);

describe('timeline editing', () => {
  it('razor splits a clip without moving anything', () => {
    const s = applyTimelineOp(state(), { op: 'split', frame: 150 }, ctx);
    expect(clipsOf(s)).toEqual([
      [0, 100, 0, 100],
      [200, 250, 100, 150],
      [250, 300, 150, 200],
      [400, 500, 200, 300],
    ]);
    expect(s.timeline.durationFrames).toBe(300);
    expect(s.shotPlan!.shots.map((x) => [x.startFrame, x.endFrame])).toEqual([
      [0, 100],
      [100, 200],
      [200, 300],
    ]);
  });

  it('ripple delete closes the gap and carries captions and shots along', () => {
    const s = applyTimelineOp(state(), { op: 'delete', clipIds: ['c0'] }, ctx);
    expect(s.timeline.durationFrames).toBe(200);
    expect(clipsOf(s)[0]).toEqual([200, 300, 0, 100]);
    expect(s.captions.map((c) => [c.text, c.startFrame, c.endFrame])).toEqual([
      ['第二句', 0, 100],
      ['第三句', 100, 200],
    ]);
    const motion = s.shotPlan!.shots.find((x) => x.id === 'S02')!;
    expect([motion.startFrame, motion.endFrame]).toEqual([0, 100]);
    expect(motion.status).toBe('preview'); // same length: still valid
  });

  it('ripple trim shortens a clip, later material slides left; changed motion shot needs a new render', () => {
    const s = applyTimelineOp(state(), { op: 'trim', clipId: 'c1', edge: 'out', srcFrame: 260 }, ctx);
    expect(s.timeline.durationFrames).toBe(260);
    expect(clipsOf(s)[2]).toEqual([400, 500, 160, 260]);
    const motion = s.shotPlan!.shots.find((x) => x.id === 'S02')!;
    expect([motion.startFrame, motion.endFrame]).toEqual([100, 160]);
    expect(motion.status).toBe('planned');
    expect(s.captions[2].startFrame).toBe(160);
  });

  it('trim in drops the words that were cut away', () => {
    const s = applyTimelineOp(state(), { op: 'trim', clipId: 'c0', edge: 'in', srcFrame: 50 }, ctx);
    expect(s.captions[0].text).toBe('句');
    expect(s.captions[0].startFrame).toBe(0);
  });

  it('trim out cannot go past the end of the source', () => {
    const s = applyTimelineOp(state(), { op: 'trim', clipId: 'c2', edge: 'out', srcFrame: 99999 }, ctx);
    expect(s.timeline.tracks[0].clips[2].srcOutFrame).toBe(3000);
  });

  it('move reorders clips and their captions follow', () => {
    const s = applyTimelineOp(state(), { op: 'move', clipId: 'c2', toIndex: 0 }, ctx);
    expect(clipsOf(s)[0]).toEqual([400, 500, 0, 100]);
    expect(s.captions.map((c) => c.text)).toEqual(['第三句', '第一句', '第二句']);
  });

  it('a locked shot refuses an edit that changes its length', () => {
    const st = state();
    st.shotPlan!.shots[1].locked = true;
    expect(() => applyTimelineOp(st, { op: 'trim', clipId: 'c1', edge: 'out', srcFrame: 250 }, ctx)).toThrow(/已锁定/);
    // moving it without changing its length is fine
    expect(() => applyTimelineOp(st, { op: 'delete', clipIds: ['c0'] }, ctx)).not.toThrow();
  });

  it('places B-roll over a range and keeps the picture track tiled', () => {
    const s = applyTimelineOp(state(), { op: 'placeMedia', assetId: 'B1', startFrame: 30, endFrame: 80 }, ctx);
    const shots = s.shotPlan!.shots;
    expect(shots.map((x) => [x.startFrame, x.endFrame])).toEqual([
      [0, 30],
      [30, 80],
      [80, 100],
      [100, 200],
      [200, 300],
    ]);
    const b = shots[1];
    expect(b.visualType).toBe('broll');
    expect(b.effectId).toBe('broll-full');
    expect(b.params.media).toBe('B1');
    expect(new Set(shots.map((x) => x.id)).size).toBe(shots.length);
  });

  it('clearing a shot merges it back into the speaker picture', () => {
    let s = applyTimelineOp(state(), { op: 'placeMedia', assetId: 'B1', startFrame: 30, endFrame: 80 }, ctx);
    s = applyTimelineOp(s, { op: 'shotClear', shotId: s.shotPlan!.shots[1].id }, ctx);
    expect(s.shotPlan!.shots.map((x) => [x.startFrame, x.endFrame])).toEqual([
      [0, 100],
      [100, 200],
      [200, 300],
    ]);
  });

  it('shot edges push the neighbour, never past it', () => {
    const s = applyTimelineOp(state(), { op: 'shotBounds', shotId: 'S02', startFrame: 60, endFrame: 400 }, ctx);
    expect(s.shotPlan!.shots.map((x) => [x.startFrame, x.endFrame])).toEqual([
      [0, 60],
      [60, 299],
      [299, 300],
    ]);
  });

  it('works without a storyboard (creates a manual picture track)', () => {
    const st = state();
    st.shotPlan = null;
    const s = applyTimelineOp(st, { op: 'shotSplit', frame: 120 }, ctx);
    expect(s.shotPlan!.shots.map((x) => [x.startFrame, x.endFrame])).toEqual([
      [0, 120],
      [120, 300],
    ]);
  });

  it('caption split uses word timing, merge and edit work', () => {
    let s = applyTimelineOp(state(), { op: 'captionSplit', id: 'k0', frame: 50 }, ctx);
    expect(s.captions.slice(0, 2).map((c) => [c.text, c.startFrame, c.endFrame])).toEqual([
      ['第一', 0, 50],
      ['句', 50, 100],
    ]);
    s = applyTimelineOp(s, { op: 'captionMerge', id: 'k0' }, ctx);
    expect(s.captions[0].text).toBe('第一句');
    s = applyTimelineOp(s, { op: 'captionEdit', id: 'k1', text: '改过的字幕', endFrame: 500 }, ctx);
    expect(s.captions[1]).toMatchObject({ text: '改过的字幕', endFrame: 200 }); // stops at the next caption
    s = applyTimelineOp(s, { op: 'captionDelete', id: 'k2' }, ctx);
    expect(s.captions).toHaveLength(2);
    s = applyTimelineOp(s, { op: 'captionAdd', startFrame: 250, endFrame: 280, text: '补一句' }, ctx);
    expect(s.captions[2]).toMatchObject({ text: '补一句', startFrame: 250, endFrame: 280 });
  });

  it('does not modify its input', () => {
    const st = state();
    const copy = JSON.stringify(st);
    applyTimelineOp(st, { op: 'delete', clipIds: ['c1'] }, ctx);
    expect(JSON.stringify(st)).toBe(copy);
  });
});
