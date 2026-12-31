import { ingestHandler } from './ingest';
import { roughcutApplyHandler, roughcutExportHandler, roughcutPlanHandler } from './roughcut';
import type { Services } from './services';
import { transcribeHandler } from './transcribe';
import { registerSlice2 } from './slice2';

export function registerWorkflows(s: Services) {
  s.queue.register('ingest', 'media', ingestHandler(s));
  s.queue.register('transcribe', 'ai', transcribeHandler(s));
  s.queue.register('roughcut_plan', 'ai', roughcutPlanHandler(s));
  s.queue.register('roughcut_apply', 'ai', roughcutApplyHandler(s));
  s.queue.register('roughcut_export', 'render', roughcutExportHandler(s));
  registerSlice2(s);
}
