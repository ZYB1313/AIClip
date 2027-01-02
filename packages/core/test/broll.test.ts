import { describe, expect, it } from 'vitest';
import { clipToRanges, dedupePicks, frameTimes, heuristicMatch, matchScore, NO_PREFS, sameSubject, UsageLedger, usesOf, piecesOf, planBrollPlacements, rankCandidates, segmentsOf, spreadScores, type FootageItem, type MatchSentence } from '../src';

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

describe('looking at clips shot by shot', () => {
  it('puts a frame in every shot and more in long ones', () => {
    const t = frameTimes(30, [4, 4.6, 20]);
    // shots 0–4, 4–4.6, 4.6–20, 20–30: each gets at least one frame
    for (const [a, b] of [[0, 4], [4, 4.6], [4.6, 20], [20, 30]]) expect(t.some((x) => x > a && x < b)).toBe(true);
    expect(t.filter((x) => x > 4.6 && x < 20).length).toBeGreaterThanOrEqual(5);
  });

  it('keeps a long clip under the frame cap, still one frame per shot where it can', () => {
    const cuts = Array.from({ length: 99 }, (_, i) => (i + 1) * 6); // 100 shots over 10 minutes
    const t = frameTimes(600, cuts, 144);
    expect(t.length).toBeLessThanOrEqual(144);
    expect(t.length).toBeGreaterThanOrEqual(100);
    expect(frameTimes(600, [], 144).length).toBeLessThanOrEqual(144);
  });

  it('ends pieces at the picture change between two described frames', () => {
    const f = clip('v', '', 20, [{ t: 2, text: '机场' }, { t: 12, text: '海边' }]);
    expect(segmentsOf({ ...f, cuts: [9] }).map((g) => [g.start, g.end])).toEqual([[0, 9], [9, 20]]);
    expect(segmentsOf(f).map((g) => [g.start, g.end])).toEqual([[0, 7], [7, 20]]);
  });
});

