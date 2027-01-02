// storyboard: split the locked rough cut into shots by the 7 intents → shot_plan.json (plan only, no rendering).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  advanceStage,
  CaptionsFileSchema,
  DIRS,
  EffectManifestSchema,
  FILES,
  findNumbers,
  INTENTS,
  secToFrame,
  ShotPlanSchema,
  type EffectManifest,
  type Shot,
  type ShotPlan,
} from '@aiclip/core';
import type { JobContext } from '../jobs';
import { nowIso, readJsonIf, writeJsonVersioned } from '../fsutil';
import type { ProjectHandle } from '../projects';
import { motionRoot } from '../render';
import { highlightIndex, loadMusic, sentencesFrom, type Sentence } from './music';
import { readTimeline } from './roughcut';
import { gateway, type Services } from './services';

export function loadEffects(projectRoot: string): EffectManifest[] {
  const dir = join(motionRoot(projectRoot), 'src', 'effects');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(dir, d.name, 'manifest.json')))
    .map((d) => EffectManifestSchema.parse(JSON.parse(readFileSync(join(dir, d.name, 'manifest.json'), 'utf8'))));
}

export const loadShotPlan = (h: ProjectHandle): ShotPlan | null => readJsonIf(join(h.root, FILES.shotPlan), ShotPlanSchema);

const strip = (t: string) => t.replace(/[。！？!?，,、]+$/g, '');
const GENERIC_ACCEPT = ['文字在安全区内', '不遮挡人脸和字幕', '开头结尾干净硬切'];

// Lenient on purpose: real models write `"effectId": null`, leave out empty fields or invent an intent.
// One sloppy field must not fail the whole storyboard; unknown values fall back to "keep the speaker".
const DecisionSchema = z.object({
  shots: z.array(
    z.object({
      segmentId: z.coerce.string(),
      intent: z.enum(INTENTS).catch('continue'),
      intentNote: z.string().nullish().transform((v) => v ?? ''),
      visualType: z.enum(['speaker', 'broll', 'motion', 'chart', 'screenshot', 'ai-visual']).catch('speaker'),
      layout: z.enum(['overlay', 'fullframe']).catch('overlay'),
      effectId: z.string().nullish().transform((v) => v || undefined),
      params: z.record(z.string(), z.unknown()).nullish().catch({}).transform((v) => v ?? {}),
      acceptance: z.array(z.string()).nullish().catch([]).transform((v) => v ?? []),
    }),
  ),
});
type Decision = Omit<z.infer<typeof DecisionSchema>['shots'][number], 'effectId'> & { effectId?: string };

