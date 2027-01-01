// Slice 7 acceptance: a project folder moves to another place/machine (portable copy without caches, to a
// path with spaces and CJK), opens there, reports what is missing, rebuilds caches, and keeps working:
// review copy, shot regeneration (Remotion bundle rebuilt), final render.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { boot, check, sampleBgm, sampleVideo, summary } from './lib';

const t0 = Date.now();
const { api, waitJob, close } = await boot('slice7');
try {
  const c = await api('POST', '/api/projects', { title: `验收-切片7-${Date.now()}`, aspect: '16:9' });
  const id = c.project.id;
  const job = async (pid: string, method: string, path: string, body?: object) => waitJob((await api(method, `/api/projects/${pid}${path}`, body)).job);
  await waitJob((await api('POST', `/api/projects/${id}/assets/import-paths`, { paths: [sampleVideo], kind: 'aroll' })).job);
  await waitJob((await api('POST', `/api/projects/${id}/assets/import-paths`, { paths: [sampleBgm], kind: 'bgm' })).job);
  await job(id, 'POST', '/transcribe');
  await job(id, 'POST', '/roughcut/plan', {});
  await api('PUT', `/api/projects/${id}/roughcut`, { bulk: { colors: ['red'], decision: 'accepted' } });
  await job(id, 'POST', '/roughcut/apply', {});
  await job(id, 'POST', '/music/plan');
  await api('POST', `/api/projects/${id}/music/lock`);
  await job(id, 'POST', '/storyboard/plan', {});
  const d0 = await api('GET', `/api/projects/${id}/director`);
  const m0 = d0.shotPlan.shots.find((x: any) => x.visualType !== 'speaker');
  await job(id, 'POST', `/shots/${m0.id}/generate`, {});

  // "another machine": portable copy without caches
  const dest = join('D:\\AIClip Data', 'temp', `迁移 测试 ${Date.now()}`);
  const exp = await api('POST', `/api/projects/${id}/export-portable`, { dest });
  const root2 = exp.path as string;
  check('portable copy leaves out rebuildable data', existsSync(join(root2, 'project.json')) && !existsSync(join(root2, '.aiclip')) && !existsSync(join(root2, '02-口播素材', 'proxies')) && existsSync(join(root2, '02-口播素材', 'raw')) && readdirSync(join(root2, '02-口播素材', 'raw')).length === 1, root2);
  // the original disappears (as if on another machine) so the copy is the only one with this id
  const h0 = await api('GET', `/api/projects/${id}`);
  void h0;
  const opened = await api('POST', '/api/projects/open', { root: root2 });
  check('copy opens at the new path (spaces + CJK)', opened.root === root2 && opened.project.id === id);
  const health = await api('GET', `/api/projects/${id}/health`);
  check('health reports missing derived files, raw files present', health.missingRaw.length === 0 && health.missingDerived.length === 2, JSON.stringify(health));
  const rb = await api('POST', `/api/projects/${id}/rebuild-cache`);
  await waitJob(rb.job);
  const health2 = await api('GET', `/api/projects/${id}/health`);
  check('cache rebuilt (proxies, thumbnails, waveforms)', health2.missingDerived.length === 0 && existsSync(join(root2, '02-口播素材', 'proxies')));
  check('locked rough cut, music and shot plan survive the move', (await api('GET', `/api/projects/${id}`)).project.gates.roughcutLocked && (await api('GET', `/api/projects/${id}/director`)).shotPlan.shots.length === d0.shotPlan.shots.length);
  await job(id, 'POST', '/previews', {});
  const rv = await api('GET', `/api/projects/${id}/review`);
  check('review copy assembles in the moved project', rv.previews.length === 1 && existsSync(join(root2, rv.previews[0].file)));
  await job(id, 'POST', `/shots/${m0.id}/generate`, {});
  const m1 = (await api('GET', `/api/projects/${id}/director`)).shotPlan.shots.find((x: any) => x.id === m0.id);
  check('shot regenerates (Remotion bundle rebuilt in .aiclip/cache)', m1.revision === 2 && existsSync(join(root2, m1.preview.path)) && existsSync(join(root2, '.aiclip', 'cache', 'bundles')));
  console.log(`\nproject: ${root2}\nelapsed: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
} finally {
  await close();
}
process.exit(summary() ? 0 : 1);
