// tts: text → AI voice-over. The script is cut into sentences, each sentence is synthesised (cached by
// text/voice/model), the pieces are joined with short breaths into one WAV that is imported as A-roll.
// Because the text is known, the voice-over carries its own sentence timing (a sidecar the transcribe
// step reads), so it never goes through speech-to-text.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pcmToWav, spreadWords } from '@aiclip/ai';
import { DIRS, FILES, type Segment } from '@aiclip/core';
import type { JobContext } from '../jobs';
import { ffmpeg } from '../bin';
import { nowIso } from '../fsutil';
import { gateway, type Services } from './services';
import { ttsSidecar } from './transcribe';

/** Markdown script → plain spoken text (headings, list markers, emphasis and [notes] removed). */
export function scriptToSpeech(md: string): string {
  return md
    .split(/\r?\n/)
    .filter((l) => !/^\s*(#|>|```|---|\|)/.test(l))
    .map((l) => l.replace(/^\s*([-*+]|\d+[.、)])\s+/, '').replace(/[*_`~]/g, '').replace(/【[^】]*】|\[[^\]]*\]|（注[^）]*）/g, '').trim())
    .filter(Boolean)
    .join('\n');
}

/**
 * Sentences for synthesis: split at end punctuation and line breaks, very short sentences are merged with
 * the next one, and anything longer than `max` is split at commas (then hard-split).
 */
export function splitForTts(text: string, max: number): string[] {
  const raw = text
    .split(/\n+/)
    .flatMap((line) => line.match(/[^。！？!?；;…]+[。！？!?；;…]*["”」』）)]?/g) ?? [])
    .map((s) => s.trim())
    .filter((s) => /[\p{L}\p{N}]/u.test(s));
  const merged: string[] = [];
  for (const s of raw) {
    const last = merged[merged.length - 1];
    if (last !== undefined && last.replace(/[^\p{L}\p{N}]/gu, '').length < 6 && last.length + s.length <= max) merged[merged.length - 1] = last + s;
    else merged.push(s);
  }
  return merged.flatMap((s) => {
    if (s.length <= max) return [s];
    const parts: string[] = [];
    let cur = '';
    for (const p of s.match(/[^，,、：:]+[，,、：:]?/g) ?? [s]) {
      if (cur && cur.length + p.length > max) {
        parts.push(cur);
        cur = '';
      }
      cur += p;
      while (cur.length > max) {
        parts.push(cur.slice(0, max));
        cur = cur.slice(max);
      }
    }
    if (cur) parts.push(cur);
    return parts;
  });
}

interface Pcm {
  rate: number;
  channels: number;
  samples: Int16Array;
}

/** Reads a 16-bit PCM WAV (any chunk order). Returns null for other encodings. */
export function readWav(buf: Buffer): Pcm | null {
  if (buf.subarray(0, 4).toString('latin1') !== 'RIFF' || buf.subarray(8, 12).toString('latin1') !== 'WAVE') return null;
  let off = 12;
  let fmt: { format: number; channels: number; rate: number; bits: number } | null = null;
  while (off + 8 <= buf.length) {
    const id = buf.subarray(off, off + 4).toString('latin1');
    let size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'fmt ') fmt = { format: buf.readUInt16LE(body), channels: buf.readUInt16LE(body + 2), rate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) };
    if (id === 'data') {
      if (!fmt || fmt.bits !== 16 || (fmt.format !== 1 && fmt.format !== 0xfffe)) return null;
      // streaming encoders sometimes write 0 / 0xFFFFFFFF as the data size
      if (size === 0 || size === 0xffffffff || body + size > buf.length) size = buf.length - body;
      size -= size % (2 * fmt.channels);
      const copy = Buffer.from(buf.subarray(body, body + size));
      return { rate: fmt.rate, channels: fmt.channels, samples: new Int16Array(copy.buffer, copy.byteOffset, size / 2) };
    }
    off = body + size + (size % 2);
  }
  return null;
}

/** Trims near-silence at both ends (TTS pieces often carry 0.2–0.5 s of padding). */
function trimSilence(p: Pcm, threshold = 400, keepSec = 0.04): Pcm {
  const frame = p.channels;
  const n = p.samples.length / frame;
  let a = 0;
  let b = n - 1;
  const loud = (i: number) => {
    for (let c = 0; c < frame; c++) if (Math.abs(p.samples[i * frame + c]) > threshold) return true;
    return false;
  };
  while (a < n && !loud(a)) a++;
  while (b > a && !loud(b)) b--;
  if (a >= b) return p;
  const keep = Math.round(keepSec * p.rate);
  a = Math.max(0, a - keep);
  b = Math.min(n - 1, b + keep);
  return { ...p, samples: p.samples.slice(a * frame, (b + 1) * frame) };
}

const stamp = () => {
  const d = new Date();
  const z = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}`;
};

export function ttsHandler(s: Services) {
  return async (ctx: JobContext) => {
    const h = s.projects.get(ctx.project.id);
    const p = ctx.params as { text?: string; voice?: string; speed?: number; gapMs?: number; replace?: boolean };
    const source = p.text?.trim() ? p.text : scriptToSpeech(s.projects.readText(h, FILES.script));
    if (!source.trim()) throw new Error('没有可以配音的文字：请先在文案里写好口播稿，或在这里直接输入');
    const tts = await gateway().tts();
    const cfg = gateway().config('tts');
    const voice = p.voice?.trim() || tts.voice;
    const speed = p.speed ?? 1;
    const gap = Math.max(0, Math.min(1500, p.gapMs ?? 280)) / 1000;
    const pieces = splitForTts(source, Math.min(tts.maxChars, 300));
    if (!pieces.length) throw new Error('文字里没有可以朗读的句子');
    ctx.log(`${pieces.length} 句，声音 ${voice}，语速 ${speed}${tts.mock ? '（模拟配音：只有提示音，没有人声）' : ''}`);
    const cacheDir = join(h.root, DIRS.state, 'cache', 'tts');
    mkdirSync(cacheDir, { recursive: true });

    const pcms: Pcm[] = [];
    for (let i = 0; i < pieces.length; i++) {
      ctx.progress((i / pieces.length) * 0.9, `配音 ${i + 1}/${pieces.length}`);
      const key = createHash('sha1').update(JSON.stringify([tts.id, tts.model, voice, speed, pieces[i]])).digest('hex').slice(0, 24);
      const file = join(cacheDir, `${key}.wav`);
      if (!existsSync(file)) {
        ctx.ensureBudget();
        const res = await tts.synthesize({ text: pieces[i], voice, speed });
        ctx.usage(res.usage, res.source, cfg);
        writeFileSync(file, res.data.wav);
      }
      let pcm = readWav(readFileSync(file));
      if (!pcm || (pcms[0] && (pcm.rate !== pcms[0].rate || pcm.channels !== pcms[0].channels))) {
        // unusual encoding or a different format than the first piece: normalise it with FFmpeg
        const fixed = join(cacheDir, `${key}.s16.wav`);
        if (!existsSync(fixed)) await ffmpeg(['-i', file, '-ac', String(pcms[0]?.channels ?? 1), '-ar', String(pcms[0]?.rate ?? 24000), '-c:a', 'pcm_s16le', '-y', fixed]);
        pcm = readWav(readFileSync(fixed));
        if (!pcm) throw new Error(`配音片段 ${i + 1} 无法解码`);
      }
      pcms.push(trimSilence(pcm));
    }

    // join with breaths; a longer pause after a paragraph-ending sentence
    const { rate, channels } = pcms[0];
    const lead = Math.round(0.3 * rate) * channels;
    const gaps = pieces.map((t, i) => (i === pieces.length - 1 ? 0.4 : /[。！？!?…]["”」』）)]?$/.test(t) ? gap : gap * 0.6));
    const total = lead + pcms.reduce((a, x, i) => a + x.samples.length + Math.round(gaps[i] * rate) * channels, 0);
    const out = new Int16Array(total);
    const segments: Segment[] = [];
    let pos = lead;
    pcms.forEach((x, i) => {
      out.set(x.samples, pos);
      const start = pos / channels / rate;
      const end = (pos + x.samples.length) / channels / rate;
      const id = `tts_seg${String(i + 1).padStart(3, '0')}`;
      segments.push({ id, assetId: 'pending', start: +start.toFixed(3), end: +end.toFixed(3), text: pieces[i], words: spreadWords(pieces[i], start, end, id), speaker: 'S0' });
      pos += x.samples.length + Math.round(gaps[i] * rate) * channels;
    });
    const name = `AI口播_${stamp()}.wav`;
    mkdirSync(join(h.root, DIRS.temp), { recursive: true });
    const tmp = join(h.root, DIRS.temp, `tts_${Date.now()}.wav`);
    const wav = pcmToWav(out, rate, channels);
    writeFileSync(tmp, wav);
    ctx.progress(0.93, '导入为口播素材');

    const before = s.projects.assets(h).assets.filter((a) => a.kind === 'aroll' && existsSync(ttsSidecar(h.root, a.hash)));
    const { asset, duplicate } = await s.projects.importAsset(h, 'aroll', name, { path: tmp });
    rmSync(tmp, { force: true });
    const side = ttsSidecar(h.root, asset.hash);
    mkdirSync(join(side, '..'), { recursive: true });
    writeFileSync(side, JSON.stringify({ createdAt: nowIso(), provider: tts.id, model: tts.model, mock: tts.mock, voice, speed, segments }, null, 2));
    if (p.replace !== false) {
      // earlier AI voice-overs leave the A-roll (kept as "generated", nothing is deleted)
      for (const old of before.filter((a) => a.id !== asset.id)) s.projects.updateAsset(h, old.id, (a) => void ((a.kind = 'generated'), (a.tags = [...new Set([...a.tags, 'AI口播·旧版'])])));
    }
    if (!duplicate) s.queue.enqueue(ctx.project, 'ingest', { assetIds: [asset.id], autoTranscribe: true });
    else s.queue.enqueue(ctx.project, 'transcribe', {});
    const seconds = pos / channels / rate;
    return { artifacts: [asset.path], message: `配音完成：${pieces.length} 句，${seconds.toFixed(1)} 秒${tts.mock ? '（模拟配音）' : ''}` };
  };
}