/** Rule-based storyboard (mock provider): most shots keep the speaker; 2–4 signature motion shots. */
export function heuristicStoryboard(sentences: Sentence[], effects: EffectManifest[], materials: string[] = []): Decision[] {
  const has = (id: string) => effects.some((e) => e.id === id);
  let nextMaterial = 0;
  const hi = highlightIndex(sentences);
  const decisions: (Decision & { priority: number })[] = sentences.map((s, i) => {
    const text = strip(s.text);
    const nums = findNumbers(text);
    const base = { segmentId: s.segmentId, params: {}, acceptance: [] as string[], priority: 0 };
    const intro = text.match(/我(?:是|叫)([\u4e00-\u9fa5]{2,3}?|[A-Za-z]{2,12})(?=[，,。\s]|做|在|来自|今天|$)/);
    if (intro && i <= 2 && has('lower-third')) {
      return { ...base, priority: 2, intent: 'roles', intentNote: '自我介绍，用人名条告诉观众是谁在说话', visualType: 'motion', layout: 'overlay', effectId: 'lower-third', params: { name: intro[1], title: '', style: 'bar' }, acceptance: ['人名条在下三分之一，不压字幕', ...GENERIC_ACCEPT] };
    }
    if (i === 0 || /感谢|谢谢|再见|下期/.test(text)) return { ...base, intent: 'emotion', intentNote: i === 0 ? '开场打招呼，保持人物出镜建立信任' : '收尾致谢，保持人物出镜', visualType: 'speaker', layout: 'overlay' };
    if (nums.length >= 3 && has('chart-build')) {
      return { ...base, priority: 3, intent: 'compare', intentNote: '多组数据对比，用图表让差异一眼可见', visualType: 'chart', layout: 'fullframe', effectId: 'chart-build', params: { title: text.slice(0, 14), labels: nums.map((n) => n.raw), values: nums.map((n) => n.value), unit: nums[0].unit }, acceptance: ['柱子高度与数值成比例', ...GENERIC_ACCEPT] };
    }
    if (nums.length && has('count-up')) {
      const last = nums[nums.length - 1];
      const first = nums.length > 1 ? nums[0] : undefined;
      const label = text.slice(0, Math.max(2, Math.min(nums[0].index, 12))).replace(/^(数据显示|结果|其实)[，,]?/, '').replace(/[从由是的比，,]+$/, '') || '结果';
      return {
        ...base,
        priority: i === hi ? 4 : 2,
        intent: 'belief',
        intentNote: '用具体数字让人相信结果',
        visualType: 'motion',
        layout: 'overlay',
        effectId: 'count-up',
        params: { to: last.value, unit: last.unit, label, ...(first && first.unit === last.unit ? { compareFrom: first.value, from: first.value } : { from: 0 }) },
        acceptance: ['数字最终停在正确的值', '卡片不挡脸', ...GENERIC_ACCEPT.slice(0, 1)],
      };
    }
    if (/因为|所以|导致|于是|因此/.test(text) && has('floating-cards')) {
      const parts = text.split(/[，,；;]|所以|因此|于是/).map((x) => x.trim()).filter(Boolean).slice(0, 3);
      return { ...base, priority: 2, intent: 'causality', intentNote: '把原因和结果拆成卡片，帮观众看懂因果', visualType: 'motion', layout: 'overlay', effectId: 'floating-cards', params: { items: parts.length > 1 ? parts : [text] }, acceptance: ['卡片顺序与因果顺序一致', ...GENERIC_ACCEPT] };
    }
    if (/对比|相比|而是|不是.*而|vs|VS/.test(text) && has('floating-cards')) {
      const parts = text.split(/[，,]|而是|相比/).map((x) => x.trim()).filter(Boolean).slice(0, 2);
      return { ...base, priority: 2, intent: 'compare', intentNote: '两种做法并排，突出差异', visualType: 'motion', layout: 'overlay', effectId: 'floating-cards', params: { items: parts }, acceptance: GENERIC_ACCEPT };
    }
    if (/演示|界面|截图|你看|如图|看这个|画面里|屏幕/.test(text) && nextMaterial < materials.length && has('picture-in-picture')) {
      return { ...base, priority: 3, intent: 'belief', intentNote: '说到要看的东西，把素材放进画中画', visualType: 'broll', layout: 'overlay', effectId: 'picture-in-picture', params: { media: materials[nextMaterial++], mode: 'inset', corner: 'tr', size: 0.4 }, acceptance: ['小窗不挡人脸', ...GENERIC_ACCEPT] };
    }
    if (/竟然|没想到|居然|！|!/.test(text) && has('dolly-zoom')) {
      return { ...base, priority: 1, intent: 'surprise', intentNote: '意外感：变焦推近', visualType: 'motion', layout: 'fullframe', effectId: 'dolly-zoom', params: { caption: text.slice(0, 16) }, acceptance: GENERIC_ACCEPT };
    }
    if (/首先|第一|第二|然后|最后|步骤|路径/.test(text) && has('mask-reveal')) {
      return { ...base, priority: 1, intent: 'space', intentNote: '交代步骤/路径，用小标题定位', visualType: 'motion', layout: 'overlay', effectId: 'mask-reveal', params: { text: text.slice(0, 12) }, acceptance: GENERIC_ACCEPT };
    }
    return { ...base, intent: 'continue', intentNote: '现有画面足够，让人物继续说', visualType: 'speaker', layout: 'overlay' };
  });
  // At least 2 signature moments: promote the most "quotable" speaker line to kinetic typography.
  const motion = () => decisions.filter((d) => d.visualType !== 'speaker');
  const candidates = decisions
    .map((d, i) => ({ d, i, text: strip(sentences[i].text) }))
    .filter(({ d, i }) => d.visualType === 'speaker' && i !== 0 && i !== sentences.length - 1)
    .sort((a, b) => Number(/可以|帮你|核心|关键|本质/.test(b.text)) - Number(/可以|帮你|核心|关键|本质/.test(a.text)) || b.text.length - a.text.length);
  for (const c of candidates) {
    if (motion().length >= 2 || !has('kinetic-type')) break;
    const key = c.text.match(/(?:可以|帮你|是)(.{2,8})$/)?.[1];
    Object.assign(c.d, { priority: 1, intent: 'emotion', intentNote: '观点句，用逐字字幕强调态度', visualType: 'motion', layout: 'overlay', effectId: 'kinetic-type', params: { text: c.text.slice(0, 18), highlight: key ? [key] : [], position: 'lower' }, acceptance: ['强调词用强调色', ...GENERIC_ACCEPT] });
  }
  // At most 4 signature effects: demote the lowest priority ones back to the speaker.
  const sorted = motion().sort((a, b) => b.priority - a.priority);
  for (const d of sorted.slice(4)) Object.assign(d, { visualType: 'speaker', layout: 'overlay', effectId: undefined, params: {}, intent: 'continue', intentNote: '为保持克制（每条视频 2–4 个招牌动效），这里保持人物画面' });
  return decisions.map(({ priority: _p, ...d }) => d);
}

