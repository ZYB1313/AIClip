import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { binDir } from './env';

export const ffmpegPath = () => join(binDir(), 'ffmpeg.exe');
export const ffprobePath = () => join(binDir(), 'ffprobe.exe');

export interface RunResult {
  code: number;
  stdout: Buffer;
  stderr: string;
}

export interface RunOptions {
  cwd?: string;
  onStderrLine?: (line: string) => void;
  signal?: AbortSignal;
  stdoutLimit?: number;
}

/** Spawn a bundled binary without a console window. Never goes through a shell. */
export function run(exe: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { cwd: opts.cwd, windowsHide: true, signal: opts.signal });
    const out: Buffer[] = [];
    let err = '';
    let pending = '';
    child.stdout.on('data', (d: Buffer) => out.push(d));
    child.stderr.on('data', (d: Buffer) => {
      const s = d.toString('utf8');
      err += s;
      if (err.length > 2_000_000) err = err.slice(-1_000_000);
      if (opts.onStderrLine) {
        pending += s;
        const lines = pending.split(/\r|\n/);
        pending = lines.pop() ?? '';
        for (const l of lines) if (l.trim()) opts.onStderrLine(l);
      }
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? -1, stdout: Buffer.concat(out), stderr: err }));
  });
}

export async function ffmpeg(args: string[], opts: RunOptions & { durationSec?: number; onProgress?: (p: number) => void } = {}): Promise<RunResult> {
  const full = ['-hide_banner', '-nostdin', '-y', ...args];
  const res = await run(ffmpegPath(), full, {
    ...opts,
    onStderrLine: (line) => {
      opts.onStderrLine?.(line);
      if (opts.onProgress && opts.durationSec) {
        const m = line.match(/time=(\d+):(\d+):(\d+\.?\d*)/);
        if (m) opts.onProgress(Math.min(1, (+m[1] * 3600 + +m[2] * 60 + +m[3]) / opts.durationSec));
      }
    },
  });
  if (res.code !== 0) throw new Error(`ffmpeg failed (${res.code}): ${res.stderr.split(/\r?\n/).filter(Boolean).slice(-6).join(' | ')}`);
  return res;
}

export async function ffprobeJson(file: string): Promise<any> {
  const res = await run(ffprobePath(), ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  if (res.code !== 0) throw new Error(`ffprobe failed: ${res.stderr.trim()}`);
  return JSON.parse(res.stdout.toString('utf8'));
}
