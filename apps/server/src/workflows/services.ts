import { AiGateway } from '@vibedeck/ai';
import type { JobProject, JobQueue } from '../jobs';
import type { ProjectHandle, ProjectService } from '../projects';
import { aiSettings, getSecret, loadSettings } from '../settings';

export interface Services {
  projects: ProjectService;
  queue: JobQueue;
}

export const gateway = () => new AiGateway(aiSettings(loadSettings()), getSecret);

export function jobProject(s: Services, h: ProjectHandle): JobProject {
  return { id: h.id, root: h.root, budgetLimit: () => s.projects.read(h).budgetLimit };
}
