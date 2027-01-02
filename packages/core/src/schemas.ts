// Zod schemas: the single source of truth for every project JSON file (AGENTS.md).
import { z } from 'zod';
import { INTENTS, STYLE_PRESETS, TRANSITIONS } from './constants';

const id = z.string().min(1);
const relPath = z.string().min(1).refine((p) => !/^[a-zA-Z]:|^[\\/]/.test(p), 'path must be relative to the project root');
const isoDate = z.string();

/** Who produced an AI artifact. `mock: true` means a labelled mock provider, never a real model. */
export const SourceSchema = z.object({
  provider: z.string(),
  model: z.string().default(''),
  mock: z.boolean(),
});
export type Source = z.infer<typeof SourceSchema>;

// ---------------------------------------------------------------- subtitle style
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const SubtitleStyleSchema = z.object({
  /** empty = the default subtitle font from settings */
  fontName: z.string().default(''),
  fontSize: z.number().min(6).max(60).default(16),
  bold: z.boolean().default(false),
  color: hexColor.default('#FFFFFF'),
  outlineColor: hexColor.default('#000000'),
  outline: z.number().min(0).max(8).default(1.2),
  /** opaque box behind the text instead of an outline */
  box: z.boolean().default(false),
  boxColor: hexColor.default('#000000'),
  boxOpacity: z.number().min(0).max(1).default(0.55),
  position: z.enum(['bottom', 'middle', 'top']).default('bottom'),
  marginV: z.number().int().min(0).max(200).default(22),
  /** punctuation in the shown subtitles: keep it, show a space instead (common on short-video platforms), or drop it */
  punctuation: z.enum(['keep', 'space', 'remove']).default('keep'),
});
export type SubtitleStyle = z.infer<typeof SubtitleStyleSchema>;

// ---------------------------------------------------------------- transcription options
export const ReplacementSchema = z.object({ from: z.string().min(1).max(100), to: z.string().max(100) });
export type Replacement = z.infer<typeof ReplacementSchema>;
export const TranscriptionOptionsSchema = z.object({
  /** domain words (names, products, jargon) the speech-to-text provider should prefer */
  hotwords: z.array(z.string().min(1).max(40)).max(200).default([]),
  /** find → replace pairs applied to every new transcript (recurring mis-recognitions, spelling) */
  replacements: z.array(ReplacementSchema).max(500).default([]),
});
export type TranscriptionOptions = z.infer<typeof TranscriptionOptionsSchema>;

// ---------------------------------------------------------------- auto B-roll preferences (按口播自动配画面)
/** a piece of footage the user turned down for a sentence ("这里不要这段画面"); seconds into the footage */
export const BrollRejectSchema = z.object({
  assetId: z.string().min(1),
  start: z.number().nonnegative(),
  end: z.number().nonnegative(),
  /** the voice-over text it was shown under */
  text: z.string().max(400).default(''),
  at: z.string().default(''),
});
export type BrollReject = z.infer<typeof BrollRejectSchema>;

/** What the editor should and should not show: free text for the model, per-asset choices, and rejected pieces. */
export const BrollPrefsSchema = z.object({
  /** 想要的画面: one wish per line, e.g. "讲到数据时用录屏" */
  want: z.string().max(2000).default(''),
  /** 不要的画面: one per line, e.g. "不要出现人脸" */
  avoid: z.string().max(2000).default(''),
  preferAssetIds: z.array(z.string()).max(500).default([]),
  /** never used by auto B-roll (still usable by hand) */
  avoidAssetIds: z.array(z.string()).max(500).default([]),
  rejects: z.array(BrollRejectSchema).max(300).default([]),
  /** pieces the user chose by hand for a sentence (manual fills, compound clips): a taste to learn from */
  examples: z.array(BrollRejectSchema).max(200).default([]),
  /** picks below this confidence are left to the user (relevant mode) or flagged 待人工 (every-sentence mode) */
  minConfidence: z.number().min(0).max(1).default(0.35),
  /** repeated pictures: avoid = once per video unless nothing else fits; some = again when the words come back to the same thing (callbacks, same subject) or nothing nearly as good is left; free = no limit */
  repeat: z.enum(['avoid', 'some', 'free']).default('some'),
});
export type BrollPrefs = z.infer<typeof BrollPrefsSchema>;

