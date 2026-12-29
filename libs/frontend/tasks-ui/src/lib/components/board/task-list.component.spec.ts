import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type {
  TaskGraph,
  TaskLinkedSession,
  TaskSpecSummary,
  TaskStatus,
} from '@ptah-extension/shared';
import type { TaskBoardColumn } from '../../services/tasks-store.service';
import type { TaskStartRequest } from '../../types/task-agent.types';
import { TaskSessionLinksService } from '../../services/task-session-links.service';
import { TaskListComponent } from './task-list.component';

function makeTask(
  id: string,
  status: TaskStatus = 'backlog',
  overrides: Partial<TaskSpecSummary> = {},
): TaskSpecSummary {
  return {
    id,
    folderName: id,
    status,
    type: 'FEATURE',
    title: `Title ${id}`,
    dependsOn: [],
    labels: [],
    duplicates: [],
    relatesTo: [],
    created: null,
    updated: null,
    frontmatterValid: true,
    validationIssues: [],
    ...overrides,
  };
}

function column(
  status: TaskStatus,
  tasks: TaskSpecSummary[],
  total = tasks.length,
): TaskBoardColumn {
  return { status, tasks, total };
}

function makeGraph(rollup: TaskGraph['rollup']): TaskGraph {
  return {
    effectiveParent: new Map(),
    children: new Map(),
    rollup,
  } as TaskGraph;
}

