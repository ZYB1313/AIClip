// Post-production acceptance (粗剪之后): import with roles and order, manual timeline editing (razor, ripple
// delete, ripple trim, reorder, B-roll on V2, captions), undo/redo, subtitle style burned in by FFmpeg, the
// in-browser program props, and a review cut that carries the hand-placed B-roll. Run: pnpm accept:post
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { boot, check, ffprobeDuration, sampleBgm, sampleBroll, sampleShot, sampleVideo, summary } from './lib';

const t0 = Date.now();
const { api, waitJob, close, url } = await boot('post');
const settings = await api('GET', '/api/settings');
if (settings.settings.ai.providers.some((p: any) => p.kind !== 'mock')) throw new Error('acceptance must run on mock providers only');
const { ffmpegPath } = await import('../../apps/server/src/bin');
try {
  const created = await api('POST', '/api/projects', { title: `验收-精剪-${Date.now()}`, aspect: '16:9' });
  const id = created.project.id;
  const root = created.root as string;

  // import: one request, a kind before each file (the wizard's format), voice order as listed
  const fd = new FormData();
  const add = (kind: string, path: string, name: string) => {
    fd.append('kind', kind);
    fd.append('file', new Blob([readFileSync(path)]), name);
  };
  add('broll', sampleBroll, '空镜 城市.mp4');
  add('aroll', sampleVideo, '口播 第1段.mp4');
  add('screenshot', sampleShot, '截图.png');
  add('bgm', sampleBgm, '背景音乐.wav');
  fd.append('autoTranscribe', 'true');
  const imp = (await (await fetch(`${url}/api/projects/${id}/assets`, { method: 'POST', body: fd })).json()) as any;
  check('wizard upload: kinds per file kept', imp.imported.map((r: any) => r.asset.kind).join(',') === 'broll,aroll,screenshot,bgm', imp.imported.map((r: any) => `${r.asset.originalName}:${r.asset.kind}`).join(' '));
  await waitJob(imp.job);
  // ingest queued transcription of the voice recording
  for (let i = 0; i < 240; i++) {
    const p = await api('GET', `/api/projects/${id}`);
    const tr = p.jobs.find((j: any) => j.type === 'transcribe');
    if (tr?.status === 'succeeded') break;
    if (tr?.status === 'failed') throw new Error(tr.error);
    await new Promise((r) => setTimeout(r, 250));
  }
  const p1 = await api('GET', `/api/projects/${id}`);
  const aroll = p1.assets.find((a: any) => a.kind === 'aroll');
  const broll = p1.assets.find((a: any) => a.kind === 'broll');
  const shotAsset = p1.assets.find((a: any) => a.kind === 'screenshot');
  check('auto-transcribe after import', Boolean((await api('GET', `/api/projects/${id}/transcript`)).transcript));

  await waitJob((await api('POST', `/api/projects/${id}/roughcut/plan`, {})).job);
  await api('PUT', `/api/projects/${id}/roughcut`, { bulk: { colors: ['red'], decision: 'accepted' } });
  await waitJob((await api('POST', `/api/projects/${id}/roughcut/apply`, { force: true })).job);

  // timeline state + built-in templates synced
  let st = await api('GET', `/api/projects/${id}/timeline/state`);
  const d0 = st.timeline.durationFrames;
  const clips0 = st.timeline.tracks[0].clips;
  check('timeline state after lock', st.timeline.version === 'v1' && clips0.length >= 3, `${clips0.length} clips, ${(d0 / 30).toFixed(2)} s`);
  const dir = await api('GET', `/api/projects/${id}/director`);
  check('全屏画面 template present', dir.effects.some((e: any) => e.id === 'broll-full'));

  const edit = (op: object) => api('POST', `/api/projects/${id}/timeline/edit`, { op });
  // razor
  const c1 = clips0[1];
  const mid = Math.round((c1.tlStartFrame + c1.tlEndFrame) / 2);
  st = await edit({ op: 'split', frame: mid });
  check('razor: one more clip, same length', st.timeline.tracks[0].clips.length === clips0.length + 1 && st.timeline.durationFrames === d0 && st.timeline.version === 'v1.1');
  // ripple delete
  const del = st.timeline.tracks[0].clips[2];
  const delLen = del.tlEndFrame - del.tlStartFrame;
  st = await edit({ op: 'delete', clipIds: [del.id] });
  check('ripple delete shortens the cut', st.timeline.durationFrames === d0 - delLen, `${d0} → ${st.timeline.durationFrames}`);
  // ripple trim
  const last = st.timeline.tracks[0].clips.at(-1);
  const before = st.timeline.durationFrames;
  st = await edit({ op: 'trim', clipId: last.id, edge: 'out', srcFrame: last.srcOutFrame - 15 });
  check('ripple trim (out, −15 frames)', st.timeline.durationFrames === before - 15);
  // reorder
  const first = st.timeline.tracks[0].clips[0];
  st = await edit({ op: 'move', clipId: first.id, toIndex: 1 });
  check('clip moved to 2nd place', st.timeline.tracks[0].clips[1].id === first.id && st.timeline.tracks[0].clips[0].tlStartFrame === 0);
  check('captions stay inside the cut and in order', st.captions.every((c: any, i: number, a: any[]) => c.endFrame <= st.timeline.durationFrames && (i === 0 || a[i - 1].endFrame <= c.startFrame)));
  // undo / redo
  st = await api('POST', `/api/projects/${id}/timeline/undo`);
  check('undo restores the order', st.timeline.tracks[0].clips[0].id === first.id && st.history.redo === 1);
  st = await api('POST', `/api/projects/${id}/timeline/redo`);
  check('redo re-applies it', st.timeline.tracks[0].clips[1].id === first.id);

  // B-roll on V2 (no storyboard yet: a manual picture track is created)
  const D = st.timeline.durationFrames;
  st = await edit({ op: 'placeMedia', assetId: broll.id, startFrame: 30, endFrame: 120 });
  const bshot = st.shotPlan.shots.find((s: any) => s.effectId === 'broll-full');
  check('B-roll laid on V2 over 1.0–4.0 s', bshot && bshot.startFrame === 30 && bshot.endFrame === 120 && bshot.params.media === broll.id);
  check('picture track tiles the cut', st.shotPlan.shots[0].startFrame === 0 && st.shotPlan.shots.at(-1).endFrame === D && st.shotPlan.shots.every((s: any, i: number, a: any[]) => i === 0 || a[i - 1].endFrame === s.startFrame));
  st = await edit({ op: 'placeMedia', assetId: shotAsset.id, startFrame: 200, endFrame: 260, params: { move: 'none', fit: 'contain' } });
  st = await edit({ op: 'shotBounds', shotId: bshot.id, startFrame: 30, endFrame: 150 });
  check('shot edge dragged to 5.0 s', st.shotPlan.shots.find((s: any) => s.id === bshot.id).endFrame === 150);

  // captions
  const cap = st.captions[0];
  st = await edit({ op: 'captionEdit', id: cap.id, text: '改过的第一句字幕' });
  check('caption text edited', st.captions[0].text === '改过的第一句字幕');
  st = await edit({ op: 'captionAdd', startFrame: D - 40, endFrame: D - 5, text: '片尾补一句' });
  check('caption added at the end', st.captions.at(-1).text === '片尾补一句');

  // subtitle style (box, top) → burned in by FFmpeg
  await api('PATCH', `/api/projects/${id}`, { subtitleStyle: { fontSize: 20, box: true, boxColor: '#000000', boxOpacity: 0.6, position: 'top', marginV: 18, color: '#FFE066' } });
  const prog = await api('GET', `/api/projects/${id}/program`);
  check('program props: every shot, captions, style', prog.shots.length === st.shotPlan.shots.length && prog.captions.length === st.captions.length && prog.subtitleStyle.box === true && prog.durationInFrames === D);
  check('program props use same-origin URLs', JSON.stringify(prog).includes('/api/projects/') && !JSON.stringify(prog).includes('127.0.0.1'));

  const ex = await waitJob((await api('POST', `/api/projects/${id}/roughcut/export`, { quality: 'draft' })).job);
  const mp4 = join(root, ex.artifacts.find((a: string) => a.endsWith('.mp4')));
  check('export follows the edited timeline', Math.abs(ffprobeDuration(mp4) - D / 30) < 0.25, `${ffprobeDuration(mp4).toFixed(2)} s vs ${(D / 30).toFixed(2)} s`);
  // the top band must carry the yellow caption while the first caption shows (the top of the synthetic clip is flat)
  const png = join(root, '08-临时文件与缓存', 'accept_sub.png');
  const capAt = ((st.captions[0].startFrame + st.captions[0].endFrame) / 2 / 30).toFixed(2);
  execFileSync(ffmpegPath(), ['-v', 'error', '-y', '-ss', capAt, '-i', mp4, '-frames:v', '1', '-vf', 'crop=iw:ih*0.2:0:0,scale=320:-2', '-f', 'rawvideo', '-pix_fmt', 'rgb24', png], { windowsHide: true });
  const px = readFileSync(png);
  let yellow = 0;
  for (let i = 0; i < px.length; i += 3) if (px[i] > 150 && px[i + 1] > 130 && px[i + 2] < 120) yellow++;
  check('subtitle style burned in (yellow text at the top)', yellow > 3, `${yellow} yellow px in the top band`);

  // review cut renders the hand-placed shots first, then lays them in
  const pv = await waitJob((await api('POST', `/api/projects/${id}/previews`, {})).job);
  const pvFile = join(root, pv.artifacts.find((a: string) => a.endsWith('.mp4')));
  const manifest = JSON.parse(readFileSync(pvFile.replace(/\.mp4$/, '.json'), 'utf8'));
  check('review cut carries the B-roll shots', manifest.shots.filter((s: any) => s.motion).length === 2, manifest.shots.map((s: any) => `${s.id}${s.motion ? '*' : ''}`).join(' '));
  check('review cut length = edited timeline', Math.abs(ffprobeDuration(pvFile) - D / 30) < 0.25);
  // the B-roll (colour bars) shows at 2 s: strong saturation
  execFileSync(ffmpegPath(), ['-v', 'error', '-y', '-ss', '2.5', '-i', pvFile, '-frames:v', '1', '-vf', 'scale=32:18', '-f', 'rawvideo', '-pix_fmt', 'rgb24', png], { windowsHide: true });
  const bars = readFileSync(png);
  let sat = 0;
  for (let i = 0; i < bars.length; i += 3) sat += Math.max(bars[i], bars[i + 1], bars[i + 2]) - Math.min(bars[i], bars[i + 1], bars[i + 2]);
  check('B-roll picture visible in the review cut', sat / (bars.length / 3) > 90, `mean saturation ${(sat / (bars.length / 3)).toFixed(0)}`);
  check('raw footage untouched', existsSync(join(root, aroll.path)));
} finally {
  await close();
}
console.log(`\n${((Date.now() - t0) / 1000).toFixed(1)}s`);
process.exit(summary() ? 0 : 1);