// ---------------------------------------------------------------- project.json
export const ProjectStageSchema = z.enum([
  'draft',
  'transcribing',
  'roughcut',
  'music',
  'storyboard',
  'generating',
  'reviewing',
  'finalizing',
  'done',
]);
export type ProjectStage = z.infer<typeof ProjectStageSchema>;

export const ProjectSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  id,
  title: z.string().min(1),
  aspect: z.enum(['16:9', '9:16', '1:1']).default('16:9'),
  fps: z.number().int().positive().default(30),
  resolution: z.string().regex(/^\d+x\d+$/).default('1920x1080'),
  targetDuration: z.number().positive().optional(),
  stylePreset: z.enum(STYLE_PRESETS).default('restrained-knowledge'),
  platform: z.string().default(''),
  language: z.string().default('zh'),
  directorNote: z.string().default(''),
  budgetLimit: z.number().nonnegative().default(20),
  stage: ProjectStageSchema.default('draft'),
  gates: z
    .object({
      roughcutLocked: z.boolean().default(false),
      musicLocked: z.boolean().default(false),
      storyboardLocked: z.boolean().default(false),
      finalLocked: z.boolean().default(false),
    })
    .default({ roughcutLocked: false, musicLocked: false, storyboardLocked: false, finalLocked: false }),
  currentVersion: z.string().default('v0'),
  /** burned-in subtitle look (字幕 step); sizes are in ASS units of a 288-line script (libass default for SRT) */
  subtitleStyle: SubtitleStyleSchema.default(() => SubtitleStyleSchema.parse({})),
  transcription: TranscriptionOptionsSchema.default(() => TranscriptionOptionsSchema.parse({})),
  brollPrefs: BrollPrefsSchema.default(() => BrollPrefsSchema.parse({})),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type Project = z.infer<typeof ProjectSchema>;

// ---------------------------------------------------------------- assets.json
export const AssetKindSchema = z.enum(['aroll', 'broll', 'image', 'screenshot', 'bgm', 'sfx', 'ref', 'generated']);
export type AssetKind = z.infer<typeof AssetKindSchema>;

export const ProbeSchema = z.object({
  duration: z.number().nonnegative(),
  hasVideo: z.boolean(),
  hasAudio: z.boolean(),
  width: z.number().int().optional(),
  height: z.number().int().optional(),
  fps: z.number().optional(),
  vfr: z.boolean().optional(),
  videoCodec: z.string().optional(),
  audioCodec: z.string().optional(),
  sampleRate: z.number().optional(),
  rotation: z.number().optional(),
});
export type Probe = z.infer<typeof ProbeSchema>;

export const FootageAnalysisSchema = z.object({
  source: SourceSchema,
  summary: z.string().default(''),
  tags: z.array(z.string()).default([]),
  /** what is on screen around a time (seconds into the clip) */
  moments: z
    .array(
      z.object({
        t: z.number().nonnegative(),
        text: z.string(),
        /** 模糊 / 黑屏 / 转场… (avoid showing) */
        flaw: z.string().optional(),
        /** text readable on screen (UI, captions, signs) */
        ocr: z.string().optional(),
        /** 特写 / 近景 / 中景 / 全景 / 航拍 */
        shot: z.string().optional(),
      }),
    )
    .default([]),
  /** picture changes (seconds) found by scene detection; pieces of the clip end there */
  cuts: z.array(z.number().nonnegative()).default([]),
  /** how densely the clip was looked at: 1 = a few frames (≤ v0.4), 2 = every ~2.5 s with flaws, 3 = every shot (scene detection) with structured lines */
  detail: z.number().int().default(1),
  analyzedAt: isoDate,
});
export type FootageAnalysis = z.infer<typeof FootageAnalysisSchema>;

