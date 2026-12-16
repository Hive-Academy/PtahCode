/**
 * The closed state of the inspector's TASK section (TASK_2026_2492, concept
 * "C closed + D opened").
 *
 * The open state is the full card this component already drew. Closed, the
 * section is one short row: a status glyph, the title and the age. The
 * section shows ONE linked task, not a list, so the compact form summarises
 * every state the card can be in — loading, read failure, absence and ready —
 * in a single line, and never invents a task that is not there.
 *
 * The accessible name is built here, not in the template, because it replaces
 * the row's inner text and must therefore carry the status in words.
 */
import type { TaskSpecSummary, TaskStatus } from '@ptah-extension/shared';
import { TASK_STATUS_LABELS } from '@ptah-extension/tasks-ui/presentation';
import type { SectionStatus } from '../../../services/session-inspector';

/** Ink of the closed row. Never a text colour, only the glyph and a pill. */
export type TaskCompactTone = 'run' | 'need' | 'error' | 'done' | 'idle';

export interface TaskCompactSummary {
  readonly kind: 'loading' | 'error' | 'absent' | 'task';
  /** `null` unless a task was read; drives the glyph in the template. */
  readonly status: TaskStatus | null;
  /** The one visible line: a title, an absence pill or a failure sentence. */
  readonly text: string;
  /** The status word beside the title; `null` for the other kinds. */
  readonly statusText: string | null;
  readonly tone: TaskCompactTone;
  /** Newest change of the task folder; `null` when it is unknown. */
  readonly lastModified: number | null;
  readonly ariaLabel: string;
}

const STATUS_TONE: Readonly<Record<TaskStatus, TaskCompactTone>> = {
  backlog: 'idle',
  in_progress: 'run',
  in_review: 'need',
  blocked: 'error',
  done: 'done',
  cancelled: 'idle',
};

export interface TaskCompactInput {
  /**
   * Reader status; `undefined` before the first read. `partial` falls through
   * to the absence line, because a partial read without a task has nothing
   * else to report.
   */
  readonly status: SectionStatus | undefined;
  readonly task: TaskSpecSummary | null;
  /** Linked task id, known even while the task itself is still unread. */
  readonly taskId: string | null;
  /** `TaskAbsence.pill`; `null` when there is no absence to report. */
  readonly absencePill: string | null;
  readonly lastModified: number | null;
}

/**
 * One line for the closed section, or `null` when there is nothing to say and
 * the section should stay out of the sidebar altogether.
 */
export function taskCompactSummary(
  input: TaskCompactInput,
): TaskCompactSummary | null {
  const { status, task, taskId, absencePill, lastModified } = input;
  const failed = status === 'error';

  if (task) {
    const statusText = TASK_STATUS_LABELS[task.status];
    const title = task.title.trim() || task.id;
    // A failed refresh keeps the held task, so the row would otherwise read
    // as healthy while the newest read failed. The tone and the name both
    // have to say so, or the user sees nothing wrong until they open it.
    return {
      kind: failed ? 'error' : 'task',
      status: task.status,
      text: title,
      statusText: failed ? `${statusText} · not refreshed` : statusText,
      tone: failed ? 'error' : STATUS_TONE[task.status],
      lastModified,
      ariaLabel: failed
        ? `Task ${title}, ${statusText}, the last refresh failed`
        : `Task ${title}, ${statusText}`,
    };
  }

  if (failed) {
    return {
      kind: 'error',
      status: null,
      text: 'The task could not be read',
      statusText: null,
      tone: 'error',
      lastModified: null,
      ariaLabel: 'Task: the task could not be read',
    };
  }

  if (status === 'loading') {
    const of = taskId ? ` ${taskId}` : '';
    return {
      kind: 'loading',
      status: null,
      text: taskId ?? 'Reading the task',
      statusText: null,
      tone: 'idle',
      lastModified: null,
      ariaLabel: `Task${of}: reading`,
    };
  }

  if (absencePill) {
    return {
      kind: 'absent',
      status: null,
      text: absencePill,
      statusText: null,
      tone: 'need',
      lastModified: null,
      ariaLabel: `Task: ${absencePill}`,
    };
  }

  return null;
}

/**
 * The accessible name of the section's disclosure. An icon-only control has
 * no text to fall back on, so the name states what opens and about what.
 */
export function taskDiscloseLabel(
  open: boolean,
  summary: TaskCompactSummary | null,
): string {
  const about = summary?.kind === 'task' ? ` for ${summary.text}` : '';
  return open
    ? `Hide the task detail${about} and show the compact row`
    : `Show the full task detail${about}`;
}
