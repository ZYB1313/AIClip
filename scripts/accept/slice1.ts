// Slice 1 acceptance (plan §9.1): real footage → project → transcription → deleting a sentence changes
// the timeline → export a subtitled rough cut. Run: pnpm accept:slice1
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { boot, check, ffprobeDuration, ffprobeStreams, sampleVideo, summary } from './lib';

const t0 = Date.now();
const { api, waitJob, close } = await boot('slice1');
try {
  const created = await api('POST', '/api/projects', { title: `验收-切片1-${Date.now()}`, aspect: '16:9', targetDuration: 30, directorNote: '节奏紧凑' });
  const id = created.project.id;
  const root = created.root as string;
  check('project folder tree created', ['01-文案与脚本', '02-口播素材/raw', '06-动效工程/remotion', '10-最终成片', 'AGENTS.md', 'project.json'].every((p) => existsSync(join(root, p))));

  const imp = await api('POST', `/api/projects/${id}/assets/import-paths`, { paths: [sampleVideo], kind: 'aroll' });
  const asset = imp.imported[0].asset;
  check('raw file copied read-only', (statSync(join(root, asset.path)).mode & 0o200) === 0, asset.path);
  await waitJob(imp.job);
  const p1 = await api('GET', `/api/projects/${id}`);
  const a1 = p1.assets[0];
  check('720p proxy generated', Boolean(a1.proxyPath) && ffprobeStreams(join(root, a1.proxyPath)).some((s: any) => s.codec_type === 'video' && Math.min(s.width, s.height) === 720));
  check('silence map detected', (a1.silences?.length ?? 0) >= 3, `${a1.silences?.length} ranges`);

  await waitJob((await api('POST', `/api/projects/${id}/transcribe`)).job);
  const { transcript } = await api('GET', `/api/projects/${id}/transcript`);
  check('transcript written (labelled mock fixture)', transcript.segments.length === 7 && transcript.source.mock === true && transcript.source.model === 'fixture');

  await waitJob((await api('POST', `/api/projects/${id}/roughcut/plan`, {})).job);
  const rc = await api('GET', `/api/projects/${id}/roughcut`);
  const kinds = new Set(rc.plan.items.map((i: any) => i.kind));
  check('filler detected', kinds.has('filler'), rc.plan.items.filter((i: any) => i.kind === 'filler').map((i: any) => i.text).join(','));
  check('repetition detected', kinds.has('repeat'));
  check('aborted retake detected', rc.plan.items.some((i: any) => i.kind === 'retake' && i.text.startsWith('它的速度比手工') && i.color === 'red'));
  check('long pause detected', rc.plan.items.some((i: any) => i.kind === 'pause' && i.end - i.start > 2));
  const fullFrames = rc.preview.timeline.durationFrames;

  // accept every red suggestion, reject yellow ones
  let ed = await api('PUT', `/api/projects/${id}/roughcut`, { bulk: { colors: ['red'], decision: 'accepted' } });
  ed = await api('PUT', `/api/projects/${id}/roughcut`, { bulk: { colors: ['yellow'], decision: 'rejected' } });
  const afterRed = ed.preview.timeline.durationFrames;
  check('accepting suggestions shortens the timeline', afterRed < fullFrames - 30 * 3, `${(fullFrames / 30).toFixed(1)}s → ${(afterRed / 30).toFixed(1)}s`);

  // delete a whole sentence by text (manual cut of the "数据显示…" segment)
  const seg = transcript.segments.find((s: any) => s.text.startsWith('数据显示'));
  ed = await api('PUT', `/api/projects/${id}/roughcut`, { addManual: [{ assetId: seg.assetId, start: seg.words[0].start, end: seg.words[seg.words.length - 1].end, text: seg.text }] });
  const afterDelete = ed.preview.timeline.durationFrames;
  const segLen = seg.end - seg.start;
  const removedSec = (afterRed - afterDelete) / 30;
  // the sentence plus its surrounding pauses go, and the neighbours are joined by a short natural pause
  check('deleting a sentence ripples the timeline', removedSec > segLen && removedSec < segLen + 1.2, `-${removedSec.toFixed(2)}s for a ${segLen.toFixed(2)}s sentence`);
  const capText = ed.preview.captions.map((c: any) => c.text).join('');
  check('deleted sentence absent from captions', !capText.includes('数据显示') && capText.includes('感谢大家观看'));

  const locked = await waitJob((await api('POST', `/api/projects/${id}/roughcut/apply`, {})).job);
  const p2 = await api('GET', `/api/projects/${id}`);
  check('rough cut locked as timeline v1', p2.project.gates.roughcutLocked && p2.project.currentVersion === 'v1', locked.message);
  let blocked = false;
  try {
    await api('PUT', `/api/projects/${id}/roughcut`, { remove: [] });
  } catch {
    blocked = true;
  }
  check('locked rough cut rejects edits', blocked);

  const exp = await waitJob((await api('POST', `/api/projects/${id}/roughcut/export`, { quality: 'full', burnSubtitles: true })).job);
  const mp4 = join(root, exp.artifacts[0]);
  const srt = join(root, exp.artifacts[1]);
  const d = ffprobeDuration(mp4);
  check('rough cut mp4 exported at 1080p', ffprobeStreams(mp4).some((s: any) => s.codec_type === 'video' && s.height === 1080) && ffprobeStreams(mp4).some((s: any) => s.codec_type === 'audio'));
  check('export duration matches the locked timeline', Math.abs(d - afterDelete / 30) < 0.25, `${d.toFixed(2)}s vs ${(afterDelete / 30).toFixed(2)}s`);
  const cues = readFileSync(srt, 'utf8').trim().split(/\r?\n\r?\n/);
  const lastEnd = cues.at(-1)!.split('\n')[1].split(' --> ')[1];
  const [hh, mm, rest] = lastEnd.split(':');
  const endSec = +hh * 3600 + +mm * 60 + Number(rest.replace(',', '.'));
  check('SRT cues fall inside the exported video', endSec <= d + 0.05 && cues.length >= 5, `${cues.length} cues, last ends ${endSec.toFixed(2)}s`);
  console.log(`\nproject: ${root}\noutput:  ${mp4}\nelapsed: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
} finally {
  await close();
}
process.exit(summary() ? 0 : 1);
