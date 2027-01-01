import { signal } from '@angular/core';
import { OverlayContainer } from '@angular/cdk/overlay';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type {
  ExcludedTaskFolder,
  TaskPrSkipReason,
  TasksSweepResult,
} from '@ptah-extension/shared';
import { PTAH_CLOCK, type PtahClock } from '@ptah-extension/ui';
import { TaskMaintenanceDialogComponent } from './task-maintenance-dialog.component';

function overlay(): HTMLElement {
  return TestBed.inject(OverlayContainer).getContainerElement();
}

function plan(over: Partial<TasksSweepResult> = {}): TasksSweepResult {
  return {
    candidates: [],
    deleted: [],
    skipped: [],
    previewOnly: true,
    ...over,
  };
}

/** Fixed clock for the drawer's relative "last check" time. */
const clock: PtahClock = {
  now: signal(new Date(2026, 11, 6, 9, 10).getTime()).asReadonly(),
  acquire: () => () => undefined,
};

describe('TaskMaintenanceDialogComponent', () => {
  function render(
    inputs: Partial<{
      sweep: TasksSweepResult | null;
      sweeping: boolean;
      exclusionsOpen: boolean;
      excludedCount: number;
      excludedFolders: readonly ExcludedTaskFolder[];
      namesUnavailable: boolean;
      prSkipCounts: Record<TaskPrSkipReason, number> | null;
      prLastScanAt: number | null;
      prScanError: string | null;
      prScanPending: boolean;
    }> = {},
  ): ComponentFixture<TaskMaintenanceDialogComponent> {
    TestBed.configureTestingModule({
      imports: [TaskMaintenanceDialogComponent],
      providers: [{ provide: PTAH_CLOCK, useValue: clock }],
    });
    const fixture = TestBed.createComponent(TaskMaintenanceDialogComponent);
    for (const [key, value] of Object.entries(inputs)) {
      fixture.componentRef.setInput(key, value);
    }
    fixture.detectChanges();
    return fixture;
  }

  const q = (
    fixture: ComponentFixture<TaskMaintenanceDialogComponent>,
    id: string,
  ) =>
    (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(
      `[data-testid="${id}"]`,
    ) ?? overlay().querySelector<HTMLElement>(`[data-testid="${id}"]`);

  it('renders no sweep dialog without a plan', () => {
    expect(q(render(), 'tasks-sweep-dialog')).toBeNull();
  });

  it('names every candidate and counts only committed folders', () => {
    const fixture = render({
      sweep: plan({
        candidates: [
          {
            taskId: 'TASK_2026_100',
            status: 'done',
            ageDays: 41,
            updated: null,
            committed: true,
          },
          {
            taskId: 'TASK_2026_101',
            status: 'cancelled',
            ageDays: 9,
            updated: null,
            committed: false,
          },
        ],
      }),
    });

    expect(q(fixture, 'tasks-sweep-row-TASK_2026_100')?.textContent).toContain(
      '41d old',
    );
    expect(q(fixture, 'tasks-sweep-row-TASK_2026_101')?.textContent).toContain(
      'not in git',
    );
    expect(q(fixture, 'tasks-sweep-confirm')?.textContent).toContain(
      'Delete 1 folder(s)',
    );
  });

  it('offers no delete when nothing has aged out', () => {
    const fixture = render({ sweep: plan() });
    expect(q(fixture, 'tasks-sweep-empty')).not.toBeNull();
    expect(q(fixture, 'tasks-sweep-confirm')).toBeNull();
  });

  it('emits confirm and close, and closes on Escape when idle', () => {
    const fixture = render({
      sweep: plan({
        candidates: [
          {
            taskId: 'TASK_2026_100',
            status: 'done',
            ageDays: 41,
            updated: null,
            committed: true,
          },
        ],
      }),
    });
    const events: string[] = [];
    fixture.componentInstance.sweepConfirmed.subscribe(() =>
      events.push('confirm'),
    );
    fixture.componentInstance.sweepClosed.subscribe(() => events.push('close'));

    q(fixture, 'tasks-sweep-confirm')?.click();
    q(fixture, 'tasks-sweep-close')?.click();
    q(fixture, 'tasks-sweep-dialog')?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );

    expect(events).toEqual(['confirm', 'close', 'close']);
  });

  it('disables the confirm while the sweep runs', () => {
    const fixture = render({
      sweeping: true,
      sweep: plan({
        candidates: [
          {
            taskId: 'TASK_2026_100',
            status: 'done',
            ageDays: 41,
            updated: null,
            committed: true,
          },
        ],
      }),
    });
    expect(
      (q(fixture, 'tasks-sweep-confirm') as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('reports a finished sweep and the folders it left alone', () => {
    const fixture = render({
      sweep: plan({
        previewOnly: false,
        deleted: ['TASK_2026_100'],
        skipped: [{ taskId: 'TASK_2026_101', reason: 'uncommitted' }],
      }),
    });
    const host = fixture.nativeElement as HTMLElement;

    expect(host.querySelector('h2')?.textContent).toContain(
      'Swept 1 finished task(s)',
    );
    expect(q(fixture, 'tasks-sweep-skipped')?.textContent).toContain(
      '1 folder(s) were left alone',
    );
  });

  it('lists excluded folders by name with their typed reason', () => {
    render({
      exclusionsOpen: true,
      excludedCount: 2,
      excludedFolders: [
        { folderName: 'TASK_2026_155', reason: 'no_carrier' },
        { folderName: 'TASK_2026_165', reason: 'yaml_unparseable' },
      ],
    });
    const rows = Array.from(
      overlay().querySelectorAll('[data-testid="tasks-excluded-row"]'),
    );

    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('TASK_2026_155');
    expect(rows[0].textContent).toContain('no_carrier');
    expect(
      rows[1]
        .querySelector('[data-testid="tasks-excluded-reason"]')
        ?.textContent?.trim().length,
    ).toBeGreaterThan(0);
  });

  it('says when the host counted exclusions but did not name them', () => {
    const fixture = render({
      exclusionsOpen: true,
      excludedCount: 3,
      namesUnavailable: true,
    });
    expect(q(fixture, 'tasks-excluded-unnamed')?.textContent).toContain(
      'reported 3 skipped folder(s)',
    );
  });

  describe('pull-request check block (0a.7)', () => {
    const counts = (
      over: Partial<Record<TaskPrSkipReason, number>> = {},
    ): Record<TaskPrSkipReason, number> => ({
      'no-session-link': 0,
      'no-branch': 0,
      'invalid-frontmatter': 0,
      'ineligible-status': 0,
      'open-phases': 0,
      'phases-unreadable': 0,
      ...over,
    });
    const at = new Date(2026, 11, 6, 9, 5).getTime();

    it('says the check has not run when the host never scanned', () => {
      const fixture = render({ exclusionsOpen: true });
      expect(q(fixture, 'tasks-pr-check-never')?.textContent).toContain(
        'has not run since the app started',
      );
      expect(
        overlay().querySelector('[data-testid^="tasks-pr-skip-"]'),
      ).toBeNull();
    });

    it('shows every reason with its label and count, zeros included', () => {
      const fixture = render({
        exclusionsOpen: true,
        prLastScanAt: at,
        prSkipCounts: counts({
          'no-session-link': 3,
          'ineligible-status': 1,
          'open-phases': 2,
        }),
      });
      const summary = q(fixture, 'tasks-pr-check-summary')?.textContent ?? '';
      expect(summary).toContain('Last check 09:05');
      expect(summary).toContain('5m ago');
      expect(summary).toContain('not checked for a merged pull request');

      const read = (reason: TaskPrSkipReason) => {
        const item = q(fixture, `tasks-pr-skip-${reason}`);
        return {
          text: item?.textContent ?? '',
          count: item
            ?.querySelector('[data-testid="tasks-pr-skip-count"]')
            ?.textContent?.trim(),
        };
      };
      expect(read('no-session-link')).toEqual({
        text: expect.stringContaining('No session link'),
        count: '3',
      });
      expect(read('no-branch')).toEqual({
        text: expect.stringContaining('No branch'),
        count: '0',
      });
      expect(read('invalid-frontmatter').text).toContain('Invalid task file');
      expect(read('invalid-frontmatter').count).toBe('0');
      expect(read('ineligible-status').text).toContain(
        'Not in progress or review',
      );
      expect(read('ineligible-status').count).toBe('1');
      expect(read('open-phases')).toEqual({
        text: expect.stringContaining('Open phases'),
        count: '2',
      });
      expect(read('phases-unreadable')).toEqual({
        text: expect.stringContaining('Phase table unreadable'),
        count: '0',
      });
    });

    it('says every task was checked when nothing was skipped', () => {
      const fixture = render({
        exclusionsOpen: true,
        prLastScanAt: at,
        prSkipCounts: counts(),
      });
      expect(q(fixture, 'tasks-pr-check-clean')?.textContent).toContain(
        'Every open task was checked. Last check 09:05.',
      );
      expect(
        q(fixture, 'tasks-pr-skip-no-branch')
          ?.querySelector('[data-testid="tasks-pr-skip-count"]')
          ?.textContent?.trim(),
      ).toBe('0');
    });

    it('reports a failed status read instead of "never scanned"', () => {
      const fixture = render({
        exclusionsOpen: true,
        prScanError: 'host gone',
      });
      expect(q(fixture, 'tasks-pr-check-error')?.textContent).toContain(
        'host gone',
      );
      expect(q(fixture, 'tasks-pr-check-never')).toBeNull();
    });

    it('shows a neutral loading line while the status is pending', () => {
      const fixture = render({
        exclusionsOpen: true,
        prScanPending: true,
        prLastScanAt: at,
        prSkipCounts: counts(),
      });
      const loading = q(fixture, 'tasks-pr-check-loading');
      expect(loading?.textContent).toContain(
        'Reading the pull-request check status',
      );
      expect(loading?.getAttribute('role')).toBe('status');
      expect(q(fixture, 'tasks-pr-check-never')).toBeNull();
      expect(q(fixture, 'tasks-pr-check-clean')).toBeNull();
      expect(q(fixture, 'tasks-pr-skip-no-branch')).toBeNull();
    });
  });
});