describe('TaskListComponent', () => {
  let links: ReturnType<typeof signal<Map<string, TaskLinkedSession[]>>>;

  function linked(worktreePath: string | null): TaskLinkedSession {
    return {
      sessionId: 'sess-1',
      name: 'Board start',
      role: 'primary',
      source: 'board-start',
      livePhase: null,
      prLinks: [],
      todos: null,
      worktreePath,
    };
  }

  beforeEach(() => {
    links = signal(new Map<string, TaskLinkedSession[]>());
    TestBed.configureTestingModule({
      imports: [TaskListComponent],
      providers: [
        {
          provide: TaskSessionLinksService,
          useValue: {
            retain: () => () => {},
            linksFor: (taskId: string) => links().get(taskId) ?? [],
          },
        },
      ],
    });
  });

  function render(
    columns: TaskBoardColumn[],
    inputs: Record<string, unknown> = {},
  ) {
    const fixture = TestBed.createComponent(TaskListComponent);
    fixture.componentRef.setInput('columns', columns);
    for (const [key, value] of Object.entries(inputs)) {
      fixture.componentRef.setInput(key, value);
    }
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    return {
      fixture,
      host,
      rows: () => Array.from(host.querySelectorAll('[data-testid="task-row"]')),
      rowIds: () =>
        Array.from(host.querySelectorAll('[data-testid="task-row"]')).map(
          (row) => row.getAttribute('data-task-id'),
        ),
      count: (status: TaskStatus) =>
        host
          .querySelector(`[data-testid="task-list-count-${status}"]`)
          ?.textContent?.replace(/\s+/g, ' ')
          .trim(),
      groupToggle: (status: TaskStatus) =>
        host.querySelector<HTMLButtonElement>(
          `[data-testid="task-list-group-${status}"]`,
        ),
      empty: (status: TaskStatus) =>
        host
          .querySelector(`[data-testid="task-list-empty-${status}"]`)
          ?.textContent?.replace(/\s+/g, ' ')
          .trim(),
    };
  }

  it('toggles one task action menu and closes on outside click or Escape without clearing selection', () => {
    const view = render([
      column('backlog', [makeTask('TASK_2026_200'), makeTask('TASK_2026_201')]),
    ]);
    const triggers = Array.from(
      view.host.querySelectorAll<HTMLButtonElement>(
        'button[aria-label="Task actions"]',
      ),
    );
    const first = triggers[0] as HTMLButtonElement;
    const second = triggers[1] as HTMLButtonElement;
    const escaped = jest.fn();
    view.fixture.componentInstance.escapePressed.subscribe(escaped);
    first.click();
    view.fixture.detectChanges();
    expect(first.getAttribute('aria-expanded')).toBe('true');
    second.click();
    view.fixture.detectChanges();
    expect(first.getAttribute('aria-expanded')).toBe('false');
    expect(second.getAttribute('aria-expanded')).toBe('true');
    document.body.click();
    view.fixture.detectChanges();
    expect(second.getAttribute('aria-expanded')).toBe('false');
    first.click();
    view.fixture.detectChanges();
    first.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    view.fixture.detectChanges();
    expect(first.getAttribute('aria-expanded')).toBe('false');
    expect(escaped).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(first);
  });

  it('closes the menu and removes document listeners when its row is filtered out', () => {
    const task = makeTask('TASK_2026_200');
    const view = render([column('backlog', [task])]);
    const trigger = view.host.querySelector<HTMLButtonElement>(
      'button[aria-label="Task actions"]',
    ) as HTMLButtonElement;
    const removeListener = jest.spyOn(document, 'removeEventListener');
    trigger.click();
    view.fixture.detectChanges();

    view.fixture.componentRef.setInput('columns', [column('backlog', [], 1)]);
    view.fixture.detectChanges();

    expect(trigger.isConnected).toBe(false);
    for (const type of [
      'pointerdown',
      'click',
      'focusin',
      'keydown',
      'scroll',
    ]) {
      expect(removeListener).toHaveBeenCalledWith(
        type,
        expect.any(Function),
        true,
      );
    }
    removeListener.mockRestore();
  });

  it('closes a menu when its row moves to another status group', () => {
    const task = makeTask('TASK_2026_200');
    const view = render([column('backlog', [task]), column('in_progress', [])]);
    const oldTrigger = view.host.querySelector<HTMLButtonElement>(
      'button[aria-label="Task actions"]',
    ) as HTMLButtonElement;
    oldTrigger.click();
    view.fixture.detectChanges();

    view.fixture.componentRef.setInput('columns', [
      column('backlog', []),
      column('in_progress', [makeTask(task.id, 'in_progress')]),
    ]);
    view.fixture.detectChanges();

    const newTrigger = view.host.querySelector<HTMLButtonElement>(
      'button[aria-label="Task actions"]',
    ) as HTMLButtonElement;
    expect(newTrigger).not.toBe(oldTrigger);
    expect(newTrigger.getAttribute('aria-expanded')).toBe('false');
    expect((newTrigger.nextElementSibling as HTMLElement).style.display).toBe(
      'none',
    );
  });

  it('does not swallow the next Escape after the open row is removed', () => {
    const view = render([column('backlog', [makeTask('TASK_2026_200')])]);
    view.host
      .querySelector<HTMLButtonElement>('button[aria-label="Task actions"]')
      ?.click();
    view.fixture.detectChanges();
    view.fixture.componentRef.setInput('columns', [column('backlog', [])]);
    view.fixture.detectChanges();

    const escape = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(false);
  });

  it('closes the menu when Tab moves focus outside it', () => {
    const view = render([column('backlog', [makeTask('TASK_2026_200')])]);
    const trigger = view.host.querySelector<HTMLButtonElement>(
      'button[aria-label="Task actions"]',
    ) as HTMLButtonElement;
    trigger.click();
    view.fixture.detectChanges();
    trigger.focus();
    trigger.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }),
    );
    document.body.setAttribute('tabindex', '-1');
    document.body.focus();
    view.fixture.detectChanges();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    document.body.removeAttribute('tabindex');
  });

  it('runs a menu item action after a pointer tap', () => {
    const view = render([column('backlog', [makeTask('TASK_2026_200')])]);
    const started = jest.fn();
    view.fixture.componentInstance.startTask.subscribe(started);
    const trigger = view.host.querySelector<HTMLButtonElement>(
      'button[aria-label="Task actions"]',
    ) as HTMLButtonElement;
    trigger.click();
    view.fixture.detectChanges();
    const item = view.host.querySelector<HTMLButtonElement>(
      '[data-testid="task-row-start-isolated"]',
    ) as HTMLButtonElement;
    item.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    item.click();
    expect(started).toHaveBeenCalledTimes(1);
  });

  it('runs a menu item action after keyboard activation', () => {
    const view = render([column('backlog', [makeTask('TASK_2026_200')])]);
    const started = jest.fn();
    view.fixture.componentInstance.startTask.subscribe(started);
    view.host
      .querySelector<HTMLButtonElement>('button[aria-label="Task actions"]')
      ?.click();
    view.fixture.detectChanges();
    const item = view.host.querySelector<HTMLButtonElement>(
      '[data-testid="task-row-start-isolated"]',
    ) as HTMLButtonElement;
    item.focus();
    item.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
    item.click();
    expect(started).toHaveBeenCalledTimes(1);
  });

  // ---------------------------------------------------------------------------
  // Grouping and counts — the same rules the Kanban column already holds to
  // ---------------------------------------------------------------------------

  it('renders one group per column, in the order supplied', () => {
    const view = render([
      column('backlog', [makeTask('TASK_2026_200')]),
      column('in_progress', [makeTask('TASK_2026_201', 'in_progress')]),
    ]);
    expect(view.rowIds()).toEqual(['TASK_2026_200', 'TASK_2026_201']);
  });

  it('shows the bare count when the filter is hiding nothing', () => {
    const view = render([column('backlog', [makeTask('TASK_2026_200')])]);
    expect(view.count('backlog')).toBe('1');
  });

  it('shows filtered over indexed once the filter hides something', () => {
    const view = render([column('backlog', [makeTask('TASK_2026_200')], 3)]);
    expect(view.count('backlog')).toBe('1 of 3');
  });

  /**
   * An empty group says WHY it is empty. "No tasks" under an active filter is a
   * false statement about the workspace.
   */
  it('names the filter as the reason an emptied group is empty', () => {
    const view = render([column('backlog', [], 4)]);
    expect(view.empty('backlog')).toBe('4 hidden by the filter');
  });

  it('says "No tasks" when nothing is hidden', () => {
    expect(render([column('backlog', [], 0)]).empty('backlog')).toBe(
      'No tasks',
    );
  });

  // ---------------------------------------------------------------------------
  // Windowing — the render budget, NOT a filter and NOT a fetch
  // ---------------------------------------------------------------------------

  describe('windowing', () => {
    function bigGroup(count: number, status: TaskStatus = 'done') {
      return column(
        status,
        Array.from({ length: count }, (_, i) =>
          makeTask(`TASK_2026_${400 + i}`, status),
        ),
      );
    }

    it('renders at most one page and offers the remainder', () => {
      const view = render([bigGroup(72)]);
      expect(view.rows()).toHaveLength(25);
      expect(
        view.host
          .querySelector('[data-testid="task-list-more-done"]')
          ?.textContent?.replace(/\s+/g, ' '),
      ).toContain('Showing 25 of 72');
    });

    /**
     * The header states the FILTERED count, never the window's. A group of 72
     * whose header reads "25" is the board lying about how much work is in it —
     * the window is a rendering budget, not a fact about the task list.
     */
    it('counts the whole group in the header, not the window', () => {
      expect(render([bigGroup(72)]).count('done')).toBe('72');
    });

    it('adds one page per press, then stops offering more', () => {
      const view = render([bigGroup(60)]);
      const more = () =>
        view.host.querySelector<HTMLButtonElement>(
          '[data-testid="task-list-more-btn-done"]',
        );

      expect(more()?.textContent?.trim()).toBe('Show 25 more');
      more()?.click();
      view.fixture.detectChanges();
      expect(view.rows()).toHaveLength(50);

      // The last page offers only what is left, never a round 25.
      expect(more()?.textContent?.trim()).toBe('Show 10 more');
      more()?.click();
      view.fixture.detectChanges();
      expect(view.rows()).toHaveLength(60);
      expect(
        view.host.querySelector('[data-testid="task-list-more-done"]'),
      ).toBeNull();
    });

    it('expands the whole group in one press', () => {
      const view = render([bigGroup(72)]);
      view.host
        .querySelector<HTMLButtonElement>(
          '[data-testid="task-list-all-btn-done"]',
        )
        ?.click();
      view.fixture.detectChanges();
      expect(view.rows()).toHaveLength(72);
    });

    /**
     * Expanding one pile of work must not expand the others — the budget is
     * per status because the question the user asked was about one group.
     */
    it('keeps each group’s budget independent', () => {
      const view = render([bigGroup(40, 'done'), bigGroup(40, 'in_review')]);
      view.host
        .querySelector<HTMLButtonElement>(
          '[data-testid="task-list-all-btn-done"]',
        )
        ?.click();
      view.fixture.detectChanges();

      expect(view.rowIds().filter((id) => id !== null)).toHaveLength(40 + 25);
      expect(
        view.host.querySelector('[data-testid="task-list-more-in_review"]'),
      ).not.toBeNull();
    });

    it('offers nothing when the group fits', () => {
      const view = render([bigGroup(25)]);
      expect(view.rows()).toHaveLength(25);
      expect(
        view.host.querySelector('[data-testid="task-list-more-done"]'),
      ).toBeNull();
    });

    /**
     * The window must never be reachable-but-invisible: an arrow key cannot
     * land on a row that is not rendered, so the roving tab stop stays inside
     * what the user can actually see.
     */
    it('keeps the keyboard inside the rendered window', () => {
      const view = render([bigGroup(72)]);
      const rendered = new Set(view.rowIds());
      view.host.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'End', bubbles: true }),
      );
      view.fixture.detectChanges();

      const focused = view
        .rows()
        .find((row) => row.getAttribute('tabindex') === '0');
      expect(focused).toBeDefined();
      expect(rendered.has(focused?.getAttribute('data-task-id') ?? '')).toBe(
        true,
      );
    });
  });

  // ---------------------------------------------------------------------------
  // Collapsing
  // ---------------------------------------------------------------------------

  it('folds a group away and brings it back', () => {
    const view = render([column('backlog', [makeTask('TASK_2026_200')])]);
    expect(view.rows()).toHaveLength(1);

    view.groupToggle('backlog')?.click();
    view.fixture.detectChanges();
    expect(view.rows()).toHaveLength(0);
    expect(view.groupToggle('backlog')?.getAttribute('aria-expanded')).toBe(
      'false',
    );

    view.groupToggle('backlog')?.click();
    view.fixture.detectChanges();
    expect(view.rows()).toHaveLength(1);
  });

  /**
   * A collapsed group's rows are not merely hidden — they leave the navigation
   * order, so the roving tab stop cannot land on something with no rendered
   * element behind it.
   */
  it('moves the roving tab stop out of a group it just folded away', () => {
    const view = render([
      column('backlog', [makeTask('TASK_2026_200')]),
      column('in_progress', [makeTask('TASK_2026_201', 'in_progress')]),
    ]);
    expect(view.rows()[0].getAttribute('tabindex')).toBe('0');

    view.groupToggle('backlog')?.click();
    view.fixture.detectChanges();

    const remaining = view.rows();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].getAttribute('data-task-id')).toBe('TASK_2026_201');
    expect(remaining[0].getAttribute('tabindex')).toBe('0');
  });

  /**
   * The per-group `+` names the status it creates in. A plus that dropped
   * everything into Backlog regardless of which group it sat on would be an
   * affordance that lies about where it puts things.
   */
  it('creates in the status of the group whose plus was pressed', () => {
    const view = render([
      column('backlog', [makeTask('TASK_2026_200')]),
      column('in_review', [makeTask('TASK_2026_201', 'in_review')]),
    ]);
    const requested: string[] = [];
    view.fixture.componentInstance.createInStatus.subscribe((status) =>
      requested.push(status),
    );

    view.host
      .querySelector<HTMLButtonElement>(
        '[data-testid="task-list-add-in_review"]',
      )
      ?.click();

    expect(requested).toEqual(['in_review']);
  });

  // ---------------------------------------------------------------------------
  // Compact mode
  // ---------------------------------------------------------------------------

  /**
   * The rail keeps what identifies a task — id, title, type — and drops what
   * describes it. A 380px rail beside the detail panel is for finding the next
   * task, not reading this one.
   */
  it('drops the description and the metadata in compact mode, keeping the type', () => {
    const columns = [
      column('backlog', [
        makeTask('TASK_2026_200', 'backlog', {
          description: 'A description',
          estimate: 'M',
          executor: 'codex',
          updated: '2026-08-09T11:15:00.000Z',
        }),
      ]),
    ];
    const full = render(columns);
    for (const testId of [
      'task-row-description',
      'task-row-type',
      'task-row-estimate',
      'task-row-executor',
      'task-row-updated',
    ]) {
      expect(
        full.host.querySelector(`[data-testid="${testId}"]`),
      ).not.toBeNull();
    }

    const rail = render(columns, { compact: true });
    expect(
      rail.host.querySelector('[data-testid="task-row-type"]'),
    ).not.toBeNull();
    expect(
      rail.host.querySelector('[data-testid="task-row-title"]')?.textContent,
    ).toContain('Title TASK_2026_200');
    for (const testId of [
      'task-row-description',
      'task-row-estimate',
      'task-row-executor',
      'task-row-updated',
    ]) {
      expect(rail.host.querySelector(`[data-testid="${testId}"]`)).toBeNull();
    }
  });

  // ---------------------------------------------------------------------------
  // Phone layout — CSS variants only, so these pin the classes jsdom can see
  // ---------------------------------------------------------------------------

  describe('phone layout', () => {
    const classes = (host: HTMLElement, testId: string): string[] =>
      Array.from(
        host.querySelector(`[data-testid="${testId}"]`)?.classList ?? [],
      );

    function renderFullRow() {
      return render([
        column('backlog', [
          makeTask('TASK_2026_200', 'backlog', {
            description: 'A description',
            estimate: 'M',
            executor: 'codex',
            updated: '2026-08-09T11:15:00.000Z',
          }),
        ]),
      ]);
    }

    it('gives the title its own two-line row and keeps the full name on it', () => {
      const { host } = renderFullRow();
      expect(classes(host, 'task-row')).toContain('compact:flex-wrap');
      expect(classes(host, 'task-row-title')).toEqual(
        expect.arrayContaining([
          'truncate',
          'compact:order-1',
          'compact:basis-full',
          'compact:line-clamp-2',
          'compact:whitespace-normal',
        ]),
      );
      expect(
        host
          .querySelector('[data-testid="task-row-title"]')
          ?.getAttribute('title'),
      ).toBe('Title TASK_2026_200');
    });

    it('states the status on the row, on a phone only', () => {
      const { host } = renderFullRow();
      expect(
        host
          .querySelector('[data-testid="task-row-status"]')
          ?.textContent?.trim(),
      ).toBe('Backlog');
      expect(classes(host, 'task-row-status')).toEqual(
        expect.arrayContaining(['hidden', 'compact:inline-flex']),
      );
    });

    it('hides secondary metadata from view only, and keeps type and updated', () => {
      const { host } = renderFullRow();
      for (const testId of [
        'task-row-description',
        'task-row-estimate',
        'task-row-executor',
      ]) {
        expect(classes(host, testId)).toContain('compact:sr-only');
      }
      for (const testId of ['task-row-type', 'task-row-updated']) {
        expect(classes(host, testId)).not.toContain('compact:sr-only');
      }
    });

    it('gives the group disclosure and the row menu options 44 px', () => {
      const { host } = renderFullRow();
      expect(classes(host, 'task-list-group-backlog')).toEqual(
        expect.arrayContaining(['compact:min-h-11', 'compact:min-w-11']),
      );
      const menu = host.querySelector(
        '[data-testid="task-row-actions"] .task-action-menu .menu',
      );
      expect(Array.from(menu?.classList ?? [])).toEqual(
        expect.arrayContaining([
          'compact:[&_button]:min-h-11',
          'compact:[&_summary]:min-h-11',
        ]),
      );
    });
  });

  /** An absent field is absent — never an em dash placeholder. */
  it('renders no placeholder for fields the task does not carry', () => {
    const view = render([column('backlog', [makeTask('TASK_2026_200')])]);
    expect(
      view.host.querySelector('[data-testid="task-row-description"]'),
    ).toBeNull();
    expect(
      view.host.querySelector('[data-testid="task-row-executor"]'),
    ).toBeNull();
    expect(
      view.host.querySelector('[data-testid="task-row-updated"]'),
    ).toBeNull();
    expect(
      view.host.querySelector('[data-testid="task-row-rollup"]'),
    ).toBeNull();
  });

  // ---------------------------------------------------------------------------
  // The three selection intents, kept apart exactly as the card keeps them
  // ---------------------------------------------------------------------------

  it('opens a task on a plain click', () => {
    const view = render([column('backlog', [makeTask('TASK_2026_200')])]);
    const opened: string[] = [];
    view.fixture.componentInstance.taskSelect.subscribe((id) =>
      opened.push(id),
    );

    view.rows()[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(opened).toEqual(['TASK_2026_200']);
  });

  it('toggles the selection on Ctrl-click WITHOUT opening the task', () => {
    const view = render([column('backlog', [makeTask('TASK_2026_200')])]);
    const opened: string[] = [];
    const toggled: Array<{ taskId: string; range: boolean }> = [];
    view.fixture.componentInstance.taskSelect.subscribe((id) =>
      opened.push(id),
    );
    view.fixture.componentInstance.selectionToggle.subscribe((event) =>
      toggled.push(event),
    );

    view
      .rows()[0]
      .dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));

    expect(toggled).toEqual([{ taskId: 'TASK_2026_200', range: false }]);
    expect(opened).toEqual([]);
  });

  it('carries the Shift modifier as a range request', () => {
    const view = render([column('backlog', [makeTask('TASK_2026_200')])]);
    const toggled: Array<{ taskId: string; range: boolean }> = [];
    view.fixture.componentInstance.selectionToggle.subscribe((event) =>
      toggled.push(event),
    );

    view
      .rows()[0]
      .dispatchEvent(
        new MouseEvent('click', { bubbles: true, shiftKey: true }),
      );

    expect(toggled).toEqual([{ taskId: 'TASK_2026_200', range: true }]);
  });

  it('treats a checkbox click as a selection gesture, never an open', () => {
    const view = render([column('backlog', [makeTask('TASK_2026_200')])]);
    const opened: string[] = [];
    const toggled: string[] = [];
    view.fixture.componentInstance.taskSelect.subscribe((id) =>
      opened.push(id),
    );
    view.fixture.componentInstance.selectionToggle.subscribe((event) =>
      toggled.push(event.taskId),
    );

    view.host
      .querySelector<HTMLInputElement>('[data-testid="task-row-select"]')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(toggled).toEqual(['TASK_2026_200']);
    expect(opened).toEqual([]);
  });

  it('disables the checkbox while that row’s own write is in flight', () => {
    const view = render([column('backlog', [makeTask('TASK_2026_200')])], {
      pending: new Set(['TASK_2026_200']),
    });
    expect(
      view.host.querySelector<HTMLInputElement>(
        '[data-testid="task-row-select"]',
      )?.disabled,
    ).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // Launch controls
  // ---------------------------------------------------------------------------

  it('starts a task without isolation from the row button', () => {
    const view = render([column('backlog', [makeTask('TASK_2026_200')])]);
    const started: Array<{ taskId: string; isolate: boolean }> = [];
    view.fixture.componentInstance.startTask.subscribe((event) =>
      started.push(event),
    );

    view.host
      .querySelector<HTMLButtonElement>('[data-testid="task-row-start"]')
      ?.click();

    expect(started).toEqual([{ taskId: 'TASK_2026_200', isolate: false }]);
  });

  /**
   * Isolation is carried by the ACTION, not by a toggle whose value survives
   * between clicks — the one behavioural difference from the card.
   */
  it('carries isolation on the menu action rather than a row toggle', () => {
    const view = render([column('backlog', [makeTask('TASK_2026_200')])]);
    const started: Array<{ taskId: string; isolate: boolean }> = [];
    view.fixture.componentInstance.startTask.subscribe((event) =>
      started.push(event),
    );

    view.host
      .querySelector<HTMLButtonElement>(
        '[data-testid="task-row-start-isolated"]',
      )
      ?.click();

    expect(started).toEqual([{ taskId: 'TASK_2026_200', isolate: true }]);
  });

  it('assigns a task to the selected CLI lane from the row menu', () => {
    const view = render([column('backlog', [makeTask('TASK_2026_200')])], {
      agentTargets: [
        {
          id: 'lane:codex',
          name: 'Codex',
          category: 'lane',
          description: 'Run through the codex CLI lane.',
          cli: 'codex',
        },
      ],
    });
    const started: TaskStartRequest[] = [];
    view.fixture.componentInstance.startTask.subscribe((event) =>
      started.push(event),
    );

    view.host
      .querySelector<HTMLButtonElement>(
        '[title="Run through the codex CLI lane."]',
      )
      ?.click();

    expect(started[0]?.targetAgent).toEqual(
      expect.objectContaining({ category: 'lane', cli: 'codex' }),
    );
  });

  /**
   * Both launch controls are gated on startability, matching the card
   * (TASK_2026_252). `in_progress` and `in_review` are the statuses this
   * widened from: they are not terminal, and the row used to offer Start on
   * them anyway.
   */
  it.each(['in_progress', 'in_review', 'done', 'cancelled'] as const)(
    'offers no launch control on a %s row',
    (status) => {
      const view = render([
        column(status, [makeTask('TASK_2026_200', status)]),
      ]);
      expect(
        view.host.querySelector('[data-testid="task-row-start"]'),
      ).toBeNull();
      expect(
        view.host.querySelector('[data-testid="task-row-start-isolated"]'),
      ).toBeNull();
    },
  );

  it('offers both launch controls on a blocked row', () => {
    const view = render([
      column('blocked', [makeTask('TASK_2026_200', 'blocked')]),
    ]);
    expect(
      view.host.querySelector('[data-testid="task-row-start"]'),
    ).not.toBeNull();
    expect(
      view.host.querySelector('[data-testid="task-row-start-isolated"]'),
    ).not.toBeNull();
  });

  /**
   * The "Assign to agent…" disclosure sits inside the row, and a plain row
   * click opens the task — so the summary must stop the click before the row
   * handler turns the menu toggle into an open (same posture as the sibling
   * action buttons, which all carry `stopPropagation`).
   */
  it('toggles the agent menu without opening the task', () => {
    const view = render([column('backlog', [makeTask('TASK_2026_200')])]);
    const opened: string[] = [];
    view.fixture.componentInstance.taskSelect.subscribe((id) =>
      opened.push(id),
    );

    const summary = view.host.querySelector('summary');
    expect(summary?.textContent?.trim()).toBe('Assign to agent…');
    summary?.click();

    expect(opened).toEqual([]);
  });

  // ---------------------------------------------------------------------------
  // The rollup is a control, not a readout
  // ---------------------------------------------------------------------------

  it('narrows the board to a parent’s sub-tasks from the progress cell', () => {
    const view = render([column('backlog', [makeTask('TASK_2026_200')])], {
      graph: makeGraph(
        new Map([
          ['TASK_2026_200', { done: 1, open: 2, cancelled: 0, total: 3 }],
        ]),
      ),
    });
    const filtered: string[] = [];
    view.fixture.componentInstance.filterChildren.subscribe((id) =>
      filtered.push(id),
    );

    const rollup = view.host.querySelector<HTMLButtonElement>(
      '[data-testid="task-row-rollup"]',
    );
    expect(
      view.host.querySelector('[data-testid="task-row-rollup-glyph"]')
        ?.textContent,
    ).toContain('1/3');

    rollup?.click();
    expect(filtered).toEqual(['TASK_2026_200']);
  });

  /**
   * A control named only by its value tells a screen-reader user what it says
   * and nothing about what pressing it will do.
   */
  it('names the rollup with the counts AND what activating it does', () => {
    const view = render([column('backlog', [makeTask('TASK_2026_200')])], {
      graph: makeGraph(
        new Map([
          ['TASK_2026_200', { done: 1, open: 2, cancelled: 0, total: 3 }],
        ]),
      ),
    });
    expect(
      view.host
        .querySelector('[data-testid="task-row-rollup"]')
        ?.getAttribute('title'),
    ).toContain('show only these sub-tasks');
  });

  // ---------------------------------------------------------------------------
  // Keyboard
  // ---------------------------------------------------------------------------

  it('is ONE tab stop: exactly one row carries tabindex 0', () => {
    const view = render([
      column('backlog', [makeTask('TASK_2026_200'), makeTask('TASK_2026_201')]),
      column('in_progress', [makeTask('TASK_2026_202', 'in_progress')]),
    ]);
    const zeroes = view
      .rows()
      .filter((row) => row.getAttribute('tabindex') === '0');
    expect(zeroes).toHaveLength(1);
  });

  it('walks Down across a group boundary', () => {
    const view = render([
      column('backlog', [makeTask('TASK_2026_200')]),
      column('in_progress', [makeTask('TASK_2026_201', 'in_progress')]),
    ]);

    view.host.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
    );
    view.fixture.detectChanges();

    expect(view.rows()[1].getAttribute('tabindex')).toBe('0');
  });

  it('emits Escape for the host to interpret', () => {
    const view = render([column('backlog', [makeTask('TASK_2026_200')])]);
    let escaped = 0;
    view.fixture.componentInstance.escapePressed.subscribe(() => {
      escaped += 1;
    });

    view.host.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    expect(escaped).toBe(1);
  });

  /**
   * The row wraps Start, the actions menu and the rollup. A keyboard activation
   * on any of them bubbles here BEFORE the synthesised click their own handlers
   * stop — so without the guard, Enter on the rollup would narrow the board AND
   * open a detail panel for a row that narrowing just hid.
   */
  it('does not open the row when Enter lands on a descendant control', () => {
    const view = render([column('backlog', [makeTask('TASK_2026_200')])]);
    const opened: string[] = [];
    view.fixture.componentInstance.taskSelect.subscribe((id) =>
      opened.push(id),
    );

    view.host
      .querySelector<HTMLButtonElement>('[data-testid="task-row-start"]')
      ?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );

    expect(opened).toEqual([]);
  });

  // ---------------------------------------------------------------------------
  // Cell rendering
  // ---------------------------------------------------------------------------

  it('renders no updated field rather than "Invalid Date" for an unparseable updated', () => {
    const view = render([
      column('backlog', [
        makeTask('TASK_2026_200', 'backlog', { updated: 'not-a-date' }),
      ]),
    ]);
    expect(
      view.host.querySelector('[data-testid="task-row-updated"]'),
    ).toBeNull();
    expect(view.host.textContent).not.toContain('Invalid Date');
  });

  /**
   * ISO, not a localized format. It is the shortest unambiguous form — the
   * localized "Aug 10, 2026" wrapped this column onto two lines and put dead
   * height on every row — it sorts lexicographically like the column it labels,
   * and it renders identically regardless of the host locale, which the
   * localized form did not.
   */
  it('renders the updated date as YYYY-MM-DD, locale-independently', () => {
    const view = render([
      column('backlog', [
        makeTask('TASK_2026_200', 'backlog', {
          updated: '2026-08-09T11:15:00.000Z',
        }),
      ]),
    ]);
    expect(
      view.host
        .querySelector('[data-testid="task-row-updated"]')
        ?.textContent?.trim(),
    ).toBe('2026-08-09');
  });

  /**
   * Three chips, matching the card: the chips sit on the row's own wrapping
   * metadata line, so they no longer compete with the title. The overflow chip
   * still names every label it stands for, so nothing is hidden outright.
   */
  it('shows three label chips and names every label it rolled up', () => {
    const view = render([
      column('backlog', [
        makeTask('TASK_2026_200', 'backlog', {
          labels: ['one', 'two', 'three', 'four'],
        }),
      ]),
    ]);
    expect(
      view.host.querySelectorAll('[data-testid="task-row-labels-overflow"]'),
    ).toHaveLength(1);
    const overflow = view.host.querySelector(
      '[data-testid="task-row-labels-overflow"]',
    );
    expect(overflow?.textContent?.trim()).toBe('+1');
    expect(overflow?.getAttribute('title')).toContain('four');
    expect(overflow?.getAttribute('title')).not.toContain('three');
  });

  /**
   * "refused" and "not attempted" are the WORD, never the colour: a cancelled
   * run leaves both states looking identical otherwise, and the user cannot
   * tell which of them Retry is for.
   */
  it('states a bulk outcome in words', () => {
    const view = render([column('backlog', [makeTask('TASK_2026_200')])], {
      outcomes: new Map([['TASK_2026_200', 'failed']]),
    });
    expect(
      view.host
        .querySelector('[data-testid="task-row-outcome-failed"]')
        ?.textContent?.trim(),
    ).toBe('refused');
  });

  // ---------------------------------------------------------------------------
  // Sibling worktree start gating (Finding 8)
  // ---------------------------------------------------------------------------

  it('shows worktree and copy badges even when the task cannot start', () => {
    links.set(
      new Map([
        [
          'TASK_2026_201',
          [
            linked('C:/repo/worktrees/feature-x'),
            linked('C:/repo/worktrees/feature-y'),
          ],
        ],
      ]),
    );
    const { host } = render([
      column('done', [
        makeTask('TASK_2026_200', 'done', {
          worktree: { path: 'C:/repo/worktrees/detached-copy/', branch: null },
        }),
        makeTask('TASK_2026_201', 'done', {
          siblingCopies: [
            { path: 'C:/repo/worktrees/feature-x', branch: 'feature/x' },
            { path: 'C:/repo/worktrees/feature-y', branch: 'feature/y' },
          ],
        }),
        makeTask('TASK_2026_202', 'done'),
      ]),
    ]);
    const [sibling, open, local] = Array.from(
      host.querySelectorAll('[data-testid="task-row"]'),
    );
    const worktree = sibling.querySelector('[data-testid="task-row-worktree"]');
    expect(worktree?.textContent?.trim()).toBe('detached-copy');
    expect(worktree?.getAttribute('aria-label')).toContain(
      'C:/repo/worktrees/detached-copy/ (detached HEAD)',
    );
    expect(sibling.querySelector('[data-testid="task-row-start"]')).toBeNull();
    expect(open.querySelector('[data-testid="task-row-worktree"]')).toBeNull();
    const copies = open.querySelector(
      '[data-testid="task-row-sibling-copies"]',
    );
    expect(copies?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'also in 2 worktrees',
    );
    expect(copies?.getAttribute('aria-label')).toContain('feature/x');
    expect(copies?.getAttribute('aria-label')).toContain('feature/y');
    expect(
      local.querySelector('[data-testid="task-row-worktree-row"]'),
    ).toBeNull();
  });

  it('GitHub #1771 D1: hides copies in worktrees with no session linked to the task', () => {
    links.set(
      new Map([['TASK_2026_201', [linked('C:/repo/worktrees/feature-x')]]]),
    );
    const { host } = render([
      column('done', [
        makeTask('TASK_2026_201', 'done', {
          siblingCopies: [
            { path: 'C:/repo/worktrees/feature-x', branch: 'feature/x' },
            { path: 'C:/repo/worktrees/feature-y', branch: 'feature/y' },
          ],
        }),
      ]),
    ]);
    const copies = host.querySelector(
      '[data-testid="task-row-sibling-copies"]',
    );

    expect(copies?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'also in 1 worktree',
    );
    expect(copies?.getAttribute('aria-label')).toContain('feature/x');
    expect(copies?.getAttribute('aria-label')).not.toContain('feature/y');
  });

  it('Finding 8: disables Start, Start isolated and Assign on a sibling row with an accessible reason and never emits startTask', () => {
    const view = render(
      [
        column('backlog', [
          makeTask('TASK_2026_200', 'backlog', {
            worktree: {
              path: 'C:/repo/.claude-worktrees/feature-x',
              branch: 'feature/x',
            },
          }),
        ]),
      ],
      {
        agentTargets: [
          { id: 'orch-1', name: 'Orchestrator', category: 'orchestrator' },
        ],
      },
    );

    const startBtn = view.host.querySelector<HTMLButtonElement>(
      '[data-testid="task-row-start"]',
    );
    const isolatedBtn = view.host.querySelector<HTMLButtonElement>(
      '[data-testid="task-row-start-isolated"]',
    );
    const assignBtn = view.host.querySelector<HTMLButtonElement>(
      '[data-testid="task-row-assign"]',
    );
    const reason = view.host.querySelector<HTMLElement>(
      '[data-testid="task-row-start-disabled-reason"]',
    );

    expect(
      view.host
        .querySelector('[data-testid="task-row-worktree"]')
        ?.textContent?.trim(),
    ).toBe('feature/x');
    expect(startBtn).not.toBeNull();
    expect(startBtn?.disabled).toBe(true);
    expect(startBtn?.getAttribute('title')).toBe(
      'Open worktree "feature/x" to start the task.',
    );

    expect(isolatedBtn).not.toBeNull();
    expect(isolatedBtn?.disabled).toBe(true);
    expect(isolatedBtn?.getAttribute('title')).toBe(
      'Open worktree "feature/x" to start the task.',
    );

    expect(assignBtn).not.toBeNull();
    expect(assignBtn?.disabled).toBe(true);
    expect(assignBtn?.getAttribute('title')).toBe(
      'Open worktree "feature/x" to start the task.',
    );
    expect(view.host.querySelector('details')).toBeNull();

    expect(reason?.textContent?.trim()).toBe(
      'Open worktree "feature/x" to start the task.',
    );
    const reasonId = reason?.getAttribute('id');
    expect(reasonId).toBeTruthy();
    expect(startBtn?.getAttribute('aria-describedby')).toBe(reasonId);
    expect(isolatedBtn?.getAttribute('aria-describedby')).toBe(reasonId);
    expect(assignBtn?.getAttribute('aria-describedby')).toBe(reasonId);

    const starts: TaskStartRequest[] = [];
    const opens: string[] = [];
    const statusChanges: Array<{ taskId: string; status: TaskStatus }> = [];
    view.fixture.componentInstance.startTask.subscribe((r) => starts.push(r));
    view.fixture.componentInstance.taskSelect.subscribe((id) => opens.push(id));
    view.fixture.componentInstance.statusChange.subscribe((c) =>
      statusChanges.push(c),
    );

    startBtn?.click();
    isolatedBtn?.click();
    assignBtn?.click();
    view.host
      .querySelector<HTMLElement>('[data-testid="task-row-actions"]')
      ?.click();
    expect(starts).toEqual([]);
    expect(opens).toEqual([]);

    // Status moves remain enabled for sibling rows (routed to the sibling worktree).
    const doneBtn = Array.from(view.host.querySelectorAll('button')).find(
      (btn) => btn.textContent?.trim() === 'Done',
    );
    expect(doneBtn).toBeDefined();
    expect(doneBtn?.disabled).toBe(false);
    doneBtn?.click();
    expect(statusChanges).toEqual([
      { taskId: 'TASK_2026_200', status: 'done' },
    ]);
  });

  it('Finding 8: keeps Start, Start isolated and Assign enabled on an open-root row that also has sibling copies', () => {
    const view = render(
      [
        column('backlog', [
          makeTask('TASK_2026_200', 'backlog', {
            siblingCopies: [{ path: 'C:/repo-wt/a', branch: 'feat/a' }],
          }),
        ]),
      ],
      {
        agentTargets: [
          { id: 'orch-1', name: 'Orchestrator', category: 'orchestrator' },
        ],
      },
    );

    const startBtn = view.host.querySelector<HTMLButtonElement>(
      '[data-testid="task-row-start"]',
    );
    const isolatedBtn = view.host.querySelector<HTMLButtonElement>(
      '[data-testid="task-row-start-isolated"]',
    );

    expect(startBtn?.disabled).toBe(false);
    expect(startBtn?.getAttribute('aria-describedby')).toBeNull();
    expect(isolatedBtn?.disabled).toBe(false);
    expect(isolatedBtn?.getAttribute('aria-describedby')).toBeNull();
    expect(
      view.host.querySelector('[data-testid="task-row-start-disabled-reason"]'),
    ).toBeNull();
    expect(view.host.querySelector('details')).not.toBeNull();

    const starts: TaskStartRequest[] = [];
    view.fixture.componentInstance.startTask.subscribe((r) => starts.push(r));
    startBtn?.click();
    expect(starts).toEqual([{ taskId: 'TASK_2026_200', isolate: false }]);
  });
});
