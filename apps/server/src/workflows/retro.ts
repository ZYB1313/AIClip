// Retro (plan §6.8): what this project taught us. Stats + cost report, proposed AGENTS.md rules from the
// review comments (shown as a diff, written only when the human accepts), and a Skill export.
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { DIRS, FILES, RetroSchema, type Retro } from '@vibedeck/core';
import type { JobContext } from '../jobs';
import { newId, nowIso, readJsonIf, writeJsonVersioned } from '../fsutil';
import type { ProjectHandle } from '../projects';
import { motionRoot } from '../render';
import { listPreviews } from './assemble';
import { loadQa } from './qa';
import { loadReviews } from './review';
import { gateway, type Services } from './services';
import { loadEffects, loadShotPlan } from './storyboard';

export const loadRetro = (h: ProjectHandle) => readJsonIf(join(h.root, FILES.retro), RetroSchema);

const RULES: { re: RegExp; section: string; text: string }[] = [
  { re: /(挡|遮).{0,3}(脸|人|头)/, section: '个人偏好', text: '叠加类动效避开人脸：放在人物的另一侧，必要时缩小。' },
  { re: /字幕/, section: '个人偏好', text: '动效和字幕互不遮挡：字幕区（画面底部约 16%）不放动效元素。' },
  { re: /(大一?点|放大|看不清|太小)/, section: '个人偏好', text: '数字和关键词要够大：手机竖着看也能一眼读清。' },
  { re: /(小一?点|太大|太占)/, section: '个人偏好', text: '信息卡片不要占满画面：给人物留出呼吸空间。' },
  { re: /(去掉|不要|删掉).{0,3}(动效|效果|动画)/, section: '分镜与画面', text: '动效保持克制：画面已经够用时让人物继续说，不为了热闹加动效。' },
  { re: /(节奏|拖|太慢|快一点)/, section: '声音与节奏', text: '节奏偏紧凑：句间停顿控制在半拍以内，长停顿只留给重点。' },
  { re: /(颜色|配色|太花|渐变|发光)/, section: '个人偏好', text: '以扁平为主，强调色只用一种，不用渐变发光。' },
  { re: /(安全区|出画|超出)/, section: '个人偏好', text: '所有文字留在安全区内（左右 6%、上下 8%）。' },
];

const RetroOut = z.object({ learnings: z.array(z.string()), rules: z.array(z.object({ section: z.string(), text: z.string(), evidence: z.array(z.string()) })) });

export function heuristicRetro(comments: { text: string; id: string }[], qaFails: string[], agents: string) {
  const rules: { section: string; text: string; evidence: string[] }[] = [];
  for (const r of RULES) {
    const ev = [...comments.filter((c) => r.re.test(c.text)).map((c) => c.text), ...qaFails.filter((m) => r.re.test(m))];
    if (ev.length && !agents.includes(r.text)) rules.push({ section: r.section, text: r.text, evidence: ev.slice(0, 4) });
  }
  return { learnings: [] as string[], rules };
}

export function retroHandler(s: Services) {
  return async (ctx: JobContext) => {
    const h = s.projects.get(ctx.project.id);
    const reviews = loadReviews(h).comments;
    const plan = loadShotPlan(h);
    const qa = loadQa(h);
    const costByJob = s.queue.costByType(ctx.project);
    const human = reviews.filter((c) => c.author === 'human');
    const stats: Retro['stats'] = {
      comments: reviews.length,
      byAuthor: reviews.reduce<Record<string, number>>((a, c) => ({ ...a, [c.author]: (a[c.author] ?? 0) + 1 }), {}),
      fixesAccepted: reviews.filter((c) => c.status === 'fixed').length,
      fixesRejected: reviews.filter((c) => c.status === 'rejected').length,
      shotRevisions: (plan?.shots ?? []).reduce((a, x) => a + x.revision, 0),
      previews: listPreviews(h).length,
      costCny: +Object.values(costByJob).reduce((a, b) => a + b, 0).toFixed(4),
      costByJob,
    };
    const agents = s.projects.readText(h, FILES.agents);
    const qaFails = (qa?.findings ?? []).filter((f) => !f.passed && f.severity !== 'info').map((f) => f.message);
    ctx.ensureBudget();
    const llm = await gateway().llm('llm.plan');
    const res = await llm.completeJson({
      task: 'retro',
      schema: RetroOut,
      system: '你在做项目复盘。从审片意见和质检结果里提炼可以复用的规则，写进项目的 AGENTS.md。只提有证据支撑、以后还会遇到的规则；已有的规则不要重复；每条一句话。',
      prompt: `现有 AGENTS.md：\n${agents}\n\n人工审片意见：\n${human.map((c) => `- ${c.text}（${c.status}）`).join('\n') || '（无）'}\n\n质检未通过：\n${qaFails.map((m) => `- ${m}`).join('\n') || '（无）'}\n\n输出 {"learnings":[...],"rules":[{"section","text","evidence":[...]}]}，section 用 AGENTS.md 里已有的二级标题。`,
      mock: () => heuristicRetro(human, qaFails, agents),
    });
    ctx.usage(res.usage, res.source, gateway().config('llm.plan'));
    const learnings = [
      `本项目 ${stats.comments} 条批注（人工 ${stats.byAuthor.human ?? 0}、质检 ${stats.byAuthor.vlm ?? 0}），接受修改 ${stats.fixesAccepted}、退回 ${stats.fixesRejected}。`,
      `镜头累计渲染 ${stats.shotRevisions} 次，审片版 ${stats.previews} 版；API 花费 ¥${stats.costCny.toFixed(2)}${res.source.mock ? '（模拟服务不计费）' : ''}。`,
      ...res.data.learnings,
    ];
    const prev = loadRetro(h);
    const retro: Retro = { version: (prev?.version ?? 0) + 1, source: res.source, stats, learnings, rules: res.data.rules.map((r) => ({ id: newId('rule'), ...r, status: 'proposed' })), createdAt: nowIso() };
    writeJsonVersioned(h.root, FILES.retro, RetroSchema, retro);
    s.projects.update(h, (p) => void (p.stage = 'done'));
    return { artifacts: [FILES.retro], message: `复盘完成：${retro.rules.length} 条规则建议${res.source.mock ? '（规则提炼，模拟 LLM）' : ''}` };
  };
}