export const AssetSchema = z.object({
  id,
  kind: AssetKindSchema,
  path: relPath,
  originalName: z.string(),
  hash: z.string(),
  size: z.number().int().nonnegative(),
  probe: ProbeSchema,
  proxyPath: relPath.optional(),
  posterPath: relPath.optional(),
  filmstripPath: relPath.optional(),
  filmstripFrames: z.number().int().optional(),
  peaksPath: relPath.optional(),
  silences: z.array(z.object({ start: z.number(), end: z.number() })).optional(),
  tags: z.array(z.string()).default([]),
  description: z.string().default(''),
  source: z.string().default(''),
  license: z.string().default(''),
  importedAt: isoDate,
  order: z.number().int().default(0),
  /** what the footage shows (footage_analyze: a vision model looks at sampled frames, never at video) */
  analysis: FootageAnalysisSchema.optional(),
});
export type Asset = z.infer<typeof AssetSchema>;

export const AssetsFileSchema = z.object({ assets: z.array(AssetSchema).default([]) });
export type AssetsFile = z.infer<typeof AssetsFileSchema>;

// ---------------------------------------------------------------- transcript.json
export const WordSchema = z.object({
  id,
  text: z.string(),
  start: z.number(),
  end: z.number(),
  confidence: z.number().min(0).max(1).default(1),
});
export type Word = z.infer<typeof WordSchema>;

export const SegmentSchema = z.object({
  id,
  assetId: id,
  start: z.number(),
  end: z.number(),
  text: z.string(),
  words: z.array(WordSchema),
  speaker: z.string().default('S0'),
});
export type Segment = z.infer<typeof SegmentSchema>;

export const TranscriptSchema = z.object({
  language: z.string().default('zh'),
  source: SourceSchema,
  audioHashes: z.record(z.string(), z.string()).default({}),
  segments: z.array(SegmentSchema),
  createdAt: isoDate,
});
export type Transcript = z.infer<typeof TranscriptSchema>;

// ---------------------------------------------------------------- roughcut-plan.json
export const CutKindSchema = z.enum(['filler', 'repeat', 'retake', 'slip', 'pause', 'manual', 'other']);
export const CutColorSchema = z.enum(['red', 'yellow', 'gray']);
export const DecisionSchema = z.enum(['pending', 'accepted', 'rejected']);

export const CutItemSchema = z.object({
  id,
  kind: CutKindSchema,
  assetId: id,
  segmentId: z.string().optional(),
  start: z.number(),
  end: z.number(),
  text: z.string().default(''),
  reason: z.string().default(''),
  confidence: z.number().min(0).max(1).default(1),
  /** red: remove (slip/repeat/filler/long pause), yellow: needs confirmation, gray: pause worth keeping */
  color: CutColorSchema,
  decision: DecisionSchema,
});
export type CutItem = z.infer<typeof CutItemSchema>;

export const RoughcutSettingsSchema = z.object({
  handleMs: z.number().int().min(0).max(500).default(80),
  maxPauseMs: z.number().int().min(100).max(5000).default(1000),
  pauseKeepMs: z.number().int().min(0).max(2000).default(300),
  crossfadeMs: z.number().int().min(0).max(100).default(10),
  /** pacing: any pause between kept words longer than this is shortened to pauseKeepMs; 0 = only accepted pause items */
  maxGapMs: z.number().int().min(0).max(5000).default(0),
});
export type RoughcutSettings = z.infer<typeof RoughcutSettingsSchema>;

/**
 * Sentence arrangement of the rough cut. `order` lists transcript segment ids in playback order; a segment
 * may appear more than once (e.g. a hook teaser copied to the front). Segments missing from `order` are
 * appended in their original order, so an arrangement never drops speech: removing speech is done with cut items.
 */
