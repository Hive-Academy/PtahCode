import type { TaskSpecSummary, TaskStatus } from '@ptah-extension/shared';
import {
  taskCompactSummary,
  taskDiscloseLabel,
} from './inspector-task-compact';

const task = (over: Partial<TaskSpecSummary> = {}): TaskSpecSummary =>
  ({
    id: 'TASK_2026_2492_b6ba',
    folderName: 'TASK_2026_2492_b6ba',
    status: 'in_progress',
    type: 'feat',
    title: 'Compact chat stats sidebar',
    labels: [],
    ...over,
  }) as TaskSpecSummary;

describe('taskCompactSummary', () => {
  it('shows the title, the status in words and the age for a read task', () => {
    const line = taskCompactSummary({
      status: 'ready',
      task: task(),
      taskId: 'TASK_2026_2492_b6ba',
      absencePill: null,
      lastModified: 1_700_000_000_000,
    });
    expect(line).toEqual({
      kind: 'task',
      status: 'in_progress',
      text: 'Compact chat stats sidebar',
      statusText: 'In Progress',
      tone: 'run',
      lastModified: 1_700_000_000_000,
      ariaLabel: 'Task Compact chat stats sidebar, In Progress',
    });
  });

  it('falls back to the id when the task has no title', () => {
    const line = taskCompactSummary({
      status: 'ready',
      task: task({ title: '   ' }),
      taskId: null,
      absencePill: null,
      lastModified: null,
    });
    expect(line?.text).toBe('TASK_2026_2492_b6ba');
    expect(line?.ariaLabel).toBe('Task TASK_2026_2492_b6ba, In Progress');
  });

  it.each<[TaskStatus, string]>([
    ['in_progress', 'run'],
    ['in_review', 'need'],
    ['blocked', 'error'],
    ['done', 'done'],
    ['backlog', 'idle'],
    ['cancelled', 'idle'],
  ])('tones %s as %s', (status, tone) => {
    const line = taskCompactSummary({
      status: 'ready',
      task: task({ status }),
      taskId: null,
      absencePill: null,
      lastModified: null,
    });
    expect(line?.tone).toBe(tone);
    // The accessible name always states the status, never only the colour.
    expect(line?.ariaLabel).toContain(line?.statusText ?? '');
  });

  it('says the refresh failed even when the held task still reads fine', () => {
    // handleDigestFailure publishes status 'error' with the held data, task
    // included, so a row that only looked at `task` would read as healthy.
    const line = taskCompactSummary({
      status: 'error',
      task: task(),
      taskId: 'TASK_1',
      absencePill: null,
      lastModified: 1_700_000_000_000,
    });
    expect(line?.kind).toBe('error');
    expect(line?.tone).toBe('error');
    expect(line?.text).toBe('Compact chat stats sidebar');
    expect(line?.statusText).toBe('In Progress \u00B7 not refreshed');
    expect(line?.ariaLabel).toBe(
      'Task Compact chat stats sidebar, In Progress, the last refresh failed',
    );
  });

  it('reports a read failure before anything else', () => {
    const line = taskCompactSummary({
      status: 'error',
      task: null,
      taskId: 'TASK_1',
      absencePill: 'Folder missing',
      lastModified: null,
    });
    expect(line?.kind).toBe('error');
    expect(line?.tone).toBe('error');
    expect(line?.ariaLabel).toBe('Task: the task could not be read');
  });

  it('names the task it is reading while it loads', () => {
    const line = taskCompactSummary({
      status: 'loading',
      task: null,
      taskId: 'TASK_1',
      absencePill: null,
      lastModified: null,
    });
    expect(line?.kind).toBe('loading');
    expect(line?.text).toBe('TASK_1');
    expect(line?.ariaLabel).toBe('Task TASK_1: reading');
  });

  it('carries the absence pill when the folder is not there', () => {
    const line = taskCompactSummary({
      status: 'unknown',
      task: null,
      taskId: null,
      absencePill: 'Folder missing',
      lastModified: null,
    });
    expect(line?.kind).toBe('absent');
    expect(line?.text).toBe('Folder missing');
    expect(line?.tone).toBe('need');
    expect(line?.ariaLabel).toBe('Task: Folder missing');
  });

  it('says nothing when there is nothing to report', () => {
    expect(
      taskCompactSummary({
        status: 'unknown',
        task: null,
        taskId: null,
        absencePill: null,
        lastModified: null,
      }),
    ).toBeNull();
    // A partial read without a task reports no task either.
    expect(
      taskCompactSummary({
        status: 'partial',
        task: null,
        taskId: null,
        absencePill: null,
        lastModified: null,
      }),
    ).toBeNull();
  });

  it('prefers a read task over a stale absence pill', () => {
    const line = taskCompactSummary({
      status: 'ready',
      task: task(),
      taskId: null,
      absencePill: 'Folder missing',
      lastModified: null,
    });
    expect(line?.kind).toBe('task');
  });
});

describe('taskDiscloseLabel', () => {
  it('names what opens and about which task', () => {
    const line = taskCompactSummary({
      status: 'ready',
      task: task(),
      taskId: null,
      absencePill: null,
      lastModified: null,
    });
    expect(taskDiscloseLabel(false, line)).toBe(
      'Show the full task detail for Compact chat stats sidebar',
    );
    expect(taskDiscloseLabel(true, line)).toBe(
      'Hide the task detail for Compact chat stats sidebar and show the compact row',
    );
  });

  it('stays a complete name without a task', () => {
    expect(taskDiscloseLabel(false, null)).toBe('Show the full task detail');
    expect(taskDiscloseLabel(true, null)).toBe(
      'Hide the task detail and show the compact row',
    );
  });
});
