import type { ProjectStage, ShotStatus } from './schemas';

/** Allowed shot transitions (plan §2.3 C): draft → planned → generating → preview → needs_review → approved → locked → rendered. */
const SHOT_NEXT: Record<ShotStatus, ShotStatus[]> = {
  draft: ['planned'],
  planned: ['generating', 'draft'],
  generating: ['preview', 'planned'],
  preview: ['needs_review', 'generating', 'approved'],
  needs_review: ['generating', 'approved', 'preview'],
  approved: ['locked', 'needs_review', 'generating'],
  locked: ['rendered', 'approved'], // locked → approved only through an explicit unlock
  rendered: ['locked', 'approved'],
};

export function canTransitionShot(from: ShotStatus, to: ShotStatus): boolean {
  return from === to || SHOT_NEXT[from].includes(to);
}

export function assertShotTransition(from: ShotStatus, to: ShotStatus): void {
  if (!canTransitionShot(from, to)) throw new Error(`illegal shot transition ${from} → ${to}`);
}

export const PROJECT_STAGES: ProjectStage[] = ['draft', 'transcribing', 'roughcut', 'music', 'storyboard', 'generating', 'reviewing', 'finalizing', 'done'];

export const stageIndex = (s: ProjectStage) => PROJECT_STAGES.indexOf(s);
/** Stages only move forward automatically; going back is an explicit user action. */
export const advanceStage = (cur: ProjectStage, next: ProjectStage): ProjectStage => (stageIndex(next) > stageIndex(cur) ? next : cur);
