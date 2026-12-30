import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type {
  DoctorBatchEvidence,
  DoctorBatchPlan,
  DoctorBatchResult,
  DoctorBatchRow,
  TasksHygieneError,
} from '@ptah-extension/shared';
import {
  TaskDoctorBatchDialogComponent,
  formatDoctorBatchEvidence,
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
  const mergedRow: DoctorBatchRow = {
    id: 'merged:TASK_C',
    kind: 'merged',
    taskId: 'TASK_C',
    title: 'Merged C',
    evidence: {
      kind: 'merged',
      strength: 'weak',
      shortSha: '4f2a91c',
      date: '2026-11-02',
      subject: 'fix(chat): keep scroll (TASK_C)',
      prNumber: 1490,
    },
    changes: ['status: backlog → cancelled', '+ archive tag'],
    becomesTerminal: true,
    defaultSelected: false,
    proposedText: null,
    ageDays: 20,
  };
  const supersededRow: DoctorBatchRow = {
    id: 'superseded:TASK_D',
    kind: 'superseded',
    taskId: 'TASK_D',
    title: 'Superseded D',
    evidence: {
      kind: 'superseded',
      supersededBy: 'TASK_2026_2413',
      supersededByTitle: 'Kanban columns use the board width',
      relation: 'duplicates',
    },
    changes: [
      'status: backlog → cancelled',
      '+ superseded_by: TASK_2026_2413',
      '+ archive tag',
    ],
    becomesTerminal: true,
    defaultSelected: false,
    proposedText: null,
    ageDays: 15,
  };
  const artifactsRow: DoctorBatchRow = {
    id: 'artifacts:TASK_E',
    kind: 'artifacts',
    taskId: 'TASK_E',
    title: 'Artifacts E',
    evidence: {
      kind: 'artifacts',
      artifacts: ['code-logic-review.md (APPROVED)', 'test-report.md (pass)'],
    },
    changes: ['status: in_progress → cancelled', '+ archive tag'],
    becomesTerminal: true,
    defaultSelected: false,
    proposedText: null,
    ageDays: 12,
  };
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

  it('previews the surviving successor when the intermediate row is selected', () => {
    const intermediate = {
      ...mergedRow,
      taskId: 'TASK_2026_2413',
      supersededBy: 'TASK_LAST',
    };
    const fixture = render(
      state({ plan: plan([supersededRow, intermediate]) }),
    );
    const boxes = all(fixture, 'tasks-doctor-row-toggle');
    for (const box of boxes) box.click();
    fixture.detectChanges();
    const changes = all(fixture, 'tasks-doctor-row-changes').map(
      (node) => node.textContent,
    );
    expect(
      changes.some((text) => text?.includes('+ superseded_by: TASK_LAST')),
    ).toBe(true);
    boxes[0].click();
    fixture.detectChanges();
    expect(el(fixture).textContent).toContain(
      '+ superseded_by: TASK_2026_2413',
    );
  });

  it.each([false, true])(
    'counts only resolved retirements in the footer and terminal breakdown (cycle=%s)',
    (cycle) => {
      const merged = {
        ...mergedRow,
        taskId: 'TASK_2026_2413',
        supersededBy: cycle ? supersededRow.taskId : undefined,
      };
      const fixture = render(state({ plan: plan([supersededRow, merged]) }));
      for (const box of all(fixture, 'tasks-doctor-row-toggle')) box.click();
      fixture.detectChanges();
      const apply = q(fixture, 'tasks-doctor-apply') as HTMLButtonElement;
      expect(apply.disabled).toBe(cycle);
      expect(apply.textContent).toContain(
        'Apply ' + (cycle ? 0 : 2) + ' change(s)',
      );
      const changes = all(fixture, 'tasks-doctor-row-changes').map(
        (node) => node.textContent,
      );
      if (cycle) {
        expect(changes.every((text) => text?.includes('Deferred'))).toBe(true);
        expect(
          q(fixture, 'tasks-doctor-x1-line')?.textContent ?? '',
        ).not.toContain('2 retired');
      } else {
        expect(
          changes.some((text) =>
            text?.includes('+ superseded_by: TASK_2026_2413'),
          ),
        ).toBe(true);
        expect(q(fixture, 'tasks-doctor-x1-line')?.textContent).toContain(
          '2 retired',
        );
      }
    },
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

  it('retirement-only plan: renders only non-empty retirement groups, unselected by default', () => {
    const fixture = render(state({ plan: plan([mergedRow, artifactsRow]) }));
    expect(q(fixture, 'tasks-doctor-empty')).toBeNull();
    expect(q(fixture, 'tasks-doctor-group-fix')).toBeNull();
    expect(q(fixture, 'tasks-doctor-group-merged')).not.toBeNull();
    expect(q(fixture, 'tasks-doctor-group-superseded')).toBeNull();
    expect(q(fixture, 'tasks-doctor-group-artifacts')).not.toBeNull();
    const mergedHint =
      q(fixture, 'tasks-doctor-group-hint-merged')?.textContent ?? '';
    expect(mergedHint).toContain('cancelled and archived');
    expect(mergedHint).toContain('Not selected by default.');
    expect(mergedHint).not.toContain('only archives');
    expect(
      (q(fixture, 'tasks-doctor-apply') as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(q(fixture, 'tasks-doctor-selected')?.textContent?.trim()).toBe(
      '0 of 2 selected',
    );
  });

  it('populated: renders Fix task files (repairs first) followed by retirement groups with per-row evidence', () => {
    const fixture = render(
      state({
        plan: plan([adopt, artifactsRow, mergedRow, repair, supersededRow]),
      }),
    );
    const groups = Array.from(
      el(fixture).querySelectorAll('[data-testid^="tasks-doctor-group-"]'),
    )
      .map((g) => g.getAttribute('data-testid'))
      .filter(
        (id) =>
          id !== null &&
          !id.includes('toggle') &&
          !id.includes('count') &&
          !id.includes('hint'),
      );
    expect(groups).toEqual([
      'tasks-doctor-group-fix',
      'tasks-doctor-group-merged',
      'tasks-doctor-group-superseded',
      'tasks-doctor-group-artifacts',
    ]);
    const rows = Array.from(
      el(fixture).querySelectorAll('[data-testid^="tasks-doctor-row-TASK"]'),
    ).map((r) => r.getAttribute('data-testid'));
    expect(rows).toEqual([
      'tasks-doctor-row-TASK_A',
      'tasks-doctor-row-TASK_B',
      'tasks-doctor-row-TASK_C',
      'tasks-doctor-row-TASK_D',
      'tasks-doctor-row-TASK_E',
    ]);
    expect(q(fixture, 'tasks-doctor-lead')?.textContent).toContain(
      'chore/task-hygiene-20261207-101010',
    );
    expect(q(fixture, 'tasks-doctor-row-preview')?.textContent).toContain(
      'status: done',
    );
    // Retirement rows render no task.md preview and show their typed evidence.
    expect(
      q(fixture, 'tasks-doctor-row-TASK_C')?.querySelector(
        '[data-testid="tasks-doctor-row-preview"]',
      ),
    ).toBeNull();
    expect(q(fixture, 'tasks-doctor-row-TASK_C')?.textContent).toContain(
      'merged (git)',
    );
    expect(q(fixture, 'tasks-doctor-row-TASK_C')?.textContent).toContain(
      '4f2a91c',
    );
    expect(q(fixture, 'tasks-doctor-row-TASK_C')?.textContent).toContain(
      'PR #1490',
    );
    expect(q(fixture, 'tasks-doctor-row-TASK_D')?.textContent).toContain(
      'Replaced by',
    );
    expect(q(fixture, 'tasks-doctor-row-TASK_D')?.textContent).toContain(
      'TASK_2026_2413',
    );
    expect(q(fixture, 'tasks-doctor-row-TASK_E')?.textContent).toContain(
      'code-logic-review.md (APPROVED)',
    );
    // Only repair + adopt start selected; retirement rows are opt-in.
    expect(q(fixture, 'tasks-doctor-selected')?.textContent?.trim()).toBe(
      '2 of 5 selected',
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

  it.each([undefined, true] as const)(
    'says in one line that files of the diff are hidden (someFilesHidden=%s)',
    (someFilesHidden) => {
      const fixture = render(
        state({
          phase: 'applied',
          result,
          diff: {
            ok: true,
            files: [{ path: 'a/task.md', patch: '+x' }],
            truncated: false,
            someFilesHidden,
          },
        }),
      );
      expect(q(fixture, 'tasks-doctor-diff')?.textContent).toContain('+x');
      expect(q(fixture, 'tasks-doctor-diff-hidden')?.textContent?.trim()).toBe(
        someFilesHidden && 'Some files are not available from this device.',
      );
    },
  );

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

  it('hidden row text: shows one message instead of an empty preview', () => {
    const hidden: DoctorBatchRow = {
      ...repair,
      id: 'repair:TASK_HIDDEN',
      taskId: 'TASK_HIDDEN',
      title: 'TASK_HIDDEN',
      proposedText: '',
      contentHidden: true,
    };
    const fixture = render(state({ plan: plan([hidden, repair]) }));

    const hiddenRow = q(fixture, 'tasks-doctor-row-TASK_HIDDEN');
    expect(
      hiddenRow
        ?.querySelector('[data-testid="tasks-doctor-row-hidden"]')
        ?.textContent?.trim(),
    ).toBe('This file is not available on a remote device.');
    expect(hiddenRow?.querySelector('details, summary, pre')).toBeNull();

    // The row the caller may read keeps its preview and has no message.
    const normalRow = q(fixture, 'tasks-doctor-row-TASK_A');
    expect(normalRow?.querySelector('summary')?.textContent).toContain(
      'Preview task.md',
    );
    expect(normalRow?.querySelector('pre')?.textContent).toBe(
      repair.proposedText,
    );
    expect(all(fixture, 'tasks-doctor-row-hidden')).toHaveLength(1);
  });

  it('hidden diff file: shows one message instead of an empty patch', () => {
    const fixture = render(
      state({
        phase: 'applied',
        result,
        diff: {
          ok: true,
          files: [
            { path: 'a/hidden.md', patch: '', contentHidden: true },
            { path: 'b/task.md', patch: '+status: done' },
          ],
          truncated: false,
        },
      }),
    );

    const diff = q(fixture, 'tasks-doctor-diff');
    expect(diff?.textContent).toContain('a/hidden.md');
    expect(
      all(fixture, 'tasks-doctor-diff-hidden').map((node) =>
        node.textContent?.trim(),
      ),
    ).toEqual(['This file is not available on a remote device.']);
    const patches = Array.from(diff?.querySelectorAll('pre') ?? []);
    expect(patches.map((node) => node.textContent)).toEqual(['+status: done']);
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

  it('keeps keyboard focus on the toggled group checkbox and row checkbox across retirement groups', () => {
    const fixture = render(
      state({ plan: plan([repair, mergedRow, supersededRow]) }),
    );
    const groupToggles = all(fixture, 'tasks-doctor-group-toggle');
    expect(groupToggles).toHaveLength(3);

    const mergedGroupToggle = groupToggles[1];
    expect(mergedGroupToggle.getAttribute('aria-label')).toBe(
      'Select all in Merged on main',
    );
    mergedGroupToggle.focus();
    mergedGroupToggle.click();
    fixture.detectChanges();
    expect(document.activeElement).toBe(mergedGroupToggle);
    expect(mergedGroupToggle.checked).toBe(true);
    expect(q(fixture, 'tasks-doctor-selected')?.textContent?.trim()).toBe(
      '2 of 3 selected',
    );
    expect(q(fixture, 'tasks-doctor-x1-line')?.textContent).toContain(
      '2 task(s) move to a finished status.',
    );

    // Toggling a retirement row checkbox keeps focus on it and updates its group count.
    const rowToggles = all(fixture, 'tasks-doctor-row-toggle');
    const mergedRowToggle = rowToggles[1];
    expect(mergedRowToggle.getAttribute('aria-label')).toBe('Retire TASK_C');
    mergedRowToggle.focus();
    mergedRowToggle.click();
    fixture.detectChanges();
    expect(document.activeElement).toBe(mergedRowToggle);
    expect(mergedRowToggle.checked).toBe(false);
    expect(mergedGroupToggle.checked).toBe(false);
  });

  it('emits openTask when clicking a superseded target link in a retirement row', () => {
    const fixture = render(state({ plan: plan([supersededRow]) }));
    const opened: string[] = [];
    fixture.componentInstance.openTask.subscribe((id) => opened.push(id));

    const link = q(fixture, 'tasks-doctor-superseded-link');
    expect(link?.textContent?.trim()).toBe('TASK_2026_2413');
    link?.click();
    expect(opened).toEqual(['TASK_2026_2413']);
  });

  it('uses num tabular-nums on dialog counts', () => {
    const fixture = render(state({ plan: plan([repair, mergedRow]) }));
    const groupCounts = el(fixture).querySelectorAll(
      '[data-testid="tasks-doctor-group-count"]',
    );
    expect(groupCounts.length).toBe(2);
    for (const node of Array.from(groupCounts)) {
      expect(node.classList.contains('num')).toBe(true);
      expect(node.classList.contains('tabular-nums')).toBe(true);
    }
    const footerCount = q(fixture, 'tasks-doctor-selected');
    expect(footerCount?.classList.contains('num')).toBe(true);
    expect(footerCount?.classList.contains('tabular-nums')).toBe(true);
  });

  it('success: reports retired and fixed counts separately and shows the Show archived note', () => {
    const fixture = render(
      state({
        phase: 'applied',
        plan: plan([repair, mergedRow]),
        result: {
          ...result,
          applied: [
            { rowId: repair.id, taskId: 'TASK_A', kind: 'repair' },
            { rowId: mergedRow.id, taskId: 'TASK_C', kind: 'merged' },
          ],
        },
      }),
    );
    expect(q(fixture, 'tasks-doctor-applied-line')?.textContent).toMatch(
      /2 applied ·\s*1 tasks retired,\s*1 task files fixed/,
    );
    expect(q(fixture, 'tasks-doctor-archived-note')?.textContent).toContain(
      'Show archived',
    );
  });

  it('formatDoctorBatchEvidence handles every DoctorBatchEvidence variant exhaustively (Finding 1)', () => {
    const variants: DoctorBatchEvidence[] = [
      {
        kind: 'carrier-defects',
        defects: ['bom', 'status-alias'],
        declaredStatus: 'completed',
      },
      {
        kind: 'adoption',
        inferredStatus: 'in_progress',
        inferredFrom: ['implementation-plan.md'],
      },
      {
        kind: 'merged',
        strength: 'strong',
        shortSha: 'abc1234',
        date: '2026-12-01',
        subject: 'feat: ship it',
        prNumber: 42,
      },
      {
        kind: 'superseded',
        supersededBy: 'TASK_2026_999',
        supersededByTitle: 'Newer task',
        relation: 'relates_to',
      },
      {
        kind: 'artifacts',
        artifacts: ['test-report.md (pass)'],
      },
    ];
    const outputs = variants.map((v) => formatDoctorBatchEvidence(v));
    expect(outputs[0]).toContain('byte order mark');
    expect(outputs[1]).toContain('implementation-plan.md');
    expect(outputs[2]).toContain(
      'merged (git) abc1234 2026-12-01 feat: ship it · PR #42',
    );
    expect(outputs[3]).toContain('Replaced by TASK_2026_999 (Newer task)');
    expect(outputs[4]).toContain('Found test-report.md (pass)');
  });

  it('Finding 3: one selected superseded row with close-out enabled reports 0 runs and no cap warning', () => {
    const fixture = render(
      state({
        plan: {
          ...plan([supersededRow]),
          closeOutHookEnabled: true,
          queueCap: 2,
        },
      }),
    );

    const [toggle] = all(fixture, 'tasks-doctor-row-toggle');
    toggle.click();
    fixture.detectChanges();

    expect(q(fixture, 'tasks-doctor-x1-line')?.textContent).toBe(
      '1 task(s) move to a finished status. 1 retired (no close-out run). Close-out runs this starts: 0.',
    );
  });

  it('Finding 3: a mix of retired and non-retired terminal rows splits terminal changes, retired rows, runs, and deferrals accurately', () => {
    const repair2: DoctorBatchRow = {
      ...repair,
      id: 'repair:TASK_A2',
      taskId: 'TASK_A2',
      title: 'Second terminal repair',
      ageDays: 4,
    };
    const fixture = render(
      state({
        plan: {
          ...plan([repair, repair2, supersededRow]),
          closeOutHookEnabled: true,
          queueCap: 1,
        },
      }),
    );

    // Select the superseded row in addition to the two default-selected terminal repairs.
    const toggles = all(fixture, 'tasks-doctor-row-toggle');
    toggles[2].click();
    fixture.detectChanges();

    expect(q(fixture, 'tasks-doctor-apply')?.textContent).toContain(
      'Apply 2 change(s)',
    );
    expect(q(fixture, 'tasks-doctor-x1-line')?.textContent).toBe(
      '2 task(s) move to a finished status. 1 retired (no close-out run). Close-out runs this starts: 1 (at most 1 at a time; 1 deferred to a later batch).',
    );
  });
});
