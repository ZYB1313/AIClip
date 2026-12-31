// Slice 2 acceptance (plan §9.1): music + storyboard + motion preview. Footage generates ≥3 motion shots,
// each can be regenerated and previewed on its own; a shot without a template gets a written component.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { boot, check, ffprobeDuration, ffprobeStreams, sampleBgm, sampleVideo, summary } from './lib';

const t0 = Date.now();
const { api, waitJob, close } = await boot('slice2');
try {
  const c = await api('POST', '/api/projects', { title: `验收-切片2-${Date.now()}`, aspect: '16:9' });
  const id = c.project.id;
  const root = c.root as string;
  check('effect library seeded into the project', ['kinetic-type', 'count-up', 'parallax-push', 'dolly-zoom', 'floating-cards'].every((e) => existsSync(join(root, '06-动效工程/remotion/src/effects', e, 'manifest.json'))));
  await waitJob((await api('POST', `/api/projects/${id}/assets/import-paths`, { paths: [sampleVideo], kind: 'aroll' })).job);
  await waitJob((await api('POST', `/api/projects/${id}/assets/import-paths`, { paths: [sampleBgm], kind: 'bgm' })).job);
  await waitJob((await api('POST', `/api/projects/${id}/transcribe`)).job);
  await waitJob((await api('POST', `/api/projects/${id}/roughcut/plan`, {})).job);
  await api('PUT', `/api/projects/${id}/roughcut`, { bulk: { colors: ['red'], decision: 'accepted' } });
  await api('PUT', `/api/projects/${id}/roughcut`, { bulk: { colors: ['yellow'], decision: 'rejected' } });
  await waitJob((await api('POST', `/api/projects/${id}/roughcut/apply`, {})).job);

  // storyboard before music is gated
  let gated = false;
  const early = await api('POST', `/api/projects/${id}/storyboard/plan`, {});
  try {
    await waitJob(early.job);
  } catch (e) {
    gated = /音乐还没锁定/.test((e as Error).message);
  }
  check('storyboard planning warns until music is locked', gated);

  await waitJob((await api('POST', `/api/projects/${id}/music/plan`)).job);
  let d = await api('GET', `/api/projects/${id}/director`);
  const track = d.beatmap.tracks[0];
  check('beatmap: tempo ≈ 120 BPM', Math.abs(track.bpm - 120) < 3, `${track.bpm} BPM`);
  check('beatmap: sections include a drop', track.sections.some((x: any) => x.label === 'drop'), track.sections.map((x: any) => `${x.label}@${x.start}`).join(' '));
  const cue = d.audioPlan.bgm[0];
  check('audio plan places the BGM with fades and ducking', cue && cue.duck && cue.fadeInMs > 0 && cue.tlEndFrame > cue.tlStartFrame);
  check('audio plan marks the climax and a pause before it', d.audioPlan.highlights.length >= 1 && d.audioPlan.silences.length >= 1);
  await api('POST', `/api/projects/${id}/music/lock`);

  await waitJob((await api('POST', `/api/projects/${id}/storyboard/plan`, {})).job);
  d = await api('GET', `/api/projects/${id}/director`);
  const shots = d.shotPlan.shots;
  const motion = shots.filter((x: any) => x.visualType !== 'speaker');
  check('shot plan tiles the timeline', shots[0].startFrame === 0 && shots.at(-1).endFrame === d.timeline.durationFrames && shots.every((x: any, i: number) => i === 0 || x.startFrame === shots[i - 1].endFrame));
  check('every shot has an intent; most keep the speaker', shots.every((x: any) => x.intent) && motion.length >= 3 && motion.length <= 4, `${motion.length}/${shots.length} motion: ${motion.map((x: any) => `${x.id}:${x.effectId}`).join(' ')}`);
  const countUp = motion.find((x: any) => x.effectId === 'count-up' && x.params.compareFrom === 60);
  check('numbers in speech become a count-up (60 → 20 分钟)', Boolean(countUp) && countUp.params.to === 20 && countUp.params.unit === '分钟');

  const gen = await waitJob((await api('POST', `/api/projects/${id}/shots/generate`, {})).job);
  d = await api('GET', `/api/projects/${id}/director`);
  const rendered = d.shotPlan.shots.filter((x: any) => x.preview);
  check('every motion shot rendered a preview', rendered.length === motion.length, gen.message);
  const s0 = rendered[0];
  const mp4 = join(root, s0.preview.path);
  const v = ffprobeStreams(mp4).find((x: any) => x.codec_type === 'video') as any;
  check('preview is 720p', v && v.height === 720, `${v?.width}x${v?.height}`);
  check('preview duration matches the shot', Math.abs(ffprobeDuration(mp4) - (s0.endFrame - s0.startFrame) / 30) < 0.15);
  check('4 layout stills per shot', s0.preview.stills.length === 4 && s0.preview.stills.every((p: string) => existsSync(join(root, p))));

  // regenerate one shot alone with new params
  await api('PATCH', `/api/projects/${id}/shots/${s0.id}`, { params: { ...s0.params, label: '改过的说明' } });
  await waitJob((await api('POST', `/api/projects/${id}/shots/${s0.id}/generate`, {})).job);
  d = await api('GET', `/api/projects/${id}/director`);
  const again = d.shotPlan.shots.find((x: any) => x.id === s0.id);
  const others = d.shotPlan.shots.filter((x: any) => x.preview && x.id !== s0.id);
  check('one shot regenerates on its own (revision 2, others untouched)', again.revision === 2 && existsSync(join(root, again.preview.path)) && others.every((x: any) => x.revision === 1));

  // a shot without a template: the motion designer writes a component
  const speaker = d.shotPlan.shots.find((x: any) => x.visualType === 'speaker' && x.id !== 'S01');
  await api('PATCH', `/api/projects/${id}/shots/${speaker.id}`, { custom: true, intent: 'emotion' });
  await waitJob((await api('POST', `/api/projects/${id}/shots/${speaker.id}/generate`, {})).job);
  d = await api('GET', `/api/projects/${id}/director`);
  const custom = d.shotPlan.shots.find((x: any) => x.id === speaker.id);
  const reg = readFileSync(join(root, '06-动效工程/remotion/src/shots/index.ts'), 'utf8');
  check('no template → component written, registered and rendered', existsSync(join(root, custom.customComponent)) && reg.includes(speaker.id) && Boolean(custom.preview));

  // locked shots are protected
  await api('POST', `/api/projects/${id}/shots/${again.id}/lock`);
  let blocked = false;
  try {
    await api('PATCH', `/api/projects/${id}/shots/${again.id}`, { notes: 'x' });
  } catch {
    blocked = true;
  }
  check('a locked shot rejects edits', blocked);
  console.log(`\nproject: ${root}\nelapsed: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
} finally {
  await close();
}
process.exit(summary() ? 0 : 1);