export const ArrangementSchema = z.object({
  order: z.array(z.string()),
  /** segment ids placed at the front as hooks ("爆点前置") */
  hooks: z.array(z.string()).default([]),
  note: z.string().default(''),
  source: SourceSchema.optional(),
});
export type Arrangement = z.infer<typeof ArrangementSchema>;

export const RoughcutPlanSchema = z.object({
  transcriptHash: z.string(),
  source: SourceSchema,
  instruction: z.string().default(''),
  settings: RoughcutSettingsSchema.default({ handleMs: 80, maxPauseMs: 1000, pauseKeepMs: 300, crossfadeMs: 10, maxGapMs: 0 }),
  items: z.array(CutItemSchema),
  arrangement: ArrangementSchema.optional(),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type RoughcutPlan = z.infer<typeof RoughcutPlanSchema>;

// ---------------------------------------------------------------- timeline.json
export const ClipSchema = z.object({
  id,
  assetId: id,
  srcInFrame: z.number().int().nonnegative(),
  srcOutFrame: z.number().int().positive(),
  tlStartFrame: z.number().int().nonnegative(),
  tlEndFrame: z.number().int().positive(),
  speed: z.number().positive().default(1),
  gainDb: z.number().default(0),
  locked: z.boolean().default(false),
});
export type Clip = z.infer<typeof ClipSchema>;

export const TrackSchema = z.object({
  id,
  type: z.enum(['video', 'audio', 'subtitle', 'motion']),
  clips: z.array(ClipSchema),
});
export type Track = z.infer<typeof TrackSchema>;

export const TimelineSchema = z.object({
  version: z.string(),
  locked: z.boolean(),
  fps: z.number().int().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  durationFrames: z.number().int().nonnegative(),
  tracks: z.array(TrackSchema),
  basedOn: z.object({ roughcutPlanHash: z.string() }).optional(),
  createdAt: isoDate,
});
export type Timeline = z.infer<typeof TimelineSchema>;

export const CaptionSchema = z.object({
  id,
  startFrame: z.number().int().nonnegative(),
  endFrame: z.number().int().positive(),
  text: z.string(),
  segmentId: z.string().optional(),
  words: z.array(z.object({ text: z.string(), startFrame: z.number().int(), endFrame: z.number().int() })).default([]),
});
export type Caption = z.infer<typeof CaptionSchema>;
export const CaptionsFileSchema = z.object({ version: z.string(), fps: z.number().int(), captions: z.array(CaptionSchema) });
export type CaptionsFile = z.infer<typeof CaptionsFileSchema>;

// ---------------------------------------------------------------- beatmap.json / audio_plan.json
export const SectionLabelSchema = z.enum(['intro', 'build', 'drop', 'break', 'outro']);
export const BeatmapTrackSchema = z.object({
  assetId: id,
  duration: z.number(),
  bpm: z.number(),
  beats: z.array(z.number()),
  downbeats: z.array(z.number()).default([]),
  onsets: z.array(z.number()).default([]),
  energy: z.object({ hop: z.number(), values: z.array(z.number()) }),
  sections: z.array(z.object({ start: z.number(), end: z.number(), label: SectionLabelSchema, energy: z.number() })),
  analyzer: z.string(),
});
export type BeatmapTrack = z.infer<typeof BeatmapTrackSchema>;
export const BeatmapSchema = z.object({ tracks: z.array(BeatmapTrackSchema), createdAt: isoDate });
export type Beatmap = z.infer<typeof BeatmapSchema>;

export const AudioCueSchema = z.object({
  id,
  assetId: id,
  srcIn: z.number().nonnegative(),
  srcOut: z.number().positive(),
  tlStartFrame: z.number().int().nonnegative(),
  tlEndFrame: z.number().int().positive(),
  gainDb: z.number().default(-18),
  fadeInMs: z.number().int().nonnegative().default(800),
  fadeOutMs: z.number().int().nonnegative().default(1200),
  duck: z.boolean().default(true),
  purpose: z.string().default(''),
});
export type AudioCue = z.infer<typeof AudioCueSchema>;

export const AudioPlanSchema = z.object({
  version: z.number().int().default(1),
  locked: z.boolean().default(false),
  source: SourceSchema,
  voiceSections: z.array(
    z.object({ startFrame: z.number().int(), endFrame: z.number().int(), purpose: z.string(), emotion: z.string(), energy: z.number().min(0).max(1) }),
  ),
  bgm: z.array(AudioCueSchema),
  silences: z.array(z.object({ startFrame: z.number().int(), endFrame: z.number().int(), reason: z.string() })).default([]),
  highlights: z.array(z.object({ frame: z.number().int(), note: z.string() })).default([]),
  notes: z.string().default(''),
  createdAt: isoDate,
});
export type AudioPlan = z.infer<typeof AudioPlanSchema>;

// ---------------------------------------------------------------- shot_plan.json
export const ShotStatusSchema = z.enum(['draft', 'planned', 'generating', 'preview', 'needs_review', 'approved', 'locked', 'rendered']);
export type ShotStatus = z.infer<typeof ShotStatusSchema>;
export const VisualTypeSchema = z.enum(['speaker', 'broll', 'motion', 'chart', 'screenshot', 'ai-visual']);
export type VisualType = z.infer<typeof VisualTypeSchema>;
export const TransitionSchema = z.object({
  type: z.enum(TRANSITIONS),
  durationFrames: z.number().int().nonnegative().default(0),
});
export const RefUseSchema = z.object({
  file: relPath,
  range: z.tuple([z.number(), z.number()]).optional(),
  borrow: z.array(z.string()).default([]),
  avoid: z.array(z.string()).default([]),
});

export const ShotSchema = z.object({
  id,
  startFrame: z.number().int().nonnegative(),
  endFrame: z.number().int().positive(),
  text: z.string().default(''),
  intent: z.enum(INTENTS),
  intentNote: z.string().default(''),
  visualType: VisualTypeSchema,
  /** overlay: motion drawn over the A-roll; fullframe: replaces the A-roll picture (audio continues). */
  layout: z.enum(['overlay', 'fullframe']).default('overlay'),
  effectId: z.string().optional(),
  params: z.record(z.string(), z.unknown()).default({}),
  assetIds: z.array(z.string()).default([]),
  refs: z.array(RefUseSchema).default([]),
  transitionIn: TransitionSchema.default({ type: 'cut', durationFrames: 0 }),
  transitionOut: TransitionSchema.default({ type: 'cut', durationFrames: 0 }),
  sfx: z.array(z.object({ file: relPath, offsetFrames: z.number().int().default(0), gainDb: z.number().default(-6) })).default([]),
  acceptance: z.array(z.string()).default([]),
  status: ShotStatusSchema.default('planned'),
  locked: z.boolean().default(false),
  revision: z.number().int().nonnegative().default(0),
  preview: z.object({ path: relPath, hash: z.string(), stills: z.array(relPath).default([]), renderedAt: isoDate }).optional(),
  customComponent: relPath.optional(),
  notes: z.string().default(''),
});
export type Shot = z.infer<typeof ShotSchema>;

export const ShotPlanSchema = z.object({
  version: z.number().int().default(1),
  locked: z.boolean().default(false),
  source: SourceSchema,
  timelineVersion: z.string(),
  shots: z.array(ShotSchema),
  createdAt: isoDate,
  updatedAt: isoDate,
});
export type ShotPlan = z.infer<typeof ShotPlanSchema>;

// ---------------------------------------------------------------- reviews.json / qa.json
export const RectSchema = z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().min(0).max(1), h: z.number().min(0).max(1) });
export const ArrowSchema = z.object({ x1: z.number(), y1: z.number(), x2: z.number(), y2: z.number() });

