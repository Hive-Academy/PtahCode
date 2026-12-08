import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type {
  DoctorBatchPlan,
  DoctorBatchResult,
  DoctorBatchRow,
  TasksHygieneError,
} from '@ptah-extension/shared';
import {
  TaskDoctorBatchDialogComponent,
  hygieneErrorText,
} from './task-doctor-batch-dialog.component';
import type { TaskHygieneState } from '../services/tasks-store.service';

describe('TaskDoctorBatchDialogComponent', () => {
  const plan = (rows: DoctorBatchRow[]): DoctorBatchPlan => ({
    planId: 'plan-1',
    base: 'main',
    baseSha: 'abcdef1234567',
    commitsRead: 0,
    openTasksChecked: 12,
    rows,
    targetRoot: '/wt/.ptah/specs',
    targetBranch: 'chore/task-hygiene-20261207-101010',
    targetWorktree: '/wt',
    plannedCloseOutRuns: 0,
    queueCap: 2,
    closeOutHookEnabled: false,
  });
  const repair: DoctorBatchRow = {
    id: 'repair:TASK_A',
    kind: 'repair',
    taskId: 'TASK_A',
    title: 'Fix A',
    evidence: {
      kind: 'carrier-defects',
      defects: ['bom', 'status-alias'],
      declaredStatus: 'completed',
    },
    changes: ['strip BOM', 'status: completed → done'],
    becomesTerminal: true,
    defaultSelected: true,
    proposedText: '---\nstatus: done\n---\n',
    ageDays: 3,
  };
  const adopt: DoctorBatchRow = {
    id: 'adopt:TASK_B',
    kind: 'adopt',
    taskId: 'TASK_B',
    title: 'Adopt B',
    evidence: { kind: 'adoption', inferredStatus: 'backlog', inferredFrom: [] },
    changes: ['status: backlog (inferred)'],
    becomesTerminal: false,
    defaultSelected: true,
    proposedText: '---\nstatus: backlog\n---\n',
    ageDays: 10,
  };
  const retire = {
    ...repair,
    id: 'merged:TASK_C',
    kind: 'merged',
    taskId: 'TASK_C',
    defaultSelected: false,
    proposedText: null,
  } as unknown as DoctorBatchRow;
  const result: DoctorBatchResult = {
    batchId: '20261207-101010',
    applied: [{ rowId: repair.id, taskId: 'TASK_A', kind: 'repair' }],
    skipped: [],
    failed: [],
    deliveredAs: 'commit',
    commitSha: '1234567abcdef',
    prNumber: null,
    prUrl: null,
    targetBranch: 'chore/task-hygiene-20261207-101010',
    targetWorktree: '/wt',
    closeOutRunsStarted: 0,
  };
  const state = (over: Partial<TaskHygieneState>): TaskHygieneState => ({
    phase: 'ready',
    plan: null,
    result: null,
    progress: null,
    error: null,
    undoing: false,
    undoneCommitSha: null,
    undoError: null,
    diffLoading: false,
    diff: null,
    diffError: null,
    ...over,
  });

  function render(
    value: TaskHygieneState,
  ): ComponentFixture<TaskDoctorBatchDialogComponent> {
    TestBed.configureTestingModule({
      imports: [TaskDoctorBatchDialogComponent],
    });
    const fixture = TestBed.createComponent(TaskDoctorBatchDialogComponent);
    fixture.componentRef.setInput('state', value);
    fixture.detectChanges();
    return fixture;
  }
  const el = (root: ComponentFixture<unknown>) =>
    root.nativeElement as HTMLElement;
  const q = (fixture: ComponentFixture<unknown>, id: string) =>
    el(fixture).querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const all = (fixture: ComponentFixture<unknown>, id: string) =>
    Array.from(
      el(fixture).querySelectorAll<HTMLInputElement>(`[data-testid="${id}"]`),
    );

  it('scanning: announces the scan and offers only Cancel', () => {
    const fixture = render(state({ phase: 'scanning' }));
    expect(q(fixture, 'tasks-doctor-scanning')?.getAttribute('role')).toBe(
      'status',
    );
    expect(q(fixture, 'tasks-doctor-cancel')).not.toBeNull();
    expect(q(fixture, 'tasks-doctor-apply')).toBeNull();
  });

  it('empty: says nothing needs fixing and offers Close', () => {
    const fixture = render(state({ plan: plan([]) }));
    expect(q(fixture, 'tasks-doctor-empty')?.textContent).toContain(
      'Nothing to retire and no task file needs fixing.',
    );
    expect(q(fixture, 'tasks-doctor-empty')?.textContent).toContain('abcdef1');
    expect(q(fixture, 'tasks-doctor-close')).not.toBeNull();
  });

  it('only rows a later update handles: neutral line, no Apply', () => {
    const fixture = render(state({ plan: plan([retire]) }));
    expect(
      q(fixture, 'tasks-doctor-none-fixable')?.textContent?.trim(),
    ).toMatch(
      /^No task file needs fixing\. Other cleanup arrives in a later\s+update\.$/,
    );
    expect(q(fixture, 'tasks-doctor-empty')).toBeNull();
    expect(q(fixture, 'tasks-doctor-apply')).toBeNull();
    expect(q(fixture, 'tasks-doctor-close')).not.toBeNull();
  });

  it('populated: renders only Fix task files rows, repairs first', () => {
    const fixture = render(state({ plan: plan([adopt, retire, repair]) }));
    const rows = Array.from(
      el(fixture).querySelectorAll('[data-testid^="tasks-doctor-row-TASK"]'),
    ).map((r) => r.getAttribute('data-testid'));
    expect(rows).toEqual([
      'tasks-doctor-row-TASK_A',
      'tasks-doctor-row-TASK_B',
    ]);
    expect(q(fixture, 'tasks-doctor-lead')?.textContent).toContain(
      'chore/task-hygiene-20261207-101010',
    );
    expect(q(fixture, 'tasks-doctor-row-preview')?.textContent).toContain(
      'status: done',
    );
  });

  it('starts from defaultSelected and updates counts, X1 and Apply live', () => {
    const fixture = render(state({ plan: plan([repair, adopt]) }));
    const [first] = all(fixture, 'tasks-doctor-row-toggle');
    expect(first.checked).toBe(true);
    expect(q(fixture, 'tasks-doctor-selected')?.textContent).toMatch(
      /2 of 2\s+selected/,
    );
    expect(q(fixture, 'tasks-doctor-x1-line')?.textContent).toBe(
      '1 task(s) move to a finished status. Close-out runs this starts: 0.',
    );

    first.focus();
    first.click();
    fixture.detectChanges();

    expect(document.activeElement).toBe(first);
    expect(q(fixture, 'tasks-doctor-apply')?.textContent?.trim()).toBe(
      'Apply 1 change(s)',
    );
    expect(q(fixture, 'tasks-doctor-x1-line')?.textContent).toContain(
      '0 task(s) move',
    );
    const group = q(fixture, 'tasks-doctor-group-toggle') as HTMLInputElement;
    expect(group.indeterminate).toBe(true);
  });

  it('points each repair checkbox at its changes line', () => {
    const fixture = render(state({ plan: plan([repair]) }));
    const box = all(fixture, 'tasks-doctor-row-toggle')[0];
    const [changesId] = (box.getAttribute('aria-describedby') ?? '').split(' ');
    expect(el(fixture).querySelector(`#${changesId}`)?.textContent).toContain(
      'strip BOM',
    );
    expect(box.getAttribute('aria-label')).toBe('Fix TASK_A');
  });

  it('group checkbox toggles all, and Apply emits the selected ids', () => {
    const fixture = render(state({ plan: plan([repair, adopt]) }));
    const emitted: (readonly string[])[] = [];
    fixture.componentInstance.applied.subscribe((ids) => emitted.push(ids));

    q(fixture, 'tasks-doctor-group-toggle')?.click();
    fixture.detectChanges();
    expect(
      (q(fixture, 'tasks-doctor-apply') as HTMLButtonElement).disabled,
    ).toBe(true);

    q(fixture, 'tasks-doctor-group-toggle')?.click();
    fixture.detectChanges();
    q(fixture, 'tasks-doctor-apply')?.click();

    expect(emitted).toEqual([[repair.id, adopt.id]]);
  });

  it('focuses the group checkbox first and traps Tab inside the dialog', async () => {
    const fixture = render(state({ plan: plan([repair]) }));
    await fixture.whenStable();
    const group = q(fixture, 'tasks-doctor-group-toggle') as HTMLElement;
    expect(document.activeElement).toBe(group);

    const event = new KeyboardEvent('keydown', {
      key: 'Tab',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    group.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(q(fixture, 'tasks-doctor-apply'));
  });

  it('applying: shows progress and Escape does not close', () => {
    const fixture = render(
      state({
        phase: 'applying',
        plan: plan([repair]),
        progress: { done: 1, total: 4 },
      }),
    );
    let closed = 0;
    fixture.componentInstance.closed.subscribe(() => closed++);
    const bar = q(fixture, 'tasks-doctor-progress');
    expect(bar?.getAttribute('aria-valuenow')).toBe('1');
    expect(bar?.getAttribute('aria-valuemax')).toBe('4');

    el(fixture)
      .querySelector('dialog')
      ?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );

    expect(closed).toBe(0);
  });

  it('success: names the commit and offers Undo and View changes', () => {
    const fixture = render(
      state({ phase: 'applied', plan: plan([repair]), result }),
    );
    const undo: string[] = [];
    const diff: string[] = [];
    fixture.componentInstance.undo.subscribe((id) => undo.push(id));
    fixture.componentInstance.viewChanges.subscribe((id) => diff.push(id));

    expect(el(fixture).querySelector('h2')?.textContent?.trim()).toBe(
      'Applied 1 changes',
    );
    expect(q(fixture, 'tasks-doctor-delivery-line')?.textContent).toMatch(
      /Committed on branch\s+chore\/task-hygiene-20261207-101010\s+· commit\s+1234567/,
    );
    q(fixture, 'tasks-doctor-undo')?.click();
    fixture.detectChanges();
    expect(undo).toEqual([]);
    q(fixture, 'tasks-doctor-undo')?.click();
    q(fixture, 'tasks-doctor-view-changes')?.click();
    expect(undo).toEqual([result.batchId]);
    expect(diff).toEqual([result.batchId]);
  });

  it('pull request delivery links the PR instead of View changes', () => {
    const fixture = render(
      state({
        phase: 'applied',
        result: {
          ...result,
          deliveredAs: 'pr',
          prNumber: 7,
          prUrl: 'https://github.com/o/r/pull/7',
        },
      }),
    );
    expect(q(fixture, 'tasks-doctor-open-pr')?.getAttribute('href')).toBe(
      'https://github.com/o/r/pull/7',
    );
    expect(q(fixture, 'tasks-doctor-view-changes')).toBeNull();
  });

  it('partial failure: lists applied, skipped and failed with reasons', () => {
    const fixture = render(
      state({
        phase: 'applied',
        result: {
          ...result,
          skipped: [
            {
              rowId: adopt.id,
              taskId: 'TASK_B',
              kind: 'adopt',
              reason: 'changed-since-preview',
              message: 'The carrier changed since the preview.',
            },
          ],
          failed: [
            {
              rowId: 'repair:TASK_D',
              taskId: 'TASK_D',
              kind: 'repair',
              reason: 'write-failed',
            },
          ],
        },
      }),
    );
    expect(el(fixture).querySelector('h2')?.textContent?.trim()).toBe(
      'Applied 1 of 3 changes',
    );
    expect(q(fixture, 'tasks-doctor-skipped-line')?.textContent).toContain(
      'The carrier changed since the preview.',
    );
    expect(q(fixture, 'tasks-doctor-failed-line')?.textContent).toContain(
      'write-failed',
    );
  });

  it('after undo: states the discard and hides Undo', () => {
    const fixture = render(
      state({
        phase: 'applied',
        result,
        undoneCommitSha: '1234567abcdef',
      }),
    );
    expect(q(fixture, 'tasks-doctor-undone')?.textContent).toContain('1234567');
    expect(q(fixture, 'tasks-doctor-undo')).toBeNull();
  });

  it('after undo: a diff that lands late is not shown', () => {
    const fixture = render(
      state({
        phase: 'applied',
        result,
        undoneCommitSha: '1234567abcdef',
        diff: {
          ok: true,
          files: [{ path: 'a/task.md', patch: '+x' }],
          truncated: false,
        },
        diffError: { code: 'DIFF_FAILED', message: 'late' },
      }),
    );
    expect(q(fixture, 'tasks-doctor-diff')).toBeNull();
    expect(q(fixture, 'tasks-doctor-diff-error')).toBeNull();
  });

  it('error: an unconfirmed apply names the branch to check', () => {
    const fixture = render(
      state({
        phase: 'error',
        error: {
          code: 'APPLY_UNCONFIRMED',
          message: 'timeout',
          targetBranch: 'chore/task-hygiene-20261207-101010',
        },
      }),
    );
    const text = q(fixture, 'tasks-doctor-error')?.textContent ?? '';
    expect(text).toContain('Apply did not report back');
    expect(text).toContain(
      'The batch may still have completed. Check branch chore/task-hygiene-20261207-101010',
    );
    expect(text).not.toContain('rolled back');
  });

  it('error: maps the code to text and offers Scan again', () => {
    const fixture = render(
      state({
        phase: 'error',
        error: { code: 'GIT_HISTORY_UNREADABLE', message: 'raw' },
      }),
    );
    let rescans = 0;
    fixture.componentInstance.rescan.subscribe(() => rescans++);
    const alert = q(fixture, 'tasks-doctor-error');
    expect(alert?.getAttribute('role')).toBe('alert');
    expect(alert?.textContent).toContain('Could not read git history');
    q(fixture, 'tasks-doctor-rescan')?.click();
    expect(rescans).toBe(1);
  });

  it('hygieneErrorText falls back to the host message for an unknown code', () => {
    expect(
      hygieneErrorText({
        code: 'NEW_CODE' as TasksHygieneError['code'],
        message: 'host says',
      }),
    ).toEqual({ title: 'The batch failed', body: 'host says' });
  });
});
