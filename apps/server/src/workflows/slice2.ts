import { musicPlanHandler } from './music';
import { shotGenerateHandler } from './motion';
import type { Services } from './services';
import { storyboardHandler } from './storyboard';

/** Slice 2+ job handlers. */
export function registerSlice2(s: Services) {
  s.queue.register('music_plan', 'ai', musicPlanHandler(s));
  s.queue.register('storyboard_plan', 'ai', storyboardHandler(s));
  s.queue.register('shot_generate', 'render', shotGenerateHandler(s));
}
