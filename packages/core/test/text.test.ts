import { describe, expect, it } from 'vitest';
import { captionDisplayText, replaceInCaptions, replaceInSegments, replaceInText, replaceInWords, splitTerms, type Segment } from '../src';

const seg = (text: string, chars = [...text]): Segment => ({
  id: 's1',
  assetId: 'a',
  start: 0,
  end: chars.length,
  text,
  speaker: 'S0',
  words: chars.map((c, i) => ({ id: `w${i}`, text: c, start: i, end: i + 0.9, confidence: 1 })),
});

describe('batch replacement', () => {
  it('replaces across per-character words and keeps the time of the whole match', () => {
    const r = replaceInSegments([seg('我用爱剪辑做视频')], [{ from: '爱剪辑', to: 'AIClip' }]);
    expect(r.count).toBe(1);
    const s = r.segments[0];
    expect(s.text).toBe('我用AIClip做视频');
    expect(s.words.map((w) => w.text).join('')).toBe('我用AIClip做视频');
    const w = s.words.find((x) => x.text === 'AIClip')!;
    expect([w.start, w.end]).toEqual([2, 4.9]);
  });

  it('keeps text before and after the match inside a boundary word', () => {
    const words = [{ text: '智普', start: 0, end: 1 }, { text: '清言，', start: 1, end: 2 }];
    const r = replaceInWords(words, [{ from: '普清', to: '谱清' }], (a, b) => ({ ...a, end: b.end }));
    expect(r.words.map((w) => w.text)).toEqual(['智谱清言，']);
    expect(r.words[0].end).toBe(2);
  });

  it('replaces every occurrence and does not loop when the replacement contains the search word', () => {
    const r = replaceInSegments([seg('剪辑剪辑')], [{ from: '剪辑', to: '剪辑师' }]);
    expect(r.segments[0].text).toBe('剪辑师剪辑师');
    expect(r.count).toBe(2);
  });

  it('matches latin terms on whole words only, ignoring case', () => {
    expect(replaceInText('open ai and MAIL ai', [{ from: 'ai', to: 'AI' }]).text).toBe('open AI and MAIL AI');
    expect(replaceInText('email', [{ from: 'ai', to: 'AI' }]).count).toBe(0);
    const words = [{ text: 'e', start: 0, end: 1 }, { text: 'mail', start: 1, end: 2 }];
    expect(replaceInWords(words, [{ from: 'ai', to: 'AI' }], (a) => a).count).toBe(0);
  });

  it('deleting a word (empty replacement) drops it', () => {
    const r = replaceInSegments([seg('嗯我们开始')], [{ from: '嗯', to: '' }]);
    expect(r.segments[0].text).toBe('我们开始');
    expect(r.segments[0].words.length).toBe(4);
  });

  it('works on captions with frame timings', () => {
    const caps = [{ id: 'c', startFrame: 0, endFrame: 30, text: '画中化效果', segmentId: 's', words: [...'画中化效果'].map((c, i) => ({ text: c, startFrame: i * 6, endFrame: i * 6 + 5 })) }];
    const r = replaceInCaptions(caps, [{ from: '画中化', to: '画中画' }]);
    expect(r.captions[0].text).toBe('画中画效果');
    expect(r.captions[0].words[0]).toEqual({ text: '画中画', startFrame: 0, endFrame: 17 });
  });
});

describe('caption punctuation', () => {
  it('keeps text by default', () => expect(captionDisplayText('你好，世界！', 'keep')).toBe('你好，世界！'));
  it('shows a space instead of punctuation, no leading/trailing or double spaces', () => {
    expect(captionDisplayText('你好，世界！今天聊聊“剪辑”。', 'space')).toBe('你好 世界 今天聊聊 剪辑');
    expect(captionDisplayText('提升了 3.5 倍，成本 1,000 元', 'space')).toBe('提升了 3.5 倍 成本 1,000 元');
    expect(captionDisplayText("don't stop, ok?", 'space')).toBe("don't stop ok");
  });
  it('can drop punctuation', () => expect(captionDisplayText('好的，开始。', 'remove')).toBe('好的开始'));
});

it('splits hand-typed term lists', () => expect(splitTerms('AIClip，Remotion\n智谱、 GLM ; AIClip')).toEqual(['AIClip', 'Remotion', '智谱', 'GLM']));
