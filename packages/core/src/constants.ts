// Project folder layout (plan §4.1). Every module refers to folders through these constants.
export const DIRS = {
  script: '01-文案与脚本',
  aroll: '02-口播素材',
  refs: '03-参考资料',
  visuals: '04-视觉素材',
  audio: '05-音乐与音效',
  motion: '06-动效工程',
  edit: '07-剪辑工程',
  temp: '08-临时文件与缓存',
  review: '09-预览与审片',
  final: '10-最终成片',
  state: '.aiclip',
} as const;

export const PROJECT_TREE: string[] = [
  `${DIRS.script}`,
  `${DIRS.aroll}/raw`,
  `${DIRS.aroll}/proxies`,
  `${DIRS.refs}/clips`,
  `${DIRS.refs}/stills`,
  `${DIRS.visuals}/images`,
  `${DIRS.visuals}/broll`,
  `${DIRS.visuals}/screenshots`,
  `${DIRS.visuals}/generated`,
  `${DIRS.audio}/bgm`,
  `${DIRS.audio}/sfx`,
  `${DIRS.motion}/remotion/src/shots`,
  `${DIRS.motion}/remotion/src/components`,
  `${DIRS.motion}/remotion/src/effects`,
  `${DIRS.motion}/remotion/public`,
  `${DIRS.edit}/versions`,
  `${DIRS.temp}`,
  `${DIRS.review}/roughcut`,
  `${DIRS.review}/shot_previews`,
  `${DIRS.review}/full_preview`,
  `${DIRS.review}/frames`,
  `${DIRS.review}/versions`,
  `${DIRS.final}`,
  `${DIRS.state}/jobs`,
  `${DIRS.state}/logs`,
  `${DIRS.state}/cache`,
  `${DIRS.state}/versions`,
];

/** deleted material goes here (never straight to the bin): the user can still get it back */
export const TRASH_DIR = `${DIRS.temp}/回收站`;

// Files with a fixed location inside a project (relative, forward slashes).
export const FILES = {
  project: 'project.json',
  assets: 'assets.json',
  agents: 'AGENTS.md',
  script: `${DIRS.script}/script.md`,
  transcript: `${DIRS.script}/transcript.json`,
  roughcutPlan: `${DIRS.script}/roughcut-plan.json`,
  refsMd: `${DIRS.refs}/refs.md`,
  refCards: `${DIRS.refs}/ref_cards.json`,
  beatmap: `${DIRS.audio}/beatmap.json`,
  audioPlan: `${DIRS.audio}/audio_plan.json`,
  timeline: `${DIRS.edit}/timeline.json`,
  captions: `${DIRS.edit}/captions.json`,
  edl: `${DIRS.edit}/edl.json`,
  shotPlan: `${DIRS.edit}/shot_plan.json`,
  reviews: `${DIRS.review}/reviews.json`,
  qa: `${DIRS.review}/qa.json`,
  retro: `${DIRS.review}/retro.json`,
  renderReport: `${DIRS.final}/render_report.json`,
  stateDb: `${DIRS.state}/state.db`,
} as const;

export const ASPECTS = {
  '16:9': { width: 1920, height: 1080 },
  '9:16': { width: 1080, height: 1920 },
  '1:1': { width: 1080, height: 1080 },
} as const;
export type Aspect = keyof typeof ASPECTS;

export const STYLE_PRESETS = [
  'restrained-knowledge',
  'high-energy',
  'cinematic',
  'product-ad',
  'from-reference',
] as const;

export const PROXY_SHORT_SIDE = 720;
export const DEFAULT_FPS = 30;

/** The 7 visual-matching intents (plan §1.3) plus the two "non-intent" cases the rules allow. */
export const INTENTS = [
  'emotion', // 表达态度或情绪
  'belief', // 让人相信一个结果
  'causality', // 帮人理解因果
  'roles', // 区分角色或协作关系
  'surprise', // 制造意外或笑点
  'compare', // 对比差异
  'space', // 建立空间或说明路径
  'atmosphere', // 纯音乐段：光影氛围
  'continue', // 现有画面足够，让它继续
] as const;
export type Intent = (typeof INTENTS)[number];

export const INTENT_LABELS: Record<Intent, string> = {
  emotion: '表达态度或情绪',
  belief: '让人相信一个结果',
  causality: '帮人理解因果',
  roles: '区分角色或协作关系',
  surprise: '制造意外或笑点',
  compare: '对比差异',
  space: '建立空间或说明路径',
  atmosphere: '光影氛围',
  continue: '保持当前画面',
};

export const DICTIONARY_CATEGORIES = [
  '空间与运镜',
  '剪辑与转场',
  '时间与节奏',
  '图形与文字',
  '画面与素材',
  '代码生成',
  '合成与特效',
] as const;

/**
 * Shot transitions. Layer transitions move the shot's motion layer (or a full-frame shot) over the footage
 * beneath; cut effects (FRAME_TRANSITIONS) act on the whole picture and also work on plain speaker shots.
 */
export const TRANSITIONS = ['cut', 'dissolve', 'slide-left', 'slide-right', 'slide-up', 'wipe', 'iris', 'whip', 'zoom-punch', 'flash', 'blur', 'glitch', 'shake', 'match-cut', 'cut-on-action', 'whip-pan', 'zoom', 'mask'] as const;
export type TransitionType = (typeof TRANSITIONS)[number];
export const FRAME_TRANSITIONS: readonly TransitionType[] = ['zoom-punch', 'flash', 'blur', 'glitch', 'shake'];
export const TRANSITION_LABELS: Partial<Record<TransitionType, string>> = {
  cut: '硬切',
  dissolve: '叠化',
  'slide-left': '从右推入',
  'slide-right': '从左推入',
  'slide-up': '从下推入',
  wipe: '擦除',
  iris: '圆形展开',
  whip: '甩镜',
  'zoom-punch': '推近冲击',
  flash: '闪白',
  blur: '模糊聚焦',
  glitch: '故障',
  shake: '震动',
};