export const CommentSchema = z.object({
  id,
  type: z.enum(['point', 'region', 'global']),
  shotId: z.string().optional(),
  time: z.number().optional(),
  frame: z.number().int().optional(),
  rect: RectSchema.optional(),
  arrow: ArrowSchema.optional(),
  text: z.string().min(1),
  severity: z.enum(['must_fix', 'should_fix', 'nice_to_have']).default('must_fix'),
  status: z.enum(['open', 'fixing', 'proposed', 'fixed', 'rejected']).default('open'),
  author: z.enum(['human', 'vlm']).default('human'),
  screenshotPath: relPath.optional(),
  version: z.string(),
  resolvedInVersion: z.string().nullable().default(null),
  fix: z
    .object({
      summary: z.string(),
      files: z.array(z.string()),
      /** A/B preview paths (relative) */
      before: z.string().optional(),
      after: z.string().optional(),
      shotRevision: z.number().int().optional(),
      beforeParams: z.record(z.string(), z.unknown()).optional(),
      afterParams: z.record(z.string(), z.unknown()).optional(),
      beforeEffectId: z.string().optional(),
    })
    .optional(),
  createdAt: isoDate,
});
export type Comment = z.infer<typeof CommentSchema>;
export const ReviewsSchema = z.object({ version: z.string(), comments: z.array(CommentSchema) });
export type Reviews = z.infer<typeof ReviewsSchema>;

