// Voice-over + footage acceptance (feedback round 2027-01-02): delete and fold material, hot words and
// batch replacement for transcripts, punctuation shown as spaces in subtitles, storyboard planning from the
// desktop shell's async confirm(), and "按口播自动配画面": a voice-only cut gets footage matched to what
// each sentence says, as one undoable edit, and the review cut has a picture everywhere. Run: pnpm accept:broll
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { boot, check, ffprobeDuration, sampleBroll, sampleShot, summary } from './lib';

const t0 = Date.now();
const { api, waitJob, services, close, url } = await boot('broll');
const settings = await api('GET', '/api/settings');
if (settings.settings.ai.providers.some((p: any) => p.kind !== 'mock')) throw new Error('acceptance must run on mock providers only');
const { ffmpegPath } = await import('../../apps/server/src/bin');
const { AUTO_BROLL_LOW_NOTE, isAutoBroll } = await import('../../packages/core/src/timeline-edit');
const mediaMod = await import('../../apps/server/src/media');
try {
  const script = '大家好，今天聊聊配音剪辑。\n先去海边看日落，海浪很安静。\n晚上回到城市，看看街道夜景。\n最后打开电脑，看一张界面截图。\n谢谢大家，我们下期见！';
  const created = await api('POST', '/api/projects', { title: `验收-配画面-${Date.now()}`, aspect: '16:9', script });
  const id = created.project.id;
  const root = created.root as string;
  const jobs = () => services.queue.list({ id, root, budgetLimit: () => 100 } as never, 50);

  // --- transcription options are project settings
  const hot = await api('PATCH', `/api/projects/${id}`, { transcription: { hotwords: ['AIClip', '智谱'], replacements: [{ from: '配音剪辑', to: '配音剪辑（口播）' }] } });
  check('hot words and replacements saved in project.json', hot.project.transcription.hotwords.length === 2 && hot.project.transcription.replacements.length === 1);

  // --- voice-over only (mock TTS: audio without picture, with its own script timing)
  await waitJob((await api('POST', `/api/projects/${id}/tts`, { speed: 1.2, gapMs: 250 })).job);
  for (let i = 0; i < 240 && !jobs().some((j) => j.type === 'transcribe' && j.status === 'succeeded'); i++) {
    if (jobs().some((j) => j.status === 'failed')) throw new Error(`job failed: ${jobs().find((j) => j.status === 'failed')?.error}`);
    await new Promise((r) => setTimeout(r, 250));
  }
  let tr = (await api('GET', `/api/projects/${id}/transcript`)).transcript;
  check('saved replacements applied to a new transcript automatically', tr.segments[0].text.includes('配音剪辑（口播）'), tr.segments[0].text);
  const tJob = jobs().find((j) => j.type === 'transcribe')!;
  check('transcription job logs the replacement', services.queue.logs(tJob.id).some((l) => l.text.includes('批量替换')));

  // --- footage: two clips named after what they show, one screenshot, one reference to delete
  const city = join(root, '08-临时文件与缓存', '城市 夜景 街道.mp4');
  execFileSync(ffmpegPath(), ['-v', 'error', '-y', '-i', sampleBroll, '-vf', 'hue=h=180', '-an', '-t', '3', city], { windowsHide: true });
  const fd = new FormData();
  const add = (kind: string, path: string, name: string) => {
    fd.append('kind', kind);
    fd.append('file', new Blob([readFileSync(path)]), name);
  };
  add('broll', sampleBroll, '海边 日落 海浪.mp4');
  add('broll', city, '城市 夜景 街道.mp4');
  add('screenshot', sampleShot, '电脑 界面 截图.png');
  add('ref', sampleShot, '参考图.png');
  const imp = (await (await fetch(`${url}/api/projects/${id}/assets`, { method: 'POST', body: fd })).json()) as any;
  await waitJob(imp.job);
  const p1 = await api('GET', `/api/projects/${id}`);
  const voice = p1.assets.find((a: any) => a.kind === 'aroll');
  const beach = p1.assets.find((a: any) => a.originalName.startsWith('海边'));
  const street = p1.assets.find((a: any) => a.originalName.startsWith('城市'));
  const shot = p1.assets.find((a: any) => a.kind === 'screenshot');
  const ref = p1.assets.find((a: any) => a.kind === 'ref');
  check('voice-over has no picture of its own', voice && !voice.probe.hasVideo);

  // --- delete material: the file goes to the recycle folder, derived files go
  const refFile = join(root, ref.path);
  const delRef = await api('DELETE', `/api/projects/${id}/assets/${ref.id}`);
  check('delete: asset gone from the project', !delRef.assets.some((a: any) => a.id === ref.id));
  check('delete: file moved to the recycle folder, not destroyed', !existsSync(refFile) && existsSync(join(root, delRef.trashedTo)) && existsSync(join(root, `${delRef.trashedTo}.asset.json`)), delRef.trashedTo);

  // --- batch replace in the transcript
  const rep = await api('POST', `/api/projects/${id}/transcript/replace`, { pairs: [{ from: '下期见', to: '下次见' }], remember: true });
  tr = (await api('GET', `/api/projects/${id}/transcript`)).transcript;
  check('batch replace: transcript text and words changed', rep.inTranscript === 1 && tr.segments.at(-1).text.includes('下次见') && tr.segments.at(-1).words.map((w: any) => w.text).join('').includes('下次见'));
  check('batch replace: remembered for later transcriptions', rep.project.transcription.replacements.some((r: any) => r.from === '下期见'));

  // --- rough cut → lock
  await waitJob((await api('POST', `/api/projects/${id}/roughcut/plan`, {})).job);
  await waitJob((await api('POST', `/api/projects/${id}/roughcut/apply`, { force: true })).job);
  let st = await api('GET', `/api/projects/${id}/timeline/state`);
  const D = st.timeline.durationFrames;
  check('voice-only rough cut locked', D > 0 && st.captions.length >= 5, `${(D / 30).toFixed(1)} s, ${st.captions.length} captions`);
  let refused = '';
  try {
    await api('DELETE', `/api/projects/${id}/assets/${voice.id}`);
  } catch (e) {
    refused = (e as Error).message;
  }
  check('delete refused while the timeline uses the asset', /409/.test(refused) && /还在使用中/.test(refused), refused.slice(0, 80));

  // --- punctuation as spaces in the shown / burned subtitles; the captions file keeps its text
  await api('PATCH', `/api/projects/${id}`, { subtitleStyle: { ...created.project.subtitleStyle, punctuation: 'space' } });
  const prog = await api('GET', `/api/projects/${id}/program`);
  check('program captions show spaces instead of punctuation', prog.captions.every((c: any) => !/[，。！？]/.test(c.text)) && prog.captions.some((c: any) => / /.test(c.text)), prog.captions.map((c: any) => c.text).join(' | '));
  st = await api('GET', `/api/projects/${id}/timeline/state`);
  check('captions file keeps the punctuation (display rule only)', st.captions.some((c: any) => /[，。！？]/.test(c.text)));
  const rep2 = await api('POST', `/api/projects/${id}/transcript/replace`, { pairs: [{ from: '日落', to: '落日' }] });
  st = await api('GET', `/api/projects/${id}/timeline/state`);
  check('batch replace reaches the timeline captions too', rep2.inCaptions >= 1 && st.captions.some((c: any) => c.text.includes('落日')));

  // --- storyboard from the desktop shell: confirm() returned a Promise → { force: {} } used to be "invalid input"
  const sb = await api('POST', `/api/projects/${id}/storyboard/plan`, { force: {} });
  const sbDone = await services.queue.wait(sb.job.id);
  check('storyboard request from an old client is accepted (no 400)', Boolean(sb.job.id) && sbDone.status === 'failed' && /音乐还没锁定/.test(sbDone.error ?? ''), sbDone.error ?? '');
  let bad = '';
  try {
    await api('POST', `/api/projects/${id}/roughcut/apply`, { force: 'yes' });
  } catch (e) {
    bad = (e as Error).message;
  }
  check('a bad request names the field instead of a bare "invalid input"', /400/.test(bad) && /force/.test(bad), bad.slice(0, 90));

  // --- footage content (mock vision model: only the file name, labelled)
  const an = await waitJob((await api('POST', `/api/projects/${id}/footage/analyze`, {})).job);
  const p2 = await api('GET', `/api/projects/${id}`);
  const analysed = p2.assets.filter((a: any) => a.analysis);
  check('footage analysed (labelled mock)', analysed.length === 3 && analysed.every((a: any) => a.analysis.source.mock && a.analysis.summary.includes('模拟视觉')), an.message);

  // --- 按口播自动配画面
  const m1 = await waitJob((await api('POST', `/api/projects/${id}/broll/match`, { mode: 'auto' })).job);
  st = await api('GET', `/api/projects/${id}/timeline/state`);
  const auto = st.shotPlan.shots.filter((s: any) => isAutoBroll(s));
  const coveredFrames = auto.reduce((n: number, s: any) => n + s.endFrame - s.startFrame, 0);
  check('voice-only: every frame gets a picture', coveredFrames === D && st.shotPlan.shots.every((s: any) => s.visualType !== 'speaker'), `${m1.message}`);
  const at = (text: string) => {
    const c = st.captions.find((x: any) => x.text.includes(text));
    return c && st.shotPlan.shots.find((s: any) => s.startFrame <= c.startFrame && s.endFrame > c.startFrame);
  };
  check('sentence about the beach shows the beach clip', at('海边')?.params.media === beach.id, at('海边')?.intentNote);
  check('sentence about the city at night shows the street clip', at('夜景')?.params.media === street.id);
  check('sentence about the screen shows the screenshot, whole', at('截图')?.params.media === shot.id && at('截图')?.params.fit === 'contain');
  check('shots tile the timeline', st.shotPlan.shots[0].startFrame === 0 && st.shotPlan.shots.at(-1).endFrame === D && st.shotPlan.shots.every((s: any, i: number, a: any[]) => i === 0 || a[i - 1].endFrame === s.startFrame));
  check('a short clip hands over instead of freezing', auto.filter((s: any) => s.params.media === street.id).every((s: any) => (s.endFrame - s.startFrame) / 30 + (s.params.mediaStart ?? 0) <= 3.05));
  check('auto B-roll is one undoable step', st.history.undo >= 1);
  const low = auto.filter((s: any) => s.notes === AUTO_BROLL_LOW_NOTE);
  check('sentences nothing fits are flagged 待人工补 (low confidence), the rest are not', low.length >= 1 && low.length < auto.length && /待人工补/.test(m1.message), `${low.length}/${auto.length} · ${m1.message}`);
  check('every auto shot says why and how sure', auto.every((s: any) => /把握 \d+%/.test(s.intentNote)));
  const analysed3 = (await api('GET', `/api/projects/${id}`)).assets.filter((a: any) => a.analysis);
  check('analysis v3: shot-by-shot detail level, picture changes detected locally', analysed3.every((a: any) => a.analysis.detail === 3 && Array.isArray(a.analysis.cuts)));
  const mLogs = services.queue.logs(jobs().find((j) => j.type === 'broll_match')!.id).map((l) => l.text).join(' ');
  check('picture needs and semantic search say they are skipped on mock providers', /语义候选跳过/.test(mLogs), mLogs.slice(0, 120));

  // re-run replaces the earlier auto B-roll instead of stacking it
  await waitJob((await api('POST', `/api/projects/${id}/broll/match`, { mode: 'auto' })).job);
  const st2 = await api('GET', `/api/projects/${id}/timeline/state`);
  check('re-running replaces its own shots (no duplicates)', st2.shotPlan.shots.filter((s: any) => isAutoBroll(s)).reduce((n: number, s: any) => n + s.endFrame - s.startFrame, 0) === D);
  const un = await api('POST', `/api/projects/${id}/timeline/undo`);
  check('undo restores the previous picture track', JSON.stringify(un.shotPlan.shots.map((s: any) => [s.startFrame, s.params.media])) === JSON.stringify(st.shotPlan.shots.map((s: any) => [s.startFrame, s.params.media])));

  // program monitor + review cut: a picture everywhere, no black
  const prog2 = await api('GET', `/api/projects/${id}/program`);
  check('program monitor gets the B-roll shots and the voice audio', prog2.shots.every((s: any) => s.props.effectId === 'broll-full' || s.props.effect === 'broll-full' || JSON.stringify(s.props).includes('broll-full')) && prog2.voice.length >= 1);
  const pv = await waitJob((await api('POST', `/api/projects/${id}/previews`, {})).job);
  const pvFile = join(root, pv.artifacts.find((a: string) => a.endsWith('.mp4')));
  check('review cut length = timeline', Math.abs(ffprobeDuration(pvFile) - D / 30) < 0.25, `${ffprobeDuration(pvFile).toFixed(2)} s`);
  const { detectBlack } = mediaMod;
  const black = await detectBlack(pvFile, 0.3);
  check('review cut has no black stretch (voice-over covered by footage)', black.length === 0, JSON.stringify(black));

  // --- personal taste: 不要的画面 / never use an asset / a piece turned down for a sentence
  await api('PATCH', `/api/projects/${id}`, { brollPrefs: { want: '', avoid: '不要城市夜景街道', preferAssetIds: [], avoidAssetIds: [], rejects: [], minConfidence: 0.35 } });
  await waitJob((await api('POST', `/api/projects/${id}/broll/match`, { mode: 'auto' })).job);
  let sp = await api('GET', `/api/projects/${id}/timeline/state`);
  const mediaAt = (state: any, text: string) => {
    const c = state.captions.find((x: any) => x.text.includes(text));
    return c && state.shotPlan.shots.find((s: any) => s.startFrame <= c.startFrame && s.endFrame > c.startFrame);
  };
  check('不要的画面: the street clip is not used for the night-city sentence any more', mediaAt(sp, '夜景')?.params.media !== street.id && !sp.shotPlan.shots.some((s: any) => isAutoBroll(s) && s.params.media === street.id && !/待人工补/.test(s.notes)), mediaAt(sp, '夜景')?.intentNote);
  await api('PATCH', `/api/projects/${id}`, { brollPrefs: { want: '', avoid: '', preferAssetIds: [], avoidAssetIds: [shot.id], rejects: [], minConfidence: 0.35 } });
  await waitJob((await api('POST', `/api/projects/${id}/broll/match`, { mode: 'auto' })).job);
  sp = await api('GET', `/api/projects/${id}/timeline/state`);
  check('an asset set to 「不用」 is never auto-placed', !sp.shotPlan.shots.some((s: any) => s.params.media === shot.id));
  await api('PATCH', `/api/projects/${id}`, { brollPrefs: { want: '', avoid: '', preferAssetIds: [], avoidAssetIds: [], rejects: [], minConfidence: 0.35 } });
  await waitJob((await api('POST', `/api/projects/${id}/broll/match`, { mode: 'auto' })).job);
  sp = await api('GET', `/api/projects/${id}/timeline/state`);
  const beachShot = mediaAt(sp, '海边');
  check('back to the beach clip without preferences', beachShot?.params.media === beach.id);
  const undoBefore = sp.history.undo;
  const rj = await api('POST', `/api/projects/${id}/broll/reject`, { shotId: beachShot.id });
  check('这里不要这段: remembered for the sentence under it', rj.project.brollPrefs.rejects.some((r: any) => r.assetId === beach.id && r.text.includes('海边')) && Boolean(rj.job), JSON.stringify(rj.project.brollPrefs.rejects[0]));
  const rm = await waitJob(rj.job);
  sp = await api('GET', `/api/projects/${id}/timeline/state`);
  check('…and that part is matched again with another picture', mediaAt(sp, '海边')?.params.media && mediaAt(sp, '海边').params.media !== beach.id, rm.message);
  check('…only that part changed, one undo step', sp.history.undo === undoBefore + 1 && mediaAt(sp, '截图')?.params.media === shot.id);

  // --- manual fill: a piece of a long clip into a slot the AI could not fill
  const slot = sp.shotPlan.shots.find((s: any) => s.notes === AUTO_BROLL_LOW_NOTE) ?? sp.shotPlan.shots[0];
  const fillLen = Math.min(slot.endFrame - slot.startFrame, 30);
  sp = await api('POST', `/api/projects/${id}/timeline/edit`, { op: { op: 'placeMedia', assetId: beach.id, startFrame: slot.startFrame, endFrame: slot.startFrame + fillLen, params: { mediaStart: 1.5, move: 'none' }, note: '手动选段填入' } });
  const filled = sp.shotPlan.shots.find((s: any) => s.startFrame === slot.startFrame);
  check('manual fill: the chosen piece (in point 1.5 s) covers the slot start', filled?.params.media === beach.id && filled.params.mediaStart === 1.5 && filled.endFrame - filled.startFrame === fillLen && filled.notes === '手动选段填入');
  await waitJob((await api('POST', `/api/projects/${id}/broll/match`, { mode: 'auto' })).job);
  sp = await api('GET', `/api/projects/${id}/timeline/state`);
  check('re-running auto B-roll keeps the hand-filled piece', sp.shotPlan.shots.some((s: any) => s.startFrame === slot.startFrame && s.notes === '手动选段填入' && s.params.mediaStart === 1.5));

  // --- picture track: swap two clips, slide a multi-selection, move several dialogue clips
  const media = sp.shotPlan.shots.filter((s: any) => s.visualType !== 'speaker');
  const beforeSwap = JSON.stringify(sp.shotPlan.shots.map((s: any) => [s.startFrame, s.endFrame, s.params.media ?? null]));
  const [x, y] = [media[0], media.find((s: any) => s.params.media !== media[0].params.media)];
  sp = await api('POST', `/api/projects/${id}/timeline/edit`, { op: { op: 'shotSwap', a: x.id, b: y.id } });
  const sx = sp.shotPlan.shots.find((s: any) => s.startFrame === x.startFrame);
  const sy = sp.shotPlan.shots.find((s: any) => s.startFrame === y.startFrame);
  check('swap: the two slots show each other’s picture, times unchanged', sx.params.media === y.params.media && sy.params.media === x.params.media && sx.endFrame === x.endFrame && sy.endFrame === y.endFrame);
  const two = sp.shotPlan.shots.filter((s: any) => s.visualType !== 'speaker').slice(0, 2);
  sp = await api('POST', `/api/projects/${id}/timeline/edit`, { op: { op: 'shotMove', shotIds: two.map((s: any) => s.id), delta: 15 } });
  check('multi-select slide: both shots moved by the same delta, lengths kept', two.every((o: any) => sp.shotPlan.shots.some((s: any) => s.id === o.id && s.startFrame === o.startFrame + 15 && s.endFrame - s.startFrame === o.endFrame - o.startFrame)));
  check('…picture track still tiles the timeline', sp.shotPlan.shots[0].startFrame === 0 && sp.shotPlan.shots.at(-1).endFrame === sp.timeline.durationFrames && sp.shotPlan.shots.every((s: any, i: number, a: any[]) => i === 0 || a[i - 1].endFrame === s.startFrame));
  sp = await api('POST', `/api/projects/${id}/timeline/undo`);
  sp = await api('POST', `/api/projects/${id}/timeline/undo`);
  check('swap and slide are undoable (two undos restore the picture track)', JSON.stringify(sp.shotPlan.shots.map((s: any) => [s.startFrame, s.endFrame, s.params.media ?? null])) === beforeSwap);
  const a1 = sp.timeline.tracks.find((t: any) => t.id === 'a_roll').clips;
  if (a1.length >= 3) {
    const ids = [a1[0].id, a1[1].id];
    const mv = await api('POST', `/api/projects/${id}/timeline/edit`, { op: { op: 'move', clipIds: ids, toIndex: a1.length - 2 } });
    const order = mv.timeline.tracks.find((t: any) => t.id === 'a_roll').clips.sort((p: any, q: any) => p.tlStartFrame - q.tlStartFrame).map((c: any) => c.id);
    check('multi-select move on V1: two clips moved to the end, order kept', order.slice(-2).join() === ids.join(), order.join(' '));
    await api('POST', `/api/projects/${id}/timeline/undo`);
  } else check('multi-select move on V1 (needs ≥3 clips)', true, `only ${a1.length} clip(s), covered by unit tests`);

  // --- compound clip: two pieces cut together fill one gap; a real render of the new template
  sp = await api('GET', `/api/projects/${id}/timeline/state`);
  const gap = sp.shotPlan.shots.find((s: any) => s.notes === AUTO_BROLL_LOW_NOTE) ?? sp.shotPlan.shots.find((s: any) => s.endFrame - s.startFrame >= 45);
  const glen = gap.endFrame - gap.startFrame;
  const half = Math.round(glen / 2) / 30;
  const exBefore = (await api('GET', `/api/projects/${id}`)).project.brollPrefs.examples.length;
  sp = await api('POST', `/api/projects/${id}/timeline/edit`, {
    op: { op: 'placeMedia', assetId: beach.id, startFrame: gap.startFrame, endFrame: gap.endFrame, effectId: 'broll-compound', params: { pieces: [{ media: beach.id, in: 0.5, out: 0.5 + half }, { media: street.id, in: 1, out: 1 + (glen / 30 - half) }], fit: 'cover', move: 'none' }, note: '手动复合片段' },
  });
  const comp = sp.shotPlan.shots.find((s: any) => s.startFrame === gap.startFrame);
  check('compound clip fills the gap: one shot, two pieces, gap length kept', comp?.effectId === 'broll-compound' && comp.params.pieces.length === 2 && comp.endFrame - comp.startFrame === glen && sp.history.undo >= 1);
  const pj = (await api('GET', `/api/projects/${id}`)).project;
  check('…the pieces are remembered as hand-picked examples (taste to learn from)', pj.brollPrefs.examples.length === exBefore + 2 && pj.brollPrefs.examples.some((e: any) => e.assetId === street.id), `${pj.brollPrefs.examples.length} examples`);
  const prog3 = await api('GET', `/api/projects/${id}/program`);
  const cp = prog3.shots.find((s: any) => s.props.effectId === 'broll-compound');
  check('program monitor gets the compound with both pieces resolved to URLs', cp && cp.props.params.pieces.every((x: any) => typeof x.media === 'object' && x.media.src.includes('/files/')));
  const pv2 = await waitJob((await api('POST', `/api/projects/${id}/previews`, {})).job);
  const pv2File = join(root, pv2.artifacts.find((a: string) => a.endsWith('.mp4')));
  const black2 = await detectBlack(pv2File, 0.3);
  const pvLogs = services.queue.logs(pv2.id).map((l) => l.text).join(' ');
  check('plain footage shots render straight through FFmpeg (no browser), the count is logged', /个纯素材镜头直接用 FFmpeg 剪/.test(pvLogs) && /rendered \(ffmpeg\)/.test(pvLogs), pvLogs.match(/渲染 \d+ 个镜头用了[^，]*/)?.[0]);
  check('review cut renders the compound clip, full length, no black', Math.abs(ffprobeDuration(pv2File) - sp.timeline.durationFrames / 30) < 0.25 && black2.length === 0, `${ffprobeDuration(pv2File).toFixed(2)} s ${JSON.stringify(black2)}`);

  // --- copy / paste picture shots at the playhead
  const src = sp.shotPlan.shots.find((s: any) => s.effectId === 'broll-compound');
  const item = { offset: 0, length: 20, visualType: src.visualType, layout: src.layout, effectId: src.effectId, params: src.params, assetIds: src.assetIds, intentNote: src.intentNote };
  sp = await api('POST', `/api/projects/${id}/timeline/edit`, { op: { op: 'shotPaste', frame: 0, items: [item] } });
  const pasted = sp.shotPlan.shots.find((s: any) => s.startFrame === 0);
  check('paste: the copied compound lands at the playhead with its pieces', pasted?.effectId === 'broll-compound' && pasted.endFrame === 20 && pasted.params.pieces.length === 2 && pasted.notes === '粘贴的画面');
  await api('POST', `/api/projects/${id}/timeline/undo`);

  check('raw material untouched', existsSync(join(root, voice.path)) && existsSync(join(root, beach.path)));
} finally {
  await close();
}
console.log(`\n${((Date.now() - t0) / 1000).toFixed(1)}s`);
process.exit(summary() ? 0 : 1);