/** Insert accepted rules under their sections of AGENTS.md. Returns the new text. */
export function applyRules(agents: string, rules: { section: string; text: string }[]): string {
  const lines = agents.split('\n');
  for (const r of rules) {
    const line = `- ${r.text}`;
    if (lines.includes(line)) continue;
    let i = lines.findIndex((l) => l.replace(/^##\s*/, '').startsWith(r.section) && l.startsWith('## '));
    if (i < 0) {
      lines.push('', `## ${r.section}`);
      i = lines.length - 1;
    }
    let j = i + 1;
    while (j < lines.length && !lines[j].startsWith('## ')) j++;
    while (j > i + 1 && lines[j - 1].trim() === '') j--;
    lines.splice(j, 0, line);
  }
  return lines.join('\n');
}

export function rulesDiff(agents: string, rules: { section: string; text: string }[]): string {
  const next = applyRules(agents, rules).split('\n');
  const old = new Set(agents.split('\n'));
  return next.map((l) => (old.has(l) ? `  ${l}` : `+ ${l}`)).filter((l, i, a) => l.startsWith('+') || a[i + 1]?.startsWith('+') || a[i - 1]?.startsWith('+') || /^ {2}## /.test(l)).join('\n');
}

/** Export this project's way of working as a Skill folder (SKILL.md + effect prompts). */
export function exportSkill(s: Services, h: ProjectHandle): string {
  const project = s.projects.read(h);
  const slug = `aiclip-${project.stylePreset}-${project.id.slice(-6)}`;
  const dir = join(h.root, DIRS.final, 'skill', slug);
  mkdirSync(join(dir, 'effects'), { recursive: true });
  const effects = loadEffects(h.root);
  const agents = s.projects.readText(h, FILES.agents);
  const retro = loadRetro(h);
  const md = [
    '---',
    `name: ${slug}`,
    `description: 按「${project.title}」沉淀下来的剪辑方式做口播视频：粗剪规则、先音乐后画面、7 种分镜意图、${effects.length} 个动效模板和审片规则。做同类视频时使用。`,
    '---',
    '',
    `# ${project.title} 的剪辑方式`,
    '',
    '## 流程',
    '1. 转写口播，按停顿、口头禅、重复、重来标出建议删除的地方，人确认后锁定粗剪。',
    '2. 先完整听口播和音乐，规划入场、退场、停顿和高潮，锁定音乐。',
    '3. 再做分镜：每个镜头先写意图，多数镜头让人物继续说，每条视频 2–4 个招牌动效。',
    '4. 动效先用模板（改参数），没有合适的再写组件；每个镜头单独预览、单独修改。',
    '5. 审片：批注落到具体镜头，只重渲受影响的镜头，A/B 对比后由人决定。',
    '6. 质检：先测量（黑场、冻帧、响度、动效边界 vs 安全区），再让视觉模型看接触表；它不评价审美。',
    '',
    '## 项目规则（AGENTS.md）',
    '',
    agents.replace(/^# .*\n/, ''),
    '',
    '## 动效模板',
    '',
    '| id | 名称 | 适用 | 做法 |',
    '|---|---|---|---|',
    ...effects.map((e) => `| ${e.id} | ${e.name}（${e.englishName}） | ${e.useCases.join('、')} | ${e.prompt.replace(/\|/g, '/')} |`),
    '',
    retro ? `## 复盘\n\n${retro.learnings.map((l) => `- ${l}`).join('\n')}\n` : '',
  ].join('\n');
  writeFileSync(join(dir, 'SKILL.md'), md);
  const src = join(motionRoot(h.root), 'src', 'effects');
  for (const e of effects) {
    const from = join(src, e.id);
    if (existsSync(from)) cpSync(from, join(dir, 'effects', e.id), { recursive: true });
  }
  return `${DIRS.final}/skill/${slug}`;
}