export const QaCheckSchema = z.enum([
  'text_safe_area',
  'subtitle_face_overlap',
  'black_frame',
  'frozen_frame',
  'empty_frame',
  'missing_asset',
  'subtitle_missing',
  'audio_clipping',
  'audio_loudness',
  'style_drift',
]);
export const QaFindingSchema = z.object({
  id,
  check: QaCheckSchema,
  method: z.enum(['measure', 'vlm']),
  shotId: z.string().optional(),
  startFrame: z.number().int().optional(),
  endFrame: z.number().int().optional(),
  rect: RectSchema.optional(),
  severity: z.enum(['error', 'warn', 'info']),
  message: z.string(),
  passed: z.boolean(),
});
export type QaFinding = z.infer<typeof QaFindingSchema>;
export const QaReportSchema = z.object({ version: z.string(), source: SourceSchema, findings: z.array(QaFindingSchema), sheets: z.array(relPath).default([]), createdAt: isoDate });

/** One assembled review/final preview (09-预览与审片/full_preview/<name>.json). */
export const PreviewManifestSchema = z.object({
  version: z.string(),
  quality: z.enum(['draft', 'final']),
  file: relPath,
  srt: relPath.optional(),
  timelineVersion: z.string(),
  durationFrames: z.number().int(),
  fps: z.number().int(),
  shots: z.array(z.object({ id: z.string(), startFrame: z.number().int(), endFrame: z.number().int(), revision: z.number().int(), motion: z.boolean() })),
  audio: z.object({ bgm: z.boolean(), loudnorm: z.boolean(), integratedLufs: z.number().optional(), truePeakDb: z.number().optional() }),
  createdAt: isoDate,
});
export type PreviewManifest = z.infer<typeof PreviewManifestSchema>;
export type QaReport = z.infer<typeof QaReportSchema>;

// ---------------------------------------------------------------- effect manifest.json
export const ParamSpecSchema = z.object({
  /** text = multi-line; enum = options; asset = assetId (resolved to { src, kind } at render); keyframes / layers = structured editors */
  type: z.enum(['string', 'text', 'number', 'boolean', 'color', 'enum', 'string[]', 'number[]', 'asset', 'keyframes', 'layers', 'clips']),
  default: z.unknown().optional(),
  /** short field label shown in the inspector */
  label: z.string().optional(),
  description: z.string().default(''),
  options: z.array(z.object({ value: z.string(), label: z.string() })).optional(),
  /** for asset params: which kinds of material fit */
  accept: z.array(z.enum(['video', 'image'])).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().optional(),
});
export type ParamSpec = z.infer<typeof ParamSpecSchema>;
export const EffectPresetSchema = z.object({ name: z.string(), params: z.record(z.string(), z.unknown()) });
export const EffectManifestSchema = z.object({
  id,
  name: z.string(),
  englishName: z.string(),
  category: z.string(),
  engine: z.literal('remotion'),
  entry: z.string(),
  exportName: z.string(),
  layouts: z.array(z.enum(['overlay', 'fullframe'])),
  useCases: z.array(z.string()).default([]),
  intents: z.array(z.enum(INTENTS)).default([]),
  paramsSchema: z.record(z.string(), ParamSpecSchema),
  defaultDurationSec: z.number().positive().default(3),
  prompt: z.string(),
  source: z.string().default('internal'),
  license: z.string().default('internal'),
  status: z.enum(['library', 'candidate']).default('library'),
  /** one-click starting points shown in the inspector and the dictionary */
  presets: z.array(EffectPresetSchema).default([]),
});
export type EffectManifest = z.infer<typeof EffectManifestSchema>;

