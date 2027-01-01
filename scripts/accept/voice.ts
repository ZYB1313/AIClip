// Voice-over acceptance: text → AI voice-over (labelled mock TTS) → imported A-roll with its own script
// timing → no speech-to-text call → rough cut → 爆点前置 / pacing / reorder → subtitled export; A-roll
// order; GLM-ASR chunk planning; installed fonts. Run: pnpm accept:voice
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { boot, check, ffprobeDuration, ffprobeStreams, sampleVideo, summary } from './lib';

const t0 = Date.now();
const { api, waitJob, services, close } = await boot('voice');
// imported only after boot() has pointed config/keys at a throwaway folder (a static import would load the
// real user settings first and call real AI providers)
const { planChunks } = await import('../../apps/server/src/workflows/transcribe');
const settings = await api('GET', '/api/settings');
if (settings.settings.ai.providers.some((p: any) => p.kind !== 'mock')) throw new Error('acceptance must run on mock providers only');
try {
  // GLM-ASR: every chunk ≤ 28 s, cut inside silences when possible
  const silences = Array.from({ length: 30 }, (_, i) => ({ start: i * 9 + 7.5, end: i * 9 + 8.2 }));
  const chunks = planChunks(270, silences, 28);
  check('GLM chunks never exceed 28 s', chunks.every((c) => c.end - c.start <= 28.0001), `${chunks.length} chunks`);
  check('GLM chunks cut inside silences', chunks.slice(0, -1).every((c) => silences.some((s) => c.end >= s.start && c.end <= s.end)));

  const script = '# 第一期\n\n大家好，今天聊聊剪辑。\n很多人剪口播，都是一句接一句。\n为什么 99% 的新手都剪错了节奏？\n答案其实很简单：先给钩子，再讲道理。\n我们下期见！';
  const created = await api('POST', '/api/projects', { title: `验收-口播-${Date.now()}`, aspect: '9:16', script });
  const id = created.project.id;
  const root = created.root as string;

  const info = await api('GET', '/api/tts/info');
  check('TTS defaults to the labelled mock', info.mock === true);
  const tts = await waitJob((await api('POST', `/api/projects/${id}/tts`, { speed: 1.1, gapMs: 300 })).job);
  check('TTS job finishes', /配音完成：5 句/.test(tts.message ?? ''), tts.message);
  // the job queues ingest (+ auto transcribe); wait for the queue to drain
  for (let i = 0; i < 200; i++) {
    const jobs = services.queue.list({ id, root, budgetLimit: () => 100 } as never, 20);
    if (jobs.some((j) => j.type === 'transcribe' && j.status === 'succeeded')) break;
    if (jobs.some((j) => j.status === 'failed')) throw new Error(`job failed: ${jobs.find((j) => j.status === 'failed')?.error}`);
    await new Promise((r) => setTimeout(r, 250));
  }
  const p1 = await api('GET', `/api/projects/${id}`);
  const ai = p1.assets.find((a: any) => a.kind === 'aroll');
  check('AI voice-over imported as A-roll (WAV, read-only raw)', Boolean(ai) && /^AI口播_.*\.wav$/.test(ai.originalName), ai?.path);
  check('audio-only A-roll gets an audio proxy', Boolean(ai?.proxyPath) && ffprobeStreams(join(root, ai.proxyPath)).some((s) => s.codec_type === 'audio'));
  const { transcript } = await api('GET', `/api/projects/${id}/transcript`);
  check('voice-over carries its script: no STT needed', transcript.segments.length === 5 && transcript.segments[2].text.includes('99%'), transcript.segments.map((s: any) => s.text).join(' | '));
  const tJob = services.queue.list({ id, root, budgetLimit: () => 100 } as never, 20).find((j) => j.type === 'transcribe');
  check('transcribe logs the TTS sidecar', services.queue.logs(tJob!.id).some((l) => l.text.includes('AI 配音自带逐字稿')));

  // A-roll order: add a recording, reorder, rough cut follows
  const imp = await api('POST', `/api/projects/${id}/assets/import-paths`, { paths: [sampleVideo], kind: 'aroll' });
  await waitJob(imp.job);
  const rec = imp.imported[0].asset;
  let assets = (await api('POST', `/api/projects/${id}/assets/reorder`, { ids: [rec.id, ai.id] })).assets;
  check('A-roll reorder saved', assets.find((a: any) => a.id === rec.id).order === 0 && assets.find((a: any) => a.id === ai.id).order === 1);
  await waitJob((await api('POST', `/api/projects/${id}/transcribe`)).job);
  await waitJob((await api('POST', `/api/projects/${id}/roughcut/plan`, {})).job);
  let rc = await api('GET', `/api/projects/${id}/roughcut`);
  const firstClip = rc.preview.timeline.tracks[0].clips[0];
  check('rough cut joins A-roll in the chosen order', firstClip.assetId === rec.id);
  assets = (await api('POST', `/api/projects/${id}/assets/reorder`, { ids: [ai.id, rec.id] })).assets;
  rc = await api('GET', `/api/projects/${id}/roughcut`);
  check('reordering changes the rough cut', rc.preview.timeline.tracks[0].clips[0].assetId === ai.id);

  // pacing presets
  const before = rc.preview.timeline.durationFrames;
  let ed = await api('PUT', `/api/projects/${id}/roughcut`, { settings: { handleMs: 60, pauseKeepMs: 180, maxGapMs: 350 } });
  check('tight pacing shortens the cut', ed.preview.timeline.durationFrames < before, `${(before / 30).toFixed(1)}s → ${(ed.preview.timeline.durationFrames / 30).toFixed(1)}s`);

  // 爆点前置 (rule engine with the mock LLM)
  const hook = await waitJob((await api('POST', `/api/projects/${id}/roughcut/arrange`, { op: 'hook', mode: 'copy' })).job);
  rc = await api('GET', `/api/projects/${id}/roughcut`);
  const first = rc.preview.captions[0]?.text ?? '';
  check('hook copied to the front', Boolean(rc.plan.arrangement?.hooks.length) && rc.plan.arrangement.order[0] === rc.plan.arrangement.hooks[0], hook.message);
  const hookSeg = transcript.segments.find((s: any) => s.id === rc.plan.arrangement.hooks[0]);
  check('first caption is the hook sentence', Boolean(hookSeg) && hookSeg.text.replace(/\s/g, '').startsWith(first.slice(0, 4)), `「${first}」`);
  check('hook sentence still plays in its place', rc.preview.captions.filter((c: any) => c.segmentId === hookSeg.id).length >= 2);
  check('each sentence is its own clip (cut points for the director)', rc.preview.timeline.tracks[0].clips.length >= transcript.segments.length + 1);

  // manual reorder + reset
  const segIds = rc.plan.arrangement.order as string[];
  ed = await api('PUT', `/api/projects/${id}/roughcut`, { arrangement: { order: [...segIds].reverse(), hooks: [], note: 'test' } });
  check('manual arrangement saved', ed.plan.arrangement.order[0] === segIds[segIds.length - 1]);
  ed = await api('PUT', `/api/projects/${id}/roughcut`, { arrangement: null });
  check('restore original order', !ed.plan.arrangement);
  await waitJob((await api('POST', `/api/projects/${id}/roughcut/arrange`, { op: 'hook', mode: 'copy' })).job);

  // export the arranged cut with subtitles
  await waitJob((await api('POST', `/api/projects/${id}/roughcut/apply`, { force: true })).job);
  const exp = await waitJob((await api('POST', `/api/projects/${id}/roughcut/export`, { quality: 'draft' })).job);
  const mp4 = join(root, exp.artifacts[0]);
  const srt = readFileSync(join(root, exp.artifacts[1]), 'utf8');
  const tl = JSON.parse(readFileSync(join(root, '07-剪辑工程/timeline.json'), 'utf8'));
  check('arranged cut exports', existsSync(mp4) && Math.abs(ffprobeDuration(mp4) - tl.durationFrames / tl.fps) < 0.6, `${ffprobeDuration(mp4).toFixed(1)}s`);
  check('SRT starts with the hook', srt.split('\n')[2]?.length > 0 && hookSeg.text.includes(srt.split('\n')[2].slice(0, 3)), srt.split('\n')[2]);

  // fonts
  const { fonts } = await api('GET', '/api/system/fonts');
  check('installed fonts listed with Chinese fonts', fonts.length > 20 && fonts.some((f: any) => f.cjk), `${fonts.length} families, e.g. ${fonts.filter((f: any) => f.cjk).slice(0, 3).map((f: any) => f.local ?? f.family).join('、')}`);
  check('Microsoft YaHei found', fonts.some((f: any) => f.family === 'Microsoft YaHei'));

  // update feed endpoint answers (network may be offline: an error message is fine, a crash is not)
  const up = await api('GET', '/api/system/update');
  check('update check answers', typeof up.current === 'string', up.error ?? `latest ${up.latest}`);
} finally {
  await close();
}
console.log(`\n${((Date.now() - t0) / 1000).toFixed(1)}s`);
process.exit(summary() ? 0 : 1);
