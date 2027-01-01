import { ingestHandler } from './ingest';
import { roughcutApplyHandler, roughcutArrangeHandler, roughcutExportHandler, roughcutPlanHandler } from './roughcut';
import type { Services } from './services';
import { transcribeHandler } from './transcribe';
import { ttsHandler } from './tts';
import { registerSlice2 } from './slice2';

export function registerWorkflows(s: Services) {
  s.queue.register('ingest', 'media', ingestHandler(s));
  s.queue.register('transcribe', 'ai', transcribeHandler(s));
  s.queue.register('tts', 'ai', ttsHandler(s));
  s.queue.register('roughcut_plan', 'ai', roughcutPlanHandler(s));
  s.queue.register('roughcut_apply', 'ai', roughcutApplyHandler(s));
  s.queue.register('roughcut_arrange', 'ai', roughcutArrangeHandler(s));
  s.queue.register('roughcut_export', 'render', roughcutExportHandler(s));
  registerSlice2(s);
}