// ---------------------------------------------------------------- jobs (API)
export const JobTypeSchema = z.enum([
  'ingest',
  'transcribe',
  'tts',
  'roughcut_plan',
  'roughcut_apply',
  'roughcut_arrange',
  'roughcut_export',
  'music_plan',
  'storyboard_plan',
  'footage_analyze',
  'broll_match',
  'shot_generate',
  'preview_assemble',
  'review_fix',
  'vlm_qa',
  'ref_analyze',
  'final_render',
  'retro',
]);
export type JobType = z.infer<typeof JobTypeSchema>;
export const JobStatusSchema = z.enum(['queued', 'running', 'succeeded', 'failed', 'canceled', 'paused']);
export type JobStatus = z.infer<typeof JobStatusSchema>;

export interface JobRecord {
  id: string;
  projectId: string;
  type: JobType;
  status: JobStatus;
  progress: number;
  message: string;
  params: Record<string, unknown>;
  inputHash: string | null;
  provider: string | null;
  model: string | null;
  mock: boolean;
  tokensIn: number;
  tokensOut: number;
  calls: number;
  cost: number;
  retries: number;
  artifacts: string[];
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface JobEvent {
  jobId: string;
  kind: 'state' | 'log' | 'progress';
  at: string;
  job?: JobRecord;
  level?: 'info' | 'warn' | 'error';
  text?: string;
}

/** 10-最终成片/render_report.json */
export const RenderReportSchema = z.object({
  version: z.string(),
  file: relPath,
  srt: relPath,
  cover: relPath.optional(),
  width: z.number().int(),
  height: z.number().int(),
  fps: z.number().int(),
  durationSec: z.number(),
  shots: z.array(z.object({ id: z.string(), revision: z.number().int(), motion: z.boolean(), renderSec: z.number().optional() })),
  audio: z.object({ integratedLufs: z.number().optional(), truePeakDb: z.number().optional(), bgm: z.boolean() }),
  burnedSubtitles: z.boolean(),
  costCny: z.number(),
  renderSec: z.number(),
  createdAt: isoDate,
});
export type RenderReport = z.infer<typeof RenderReportSchema>;

/** 09-预览与审片/retro.json: what this project taught us, and proposed rule changes. */
export const RetroSchema = z.object({
  version: z.number().int(),
  source: SourceSchema,
  stats: z.object({
    comments: z.number().int(),
    byAuthor: z.record(z.string(), z.number()),
    fixesAccepted: z.number().int(),
    fixesRejected: z.number().int(),
    shotRevisions: z.number().int(),
    previews: z.number().int(),
    costCny: z.number(),
    costByJob: z.record(z.string(), z.number()),
  }),
  learnings: z.array(z.string()),
  /** rules to add to AGENTS.md (section → lines); applied only when the human accepts */
  rules: z.array(z.object({ id: z.string(), section: z.string(), text: z.string(), evidence: z.array(z.string()), status: z.enum(['proposed', 'accepted', 'rejected']) })),
  createdAt: isoDate,
});
export type Retro = z.infer<typeof RetroSchema>;
