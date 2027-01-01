#!/usr/bin/env node
// Builds synthetic test material OUTSIDE the repo (default D:\AIClip Samples, or $AICLIP_SAMPLES):
//  - talking-head-test.mp4: Windows TTS (zh-CN) speech with designed defects (long pause, filler,
//    repetition, aborted retake) over a simple "speaker" picture
//  - fixtures/<sha256>.json: the known script with timings, read by the labelled mock STT provider
//  - bgm-test-120bpm.wav: a 64 s synthetic track at 120 BPM with intro / build / drop / outro
// Requires vendor/bin/win64/ffmpeg.exe (pnpm fetch:binaries).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ffmpeg = join(root, 'vendor', 'bin', 'win64', 'ffmpeg.exe');
const ffprobe = join(root, 'vendor', 'bin', 'win64', 'ffprobe.exe');
const out = resolve(process.env.AICLIP_SAMPLES ?? 'D:\\AIClip Samples');
const work = join(out, '.work');
mkdirSync(join(out, 'fixtures'), { recursive: true });
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

// gapAfter: silence after the line (seconds)
const lines = [
  { text: '大家好，我是 AIClip 的测试主持人。', gapAfter: 2.6 }, // long pause → cut
  { text: '今天我们来聊一聊，嗯，AI 剪辑工作台。', gapAfter: 0.45 }, // filler 嗯
  { text: '这个工作台可以，这个工作台可以帮你自动粗剪。', gapAfter: 0.5 }, // repetition
  { text: '它的速度比手工', gapAfter: 0.6 }, // aborted take
  { text: '它的速度比手工剪辑快三倍。', gapAfter: 0.5 }, // retake → keep
  { text: '数据显示，粗剪时间从六十分钟降到二十分钟。', gapAfter: 0.5 },
  { text: '因为不用逐帧拖时间线，所以你可以专心做创意。', gapAfter: 0.5 }, // cause → effect
  { text: '最后，感谢大家观看。', gapAfter: 0.8 },
];

const run = (exe, args) => execFileSync(exe, args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
const dur = (f) => Number(run(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).trim());

// 1. TTS each line
writeFileSync(join(work, 'lines.json'), JSON.stringify(lines.map((l) => l.text)), 'utf8');
const ps = `
Add-Type -AssemblyName System.Speech
$lines = Get-Content -Raw -Encoding UTF8 '${join(work, 'lines.json')}' | ConvertFrom-Json
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$v = $s.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -eq 'zh-CN' } | Select-Object -First 1
if (-not $v) { throw 'no zh-CN voice installed' }
$s.SelectVoice($v.VoiceInfo.Name)
$s.Rate = 1
for ($i = 0; $i -lt $lines.Count; $i++) {
  $s.SetOutputToWaveFile('${work}\\raw_' + $i + '.wav')
  $s.Speak($lines[$i])
}
$s.Dispose()
`;
writeFileSync(join(work, 'tts.ps1'), `\ufeff${ps}`, 'utf8');
execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(work, 'tts.ps1')], { stdio: 'inherit' });

// 2. trim leading/trailing silence, then lay out with known gaps
const segments = [];
const parts = [];
let t = 0.8; // initial silence
parts.push({ file: null, d: t });
lines.forEach((l, i) => {
  const trimmed = join(work, `line_${i}.wav`);
  run(ffmpeg, ['-y', '-i', join(work, `raw_${i}.wav`), '-af', 'silenceremove=start_periods=1:start_threshold=-50dB,areverse,silenceremove=start_periods=1:start_threshold=-50dB,areverse,aresample=48000', '-ac', '1', trimmed]);
  const d = dur(trimmed);
  segments.push({ start: +t.toFixed(3), end: +(t + d).toFixed(3), text: l.text });
  parts.push({ file: trimmed, d });
  parts.push({ file: null, d: l.gapAfter });
  t += d + l.gapAfter;
});
const total = +t.toFixed(3);
const inputs = [];
const filt = [];
parts.forEach((p, i) => {
  if (p.file) inputs.push('-i', p.file);
  else inputs.push('-f', 'lavfi', '-t', p.d.toFixed(3), '-i', 'anullsrc=r=48000:cl=mono');
  filt.push(`[${i}:a]`);
});
const speech = join(work, 'speech.wav');
run(ffmpeg, ['-y', ...inputs, '-filter_complex', `${filt.join('')}concat=n=${parts.length}:v=0:a=1[a]`, '-map', '[a]', '-ar', '48000', speech]);

// 3. picture: a flat "speaker" silhouette (head + shoulders) on a studio background, gentle zoom
const video = join(out, 'talking-head-test.mp4');
run(ffmpeg, [
  '-y',
  '-f', 'lavfi', '-i', `color=c=0x2a3140:s=1920x1080:r=30:d=${total}`,
  '-i', speech,
  '-filter_complex',
  [
    '[0:v]drawbox=x=0:y=860:w=1920:h=220:color=0x1d222c:t=fill',
    "geq=lum='if(lt(hypot(X-960,Y-430),170),200,if(lt(hypot((X-960)/1.9,(Y-1000)/1.0),330),150,lum(X,Y)))':cb='if(lt(hypot(X-480,Y-215),85),120,cb(X,Y))':cr='if(lt(hypot(X-480,Y-215),85),150,cr(X,Y))'",
    'format=yuv420p[v]',
  ].join(','),
  '-map', '[v]', '-map', '1:a', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-c:a', 'aac', '-b:a', '160k', '-shortest', video,
]);

const hash = createHash('sha256').update(readFileSync(video)).digest('hex');
writeFileSync(join(out, 'fixtures', `${hash}.json`), JSON.stringify({ source: 'make-samples.mjs (Windows TTS, known script)', segments }, null, 2), 'utf8');

// 4. synthetic BGM: 120 BPM, intro 0–8 s, build 8–24 s, drop 24–48 s, outro 48–64 s
const bgm = join(out, 'bgm-test-120bpm.wav');
const kick = 'sin(2*PI*55*t)*exp(-25*mod(t,0.5))';
const hat = '(random(0)*2-1)*exp(-80*mod(t+0.25,0.5))*0.25';
const pad = '0.18*(sin(2*PI*220*t)+sin(2*PI*277.18*t)+sin(2*PI*329.63*t))/3';
const env = 'if(lt(t,8),0.25,if(lt(t,24),0.25+0.5*(t-8)/16,if(lt(t,48),1,max(0.05,1-(t-48)/16))))';
const drums = `if(lt(t,8),0,${kick}*0.9+if(gte(t,24)*lt(t,48),${hat},0))`;
run(ffmpeg, ['-y', '-f', 'lavfi', '-i', `aevalsrc='(${pad}+${drums})*${env}':s=44100:d=64`, '-af', 'alimiter=limit=0.9', '-ac', '2', bgm]);

// 5. material for picture-in-picture / split screen: a moving test-pattern clip and a "screenshot"
run(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=8', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', join(out, 'broll-test.mp4')]);
run(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'smptehdbars=size=1280x720', '-frames:v', '1', join(out, 'screenshot-test.png')]);

rmSync(work, { recursive: true, force: true });
console.log(JSON.stringify({ video, duration: total, fixture: join(out, 'fixtures', `${hash}.json`), bgm, segments: segments.length }, null, 2));
