// Motion toolkit acceptance: picture-in-picture, art text, keyframe layers, code animation, path annotation,
// split screen, lower third, universal keyframes and transitions. Each effect is rendered for real (Remotion) and
// measured: the motion layer is rendered alone on a transparent background and its bounding box, movement over
// time, colour content and transition progress are checked. Nothing here is judged by eye.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { boot, check, ffprobeDuration, sampleBroll, sampleShot, sampleVideo, summary } from './lib';

type Box = { x: number; y: number; w: number; h: number; cx: number; cy: number; sat: number };
const t0 = Date.now();
const { api, waitJob, close, services } = await boot('motion');
try {
  if (!existsSync(sampleBroll) || !existsSync(sampleShot)) throw new Error('missing broll-test.mp4 / screenshot-test.png; run node scripts/make-samples.mjs');
  const { bundleProject, renderShot } = await import('../../apps/server/src/render');
  const { readRgba, alphaBox, grabFrame } = await import('../../apps/server/src/media');
  const { shotProps } = await import('../../apps/server/src/workflows/motion');
  const { loadShotPlan } = await import('../../apps/server/src/workflows/storyboard');
  const { readTimeline } = await import('../../apps/server/src/workflows/roughcut');

  const c = await api('POST', '/api/projects', { title: `验收-动效工具箱-${Date.now()}`, aspect: '16:9' });
  const id = c.project.id;
  const root = c.root as string;
  const h = services.projects.get(id);
  const NEW = ['picture-in-picture', 'art-title', 'motion-layers', 'code-canvas', 'path-draw', 'split-screen', 'lower-third'];
  check('15 effect templates seeded (7 new)', NEW.every((e) => existsSync(join(root, '06-动效工程/remotion/src/effects', e, 'manifest.json'))));

  await waitJob((await api('POST', `/api/projects/${id}/assets/import-paths`, { paths: [sampleVideo], kind: 'aroll' })).job);
  const broll = (await api('POST', `/api/projects/${id}/assets/import-paths`, { paths: [sampleBroll], kind: 'broll' })) as any;
  await waitJob(broll.job);
  const shotImg = (await api('POST', `/api/projects/${id}/assets/import-paths`, { paths: [sampleShot], kind: 'screenshot' })) as any;
  if (shotImg.job) await waitJob(shotImg.job);
  const brollId = broll.imported[0].asset.id as string;
  const imgId = shotImg.imported[0].asset.id as string;
  await waitJob((await api('POST', `/api/projects/${id}/transcribe`)).job);
  await waitJob((await api('POST', `/api/projects/${id}/roughcut/plan`, {})).job);
  await api('PUT', `/api/projects/${id}/roughcut`, { bulk: { colors: ['red'], decision: 'accepted' } });
  await api('PUT', `/api/projects/${id}/roughcut`, { bulk: { colors: ['yellow'], decision: 'rejected' } });
  await waitJob((await api('POST', `/api/projects/${id}/roughcut/apply`, {})).job);
  await waitJob((await api('POST', `/api/projects/${id}/storyboard/plan`, { force: true })).job);

  let d = await api('GET', `/api/projects/${id}/director`);
  check('dictionary lists the new templates with labels and presets', NEW.every((e) => d.effects.some((x: any) => x.id === e && x.presets.length > 0 && Object.values(x.paramsSchema).every((p: any) => p.label))));
  // the shots used below: the longest ones after the opening
  const pool = [...d.shotPlan.shots].filter((x: any) => x.id !== 'S01').sort((a: any, b: any) => b.endFrame - b.startFrame - (a.endFrame - a.startFrame));
  const A = pool[0].id as string;
  const B = pool[1].id as string;

  const serveUrl = await bundleProject(root);
  const frames = join(root, '08-临时文件');
  let n = 0;
  /** Render the motion layer alone at fraction f of the shot and measure it. */
  const layer = async (shotId: string, f: number): Promise<Box | null> => {
    const tl = readTimeline(h)!;
    const sh = loadShotPlan(h)!.shots.find((x) => x.id === shotId)!;
    const props = { ...shotProps(services, h, tl, sh, 'proxy', 0), qaLayer: true };
    const out = join(frames, `accept_layer_${++n}.png`);
    await renderShot({ serveUrl, props, stills: [{ frame: Math.min(props.durationInFrames - 1, Math.round(props.durationInFrames * f)), out }], stillFormat: 'png', scale: 0.25 });
    const img = await readRgba(out);
    const b = alphaBox(img);
    if (!b) return null;
    // mean saturation of opaque pixels inside the box (colourful material vs grey placeholder)
    let sat = 0;
    let cnt = 0;
    for (let y = b.y; y < b.y + b.h; y += 2)
      for (let x = b.x; x < b.x + b.w; x += 2) {
        const i = (y * img.width + x) * 4;
        if (img.data[i + 3] < 200) continue;
        const r = img.data[i], g = img.data[i + 1], bl = img.data[i + 2];
        const mx = Math.max(r, g, bl), mn = Math.min(r, g, bl);
        sat += mx ? (mx - mn) / mx : 0;
        cnt++;
      }
    const w = b.w / img.width, hh = b.h / img.height, x = b.x / img.width, y = b.y / img.height;
    return { x, y, w, h: hh, cx: x + w / 2, cy: y + hh / 2, sat: cnt ? sat / cnt : 0 };
  };
  const set = (shotId: string, body: object) => api('PATCH', `/api/projects/${id}/shots/${shotId}`, body);
  const fmt = (b: Box | null) => (b ? `x${b.x.toFixed(2)} y${b.y.toFixed(2)} ${b.w.toFixed(2)}×${b.h.toFixed(2)} sat${b.sat.toFixed(2)}` : 'none');
  /** Mean luminance of a frame of a rendered preview. */
  const luma = async (file: string, sec: number) => {
    const out = join(frames, `accept_frame_${++n}.png`);
    await grabFrame(file, sec, out, 320);
    const img = await readRgba(out);
    let s = 0;
    for (let i = 0; i < img.data.length; i += 4) s += 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2];
    return { mean: s / (img.data.length / 4), img };
  };

  // --- validation: a bad option is refused where it is typed
  let refused = '';
  try {
    await set(A, { effectId: 'picture-in-picture', params: { corner: 'middle' } });
  } catch (e) {
    refused = (e as Error).message;
  }
  check('bad parameter refused with a readable message', /400/.test(refused) && /画中画/.test(refused), refused.slice(0, 80));

  // --- picture in picture: material window in the top-right, showing the B-roll (colourful test pattern)
  await set(A, { effectId: 'picture-in-picture', layout: 'overlay', params: { media: brollId, mode: 'inset', corner: 'tr', size: 0.38 } });
  const pip = await layer(A, 0.5);
  check('画中画: window sits top-right at the requested size', !!pip && pip.cx > 0.6 && pip.cy < 0.45 && Math.abs(pip.w - 0.38) < 0.05, fmt(pip));
  check('画中画: window shows the B-roll video, not a placeholder', !!pip && pip.sat > 0.35, fmt(pip));
  await set(A, { params: { media: imgId, mode: 'speaker-corner', corner: 'br', size: 0.28 } });
  const pip2 = await layer(A, 0.5);
  check('画中画 (reverse): screenshot fills the frame, speaker moves to a window', !!pip2 && pip2.w > 0.95 && pip2.h > 0.95, fmt(pip2));
  const props = (await api('GET', `/api/projects/${id}/shots/${A}/props`)).props;
  check('live-preview props use same-origin URLs and carry no token', JSON.stringify(props).includes('/api/projects/') && !/[?&]k=|127\.0\.0\.1/.test(JSON.stringify(props)));

  // render the PiP shot for real (video material fetched over HTTP by the renderer)
  await set(A, { params: { media: brollId, mode: 'inset', corner: 'tr', size: 0.38, label: '产品界面' } });
  await waitJob((await api('POST', `/api/projects/${id}/shots/${A}/generate`, {})).job);
  d = await api('GET', `/api/projects/${id}/director`);
  const pipShot = d.shotPlan.shots.find((x: any) => x.id === A);
  const pipMp4 = join(root, pipShot.preview.path);
  check('画中画 preview renders with the B-roll inside', existsSync(pipMp4) && Math.abs(ffprobeDuration(pipMp4) - (pipShot.endFrame - pipShot.startFrame) / 30) < 0.15);

  // --- art text: every style renders visibly, centred
  const styles = ['stroke', 'shadow-3d', 'duo', 'handwrite', 'stamp', 'block', 'gradient'];
  const arts: string[] = [];
  for (const style of styles) {
    await set(B, { effectId: 'art-title', layout: 'overlay', params: { text: '艺术字测试', style, animation: 'rise' } });
    const b = await layer(B, 0.6);
    arts.push(`${style}:${b ? 'ok' : 'none'}`);
    if (!b || Math.abs(b.cx - 0.5) > 0.06) arts.push(`✗${fmt(b)}`);
  }
  check('艺术字: all 7 styles render, centred', !arts.some((x) => x.includes('none') || x.startsWith('✗')), arts.join(' '));

  // --- keyframe layers: a text layer flies in from the left
  await set(B, { effectId: 'motion-layers', params: { layers: [{ type: 'text', text: '飞入', x: 0.5, y: 0.5, keyframes: [{ at: 0, x: -0.4, opacity: 1 }, { at: 0.5, x: 0 }], ease: 'linear' }] } });
  const k0 = await layer(B, 0.05);
  const k1 = await layer(B, 0.6);
  check('关键帧图层: layer moves along its keyframes (left → centre)', !!k0 && !!k1 && k1.cx - k0.cx > 0.2 && Math.abs(k1.cx - 0.5) < 0.05, `${fmt(k0)} → ${fmt(k1)}`);
  await set(B, { params: { layers: [{ type: 'image', media: imgId, x: 0.3, y: 0.5, w: 0.3, h: 0.3 }, { type: 'shape', shape: 'arrow', x: 0.7, y: 0.5, w: 0.2, h: 0.08 }] } });
  const k2 = await layer(B, 0.5);
  check('关键帧图层: image + shape layers placed where asked', !!k2 && k2.x < 0.2 && k2.x + k2.w > 0.75, fmt(k2));

  // --- universal keyframes on any template (_keyframes) + layout nudges
  await set(B, { effectId: 'lower-third', params: { name: '张三', title: '产品经理', _keyframes: [{ at: 0, y: 0.3, opacity: 1 }, { at: 0.5, y: 0 }], _ease: 'linear' } });
  const u0 = await layer(B, 0.05);
  const u1 = await layer(B, 0.7);
  check('通用关键帧: any template can move (lower third rises into place)', !!u0 && !!u1 && u0.cy - u1.cy > 0.15, `${fmt(u0)} → ${fmt(u1)}`);
  check('人名条: rests bottom-left inside the safe area', !!u1 && u1.cx < 0.5 && u1.cy > 0.6 && u1.x >= 0.055 && u1.y + u1.h <= 0.925, fmt(u1));

  // --- path annotation: circle drawn around a point, growing as it draws
  await set(B, { effectId: 'path-draw', params: { shape: 'circle', x: 0.72, y: 0.35, w: 0.22, h: 0.3, drawSec: 1 } });
  const p0 = await layer(B, 0.04);
  const p1 = await layer(B, 0.8);
  check('线条圈注: circle lands on the target point', !!p1 && Math.abs(p1.cx - 0.72) < 0.04 && Math.abs(p1.cy - 0.35) < 0.05, fmt(p1));
  check('线条圈注: stroke draws itself over time', !p0 || p0.w * p0.h < p1!.w * p1!.h * 0.8, `${fmt(p0)} → ${fmt(p1)}`);

  // --- transitions: layer wipe grows; a cut effect (flash) brightens the first frames of the render
  await set(B, { effectId: 'art-title', params: { text: '转场测试', style: 'block' }, transitionIn: { type: 'wipe', durationFrames: 20 }, transitionOut: { type: 'cut', durationFrames: 0 } });
  const w0 = await layer(B, 0.02);
  const w1 = await layer(B, 0.5);
  check('转场（擦除）: layer is revealed progressively', !w0 || w0.w < w1!.w * 0.75, `${fmt(w0)} → ${fmt(w1)}`);
  await set(B, { effectId: 'code-canvas', layout: 'fullframe', params: { preset: 'grid-wave', title: '' }, transitionIn: { type: 'flash', durationFrames: 12 } });
  await waitJob((await api('POST', `/api/projects/${id}/shots/${B}/generate`, {})).job);
  d = await api('GET', `/api/projects/${id}/director`);
  const cc = d.shotPlan.shots.find((x: any) => x.id === B);
  const ccMp4 = join(root, cc.preview.path);
  const f0 = await luma(ccMp4, 0.05);
  const f1 = await luma(ccMp4, 1.2);
  const f2 = await luma(ccMp4, 1.8);
  check('转场（闪白）: first frames flash white, then settle', f0.mean > f1.mean + 60, `luma ${f0.mean.toFixed(0)} → ${f1.mean.toFixed(0)}`);
  let diff = 0;
  for (let i = 0; i < f1.img.data.length; i += 4) diff += Math.abs(f1.img.data[i] - f2.img.data[i]);
  diff /= f1.img.data.length / 4;
  check('代码动画: generated pattern animates with no footage', f1.mean > 8 && diff > 2, `luma ${f1.mean.toFixed(0)}, frame diff ${diff.toFixed(1)}`);

  // --- split screen renders both materials
  const C = pool[2].id as string;
  await set(C, { effectId: 'split-screen', layout: 'fullframe', params: { left: brollId, right: imgId, leftLabel: '之前', rightLabel: '之后' } });
  const sp = await layer(C, 0.6);
  check('分屏对比: fills the frame with both materials', !!sp && sp.w > 0.95 && sp.sat > 0.3, fmt(sp));
  await waitJob((await api('POST', `/api/projects/${id}/shots/${C}/generate`, {})).job);

  // --- all of it assembles into the full review cut
  const pv = await waitJob((await api('POST', `/api/projects/${id}/previews`, {})).job);
  d = await api('GET', `/api/projects/${id}/director`);
  check('new effects composite into the full preview', /preview_v\d+\.mp4/.test(JSON.stringify(pv.result ?? pv.message ?? '')) || existsSync(join(root, '09-预览与审片/full_preview')), pv.message);

  console.log(`\nproject: ${root}\nelapsed: ${((Date.now() - t0) / 1000).toFixed(0)} s`);
} finally {
  await close();
}
process.exit(summary() ? 0 : 1);
