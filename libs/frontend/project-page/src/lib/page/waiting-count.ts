import type { ProjectView } from '../state/apply-outbox';

/**
 * How many things need the user now: decisions that wait (not put on hold)
 * plus questions with no answer. The waiting panel, the dashboard card and the
 * "N waiting" text on the Chat tab all use this one count.
 */
export function waitingCount(view: ProjectView | null): number {
  if (!view) return 0;
  const decisions = view.decisions.filter(
    (v) => v.waiting && v.standing !== 'deferred',
  ).length;
  const questions = view.questions.filter(
    (q) => q.question.answer === null,
  ).length;
  return decisions + questions;
}
