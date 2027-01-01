// Installed font families for the font pickers. Reads only the OpenType `name` table of each file
// (a few KB per font), so scanning C:\Windows\Fonts takes well under a second; the result is cached.
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fontsDir } from './env';

export interface FontFamily {
  /** family name to use in CSS / ASS (English name when the font has one) */
  family: string;
  /** localized (Chinese) family name, when the font has one */
  local?: string;
  /** true when the font covers Chinese (has a zh name or a CJK code page) */
  cjk: boolean;
  /** bundled with AIClip (always available to the renderer) */
  bundled: boolean;
}

function readAt(fd: number, pos: number, len: number): Buffer {
  const b = Buffer.alloc(len);
  const n = readSync(fd, b, 0, len, pos);
  return b.subarray(0, n);
}

function utf16be(b: Buffer): string {
  const sw = Buffer.alloc(b.length);
  for (let i = 0; i + 1 < b.length; i += 2) {
    sw[i] = b[i + 1];
    sw[i + 1] = b[i];
  }
  return sw.toString('utf16le');
}

/** Family names of one font face at `offset` (0 for TTF/OTF, per-face offset in a TTC). */
function faceNames(fd: number, offset: number): { en?: string; zh?: string; cjk: boolean } | null {
  const head = readAt(fd, offset, 12);
  if (head.length < 12) return null;
  const numTables = head.readUInt16BE(4);
  const dir = readAt(fd, offset + 12, numTables * 16);
  let nameOff = -1;
  let nameLen = 0;
  let os2Off = -1;
  for (let i = 0; i < numTables; i++) {
    const tag = dir.subarray(i * 16, i * 16 + 4).toString('latin1');
    if (tag === 'name') {
      nameOff = dir.readUInt32BE(i * 16 + 8);
      nameLen = dir.readUInt32BE(i * 16 + 12);
    }
    if (tag === 'OS/2') os2Off = dir.readUInt32BE(i * 16 + 8);
  }
  if (nameOff < 0) return null;
  const t = readAt(fd, nameOff, Math.min(nameLen, 256 * 1024));
  const count = t.readUInt16BE(2);
  const strings = t.readUInt16BE(4);
  const found: Record<string, string> = {};
  for (let i = 0; i < count; i++) {
    const r = 6 + i * 12;
    if (r + 12 > t.length) break;
    const platform = t.readUInt16BE(r);
    const lang = t.readUInt16BE(r + 4);
    const nameId = t.readUInt16BE(r + 6);
    const len = t.readUInt16BE(r + 8);
    const off = t.readUInt16BE(r + 10);
    // 16 = typographic family (preferred), 1 = legacy family
    if (platform !== 3 || (nameId !== 1 && nameId !== 16)) continue;
    const raw = t.subarray(strings + off, strings + off + len);
    const text = utf16be(raw).replace(/\0/g, '').trim();
    if (!text) continue;
    const zh = [0x0804, 0x0404, 0x0c04, 0x1004, 0x1404].includes(lang);
    const key = `${zh ? 'zh' : lang === 0x0409 ? 'en' : 'other'}${nameId}`;
    if (!found[key]) found[key] = text;
  }
  let cjk = Boolean(found.zh16 || found.zh1);
  if (!cjk && os2Off >= 0) {
    const os2 = readAt(fd, os2Off, 86);
    // ulCodePageRange1 bits 18–21: Chinese simplified / Korean / Chinese traditional / Japanese
    if (os2.length >= 82 && os2.readUInt16BE(0) >= 1) cjk = (os2.readUInt32BE(78) & (0b1111 << 17)) !== 0;
  }
  const en = found.en16 ?? found.en1 ?? found.other16 ?? found.other1;
  const zhName = found.zh16 ?? found.zh1;
  return en || zhName ? { en, zh: zhName, cjk } : null;
}

function familiesOf(file: string): { en?: string; zh?: string; cjk: boolean }[] {
  let fd = -1;
  try {
    fd = openSync(file, 'r');
    const tag = readAt(fd, 0, 12);
    if (tag.subarray(0, 4).toString('latin1') === 'ttcf') {
      const n = Math.min(tag.readUInt32BE(8), 32);
      const offs = readAt(fd, 12, n * 4);
      const out = [];
      for (let i = 0; i < n; i++) {
        const f = faceNames(fd, offs.readUInt32BE(i * 4));
        if (f) out.push(f);
      }
      return out;
    }
    const f = faceNames(fd, 0);
    return f ? [f] : [];
  } catch {
    return [];
  } finally {
    if (fd >= 0) closeSync(fd);
  }
}

let cache: { at: number; fonts: FontFamily[] } | null = null;

export function listFonts(refresh = false): FontFamily[] {
  if (cache && !refresh && Date.now() - cache.at < 10 * 60_000) return cache.fonts;
  const dirs: [string, boolean][] = [
    [fontsDir(), true],
    [join(process.env.WINDIR ?? 'C:\\Windows', 'Fonts'), false],
    [join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'Windows', 'Fonts'), false],
  ];
  const byFamily = new Map<string, FontFamily>();
  for (const [dir, bundled] of dirs) {
    if (!dir || !existsSync(dir)) continue;
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const n of names) {
      if (!/\.(ttf|otf|ttc)$/i.test(n)) continue;
      const file = join(dir, n);
      try {
        if (!statSync(file).isFile()) continue;
      } catch {
        continue;
      }
      for (const f of familiesOf(file)) {
        const family = f.en ?? f.zh!;
        if (family.startsWith('@')) continue; // vertical-writing variants
        const prev = byFamily.get(family);
        if (prev) {
          prev.bundled ||= bundled;
          prev.cjk ||= f.cjk;
          prev.local ??= f.zh;
        } else byFamily.set(family, { family, local: f.zh && f.zh !== family ? f.zh : undefined, cjk: f.cjk, bundled });
      }
    }
  }
  const fonts = [...byFamily.values()].sort((a, b) => Number(b.bundled) - Number(a.bundled) || Number(b.cjk) - Number(a.cjk) || (a.local ?? a.family).localeCompare(b.local ?? b.family, 'zh-CN'));
  cache = { at: Date.now(), fonts };
  return fonts;
}
