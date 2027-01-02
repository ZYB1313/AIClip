import { describe, expect, it } from 'vitest';
import { clipToRanges, heuristicMatch, matchScore, NO_PREFS, planBrollPlacements, rankCandidates, segmentsOf, type FootageItem, type MatchSentence } from '../src';

const clip = (id: string, text: string, duration = 10, moments: FootageItem['moments'] = []): FootageItem => ({ id, name: id, duration, still: duration === 0, screen: false, text, moments });
const fps = 30;
const sents = (texts: string[], sec = 3): MatchSentence[] => texts.map((text, i) => ({ text, startFrame: i * sec * fps, endFrame: (i + 1) * sec * fps - 6 }));

describe('auto B-roll matching', () => {
  it('scores shared content words', () => {
    expect(matchScore('我们去海边看日落', '海边 日落 沙滩')).toBeGreaterThan(matchScore('我们去海边看日落', '城市 夜景'));
    expect(matchScore('打开 Remotion 项目', 'remotion code editor')).toBeGreaterThan(0);
  });

  it('gives each sentence the footage it talks about', () => {
    const footage = [clip('city', '城市 夜景 车流'), clip('beach', '海边 日落 沙滩'), clip('code', '代码 编辑器 屏幕')];
    const picks = heuristicMatch(sents(['先去海边看日落', '晚上回到城市看夜景', '最后打开代码编辑器']), footage, true);
    expect(picks.map((p) => p.assetId)).toEqual(['beach', 'city', 'code']);
  });

  it('covers every sentence in coverAll mode, rotating footage when nothing fits', () => {
    const footage = [clip('a', '山'), clip('b', '水')];
    const picks = heuristicMatch(sents(['一', '二', '三', '四']), footage, true);
    expect(picks.length).toBe(4);
    expect(new Set(picks.map((p) => p.assetId)).size).toBe(2);
    expect(picks[0].assetId).not.toBe(picks[1].assetId);
  });

  it('leaves unrelated sentences on the speaker in relevant mode', () => {
    const picks = heuristicMatch(sents(['先去海边看日落', '谢谢大家']), [clip('beach', '海边 日落')], false);
    expect(picks.map((p) => p.sentence)).toEqual([0]);
  });

  it('starts at the moment that fits best', () => {
    const footage = [clip('v', '旅行', 20, [{ t: 2, text: '机场 候机' }, { t: 12, text: '海边 日落' }])];
    expect(heuristicMatch(sents(['到了海边正好日落']), footage, true)[0].start).toBe(12);
  });
});