const SYSTEM_A6 = `你是分镜导演。先想：观众此刻应该理解什么、感受到什么、期待什么？如果现有画面已经够用，就让它继续。
切走之前先问：现在切走会失去什么？多停一拍会得到什么？
7 种常见意图：表达态度或情绪、让人相信一个结果、帮人理解因果、区分角色或协作关系、制造意外或笑点、对比差异、建立空间或说明路径。
它们可以叠加，也可以暂时不用；纯音乐段落可以只追求光影和氛围。
每条视频 2–4 个招牌动效，其余大多是人物画面和硬切。只做规划，不生成或修改视频。`;

export function storyboardHandler(s: Services) {
  return async (ctx: JobContext) => {
    const h = s.projects.get(ctx.project.id);
    const project = s.projects.read(h);
    if (project.gates.storyboardLocked) throw new Error('分镜已锁定，解锁后才能重新规划');
    const timeline = readTimeline(h);
    if (!timeline || !project.gates.roughcutLocked) throw new Error('请先锁定粗剪');
    const { audioPlan, beatmap } = loadMusic(h);
    if (!project.gates.musicLocked && !ctx.params.force) throw new Error('音乐还没锁定。先音乐、后画面——锁定音乐后再规划分镜，或选择"仍然继续"。');
    const captions = readJsonIf(join(h.root, FILES.captions), CaptionsFileSchema)?.captions ?? [];
    const sentences = sentencesFrom(captions);
    const effects = loadEffects(h.root);
    // B-roll, images and screenshots the editor imported: candidates for picture-in-picture
    const materials = s.projects.assets(h).assets.filter((a) => ['broll', 'image', 'screenshot'].includes(a.kind)).map((a) => a.id);
    ctx.ensureBudget();
    ctx.progress(0.2, '分析口播与节奏');
    const llm = await gateway().llm('llm.plan');
    const res = await llm.completeJson({
      task: 'shot-plan',
      schema: DecisionSchema,
      system: `${SYSTEM_A6}\n\n项目规则（AGENTS.md）：\n${s.projects.readText(h, FILES.agents).slice(0, 5000)}`,
      prompt: [
        `粗剪后的口播句子：\n${sentences.map((x) => `[${x.segmentId}] ${x.text}`).join('\n')}`,
        `可用效果模板（effectId · 名称 · 适用意图 · 参数）：\n${effects.map((e) => `${e.id} · ${e.name} · ${e.intents.join('/')} · ${Object.keys(e.paramsSchema).join(',')}`).join('\n')}`,
        audioPlan ? `音乐方案：${audioPlan.notes}；重点：${JSON.stringify(audioPlan.highlights)}` : '（没有音乐方案）',
        materials.length ? `可用素材（画中画/分屏的 media 参数填 assetId）：${s.projects.assets(h).assets.filter((a) => materials.includes(a.id)).map((a) => `${a.id}=${a.originalName}`).join('；')}` : '（没有 B-roll/图片素材）',
        '每句输出一个镜头：{"shots":[{"segmentId","intent","intentNote","visualType","layout","effectId","params","acceptance"}]}。',
      ].join('\n\n'),
      mock: () => ({ shots: heuristicStoryboard(sentences, effects, materials) }),
    });
    ctx.usage(res.usage, res.source, gateway().config('llm.plan'));
    // Map decisions onto frames; shots tile the whole timeline (gaps go to the previous shot).
    const beats = (project.gates.musicLocked && beatmap?.tracks[0] && audioPlan?.bgm[0]) ? beatmap.tracks[0].beats.map((b) => secToFrame(b - audioPlan.bgm[0].srcIn, timeline.fps) + audioPlan.bgm[0].tlStartFrame) : [];
    const snap = (f: number) => {
      const near = beats.reduce((best, b) => (Math.abs(b - f) < Math.abs(best - f) ? b : best), Number.MAX_SAFE_INTEGER);
      return Math.abs(near - f) <= 4 ? near : f;
    };
    const byId = new Map(res.data.shots.map((d) => [d.segmentId, d]));
    const shots: Shot[] = [];
    sentences.forEach((sen, i) => {
      const d: Decision = byId.get(sen.segmentId) ?? { segmentId: sen.segmentId, intent: 'continue', intentNote: '', visualType: 'speaker', layout: 'overlay', params: {}, acceptance: [] };
      const start = i === 0 ? 0 : shots[shots.length - 1].endFrame;
      let end = i === sentences.length - 1 ? timeline.durationFrames : sentences[i + 1].startFrame;
      if (d.visualType !== 'speaker' && i < sentences.length - 1) end = Math.max(start + 15, snap(end));
      const effect = effects.find((e) => e.id === d.effectId);
      shots.push({
        id: `S${String(i + 1).padStart(2, '0')}`,
        startFrame: start,
        endFrame: Math.max(start + 1, end),
        text: sen.text,
        intent: d.intent,
        intentNote: d.intentNote,
        visualType: d.visualType,
        layout: effect && !effect.layouts.includes(d.layout) ? effect.layouts[0] : d.layout,
        effectId: effect ? effect.id : undefined,
        params: d.params,
        assetIds: [],
        refs: [],
        transitionIn: { type: 'cut', durationFrames: 0 },
        transitionOut: { type: 'cut', durationFrames: 0 },
        sfx: effect && existsSync(join(h.root, DIRS.audio, 'sfx', 'whoosh.wav')) ? [{ file: `${DIRS.audio}/sfx/whoosh.wav`, offsetFrames: 0, gainDb: -10 }] : [],
        acceptance: d.acceptance.length ? d.acceptance : effect ? ['文字在安全区内', '不遮挡人脸和字幕'] : [],
        status: 'planned',
        locked: false,
        revision: 0,
        notes: d.effectId && !effect ? `模板 ${d.effectId} 不存在：需要编写新组件` : '',
        ...(d.effectId && !effect ? { customComponent: `${DIRS.motion}/remotion/src/shots/S${String(i + 1).padStart(2, '0')}.tsx` } : {}),
      });
    });
    const prev = loadShotPlan(h);
    const plan: ShotPlan = { version: (prev?.version ?? 0) + 1, locked: false, source: res.source, timelineVersion: timeline.version, shots, createdAt: nowIso(), updatedAt: nowIso() };
    writeJsonVersioned(h.root, FILES.shotPlan, ShotPlanSchema, plan);
    s.projects.update(h, (p) => void (p.stage = advanceStage(p.stage, 'storyboard')));
    const motion = shots.filter((x) => x.visualType !== 'speaker').length;
    return { artifacts: [FILES.shotPlan], message: `${shots.length} 个镜头，其中 ${motion} 个动效镜头${res.source.mock ? '（规则分镜，模拟 LLM）' : ''}` };
  };
}
