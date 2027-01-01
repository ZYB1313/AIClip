// Slice 3 acceptance: review comments → only the affected shots re-render → A/B → accept/reject;
// version history; locked shots immutable; measured + vision QA; Markdown export.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { boot, check, ffprobeDuration, ffprobeStreams, sampleBgm, sampleVideo, summary } from './lib';

const t0 = Date.now();
const { api, url, waitJob, close } = await boot('slice3');
try {
  const c = await api('POST', '/api/projects', { title: `验收-切片3-${Date.now()}`, aspect: '16:9' });
  const id = c.project.id;
  const root = c.root as string;
  const job = async (method: string, path: string, body?: object) => waitJob((await api(method, `/api/projects/${id}${path}`, body)).job);
  await waitJob((await api('POST', `/api/projects/${id}/assets/import-paths`, { paths: [sampleVideo], kind: 'aroll' })).job);
  await waitJob((await api('POST', `/api/projects/${id}/assets/import-paths`, { paths: [sampleBgm], kind: 'bgm' })).job);
  await job('POST', '/transcribe');
  await job('POST', '/roughcut/plan', {});
  await api('PUT', `/api/projects/${id}/roughcut`, { bulk: { colors: ['red'], decision: 'accepted' } });
  await api('PUT', `/api/projects/${id}/roughcut`, { bulk: { colors: ['yellow'], decision: 'rejected' } });
  await job('POST', '/roughcut/apply', {});
  await job('POST', '/music/plan');
  await api('POST', `/api/projects/${id}/music/lock`);
  await job('POST', '/storyboard/plan', {});
  await job('POST', '/shots/generate', {});

  // review copy v1
  const a1 = await job('POST', '/previews', {});
  let r = await api('GET', `/api/projects/${id}/review`);
  const v1 = r.previews.at(-1);
  const f1 = join(root, v1.file);
  const tlSec = v1.durationFrames / v1.fps;
  const vs = ffprobeStreams(f1);
  check('review copy v1: 720p, audio, duration = timeline', vs.some((x: any) => x.height === 720) && vs.some((x: any) => x.codec_type === 'audio') && Math.abs(ffprobeDuration(f1) - tlSec) < 0.2, `${ffprobeDuration(f1).toFixed(2)}s vs ${tlSec.toFixed(2)}s`);
  check('review copy carries motion shots, BGM and subtitles', v1.shots.filter((x: any) => x.motion).length === 3 && v1.audio.bgm && existsSync(join(root, v1.srt)), a1.message);

  const shots = r.shotPlan.shots;
  const motion = shots.filter((x: any) => x.visualType !== 'speaker');
  const [mA, mB, mC] = motion;
  const mid = (s: any) => (s.startFrame + s.endFrame) / 2 / v1.fps;
  // comments: region on mA, point on mB, global
  const cA = (await api('POST', `/api/projects/${id}/comments`, { type: 'region', time: mid(mA), rect: { x: 0.35, y: 0.1, w: 0.3, h: 0.45 }, text: '挡住脸了，往右一点' })).comment;
  const labelKey = mB.effectId === 'count-up' ? 'label' : mB.effectId === 'floating-cards' ? 'title' : 'text';
  const cB = (await api('POST', `/api/projects/${id}/comments`, { type: 'point', time: mid(mB), text: '文字改成「效率翻三倍」' })).comment;
  const cG = (await api('POST', `/api/projects/${id}/comments`, { type: 'global', text: '整体节奏可以再快一点' })).comment;
  check('comments map to shots by time (global stays unassigned)', cA.shotId === mA.id && cB.shotId === mB.id && !cG.shotId, `${cA.shotId} ${cB.shotId}`);

  const fix = await job('POST', '/comments/fix', {});
  r = await api('GET', `/api/projects/${id}/review`);
  const byId = (sid: string) => r.shotPlan.shots.find((x: any) => x.id === sid);
  const ca = r.reviews.comments.find((x: any) => x.id === cA.id);
  const cb = r.reviews.comments.find((x: any) => x.id === cB.id);
  check('only commented shots re-rendered', byId(mA.id).revision === 2 && byId(mB.id).revision === 2 && byId(mC.id).revision === 1, fix.message);
  check('fix moved the layer away from the face (_dx > 0)', Number(byId(mA.id).params._dx) > 0, ca.fix?.summary);
  check('fix changed the text', Object.values(byId(mB.id).params).includes('效率翻三倍'), `${labelKey}: ${cb.fix?.summary}`);
  check('A/B: both previews exist, comments wait for a decision', ca.status === 'proposed' && existsSync(join(root, ca.fix.before)) && existsSync(join(root, ca.fix.after)) && ca.fix.before !== ca.fix.after);

  // accept A, reject B (restores params and the previous preview)
  await api('POST', `/api/projects/${id}/comments/${cA.id}/accept`);
  await api('POST', `/api/projects/${id}/comments/${cB.id}/reject`);
  r = await api('GET', `/api/projects/${id}/review`);
  check('accept keeps the change; reject restores the shot', r.reviews.comments.find((x: any) => x.id === cA.id).status === 'fixed' && JSON.stringify(byId(mB.id).params) === JSON.stringify(mB.params) && r.shotPlan.shots.find((x: any) => x.id === mB.id).preview.path === mB.preview.path);

  // locked shots are immutable
  await api('POST', `/api/projects/${id}/shots/${mC.id}/lock`);
  const cL = (await api('POST', `/api/projects/${id}/comments`, { type: 'point', time: mid(mC), text: '大一点' })).comment;
  await job('POST', '/comments/fix', { commentIds: [cL.id] });
  r = await api('GET', `/api/projects/${id}/review`);
  const cl = r.reviews.comments.find((x: any) => x.id === cL.id);
  check('a locked shot is not touched by fixes', cl.status === 'rejected' && /锁定/.test(cl.fix.summary) && r.shotPlan.shots.find((x: any) => x.id === mC.id).revision === 1);

  // version history
  await job('POST', '/previews', {});
  r = await api('GET', `/api/projects/${id}/review`);
  check('version history keeps v1 and v2', r.previews.length === 2 && r.previews.every((p: any) => existsSync(join(root, p.file))) && r.previews[1].shots.find((x: any) => x.id === mA.id).revision === 2);

  // QA: clean run, then a deliberate safe-area violation the measurement must catch
  await job('POST', '/qa');
  r = await api('GET', `/api/projects/${id}/review`);
  const safe = r.qa.findings.filter((f: any) => f.check === 'text_safe_area' && f.method === 'measure');
  check('QA measures: loudness, peaks, black frames, motion layer boxes', r.qa.findings.some((f: any) => f.check === 'audio_loudness') && r.qa.findings.some((f: any) => f.check === 'audio_clipping') && safe.length >= 1 && !r.qa.findings.some((f: any) => f.check === 'black_frame'), safe.map((f: any) => f.message).join(' | '));
  check('QA vision step: contact sheets (images only), mock clearly labelled', r.qa.sheets.length >= 1 && r.qa.sheets.every((p: string) => existsSync(join(root, p))) && r.qa.source.mock && r.qa.findings.some((f: any) => f.method === 'vlm' && /模拟/.test(f.message)));
  const target = [mA, mB].find((m: any) => r.shotPlan.shots.find((x: any) => x.id === m.id).layout === 'overlay')!;
  const cur = r.shotPlan.shots.find((x: any) => x.id === target.id);
  await api('PATCH', `/api/projects/${id}/shots/${target.id}`, { params: { ...cur.params, _dx: 0.2 } });
  await job('POST', `/shots/${target.id}/generate`, {});
  await job('POST', '/previews', {});
  await job('POST', '/qa');
  r = await api('GET', `/api/projects/${id}/review`);
  const bad = r.qa.findings.find((f: any) => f.check === 'text_safe_area' && f.shotId === target.id && !f.passed);
  check('QA catches a layer pushed outside the safe area', Boolean(bad), bad?.message);
  const cq = (await api('POST', `/api/projects/${id}/qa/${bad.id}/comment`)).comment;
  check('QA finding becomes a review comment (author vlm/measure)', cq.author === 'vlm' && cq.shotId === target.id);

  const md = await (await fetch(`${url}/api/projects/${id}/reviews.md`, { headers: { 'x-vibedeck-token': process.env.VIBEDECK_TOKEN ?? '' } })).text();
  check('Markdown export groups comments by shot', md.includes(`## ${mA.id}`) && md.includes('## 全局') && md.includes('挡住脸了'));
  console.log(`\nproject: ${root}\nelapsed: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
} finally {
  await close();
}
process.exit(summary() ? 0 : 1);