describe('precise matching', () => {
  const travel = clip('v', '旅行 记录', 30, [
    { t: 2, text: '机场 候机 大厅' },
    { t: 8, text: '飞机 起飞 跑道' },
    { t: 15, text: '海边 日落 沙滩' },
    { t: 22, text: '黑屏', flaw: '黑屏' },
    { t: 27, text: '城市 夜景 街道' },
  ]);

  it('splits a clip into pieces around its described frames', () => {
    const g = segmentsOf(travel);
    expect(g.map((x) => [x.start, x.end])).toEqual([[0, 5], [5, 11.5], [11.5, 18.5], [18.5, 24.5], [24.5, 30]]);
  });

  it('points into the piece of a long clip that shows what is said, and stops there', () => {
    const picks = heuristicMatch(sents(['飞机从跑道起飞', '晚上城市的街道夜景']), [travel], true);
    expect(picks[0]).toMatchObject({ assetId: 'v', start: 8, end: 11.5 });
    expect(picks[1]).toMatchObject({ start: 27 });
    expect(picks[0].confidence).toBeGreaterThan(0.5);
  });

  it('flags a rotation fill as low confidence', () => {
    const picks = heuristicMatch(sents(['谢谢大家']), [clip('a', '山')], true);
    expect(picks[0].confidence).toBeLessThan(0.35);
  });

  it('never picks a flawed frame when a clean one fits', () => {
    const r = rankCandidates(sents(['黑屏之后是城市夜景']), [travel])[0];
    expect(r[0].start).toBe(24.5);
  });

  it('follows the user: 不要 lines, avoided assets, preferred wishes and turned-down pieces', () => {
    const footage = [clip('face', '人脸 特写 海边'), clip('beach', '海边 沙滩 日落')];
    const s = sents(['我们去海边']);
    expect(heuristicMatch(s, footage, true, { ...NO_PREFS, avoid: '不要出现人脸' })[0].assetId).toBe('beach');
    expect(heuristicMatch(s, footage, true, { ...NO_PREFS, avoidAssetIds: ['beach'] })[0].assetId).toBe('face');
    const rej = { ...NO_PREFS, rejects: [{ assetId: 'face', start: 0, end: 10, text: '我们去海边' }] };
    expect(heuristicMatch(s, footage, true, rej)[0].assetId).toBe('beach');
    const want = heuristicMatch(sents(['海边']), [clip('a', '海边 人群'), clip('b', '海边 沙滩')], true, { ...NO_PREFS, want: '多用沙滩' });
    expect(want[0].assetId).toBe('b');
  });

  it('gives a long sentence a second fitting piece instead of running on', () => {
    const picks = heuristicMatch([{ text: '从机场候机到飞机起飞', startFrame: 0, endFrame: 12 * fps }], [travel], true);
    expect(picks.length).toBe(2);
    const list = planBrollPlacements([{ text: '', startFrame: 0, endFrame: 12 * fps }], picks, [travel], fps, 12 * fps);
    expect(picks.map((p) => p.start).sort()).toEqual([0, 5]);
    // the two pieces are neighbours in the clip: one continuous placement
    expect(list.at(-1)!.endFrame).toBe(12 * fps);
  });

  it('keeps a pick inside its piece when several share a sentence', () => {
    const list = planBrollPlacements(
      [{ text: '', startFrame: 0, endFrame: 10 * fps }],
      [{ sentence: 0, assetId: 'v', start: 8, end: 11.5, reason: 'a', confidence: 0.8 }, { sentence: 0, assetId: 'v', start: 27, end: 30, reason: 'b', confidence: 0.2 }],
      [travel],
      fps,
      10 * fps,
    );
    expect(list[0]).toMatchObject({ startFrame: 0, endFrame: 105, mediaStart: 8, confidence: 0.8 });
    expect(list[1]).toMatchObject({ startFrame: 105, mediaStart: 27, confidence: 0.2 });
  });
});

describe('placements', () => {
  it('tile the whole timeline from frame 0 and hand over when a clip runs out', () => {
    const footage = [clip('short', '', 2), clip('long', '', 30)];
    const ss = sents(['a', 'b'], 5); // 0–150, 150–300 frames
    const list = planBrollPlacements(ss, [{ sentence: 0, assetId: 'short', start: null, reason: '' }, { sentence: 1, assetId: 'long', start: 4, reason: '' }], footage, fps, 300);
    expect(list[0]).toMatchObject({ startFrame: 0, endFrame: 60, assetId: 'short', mediaStart: 0 });
    expect(list[1]).toMatchObject({ startFrame: 60, assetId: 'long' });
    expect(list[list.length - 1].endFrame).toBe(300);
    // no gaps, no overlaps
    for (let i = 1; i < list.length; i++) expect(list[i].startFrame).toBe(list[i - 1].endFrame);
  });

  it('continue a clip where its last use stopped, and merge continuous uses', () => {
    const footage = [clip('v', '', 60)];
    const ss = sents(['a', 'b', 'c'], 3);
    const list = planBrollPlacements(ss, ss.map((_, i) => ({ sentence: i, assetId: 'v', start: null, reason: '' })), footage, fps, 270);
    expect(list).toMatchObject([{ startFrame: 0, endFrame: 270, assetId: 'v', mediaStart: 0, reason: '' }]);
  });

  it('holds a still for any length', () => {
    const list = planBrollPlacements(sents(['a'], 8), [{ sentence: 0, assetId: 'img', start: null, reason: '' }], [clip('img', '', 0)], fps, 240);
    expect(list).toMatchObject([{ startFrame: 0, endFrame: 240, assetId: 'img', mediaStart: 0, reason: '' }]);
  });

  it('are cut to the free parts of the picture track, media start shifted along', () => {
    const out = clipToRanges([{ startFrame: 0, endFrame: 300, assetId: 'v', mediaStart: 1, reason: '' }], [{ startFrame: 0, endFrame: 90 }, { startFrame: 150, endFrame: 300 }], fps);
    expect(out.map((p) => [p.startFrame, p.endFrame, p.mediaStart])).toEqual([[0, 90, 1], [150, 300, 6]]);
  });
});
