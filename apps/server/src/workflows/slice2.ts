import { previewAssembleHandler } from './assemble';
import { finalRenderHandler } from './final';
import { brollMatchHandler, footageAnalyzeHandler } from './footage';
import { retroHandler } from './retro';
import { musicPlanHandler } from './music';
import { shotGenerateHandler } from './motion';
import { qaHandler } from './qa';
import { reviewFixHandler } from './review';
import type { Services } from './services';
import { storyboardHandler } from './storyboard';

/** Slice 2+ job handlers. */
export function registerSlice2(s: Services) {
  s.queue.register('music_plan', 'ai', musicPlanHandler(s));
  s.queue.register('storyboard_plan', 'ai', storyboardHandler(s));
  s.queue.register('footage_analyze', 'ai', footageAnalyzeHandler(s));
  s.queue.register('broll_match', 'ai', brollMatchHandler(s));
  s.queue.register('shot_generate', 'render', shotGenerateHandler(s));
  s.queue.register('preview_assemble', 'render', previewAssembleHandler(s));
  s.queue.register('review_fix', 'render', reviewFixHandler(s));
  s.queue.register('vlm_qa', 'render', qaHandler(s));
  s.queue.register('final_render', 'render', finalRenderHandler(s));
  s.queue.register('retro', 'ai', retroHandler(s));
}
