// Chinese numerals → numbers (enough for spoken scripts: 六十, 二十五, 三百, 一万二, 3.5, 两倍).
const DIGIT: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const UNIT: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
const BIG: Record<string, number> = { 万: 1e4, 亿: 1e8 };

export function cnToNumber(s: string): number | null {
  if (/^[0-9.]+$/.test(s)) return Number(s);
  let total = 0;
  let section = 0;
  let num = 0;
  let seen = false;
  for (const ch of s) {
    if (ch in DIGIT) {
      num = DIGIT[ch];
      seen = true;
    } else if (ch in UNIT) {
      section += (num || 1) * UNIT[ch];
      num = 0;
      seen = true;
    } else if (ch in BIG) {
      total += (section + num) * BIG[ch];
      section = 0;
      num = 0;
      seen = true;
    } else return null;
  }
  return seen ? total + section + num : null;
}

export interface FoundNumber {
  value: number;
  raw: string;
  unit: string;
  index: number;
}

/** Find numbers (Arabic or Chinese) with the unit that follows them. */
export function findNumbers(text: string): FoundNumber[] {
  const out: FoundNumber[] = [];
  const re = /([0-9]+(?:\.[0-9]+)?|[零〇一二两三四五六七八九十百千万亿]+)\s*(%|％|倍|分钟|小时|秒|天|个|人|元|块|万|次|帧|岁|年|月|周|倍速)?/g;
  for (const m of text.matchAll(re)) {
    const v = cnToNumber(m[1]);
    if (v === null) continue;
    // skip "一" used as a word (一聊, 一下, 一个人…) unless a unit follows
    if (/^[一两]$/.test(m[1]) && !m[2]) continue;
    out.push({ value: v, raw: m[0], unit: (m[2] ?? '').replace('％', '%'), index: m.index ?? 0 });
  }
  return out;
}