describe('meaning, picture needs and learned taste', () => {
  it('matches on the picture need when the words are abstract', () => {
    const footage = [clip('chart', '数据 图表 曲线 上升'), clip('crowd', '人群 街道')];
    const s: MatchSentence[] = [{ text: '效率提高了三倍', startFrame: 0, endFrame: 90, need: '数据图表曲线上升' }];
    expect(heuristicMatch(s, footage, false)[0]?.assetId).toBe('chart');
    expect(heuristicMatch([{ ...s[0], need: undefined }], footage, false)).toEqual([]);
  });

  it('uses semantic closeness for synonyms the words miss', () => {
    const footage = [clip('car', '轿车 行驶 公路'), clip('tree', '树林 阳光')];
    const s = sents(['一辆汽车开过来']);
    const sem = [piecesOf(footage).map((p) => (p.f.id === 'car' ? 0.82 : 0.41))];
    const r = rankCandidates(s, footage, NO_PREFS, 8, sem)[0];
    expect(r[0].assetId).toBe('car');
    expect(r[0].why).toMatch(/语义/);
    expect(spreadScores([[0.4, 0.4, 0.8]])[0].map((x) => Math.round(x * 100) / 100)).toEqual([0, 0, 1]);
  });

  it('prefers a piece the user once chose by hand for a similar sentence', () => {
    const footage = [clip('a', '海边 日落'), clip('b', '海边 沙滩')];
    const ex = { ...NO_PREFS, examples: [{ assetId: 'b', start: 0, end: 10, text: '我们去海边玩' }] };
    expect(heuristicMatch(sents(['周末去海边玩']), footage, true, ex)[0].assetId).toBe('b');
    expect(heuristicMatch(sents(['周末去海边玩']), footage, true)[0].assetId).toBe('a');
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

describe('repeated pictures and footage use', () => {
  const travel = clip('v', '旅行 记录', 30, [
    { t: 2, text: '机场 候机 大厅' },
    { t: 15, text: '海边 日落 沙滩' },
    { t: 27, text: '城市 夜景 街道' },
  ]);
  const beach2 = clip('b', '海边 日落 海浪 沙滩', 12, [{ t: 3, text: '海边 日落 海浪' }]);

  it('the ledger knows which seconds are on screen and where unused footage starts', () => {
    const l = new UsageLedger(new Map([[travel.id, travel]]), [{ assetId: 'v', start: 0, end: 10 }]);
    expect(l.usedFraction('v', 2, 6)).toBe(1);
    expect(l.usedFraction('v', 8, 12)).toBe(0.5);
    expect(l.freeStart('v', 4)).toBe(10);
    expect(l.unusedSec('v')).toBe(20);
  });

  it('two sentences about the same thing do not get the same piece when another fits (适度)', () => {
    const picks = heuristicMatch(sents(['先去海边看日落', '海边的日落真好看']), [travel, beach2], true);
    const key = (p: { assetId: string; start: number | null }) => `${p.assetId}@${p.start}`;
    expect(key(picks[0])).not.toBe(key(picks[1]));
  });

  it('rotation fills walk through footage not shown yet instead of starting over', () => {
    const a = clip('a', '山', 6);
    const picks = heuristicMatch(sents(['一', '二', '三'], 2), [a], true);
    expect(picks.map((p) => p.start)).toEqual([0, 1.8, 3.6]);
  });

  it('dedupe swaps a repeat for a nearly-as-good unused candidate, keeps it when nothing else fits', () => {
    const ss = sents(['先去海边看日落', '看看海浪']);
    const ranked = rankCandidates(ss, [travel, beach2], NO_PREFS, 12);
    const rep = [
      { sentence: 0, assetId: 'v', start: 15, end: 21, confidence: 0.7, reason: '内容相关' },
      { sentence: 1, assetId: 'v', start: 15, end: 21, confidence: 0.6, reason: '内容相关' },
    ];
    const d = dedupePicks(rep, ss, ranked, [travel, beach2], fps, 0.35, [], new Set(), 'avoid');
    expect(d.swapped).toBe(1);
    expect(d.picks[1].assetId).toBe('b');
    const only = dedupePicks(rep, ss, rankCandidates(ss, [travel], NO_PREFS, 12), [travel], fps, 0.35, [], new Set(), 'avoid');
    expect(only.kept).toBe(1);
    expect(only.picks.length).toBe(2);
  });

  it('适度 keeps a repeat when the words come back to the same thing (callback); 不限 keeps every repeat', () => {
    expect(sameSubject('先去海边看日落', '还记得海边的日落吗')).toBe(true);
    const ss = sents(['先去海边看日落', '中间说别的事情', '还记得海边的日落吗']);
    const ranked = rankCandidates(ss, [travel, beach2], NO_PREFS, 12);
    const picks = [
      { sentence: 0, assetId: 'v', start: 15, end: 21, confidence: 0.8, reason: '内容相关' },
      { sentence: 2, assetId: 'v', start: 15, end: 21, confidence: 0.8, reason: '内容相关（呼应）' },
    ];
    const some = dedupePicks(picks, ss, ranked, [travel, beach2], fps, 0.35, [], new Set(), 'some');
    expect(some.callbacks).toBe(1);
    expect(some.picks[1]).toMatchObject({ assetId: 'v', start: 15 });
    const avoid = dedupePicks(picks, ss, ranked, [travel, beach2], fps, 0.35, [], new Set(), 'avoid');
    expect(avoid.picks[1].assetId).toBe('b');
    const free = dedupePicks(picks, ss, ranked, [travel, beach2], fps, 0.35, [], new Set(), 'free');
    expect(free.picks).toEqual(picks);
  });

  it('shots kept on the timeline count as used (with their words), compound pieces too', () => {
    const uses = usesOf([{ startFrame: 0, endFrame: 60, text: '海边', params: { media: 'v', mediaStart: 15 } }, { startFrame: 60, endFrame: 90, params: { pieces: [{ media: 'b', in: 1, out: 2 }] } }], fps);
    expect(uses).toEqual([{ assetId: 'v', start: 15, end: 17, text: '海边' }, { assetId: 'b', start: 1, end: 2, text: undefined }]);
  });

  it('the planner continues a clip in unused footage rather than restarting it', () => {
    const a = clip('a', '山', 8);
    const ss = sents(['一', '二'], 3);
    const out = planBrollPlacements(ss, [{ sentence: 0, assetId: 'a', start: null, reason: 'x' }, { sentence: 1, assetId: 'a', start: null, reason: 'x' }], [a], fps, 6 * fps, [{ assetId: 'a', start: 0, end: 2 }]);
    expect(out[0].mediaStart).toBe(2);
  });

  it('a clip turned down for a sentence is not brought back by the rotation, even when it has the most unused footage', () => {
    const big = clip('big', '山', 30);
    const small = clip('small', '水', 4);
    const prefs = { ...NO_PREFS, rejects: [{ assetId: 'big', start: 0, end: 3, text: '第一句话说些别的。第二句。' }] };
    const picks = heuristicMatch(sents(['第一句话说些别的']), [big, small], true, prefs);
    expect(picks[0].assetId).toBe('small');
  });
});
