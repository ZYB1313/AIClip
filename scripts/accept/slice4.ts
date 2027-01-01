// Slice 4 acceptance: full-resolution final render (motion shots, continuous dialogue, BGM ducking,
// loudness normalisation, SRT + cover), final approval locks everything, effect library promotion,
// retro → AGENTS.md rules (diff, accept, versioned), Skill export, cost report, raw files untouched.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { boot, check, ffprobeDuration, ffprobeStreams, sampleBgm, sampleVideo, summary } from './lib';

const t0 = Date.now();
const sha = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex');
const { api, waitJob, close } = await boot('slice4');
try {
  const c = await api('POST', '/api/projects', { title: `验收-切片4-${Date.now()}`, aspect: '16:9' });
  const id = c.project.id;
  const root = c.root as string;
  const job = async (method: string, path: string, body?: object) => waitJob((await api(method, `/api/projects/${id}${path}`, body)).job);
  await waitJob((await api('POST', `/api/projects/${id}/assets/import-paths`, { paths: [sampleVideo], kind: 'aroll' })).job);
  await waitJob((await api('POST', `/api/projects/${id}/assets/import-paths`, { paths: [sampleBgm], kind: 'bgm' })).job);
  const raw = (await api('GET', `/api/projects/${id}`)).assets.find((a: any) => a.kind === 'aroll');
  const rawAbs = join(root, raw.path);
  const rawHash = sha(rawAbs);
  await job('POST', '/transcribe');
  await job('POST', '/roughcut/plan', {});
  await api('PUT', `/api/projects/${id}/roughcut`, { bulk: { colors: ['red'], decision: 'accepted' } });
  await api('PUT', `/api/projects/${id}/roughcut`, { bulk: { colors: ['yellow'], decision: 'rejected' } });
  await job('POST', '/roughcut/apply', {});
  await job('POST', '/music/plan');
  await api('POST', `/api/projects/${id}/music/lock`);
  await job('POST', '/storyboard/plan', {});
  let d = await api('GET', `/api/projects/${id}/director`);
  const speaker = d.shotPlan.shots.find((x: any) => x.visualType === 'speaker' && x.id !== 'S01');
  await api('PATCH', `/api/projects/${id}/shots/${speaker.id}`, { custom: true });
  await job('POST', '/shots/generate', {});
  await job('POST', '/previews', {});
  const motion = (await api('GET', `/api/projects/${id}/director`)).shotPlan.shots.filter((x: any) => x.visualType !== 'speaker');
  await api('POST', `/api/projects/${id}/comments`, { type: 'region', time: (motion[0].startFrame + 10) / 30, rect: { x: 0.4, y: 0.1, w: 0.2, h: 0.4 }, text: '卡片挡住脸了' });
  await api('POST', `/api/projects/${id}/comments`, { type: 'point', time: (motion[1].startFrame + 10) / 30, text: '数字再大一点' });
  await job('POST', '/comments/fix', {});
  for (const cm of (await api('GET', `/api/projects/${id}/review`)).reviews.comments) if (cm.status === 'proposed') await api('POST', `/api/projects/${id}/comments/${cm.id}/accept`);

  // final render
  const fr = await job('POST', '/final/render', { burnSubtitles: true });
  let f = await api('GET', `/api/projects/${id}/final`);
  const rep = f.report;
  const file = join(root, rep.file);
  const st = ffprobeStreams(file) as any[];
  const v = st.find((x) => x.codec_type === 'video');
  const a = st.find((x) => x.codec_type === 'audio');
  const tl = d.timeline;
  check('final: 1920×1080 @30, duration = locked timeline', v.width === 1920 && v.height === 1080 && Math.abs(ffprobeDuration(file) - tl.durationFrames / tl.fps) < 0.15, `${v.width}x${v.height} ${ffprobeDuration(file).toFixed(2)}s`);
  check('final audio: AAC 48 kHz stereo', a && a.codec_name === 'aac' && Number(a.sample_rate) === 48000 && a.channels === 2);
  check('loudness normalised to −16 LUFS (±1.5), peak ≤ −1 dBTP', Math.abs(rep.audio.integratedLufs + 16) <= 1.5 && rep.audio.truePeakDb <= -0.9, `${rep.audio.integratedLufs} LUFS, ${rep.audio.truePeakDb} dB`);
  check('motion shots rendered at full resolution and laid in', rep.shots.filter((x: any) => x.motion).length === motion.length && motion.every((m: any) => existsSync(join(root, '06-动效工程/renders', `${m.id}_r${rep.shots.find((x: any) => x.id === m.id).revision}_full.mp4`))), fr.message);
  const full0 = join(root, '06-动效工程/renders', `${motion[0].id}_r${rep.shots.find((x: any) => x.id === motion[0].id).revision}_full.mp4`);
  check('full-res shot renders are 1080p', (ffprobeStreams(full0) as any[]).some((x) => x.height === 1080));
  check('SRT sidecar and cover written', existsSync(join(root, rep.srt)) && readFileSync(join(root, rep.srt), 'utf8').includes('-->') && existsSync(join(root, rep.cover)) && statSync(join(root, rep.cover)).size > 10000);
  check('BGM mixed in per the audio plan', rep.audio.bgm === true);

  // final approval locks everything
  await api('POST', `/api/projects/${id}/final/approve`);
  let blocked = false;
  try {
    await api('PATCH', `/api/projects/${id}/shots/${motion[0].id}`, { notes: 'x' });
  } catch {
    blocked = true;
  }
  const proj = (await api('GET', `/api/projects/${id}`)).project;
  check('final approval locks every shot (AI tools cannot change the delivered version)', blocked && proj.gates.finalLocked && (await api('GET', `/api/projects/${id}/director`)).shotPlan.shots.every((x: any) => x.locked));

  // effect library: promote the custom component → candidate → approve → next project gets it
  const prom = await api('POST', `/api/projects/${id}/shots/${speaker.id}/promote`, { id: 'title-strike', name: '标题强调' });
  check('custom shot promoted to the library as a candidate', prom.effect.status === 'candidate');
  await api('POST', '/api/library/effects/title-strike/approve');
  const c2 = await api('POST', '/api/projects', { title: `验收-切片4-新项目-${Date.now()}`, aspect: '16:9' });
  await new Promise((r) => setTimeout(r, 300));
  const reg = readFileSync(join(c2.root, '06-动效工程/remotion/src/effects/index.ts'), 'utf8');
  check('approved library effect is seeded into new projects', existsSync(join(c2.root, '06-动效工程/remotion/src/effects/title-strike/manifest.json')) && reg.includes("'title-strike'"));

  // retro → rules diff → accept → AGENTS.md updated (old version kept)
  await job('POST', '/retro');
  f = await api('GET', `/api/projects/${id}/final`);
  const rules = f.retro.rules;
  check('retro proposes rules from review comments, shown as a diff', rules.some((r: any) => /人脸/.test(r.text)) && rules.some((r: any) => /够大/.test(r.text)) && f.rulesDiff.includes('+ - '), rules.map((r: any) => r.text).join(' | '));
  const before = (await api('GET', `/api/projects/${id}/text?path=AGENTS.md`)).text;
  const ok = await api('POST', `/api/projects/${id}/retro/rules`, { accept: [rules[0].id], reject: rules.slice(1).map((r: any) => r.id) });
  f = await api('GET', `/api/projects/${id}/final`);
  check('accepted rule written into AGENTS.md; previous version archived', ok.agents.includes(rules[0].text) && !before.includes(rules[0].text) && f.agentsVersions >= 1 && !ok.agents.includes(rules[1]?.text ?? '@@'));
  check('cost report per job type', Object.keys(f.costByJob).includes('music_plan') && f.retro.stats.costCny === 0 && f.retro.source.mock);

  const sk = await api('POST', `/api/projects/${id}/skill-export`);
  const skill = readFileSync(join(root, sk.path, 'SKILL.md'), 'utf8');
  check('Skill export: SKILL.md with frontmatter, rules and effect table', skill.startsWith('---\nname: ') && skill.includes('| count-up |') && existsSync(join(root, sk.path, 'effects', 'count-up', 'manifest.json')));
  check('raw footage untouched (hash + read-only)', sha(rawAbs) === rawHash && (statSync(rawAbs).mode & 0o200) === 0);
  console.log(`\nproject: ${root}\nelapsed: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
} finally {
  await close();
}
process.exit(summary() ? 0 : 1);
