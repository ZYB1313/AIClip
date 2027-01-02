// Text fixes for transcripts and subtitles: batch find → replace (word timings kept), punctuation display.
import type { Caption, Replacement, Segment, SubtitleStyle } from './schemas';

const LATIN = /^[A-Za-z0-9][A-Za-z0-9 '’.\-_+#]*$/;

/**
 * Replace `pairs` in a list of timed words. A match may span several words (CJK transcripts have one word
 * per character): the first word takes the replacement text and the time of the whole match, the other
 * words of the match are dropped. Latin terms only match on whole words ("AI" never matches inside "MAIL").
 */
export function replaceInWords<W extends { text: string }>(words: W[], pairs: Replacement[], mergeEnd: (into: W, last: W) => W): { words: W[]; count: number } {
  let list = words.slice();
  let count = 0;
  for (const { from, to } of pairs) {
    if (!from) continue;
    const latin = LATIN.test(from);
    const needle = latin ? from.replace(/\s+/g, '').toLowerCase() : from;
    let searchFrom = 0;
    for (let guard = 0; guard < 10000; guard++) {
      // joined text and where each word starts in it
      const starts: number[] = [];
      let joined = '';
      for (const w of list) {
        starts.push(joined.length);
        joined += latin ? w.text.toLowerCase() : w.text;
      }
      let at = joined.indexOf(needle, searchFrom);
      while (at >= 0 && latin && !wordAligned(list, starts, joined, at, at + needle.length)) at = joined.indexOf(needle, at + 1);
      if (at < 0) break;
      const end = at + needle.length;
      const i = lastIndexAtOrBefore(starts, at);
      const j = lastIndexAtOrBefore(starts, end - 1);
      const prefix = list[i].text.slice(0, at - starts[i]);
      const suffix = list[j].text.slice(end - starts[j]);
      const text = `${prefix}${to}${suffix}`;
      const merged = { ...mergeEnd(list[i], list[j]), text };
      list = [...list.slice(0, i), ...(text ? [merged] : []), ...list.slice(j + 1)];
      count++;
      searchFrom = starts[i] + prefix.length + (latin ? to.replace(/\s+/g, '').length : to.length);
    }
  }
  return { words: list, count };
}

function lastIndexAtOrBefore(starts: number[], pos: number): number {
  let k = 0;
  for (let i = 0; i < starts.length; i++) if (starts[i] <= pos) k = i;
  return k;
}

/** latin match [a, b) must start at a word start (or a non-letter) and end at a word end (or a non-letter) */
function wordAligned(words: { text: string }[], starts: number[], joined: string, a: number, b: number): boolean {
  const isW = (c: string | undefined) => Boolean(c && /[A-Za-z0-9]/.test(c));
  const okStart = starts.includes(a) || !isW(joined[a - 1]);
  const ends = starts.map((s, i) => s + words[i].text.length);
  const okEnd = ends.includes(b) || !isW(joined[b]);
  return okStart && okEnd;
}

/** Plain-string version (segment / caption text). */
export function replaceInText(text: string, pairs: Replacement[]): { text: string; count: number } {
  let out = text;
  let count = 0;
  for (const { from, to } of pairs) {
    if (!from) continue;
    const esc = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = LATIN.test(from) ? new RegExp(`(?<![A-Za-z0-9])${esc}(?![A-Za-z0-9])`, 'gi') : new RegExp(esc, 'g');
    out = out.replace(re, () => (count++, to));
  }
  return { text: out, count };
}

/** Apply replacements to transcript segments; word timings are kept. */
export function replaceInSegments(segments: Segment[], pairs: Replacement[]): { segments: Segment[]; count: number } {
  let count = 0;
  const next = segments.map((seg) => {
    const w = replaceInWords(seg.words, pairs, (a, b) => ({ ...a, end: b.end }));
    const t = replaceInText(seg.text, pairs);
    count += Math.max(w.count, t.count);
    return w.count || t.count ? { ...seg, text: t.text, words: w.words } : seg;
  });
  return { segments: next, count };
}

export function replaceInCaptions(captions: Caption[], pairs: Replacement[]): { captions: Caption[]; count: number } {
  let count = 0;
  const next = captions.map((c) => {
    const w = replaceInWords(c.words, pairs, (a, b) => ({ ...a, endFrame: b.endFrame }));
    const t = replaceInText(c.text, pairs);
    count += Math.max(w.count, t.count);
    return w.count || t.count ? { ...c, text: t.text.trim() || c.text, words: w.words } : c;
  });
  return { captions: next, count };
}

// Sentence and clause punctuation, CJK and ASCII. A '.' or ',' between digits (3.5, 1,000) and an
// apostrophe inside a latin word (don't) are not punctuation here.
const PUNCT_RE = /(?<!\d)[.,](?!\d)|[，。！？、；：!?;:…～~"“”‘’「」『』（）()《》〈〉【】\[\]—–·]|(?<![A-Za-z])'|'(?![A-Za-z])/g;

/** Caption text as shown and burned in, after the subtitle style's punctuation rule. */
export function captionDisplayText(text: string, punctuation: SubtitleStyle['punctuation'] | undefined): string {
  if (!punctuation || punctuation === 'keep') return text;
  const r = text.replace(PUNCT_RE, punctuation === 'space' ? ' ' : '');
  return r.replace(/[ \u3000]{2,}/g, ' ').replace(/^[ \u3000]+|[ \u3000]+$/gm, '');
}

/** "a、b, c\nd" → ["a","b","c","d"] (hot word lists typed by hand). */
export function splitTerms(s: string): string[] {
  return [...new Set(s.split(/[\n,，、;；]+/).map((x) => x.trim()).filter(Boolean))];
}
