import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  buildTaskGraph,
  TASK_STATUSES,
  type SessionPrLinkSummary,
  type TaskGraph,
  type TaskLinkedSession,
  type TaskSpecSummary,
} from '@ptah-extension/shared';
import { TaskSessionLinksService } from '../../services/task-session-links.service';
import { TasksStore } from '../../services/tasks-store.service';
import { LABEL_CHIP_CLASSES, labelChipClass } from '../../task-presentation';
import { TASK_STATUS_INK } from '../../task-stage';
import {
  TaskCardComponent,
  type TaskStatusChange,
} from './task-card.component';
import { compactAge } from './task-card-stats.component';
import type { TaskStartRequest } from '../../types/task-agent.types';

function makeTask(overrides: Partial<TaskSpecSummary> = {}): TaskSpecSummary {
  return {
    id: 'TASK_2026_200',
    folderName: 'TASK_2026_200',
    status: 'backlog',
    type: 'FEATURE',
    title: 'Implement the board',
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

/**
 * Every affordance the five new metadata fields can add to a card. The
 * zero-metadata assertion below is "none of these exist"; each positive test
 * claims exactly one of them.
 */
const METADATA_TESTIDS = [
  'task-card-labels',
  'task-card-estimate',
  'task-card-rollup',
  'task-card-parent',
  'task-card-duplicate',
] as const;

describe('TaskCardComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [TaskCardComponent] });
  });

  function render(task: TaskSpecSummary, graph: TaskGraph | null = null) {
    const fixture = TestBed.createComponent(TaskCardComponent);
    fixture.componentRef.setInput('task', task);
    fixture.componentRef.setInput('graph', graph);
    fixture.detectChanges();
    return fixture;
  }

  it('opens the status menu by click and closes it with Escape before card shortcuts', () => {
    const fixture = render(makeTask());
    const host = fixture.nativeElement as HTMLElement;
    const trigger = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Change status"]',
    ) as HTMLButtonElement;
    const menu = trigger.nextElementSibling as HTMLElement;
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    trigger.click();
    fixture.detectChanges();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(menu.style.display).toBe('flex');
    trigger.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    fixture.detectChanges();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(menu.style.display).toBe('none');
    expect(document.activeElement).toBe(trigger);
    trigger.click();
    fixture.detectChanges();
    const done = Array.from(menu.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Done'),
    );
    expect(done).toBeDefined();
    done?.click();
    fixture.detectChanges();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('closes the menu when a card is destroyed and recreates it closed', () => {
    const first = render(makeTask());
    const trigger = (
      first.nativeElement as HTMLElement
    ).querySelector<HTMLButtonElement>(
      'button[aria-label="Change status"]',
    ) as HTMLButtonElement;
    trigger.click();
    first.detectChanges();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    first.destroy();

    const second = render(makeTask());
    const nextTrigger = (
      second.nativeElement as HTMLElement
    ).querySelector<HTMLButtonElement>(
      'button[aria-label="Change status"]',
    ) as HTMLButtonElement;
    expect(nextTrigger.getAttribute('aria-expanded')).toBe('false');
    const escape = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(false);
  });

  it('renders id, title, and type badge', () => {
    const fixture = render(makeTask());
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('TASK_2026_200');
    expect(text).toContain('Implement the board');
    expect(text).toContain('FEATURE');
  });

  // Light themes set --rounded-btn to a 2rem pill; an overflow-clipping clamp
  // on the rounded button cut the first glyph of each title line.
  it('clamps the title on an inner span, never on the rounded button', () => {
    const host = render(makeTask()).nativeElement as HTMLElement;
    const button = host.querySelector('[data-testid="task-card-open"]');
    const title = host.querySelector('[data-testid="task-card-title"]');
    expect(button?.classList.contains('line-clamp-3')).toBe(false);
    expect(button?.classList.contains('rounded-btn')).toBe(false);
    expect(title?.classList.contains('line-clamp-3')).toBe(true);
    // 13px semibold with tight leading, three lines before the ellipsis.
    expect(button?.classList.contains('text-[13px]')).toBe(true);
    expect(button?.classList.contains('text-sm')).toBe(false);
    expect(title?.textContent?.trim()).toBe('Implement the board');
  });

  it('shows a validation-warning affordance when frontmatter is invalid', () => {
    const fixture = render(
      makeTask({
        frontmatterValid: false,
        validationIssues: [
          { field: 'type', code: 'invalid_type', message: 'bad type' },
        ],
      }),
    );
    const warning = (fixture.nativeElement as HTMLElement).querySelector(
      '[title="Frontmatter has validation warnings"]',
    );
    expect(warning).not.toBeNull();
  });

  it('renders a depends_on indicator when dependencies exist', () => {
    const fixture = render(makeTask({ dependsOn: ['TASK_2026_100'] }));
    const dep = (fixture.nativeElement as HTMLElement).querySelector(
      '[title="Depends on: TASK_2026_100"]',
    );
    expect(dep).not.toBeNull();
  });

  it('emits start with the worktree flag when Start is clicked', () => {
    const fixture = render(makeTask());
    let emitted: TaskStartRequest | undefined;
    fixture.componentInstance.startTask.subscribe((r) => (emitted = r));

    fixture.componentInstance.isolate.set(true);
    const startBtn = (fixture.nativeElement as HTMLElement).querySelector(
      'button[aria-label="Start task TASK_2026_200"]',
    ) as HTMLButtonElement;
    startBtn.click();

    expect(emitted).toEqual({ taskId: 'TASK_2026_200', isolate: true });
  });

  it('emits the selected specialist from the assignment menu', () => {
    const fixture = render(makeTask());
    fixture.componentRef.setInput('agentTargets', [
      {
        id: 'specialist:frontend-developer',
        name: 'Frontend Developer',
        category: 'specialist',
        description: 'Implements frontend work.',
        role: 'frontend-developer',
      },
    ]);
    fixture.detectChanges();
    let emitted: TaskStartRequest | undefined;
    fixture.componentInstance.startTask.subscribe((event) => (emitted = event));

    fixture.nativeElement
      .querySelector<HTMLButtonElement>('[title="Implements frontend work."]')
      ?.click();

    expect(emitted?.targetAgent).toEqual(
      expect.objectContaining({
        category: 'specialist',
        role: 'frontend-developer',
      }),
    );
  });

  /**
   * The gate is startability, not terminality (TASK_2026_252). The card used to
   * ask "is this finished?", which offered Start on `in_progress` and
   * `in_review` — a second launch racing the run already against the task, and
   * `TaskStartService` then writes `in_progress` over the carrier the first one
   * is working from. All six statuses are asserted here, so a status added to
   * the shared union cannot slip in unclassified.
   */
  describe.each([
    ['backlog' as const, true],
    ['blocked' as const, true],
    ['in_progress' as const, false],
    ['in_review' as const, false],
    ['done' as const, false],
    ['cancelled' as const, false],
  ])('start affordance on a %s card', (status, offered) => {
    it(`${offered ? 'renders' : 'hides'} Start and the isolate toggle`, () => {
      const host = render(makeTask({ status })).nativeElement as HTMLElement;

      expect(
        host.querySelector('button[aria-label="Start task TASK_2026_200"]'),
      ).toEqual(offered ? expect.anything() : null);
      expect(
        host.querySelector(
          'input[aria-label="Run implementation in an isolated git worktree"]',
        ),
      ).toEqual(offered ? expect.anything() : null);
    });
  });

  it('names a non-startable status once, in the header pill, with no footer', () => {
    const host = render(makeTask({ status: 'in_review' }))
      .nativeElement as HTMLElement;
    expect(
      host.querySelector('[data-testid="task-card-status"]')?.textContent,
    ).toContain('In Review');
    // The old footer line repeated the pill word; it is gone. (The status
    // menu also lists every status word, so check the body's blocks instead.)
    const body = host.querySelector('[data-testid="task-card-body"]');
    expect(body?.querySelector(':scope > .border-t')).toBeNull();
    expect(host.querySelector('[data-testid="task-card-actions"]')).toBeNull();
  });

  it('emits statusChange when a different status is picked', () => {
    const fixture = render(makeTask({ status: 'backlog' }));
    let emitted: TaskStatusChange | undefined;
    fixture.componentInstance.statusChange.subscribe((c) => (emitted = c));

    // Invoke the protected handler through the template contract.
    (
      fixture.componentInstance as unknown as {
        onStatusPick: (s: string) => void;
      }
    ).onStatusPick('in_progress');

    expect(emitted).toEqual({
      taskId: 'TASK_2026_200',
      status: 'in_progress',
    });
  });

  // -------------------------------------------------------------------------
  // The zero-metadata workspace (plan §6.7) — the acceptance test for
  // "adding metadata support did not change a card that has no metadata".
  // -------------------------------------------------------------------------
  describe('a card with none of the five metadata fields', () => {
    it.each(METADATA_TESTIDS)('renders no %s affordance', (testid) => {
      const fixture = render(makeTask());
      expect(
        (fixture.nativeElement as HTMLElement).querySelector(
          `[data-testid="${testid}"]`,
        ),
      ).toBeNull();
    });

    it('renders no chip, badge, rollup, breadcrumb or marker even with a full graph', () => {
      // A real graph over a real board — the card is still bare because THIS
      // task declares nothing and nothing declares it.
      const graph = buildTaskGraph([
        makeTask(),
        makeTask({ id: 'TASK_2026_201', folderName: 'TASK_2026_201' }),
      ]);
      const host = render(makeTask(), graph).nativeElement as HTMLElement;
      for (const testid of METADATA_TESTIDS) {
        expect(host.querySelector(`[data-testid="${testid}"]`)).toBeNull();
      }
    });

    it('carries exactly one badge — the type badge — and no metadata text', () => {
      const host = render(makeTask()).nativeElement as HTMLElement;
      const badges = Array.from(
        host.querySelectorAll('[data-ptah-badge], .badge'),
      );
      expect(badges).toHaveLength(1);
      expect(badges[0].textContent?.trim()).toBe('FEATURE');
      // The status pill is the one other mark a bare card wears, and it is
      // the status word, not metadata. No stats strip without data.
      expect(
        host.querySelector('[data-testid="task-card-status"]')?.textContent,
      ).toContain('Backlog');
      // The badge host adds no empty flex row (no gap) when no copy is linked.
      const badgeHost = host.querySelector('ptah-task-worktree-badges');
      expect(badgeHost?.classList.contains('empty:hidden')).toBe(true);
      expect(badgeHost?.childElementCount).toBe(0);
      expect(host.querySelector('[data-testid="task-card-stats"]')).toBeNull();

      const text = host.textContent ?? '';
      expect(text).not.toContain('duplicate');
      expect(text).not.toContain('not linked');
      // No "unestimated" / "add label" nag of any wording.
      expect(text.toLowerCase()).not.toContain('unestimated');
      expect(text.toLowerCase()).not.toContain('add label');
    });

    it('keeps the card body structurally unchanged (four child blocks)', () => {
      // header row, title, meta row, actions footer. A sixth block appearing
      // here is the exact regression the pixel-identity gate is about.
      const host = render(makeTask()).nativeElement as HTMLElement;
      const body = host.querySelector('[data-testid="task-card-body"]');
      expect(body?.children).toHaveLength(4);
    });
  });

  // -------------------------------------------------------------------------
  // The five fields, each rendered
  // -------------------------------------------------------------------------
  it('renders every one of the five declared fields when all are present', () => {
    // All five carrier fields on one task. `relates_to` has no card affordance
    // by design — a loose relation is a detail-panel fact, not a board glance —
    // so it is asserted in the detail spec, not here.
    const parent = makeTask({
      id: 'TASK_2026_100',
      folderName: 'TASK_2026_100',
    });
    const task = makeTask({
      parent: 'TASK_2026_100',
      labels: ['licensing', 'needs:design'],
      estimate: 'M',
      duplicates: ['TASK_2026_100'],
      relatesTo: ['TASK_2026_100'],
    });
    const host = render(task, buildTaskGraph([parent, task]))
      .nativeElement as HTMLElement;

    const at = (testid: string): HTMLElement | null =>
      host.querySelector(`[data-testid="${testid}"]`);

    expect(at('task-card-labels')?.textContent).toContain('licensing');
    expect(at('task-card-labels')?.textContent).toContain('needs:design');
    expect(at('task-card-estimate')?.textContent?.trim()).toBe('M');
    expect(at('task-card-parent')?.textContent).toContain('TASK_2026_100');
    expect(at('task-card-duplicate')?.textContent).toContain('duplicate');
  });

  it('renders a child rollup of completed over total, as a control', () => {
    // Parentage is ONE level deep, so a task with children can never also
    // declare a parent — the rollup and the breadcrumb are mutually exclusive
    // on a valid board, and this fixture is the parent half of that pair.
    const task = makeTask();
    const children = [
      makeTask({
        id: 'TASK_2026_201',
        folderName: 'TASK_2026_201',
        parent: 'TASK_2026_200',
        status: 'done',
      }),
      makeTask({
        id: 'TASK_2026_202',
        folderName: 'TASK_2026_202',
        parent: 'TASK_2026_200',
        status: 'in_progress',
      }),
      makeTask({
        id: 'TASK_2026_203',
        folderName: 'TASK_2026_203',
        parent: 'TASK_2026_200',
        status: 'cancelled',
      }),
    ];
    const host = render(task, buildTaskGraph([task, ...children]))
      .nativeElement as HTMLElement;
    const rollup = host.querySelector('[data-testid="task-card-rollup"]');

    expect(rollup?.textContent?.replace(/\s+/g, ' ')).toContain('1 / 3');
    expect(rollup?.getAttribute('title')).toContain('1 done');
    expect(rollup?.getAttribute('title')).toContain('1 open');
    expect(rollup?.getAttribute('title')).toContain('1 cancelled');

    // "1 / 3" is not an accessible name — the sentence must be in the tree,
    // and the bare numerals must be out of it.
    const srOnly = rollup?.querySelector('.sr-only');
    expect(srOnly?.textContent).toContain('Sub-tasks');
    expect(srOnly?.textContent).toContain('1 done');
    const glyph = rollup?.querySelector(
      '[data-testid="task-card-rollup-glyph"]',
    );
    expect(glyph?.textContent?.replace(/\s+/g, ' ')).toContain('1 / 3');
    expect(glyph?.getAttribute('aria-hidden')).toBe('true');

    // FR-B3.3: it is a button, and its accessible name says what pressing it
    // does — a control named only by its value tells a screen-reader user what
    // it reads and nothing about what it will do.
    expect(rollup?.tagName).toBe('BUTTON');
    expect(srOnly?.textContent).toContain('show only these sub-tasks');
  });

  // -------------------------------------------------------------------------
  // Keyboard activation (FR-C7.2), and the pre-existing double-fire it closes
  //
  // Every assertion below dispatches a real `keydown` on a real element. The
  // `.click()`-driven test further down proves the MOUSE path and nothing
  // else: a descendant's `click` handler calls `stopPropagation`, so the mouse
  // path was never the broken one. The keyboard path had no such guard — the
  // `keydown` bubbles to the card root before the browser synthesises the
  // descendant's click — and that is what these pin.
  // -------------------------------------------------------------------------
  describe('keyboard activation', () => {
    function keydown(target: Element, key: string): KeyboardEvent {
      const event = new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
      });
      target.dispatchEvent(event);
      return event;
    }

    function withRollup() {
      const parent = makeTask();
      const child = makeTask({
        id: 'TASK_2026_201',
        folderName: 'TASK_2026_201',
        parent: 'TASK_2026_200',
      });
      const fixture = render(parent, buildTaskGraph([parent, child]));
      const opened: string[] = [];
      const toggled: string[] = [];
      const narrowed: string[] = [];
      fixture.componentInstance.selectTask.subscribe((id) => opened.push(id));
      fixture.componentInstance.toggleTask.subscribe((id) => toggled.push(id));
      fixture.componentInstance.filterChildren.subscribe((id) =>
        narrowed.push(id),
      );
      return { fixture, opened, toggled, narrowed };
    }

    const at = (fixture: { nativeElement: unknown }, selector: string) =>
      (fixture.nativeElement as HTMLElement).querySelector(
        selector,
      ) as HTMLElement;

    it('carries the shared focus ring on the title open target (NFR-12)', () => {
      // The webview's global focus rule (`styles.css:439`) covers
      // `button/input/select/textarea/a`. The card root is a
      // `<div role="button">`, so it is outside that rule and would otherwise
      // show the browser default — which is the exact Batch 7 finding #8 that
      // the two filter components already fixed. The token is the same one
      // they use, so the board has ONE ring rather than a second opinion.
      //
      // Pinned as the CONSTRUCT, not as a contrast ratio: jsdom computes no
      // colours and no layout, so a ratio assertion here would be theatre. The
      // ratio belongs to the visual pass.
      const classes =
        (render(makeTask()).nativeElement as HTMLElement).querySelector(
          '[data-task-id]',
        )?.className ?? '';

      expect(classes).toContain('focus-visible:outline');
      expect(classes).toContain('focus-visible:outline-2');
      expect(classes).toContain('focus-visible:outline-offset-2');
      expect(classes).toContain('focus-visible:outline-base-content');
    });

    it('opens the card when Enter lands on the card itself', () => {
      const { fixture, opened } = withRollup();
      const event = keydown(at(fixture, '[data-task-id]'), 'Enter');

      expect(opened).toEqual(['TASK_2026_200']);
      expect(event.defaultPrevented).toBe(true);
    });

    it('toggles the card when Space lands on the card itself', () => {
      const { fixture, opened, toggled } = withRollup();
      const event = keydown(at(fixture, '[data-task-id]'), ' ');

      expect(toggled).toEqual(['TASK_2026_200']);
      expect(opened).toEqual([]);
      // Space on a card must never also scroll the column.
      expect(event.defaultPrevented).toBe(true);
    });

    /**
     * A card whose declared parent WAS honoured, so the crumb renders as a
     * button.
     *
     * A second fixture is needed because parentage is one level deep: a task
     * with children can never also declare a parent, so the rollup and the
     * crumb are mutually exclusive on a valid board and cannot be covered by
     * one card. The rendered card is TASK_2026_200 in both, so every selector
     * below is stable across the pair.
     */
    function withParent() {
      const parent = makeTask({
        id: 'TASK_2026_100',
        folderName: 'TASK_2026_100',
      });
      const child = makeTask({ parent: 'TASK_2026_100' });
      const fixture = render(child, buildTaskGraph([parent, child]));
      const opened: string[] = [];
      const toggled: string[] = [];
      fixture.componentInstance.selectTask.subscribe((id) => opened.push(id));
      fixture.componentInstance.toggleTask.subscribe((id) => toggled.push(id));
      return { fixture, opened, toggled };
    }

    /**
     * EVERY focusable descendant of a card, and which fixture renders it.
     *
     * The count is the finding: the card root is a role="button" holding TEN
     * focusable descendants — the status-menu trigger, its menu container, its
     * six status options, the isolate toggle and Start — eleven nodes with the
     * root, twelve where a parent crumb renders. The six menu options are one
     * repeated control and are covered by the trigger plus the board spec's
     * count; the five DISTINCT controls are enumerated here and each is
     * exercised against BOTH activation keys.
     */
    const DESCENDANTS = [
      [
        'the status-menu trigger',
        'button[aria-label="Change status"]',
        'rollup',
      ],
      ['a status menu option', '.task-action-menu .menu button', 'rollup'],
      ['Start', 'button[aria-label="Start task TASK_2026_200"]', 'rollup'],
      ['the isolate toggle', 'input[type="checkbox"]', 'rollup'],
      ['the child rollup', '[data-testid="task-card-rollup"]', 'rollup'],
      ['the parent crumb', '[data-testid="task-card-parent"] button', 'parent'],
    ] as const;

    const fixtureFor = (which: 'rollup' | 'parent') =>
      which === 'rollup' ? withRollup() : withParent();

    it('does NOT open the card when Enter lands on the child rollup', () => {
      // Called out separately from the table because this one has a named,
      // documented consequence: Enter on the rollup narrowed the board to this
      // task's children — which EXCLUDES this task — while opening the detail
      // panel for the task that had just become invisible. One keypress, two
      // contradictory outcomes.
      const { fixture, opened, toggled } = withRollup();

      keydown(at(fixture, '[data-testid="task-card-rollup"]'), 'Enter');

      expect(opened).toEqual([]);
      expect(toggled).toEqual([]);
    });

    it.each(DESCENDANTS)(
      'does NOT open or toggle the card when Enter lands on %s',
      (_name, selector, which) => {
        const { fixture, opened, toggled } = fixtureFor(which);

        const target = at(fixture, selector);
        expect(target).not.toBeNull();
        keydown(target, 'Enter');

        expect(opened).toEqual([]);
        expect(toggled).toEqual([]);
      },
    );

    it.each(DESCENDANTS)(
      'does NOT open or toggle the card when Space lands on %s',
      (_name, selector, which) => {
        const { fixture, opened, toggled } = fixtureFor(which);

        const target = at(fixture, selector);
        expect(target).not.toBeNull();
        keydown(target, ' ');

        expect(opened).toEqual([]);
        expect(toggled).toEqual([]);
      },
    );
  });

  it('emits the PARENT id from the rollup, and does not open the card', () => {
    const task = makeTask();
    const child = makeTask({
      id: 'TASK_2026_201',
      folderName: 'TASK_2026_201',
      parent: 'TASK_2026_200',
    });
    const fixture = render(task, buildTaskGraph([task, child]));

    const parents: string[] = [];
    const opened: string[] = [];
    fixture.componentInstance.filterChildren.subscribe((id) =>
      parents.push(id),
    );
    fixture.componentInstance.selectTask.subscribe((id) => opened.push(id));

    (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('[data-testid="task-card-rollup"]')
      ?.click();

    expect(parents).toEqual(['TASK_2026_200']);
    // The click is stopped at the badge: narrowing the board and opening the
    // detail panel are different intents and must not both fire.
    expect(opened).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // Density — the board has exactly ONE column width (16rem), so an unbounded
  // card is not an edge case, it is the only case.
  // -------------------------------------------------------------------------
  describe('label density', () => {
    const many = ['alpha', 'beta', 'gamma', 'delta', 'epsilon'];

    it('caps the visible chips and rolls the rest into a +N affordance', () => {
      const host = render(makeTask({ labels: many }))
        .nativeElement as HTMLElement;
      const chips = host.querySelectorAll(
        '[data-testid="task-card-labels"] [data-ptah-badge]:not([data-testid])',
      );
      expect(chips).toHaveLength(3);

      const overflow = host.querySelector(
        '[data-testid="task-card-labels-overflow"]',
      );
      expect(overflow?.textContent?.trim()).toBe('+2');
      // The overflow chip NAMES what it stands for — it is not a silent drop.
      expect(overflow?.getAttribute('aria-label')).toContain('delta');
      expect(overflow?.getAttribute('aria-label')).toContain('epsilon');
    });

    it('shows no overflow chip when every label fits', () => {
      const host = render(makeTask({ labels: ['alpha', 'beta'] }))
        .nativeElement as HTMLElement;
      expect(
        host.querySelector('[data-testid="task-card-labels-overflow"]'),
      ).toBeNull();
    });

    it('bounds a single long unbroken label so it cannot escape the card', () => {
      const host = render(makeTask({ labels: ['a'.repeat(200)] }))
        .nativeElement as HTMLElement;
      const chip = host.querySelector(
        '[data-testid="task-card-labels"] [data-ptah-badge]',
      );
      expect(chip?.className).toContain('max-w-');
      // The text is in a .ptah-badge-text child, the badge family's ellipsis
      // hook: direct text in the inline-flex badge clips with no ellipsis.
      expect(chip?.querySelector('.ptah-badge-text')?.textContent).toBe(
        'a'.repeat(200),
      );
    });
  });

  it('renders label text verbatim as text, never as markup', () => {
    const hostile = '<img src=x onerror=alert(1)>';
    const host = render(makeTask({ labels: [hostile] }))
      .nativeElement as HTMLElement;
    const chips = host.querySelector('[data-testid="task-card-labels"]');
    expect(chips?.textContent).toContain(hostile);
    expect(chips?.querySelector('img')).toBeNull();
  });

  it('gives case- and whitespace-variant labels the same chip colour (R9)', () => {
    expect(labelChipClass('Licensing')).toBe(labelChipClass('licensing '));
    expect(LABEL_CHIP_CLASSES).toContain(labelChipClass('Licensing'));
  });

  it('draws every palette slot from a distinct hue', () => {
    // Not the perceptual audit — that is a documented manual gate with numbers
    // in `task-presentation.ts`. This is the cheap half of it: two slots keyed
    // to the SAME hue would be an outright duplicate, and the hash would then
    // have seven usable colours while claiming eight.
    const hues = LABEL_CHIP_CLASSES.map(
      (entry) => /bg-([a-z]+)-100/.exec(entry)?.[1],
    );
    expect(hues.every((hue) => hue !== undefined)).toBe(true);
    expect(new Set(hues).size).toBe(LABEL_CHIP_CLASSES.length);
  });

  it('states fill, text and border for every slot, so no chip inherits a theme colour', () => {
    for (const entry of LABEL_CHIP_CLASSES) {
      expect(entry).toMatch(/\bbg-[a-z]+-100\b/);
      expect(entry).toMatch(/\btext-[a-z]+-800\b/);
      expect(entry).toMatch(/\bborder-[a-z]+-700\b/);
    }
  });

  it('opens the parent when the parent claim was honoured', () => {
    const parent = makeTask({
      id: 'TASK_2026_100',
      folderName: 'TASK_2026_100',
    });
    const task = makeTask({ parent: 'TASK_2026_100' });
    const fixture = render(task, buildTaskGraph([parent, task]));
    let emitted: string | undefined;
    fixture.componentInstance.selectTask.subscribe((id) => (emitted = id));

    const button = (fixture.nativeElement as HTMLElement).querySelector(
      '[data-testid="task-card-parent"] button',
    ) as HTMLButtonElement;
    button.click();

    expect(emitted).toBe('TASK_2026_100');
  });

  it('states why a refused parent claim is not navigable, and offers no control', () => {
    // A parent naming a folder that is not on the board: the value is still
    // shown (it is the only evidence of what the author meant) but there is
    // nothing to open, so there is no button to press.
    const task = makeTask({
      parent: 'TASK_2026_999',
      validationIssues: [
        {
          field: 'parent',
          code: 'dangling_parent',
          message: `parent 'TASK_2026_999' does not resolve to a readable task; the claim is not honoured.`,
          ref: 'TASK_2026_999',
        },
      ],
    });
    const host = render(task, buildTaskGraph([task]))
      .nativeElement as HTMLElement;
    const crumb = host.querySelector('[data-testid="task-card-parent"]');

    expect(crumb?.querySelector('button')).toBeNull();
    expect(crumb?.textContent).toContain('TASK_2026_999');
    expect(crumb?.textContent).toContain('not linked');

    // A `title` needs a mouse. The reason has to be in the accessibility tree
    // or "disabled with a stated reason" is only true for pointer users.
    expect(crumb?.getAttribute('role')).toBe('note');
    const label = crumb?.getAttribute('aria-label') ?? '';
    expect(label).toContain('TASK_2026_999');
    expect(label).toContain('is not honoured');
  });

  it('adds no accessible-name override when the parent IS navigable', () => {
    const parent = makeTask({
      id: 'TASK_2026_100',
      folderName: 'TASK_2026_100',
    });
    const task = makeTask({ parent: 'TASK_2026_100' });
    const host = render(task, buildTaskGraph([parent, task]))
      .nativeElement as HTMLElement;
    const crumb = host.querySelector('[data-testid="task-card-parent"]');

    expect(crumb?.getAttribute('role')).toBeNull();
    expect(crumb?.getAttribute('aria-label')).toBeNull();
  });

  // -------------------------------------------------------------------------
  // Multi-selection (FR-C4.1) — checkbox, modifiers, pending, last-run outcome
  // -------------------------------------------------------------------------
  describe('selection affordances', () => {
    const checkbox = (host: HTMLElement) =>
      host.querySelector<HTMLInputElement>('[data-testid="task-card-select"]');

    /**
     * SC 2.5.8's 24px floor, pinned by CLASS rather than by measurement.
     *
     * jsdom applies no stylesheet, so `getBoundingClientRect()` reports 0 here
     * and a size assertion against it would pass for any control at all. The
     * class is the construct that carries the size, and `checkbox-xs` (16px) is
     * the specific regression this guards — it is what the control shipped as
     * before review, and it is one character away from returning.
     */
    it('gives the selection checkbox a 24px target', () => {
      const host = render(makeTask()).nativeElement as HTMLElement;
      const classes = checkbox(host)?.className ?? '';

      expect(classes).toContain('h-6');
      expect(classes).toContain('w-6');
      expect(classes).not.toContain('checkbox-xs');
    });

    it('reflects the checked input and names the action it offers', () => {
      const unchecked = render(makeTask()).nativeElement as HTMLElement;
      expect(checkbox(unchecked)?.getAttribute('aria-label')).toBe(
        'Select task TASK_2026_200',
      );

      const fixture = render(makeTask());
      fixture.componentRef.setInput('checked', true);
      fixture.detectChanges();
      const host = fixture.nativeElement as HTMLElement;
      expect(checkbox(host)?.checked).toBe(true);
      expect(checkbox(host)?.getAttribute('aria-label')).toBe(
        'Deselect task TASK_2026_200',
      );
    });

    /**
     * An unchecked-and-spinning card claims the task is out of the run at the
     * exact moment its carrier is being written.
     */
    it('disables the checkbox while that card is being written', () => {
      const fixture = render(makeTask());
      fixture.componentRef.setInput('pending', true);
      fixture.detectChanges();
      const host = fixture.nativeElement as HTMLElement;

      expect(checkbox(host)?.disabled).toBe(true);
      expect(
        host.querySelector('[data-testid="task-card-pending"]'),
      ).not.toBeNull();
    });

    it('emits a selection toggle from the checkbox without opening the task', () => {
      const fixture = render(makeTask());
      const toggles: unknown[] = [];
      const opens: string[] = [];
      fixture.componentInstance.selectionToggle.subscribe((event) =>
        toggles.push(event),
      );
      fixture.componentInstance.selectTask.subscribe((id) => opens.push(id));

      checkbox(fixture.nativeElement as HTMLElement)?.dispatchEvent(
        new MouseEvent('click', { bubbles: true, shiftKey: true }),
      );

      expect(toggles).toEqual([{ taskId: 'TASK_2026_200', range: true }]);
      expect(opens).toEqual([]);
    });

    it('treats Ctrl-click on the card as a selection gesture, not an open', () => {
      const fixture = render(makeTask());
      const toggles: unknown[] = [];
      const opens: string[] = [];
      fixture.componentInstance.selectionToggle.subscribe((event) =>
        toggles.push(event),
      );
      fixture.componentInstance.selectTask.subscribe((id) => opens.push(id));

      const card = (
        fixture.nativeElement as HTMLElement
      ).querySelector<HTMLElement>('[data-task-id]');
      card?.dispatchEvent(
        new MouseEvent('click', { bubbles: true, ctrlKey: true }),
      );
      expect(toggles).toEqual([{ taskId: 'TASK_2026_200', range: false }]);
      expect(opens).toEqual([]);

      // …and a PLAIN click still opens, unchanged from before this batch.
      card?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(opens).toEqual(['TASK_2026_200']);
    });

    /**
     * The two still-checked states after a cancelled run must not look alike.
     *
     * Both leave the card checked, and they mean different things: one refused
     * a write, the other was never asked. The assertion is on the WORDS, since
     * the words are the signal and the glyph is aria-hidden reinforcement.
     */
    it('distinguishes a refused card from one that was never attempted', () => {
      const failed = render(makeTask());
      failed.componentRef.setInput('bulkOutcome', 'failed');
      failed.detectChanges();
      const failedHost = failed.nativeElement as HTMLElement;
      expect(
        failedHost.querySelector('[data-testid="task-card-outcome-failed"]')
          ?.textContent,
      ).toContain('refused');
      expect(failedHost.textContent).not.toContain('not attempted');

      const skipped = render(makeTask());
      skipped.componentRef.setInput('bulkOutcome', 'untouched');
      skipped.detectChanges();
      const skippedHost = skipped.nativeElement as HTMLElement;
      const badge = skippedHost.querySelector(
        '[data-testid="task-card-outcome-untouched"]',
      );
      expect(badge?.textContent).toContain('not attempted');
      expect(badge?.getAttribute('aria-label')).toContain(
        'nothing was written',
      );
    });

    it('renders no outcome badge for a card that was not in the last run', () => {
      const host = render(makeTask()).nativeElement as HTMLElement;
      expect(
        host.querySelector('[data-testid^="task-card-outcome"]'),
      ).toBeNull();
    });
  });
});

// ---------------------------------------------------------------------------
// TASK_2026_2413 — card redesign: badges and the stats strip
// ---------------------------------------------------------------------------
describe('TaskCardComponent — badges and stats', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [TaskCardComponent] });
  });

  function host(task: TaskSpecSummary, graph: TaskGraph | null = null) {
    const fixture = TestBed.createComponent(TaskCardComponent);
    fixture.componentRef.setInput('task', task);
    fixture.componentRef.setInput('graph', graph);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }
  const q = (root: HTMLElement, id: string) =>
    root.querySelector<HTMLElement>(`[data-testid="${id}"]`);

  it.each([
    ['backlog', 'Backlog', 'text-base-content-muted'],
    ['in_progress', 'In Progress', 'text-state-run'],
    ['in_review', 'In Review', 'text-state-need'],
    ['blocked', 'Blocked', 'text-state-err'],
    ['done', 'Done', 'text-state-done'],
  ] as const)(
    'shows status %s as a pill in its status ink, with the word',
    (status, word, ink) => {
      const pill = q(host(makeTask({ status })), 'task-card-status');
      expect(pill?.textContent?.trim()).toBe(word);
      expect(pill?.classList.contains(ink)).toBe(true);
      // The dot is reinforcement only.
      expect(pill?.querySelector('[aria-hidden="true"]')).not.toBeNull();
    },
  );

  // The template binds one static [class.x] per ink (the UI class audit
  // rejects a dynamic [class] expression), so pin it to the lane ink map.
  it.each(TASK_STATUSES)(
    'status pill for %s wears TASK_STATUS_INK',
    (status) => {
      const pill = q(host(makeTask({ status })), 'task-card-status');
      expect(pill?.classList.contains(TASK_STATUS_INK[status])).toBe(true);
    },
  );

  it.each([
    ['BUGFIX', 'err'],
    ['FEATURE', 'accent'],
    ['DOCUMENTATION', 'ok'],
    ['RESEARCH', 'warn'],
  ] as const)(
    'tints the %s type badge with its own tone and a glyph',
    (type, tone) => {
      const badge = q(host(makeTask({ type })), 'task-card-type');
      expect(badge?.getAttribute('data-tone')).toBe(tone);
      expect(badge?.getAttribute('data-appearance')).toBe('soft');
      expect(badge?.textContent?.trim()).toBe(type);
      expect(badge?.querySelector('lucide-angular')).not.toBeNull();
    },
  );

  it('gives types that share a tone different glyphs', () => {
    const glyph = (type: 'REFACTORING' | 'DEVOPS') =>
      q(host(makeTask({ type })), 'task-card-type')?.querySelector(
        'lucide-angular',
      )?.innerHTML;
    expect(glyph('REFACTORING')).not.toBe(glyph('DEVOPS'));
  });

  it('marks a missing type as a warning that says so in words', () => {
    const badge = q(host(makeTask({ type: null })), 'task-card-type');
    expect(badge?.getAttribute('data-tone')).toBe('warn');
    expect(badge?.textContent?.trim()).toBe('no type');
  });

  it('draws the estimate as a size pill: the letter plus a lit scale', () => {
    const pill = q(host(makeTask({ estimate: 'M' })), 'task-card-estimate');
    expect(pill?.textContent?.trim()).toBe('M');
    expect(pill?.getAttribute('title')).toBe('Estimate: Medium');
    const scale = pill?.querySelector('[aria-hidden="true"]');
    const ticks = Array.from(scale?.children ?? []);
    expect(ticks).toHaveLength(5);
    expect(
      ticks.filter((tick) => !tick.classList.contains('opacity-25')),
    ).toHaveLength(3);
  });

  it('renders the executor as a pill with an initial avatar', () => {
    const pill = q(
      host(makeTask({ executor: 'frontend-developer' })),
      'task-card-executor',
    );
    expect(pill?.textContent).toContain('frontend-developer');
    const avatar = pill?.querySelector('[aria-hidden="true"]');
    expect(avatar?.textContent?.trim()).toBe('f');
    expect(avatar?.classList.contains('text-[9px]')).toBe(true);
    expect(avatar?.classList.contains('h-4')).toBe(true);
    expect(pill?.getAttribute('title')).toBe('Executor: frontend-developer');
  });

  it('renders labels through labelChipClass at 11px', () => {
    const chip = q(
      host(makeTask({ labels: ['licensing'] })),
      'task-card-labels',
    )?.firstElementChild as HTMLElement | null;
    for (const cls of labelChipClass('licensing').split(' ')) {
      expect(chip?.classList.contains(cls)).toBe(true);
    }
    expect(chip?.classList.contains('text-[11px]')).toBe(true);
    // A 9rem cap, and a floor so a one-letter label is a chip, not a dot.
    expect(chip?.classList.contains('max-w-[9rem]')).toBe(true);
    expect(chip?.classList.contains('min-w-[1.5rem]')).toBe(true);
    // justify-center clipped a truncated label on BOTH sides with no
    // ellipsis; text-center on a growing text child centres a short label and
    // lets a long one end in an ellipsis.
    expect(chip?.classList.contains('justify-center')).toBe(false);
    expect(chip?.classList.contains('text-center')).toBe(true);
    const text = chip?.querySelector('.ptah-badge-text');
    expect(text?.textContent).toBe('licensing');
    expect(text?.classList.contains('flex-1')).toBe(true);
  });

  it('draws the status pill and type badge edges at 60% of their ink', () => {
    const root = host(makeTask({ type: 'BUGFIX' }));
    expect(q(root, 'task-card-status')?.className).toContain(
      'currentColor_60%',
    );
    expect(q(root, 'task-card-type')?.className).toContain('currentColor_60%');
  });

  describe('updated age: one place, the header', () => {
    const updated = () => new Date(Date.now() - 3 * 86_400_000).toISOString();
    const ages = (root: HTMLElement) =>
      root.querySelectorAll('[data-testid="task-card-stat-updated"]');

    it.each([
      ['a startable card (footer)', { status: 'backlog' }],
      ['a blocked card (footer)', { status: 'blocked' }],
      [
        'a card with stats',
        { status: 'in_progress', dependsOn: ['TASK_2026_1'] },
      ],
      ['a plain card', { status: 'done' }],
    ] as const)(
      'renders exactly once, in the header, on %s',
      (_name, fields) => {
        const root = host(makeTask({ ...fields, updated: updated() }));
        expect(ages(root)).toHaveLength(1);
        const cell = q(root, 'task-card-stat-updated');
        expect(
          cell?.closest('[data-testid="task-card-header"]'),
        ).not.toBeNull();
        // Never in the footer, the stats strip or the meta row.
        expect(cell?.closest('[data-testid="task-card-actions"]')).toBeNull();
        expect(cell?.closest('[data-testid="task-card-stats"]')).toBeNull();
        expect(cell?.closest('[data-testid="task-card-meta"]')).toBeNull();
      },
    );

    it('sits right-aligned, before the warning icon and the status menu', () => {
      const root = host(
        makeTask({
          updated: updated(),
          frontmatterValid: false,
          validationIssues: [
            { field: 'type', code: 'invalid_type', message: 'bad type' },
          ],
        }),
      );
      const end = q(root, 'task-card-header-end');
      const children = Array.from(end?.children ?? []);
      expect(children[0]?.getAttribute('data-testid')).toBe(
        'task-card-stat-updated',
      );
      expect(children[1]?.classList.contains('text-warning')).toBe(true);
      expect(children[2]?.classList.contains('task-action-menu')).toBe(true);
    });

    it('does not create a stats strip on its own', () => {
      const root = host(makeTask({ status: 'in_review', updated: updated() }));
      expect(q(root, 'task-card-stats')).toBeNull();
    });

    it('renders no age for an unparseable date', () => {
      const root = host(makeTask({ status: 'done', updated: 'not a date' }));
      expect(q(root, 'task-card-stat-updated')).toBeNull();
    });
  });

  it('keeps the header on one line at a 190px body: only the pill gives way', () => {
    const fixture = TestBed.createComponent(TaskCardComponent);
    fixture.componentRef.setInput(
      'task',
      makeTask({
        status: 'in_progress',
        updated: new Date(Date.now() - 17 * 60_000).toISOString(),
        frontmatterValid: false,
        validationIssues: [
          { field: 'type', code: 'invalid_type', message: 'bad type' },
        ],
      }),
    );
    fixture.componentRef.setInput('graph', null);
    fixture.componentRef.setInput('pending', true);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;

    const header = q(root, 'task-card-header');
    expect(header?.classList.contains('flex-nowrap')).toBe(true);
    expect(header?.classList.contains('flex-wrap')).toBe(false);
    // Everything after the pill keeps its size...
    expect(q(root, 'task-card-select')?.classList.contains('shrink-0')).toBe(
      true,
    );
    expect(q(root, 'task-card-pending')?.classList.contains('shrink-0')).toBe(
      true,
    );
    expect(
      q(root, 'task-card-header-end')?.classList.contains('flex-shrink-0'),
    ).toBe(true);
    expect(
      q(root, 'task-card-stat-updated')?.classList.contains('shrink-0'),
    ).toBe(true);
    // ...and the pill is the one that shrinks, its word ending in an ellipsis.
    expect(q(root, 'task-card-status')?.classList.contains('min-w-0')).toBe(
      true,
    );
    const label = q(root, 'task-card-status-label');
    expect(label?.textContent?.trim()).toBe('In Progress');
    expect(label?.classList.contains('truncate')).toBe(true);
  });

  it('fits the footer to a 190px body: Start and assign never shrink', () => {
    const root = host(makeTask({ status: 'backlog' }));
    const footer = q(root, 'task-card-actions');
    // No fixed widths in the row that could add up past the body. Icons are
    // 12px glyphs inside their buttons, and the agent menu is out of flow.
    const fixedWidths = Array.from(footer?.querySelectorAll('*') ?? [])
      .filter((el) => !el.closest('lucide-angular, .task-action-menu .menu'))
      .flatMap((el) => Array.from(el.classList))
      .filter((cls) => /^w-(\d|\[)/.test(cls));
    expect(fixedWidths).toEqual([]);
    expect(
      q(root, 'task-card-start-group')?.classList.contains('shrink-0'),
    ).toBe(true);
    const isolate = footer?.querySelector('label');
    expect(isolate?.classList.contains('min-w-0')).toBe(true);
    expect(isolate?.querySelector('span')?.classList.contains('truncate')).toBe(
      true,
    );
  });

  it('raises the titled stat cells above the title overlay so tooltips work', () => {
    const root = host(
      makeTask({
        status: 'done',
        dependsOn: ['TASK_2026_1'],
        relatesTo: ['TASK_2026_2'],
        updated: new Date(Date.now() - 60_000).toISOString(),
      }),
    );
    for (const id of [
      'task-card-stat-deps',
      'task-card-stat-related',
      'task-card-stat-updated',
    ]) {
      const cell = q(root, id);
      expect(cell?.classList.contains('relative')).toBe(true);
      expect(cell?.classList.contains('z-10')).toBe(true);
      expect(cell?.getAttribute('title')).toBeTruthy();
    }
  });

  describe('compact updated age', () => {
    const cell = (updated: string) =>
      q(host(makeTask({ updated })), 'task-card-stat-updated');
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

    it.each([
      [17 * 60_000, '17m'],
      [3 * 86_400_000, '3d'],
      [65 * 86_400_000, '2mo'],
    ])('shows %sms ago as %s, with a machine date', (ms, text) => {
      const updated = ago(ms);
      const time = cell(updated)?.querySelector('time');
      expect(time?.textContent?.trim()).toBe(text);
      expect(time?.getAttribute('datetime')).toBe(updated);
    });

    it('names itself with the full sentence and titles it with the absolute time', () => {
      const updated = ago(3 * 86_400_000);
      const el = cell(updated);
      expect(el?.getAttribute('aria-label')).toBe('Updated 3d ago');
      expect(el?.getAttribute('title')).toBe(
        `Updated 3d ago (${new Date(updated).toLocaleString()})`,
      );
      // The compact glyph is not read a second time.
      expect(el?.querySelector('time')?.getAttribute('aria-hidden')).toBe(
        'true',
      );
    });

    it('maps the edge words', () => {
      expect(compactAge('just now')).toBe('now');
      expect(compactAge('1y ago')).toBe('1y');
      expect(compactAge('in 5m')).toBe('in 5m');
    });
  });

  describe('stats strip', () => {
    it('is absent when the task has nothing to count', () => {
      expect(q(host(makeTask()), 'task-card-stats')).toBeNull();
    });

    it('is absent for an unparseable updated value', () => {
      expect(
        q(host(makeTask({ updated: 'not a date' })), 'task-card-stats'),
      ).toBeNull();
    });

    it('is absent when the updated age is the only stat', () => {
      const updated = new Date(Date.now() - 60_000).toISOString();
      expect(
        q(host(makeTask({ status: 'in_review', updated })), 'task-card-stats'),
      ).toBeNull();
    });

    it('shows only the cells that have data, each in words', () => {
      const root = host(
        makeTask({ dependsOn: ['TASK_2026_100', 'TASK_2026_101'] }),
      );
      expect(q(root, 'task-card-stats')).not.toBeNull();
      expect(
        q(root, 'task-card-stat-deps')
          ?.textContent?.replace(/\s+/g, ' ')
          .trim(),
      ).toBe('2 dependencies');
      expect(q(root, 'task-card-stat-related')).toBeNull();
      expect(q(root, 'task-card-stat-updated')).toBeNull();
      expect(q(root, 'task-card-rollup')).toBeNull();
    });

    it('counts related tasks with a singular word for one', () => {
      const root = host(
        makeTask({ relatesTo: ['TASK_2026_300'], dependsOn: ['TASK_2026_1'] }),
      );
      expect(
        q(root, 'task-card-stat-related')
          ?.textContent?.replace(/\s+/g, ' ')
          .trim(),
      ).toBe('1 related');
      expect(
        q(root, 'task-card-stat-deps')
          ?.textContent?.replace(/\s+/g, ' ')
          .trim(),
      ).toBe('1 dependency');
    });

    it('draws the sub-task rollup as a decorative ring beside the numbers', () => {
      const parent = makeTask({
        id: 'TASK_2026_100',
        folderName: 'TASK_2026_100',
      });
      const graph = buildTaskGraph([
        parent,
        makeTask({
          id: 'TASK_2026_101',
          folderName: 'TASK_2026_101',
          parent: 'TASK_2026_100',
          status: 'done',
        }),
        makeTask({
          id: 'TASK_2026_102',
          folderName: 'TASK_2026_102',
          parent: 'TASK_2026_100',
        }),
      ]);
      const root = host(parent, graph);
      const ring = q(root, 'task-card-rollup-ring');
      expect(ring).not.toBeNull();
      // The ring adds no second, competing accessible name.
      expect(ring?.querySelector('[aria-hidden="true"]')).not.toBeNull();
      // A visible track: base-content at 50%, 3:1 non-text contrast in light
      // (dark needs 36%), not the near-invisible default.
      expect(ring?.className).toContain(
        '[--ptah-ring-track:color-mix(in_oklch,currentColor_50%,transparent)]',
      );
      expect(ring?.querySelector('[role]')).toBeNull();
      expect(
        q(root, 'task-card-rollup')?.querySelector('.sr-only')?.textContent,
      ).toContain('1 done');
    });
  });
});

describe('TaskCardComponent — linked sessions (TASK_2026_580)', () => {
  let links: ReturnType<typeof signal<Map<string, TaskLinkedSession[]>>>;
  let release: jest.Mock;
  let retain: jest.Mock;

  function linked(
    overrides: Partial<TaskLinkedSession> = {},
  ): TaskLinkedSession {
    return {
      sessionId: 'sess-1',
      name: 'Board start',
      role: 'primary',
      source: 'board-start',
      livePhase: 'generating',
      prLinks: [],
      todos: null,
      ...overrides,
    };
  }

  function pr(
    overrides: Partial<SessionPrLinkSummary> = {},
  ): SessionPrLinkSummary {
    return {
      url: 'https://github.com/acme/app/pull/42',
      number: 42,
      repo: 'acme/app',
      state: 'open',
      source: 'agent',
      createdAt: 1,
      ...overrides,
    };
  }

  beforeEach(() => {
    links = signal(new Map<string, TaskLinkedSession[]>());
    release = jest.fn();
    retain = jest.fn(() => release);
    TestBed.configureTestingModule({
      imports: [TaskCardComponent],
      providers: [
        {
          provide: TaskSessionLinksService,
          useValue: {
            retain,
            linksFor: (taskId: string) => links().get(taskId) ?? [],
          },
        },
      ],
    });
  });

  function render(focused = true) {
    const fixture = TestBed.createComponent(TaskCardComponent);
    fixture.componentRef.setInput('task', makeTask());
    fixture.componentRef.setInput('focused', focused);
    fixture.detectChanges();
    return fixture;
  }

  const q = (host: HTMLElement, id: string) =>
    host.querySelector(`[data-testid="${id}"]`);

  /** The written phase line as read: its parts joined by one space. */
  const phaseText = (host: HTMLElement) =>
    Array.from(
      host.querySelectorAll('[data-testid="task-card-session-phase"] > span'),
    )
      .map((part) => part.textContent?.trim())
      .join(' ');

  it('renders no sessions row when the task has no linked session (or the host is unavailable)', () => {
    const fixture = render();
    expect(q(fixture.nativeElement, 'task-card-sessions')).toBeNull();
  });

  it('retains the links service while mounted and releases it on destroy', () => {
    const fixture = render();
    expect(retain).toHaveBeenCalledTimes(1);
    fixture.destroy();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('shows the count, one dot per session and the first phase in words', () => {
    links.set(
      new Map([
        [
          'TASK_2026_200',
          [
            linked(),
            linked({
              sessionId: 'sess-2',
              name: 'Review',
              role: 'related',
              livePhase: 'idle',
            }),
            linked({
              sessionId: 'sess-3',
              name: '',
              role: 'related',
              livePhase: null,
            }),
          ],
        ],
      ]),
    );
    const fixture = render();
    const host: HTMLElement = fixture.nativeElement;

    expect(q(host, 'task-card-session-count')?.textContent?.trim()).toBe(
      '3 sessions',
    );
    expect(phaseText(host)).toBe('1 running · 1 idle · 1 not open');
    expect(q(host, 'task-card-session-overflow')).toBeNull();
    const dots = Array.from(
      host.querySelectorAll('[data-testid="task-card-session-dot"]'),
    ).map((dot) => dot.getAttribute('data-phase'));
    expect(dots).toEqual(['generating', 'idle', 'none']);

    const note = host.querySelector(
      '[data-testid="task-card-sessions"] [role="note"]',
    );
    expect(note?.getAttribute('aria-label')).toBe(
      '3 linked sessions: Board start, running; Review, idle; Untitled session, not open',
    );
  });

  it('shows no todo line when no session reported todos', () => {
    links.set(new Map([['TASK_2026_200', [linked()]]]));
    const host: HTMLElement = render().nativeElement;
    expect(q(host, 'task-card-session-todos')).toBeNull();
    expect(q(host, 'task-card-session-todos-bar')).toBeNull();
  });

  it('shows the first reported todo progress and names the progress of every session (TASK_2026_854)', () => {
    links.set(
      new Map([
        [
          'TASK_2026_200',
          [
            linked({
              todos: { done: 0, total: 0, inProgress: null, updatedAt: 1 },
            }),
            linked({
              sessionId: 'sess-2',
              name: 'Review',
              role: 'related',
              todos: {
                done: 2,
                total: 5,
                inProgress: 'Writing tests',
                updatedAt: 2,
              },
            }),
          ],
        ],
      ]),
    );
    const host: HTMLElement = render().nativeElement;

    expect(q(host, 'task-card-session-todos')?.textContent?.trim()).toBe(
      'Todos 2/5 · Writing tests',
    );
    // The bar draws the same 2 of 5 and is hidden: the words above carry it.
    const bar = q(host, 'task-card-session-todos-bar') as HTMLElement | null;
    expect(bar?.getAttribute('aria-hidden')).toBe('true');
    expect((bar?.firstElementChild as HTMLElement | null)?.style.width).toBe(
      '40%',
    );
    expect(
      host
        .querySelector('[data-testid="task-card-sessions"] [role="note"]')
        ?.getAttribute('aria-label'),
    ).toBe(
      '2 linked sessions: Board start, running; Review, running, 2 of 5 todos done',
    );
  });

  it('clamps the todo bar to 0..100% for an out-of-range count', () => {
    links.set(
      new Map([
        [
          'TASK_2026_200',
          [
            linked({
              todos: { done: -2, total: 5, inProgress: null, updatedAt: 1 },
            }),
          ],
        ],
      ]),
    );
    const host: HTMLElement = render().nativeElement;
    const bar = q(host, 'task-card-session-todos-bar') as HTMLElement | null;
    expect((bar?.firstElementChild as HTMLElement | null)?.style.width).toBe(
      '0%',
    );
  });

  it('updates live when the shared map changes, with no per-card fetch', () => {
    const fixture = render();
    links.set(new Map([['TASK_2026_200', [linked({ livePhase: 'failed' })]]]));
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    expect(q(host, 'task-card-session-count')?.textContent?.trim()).toBe(
      '1 session',
    );
    expect(q(host, 'task-card-session-phase')?.textContent?.trim()).toBe(
      'failed',
    );
  });

  it('links the first http(s) PR in session order, without opening the card', () => {
    links.set(
      new Map([
        [
          'TASK_2026_200',
          [
            linked({
              prLinks: [pr({ url: 'javascript:alert(1)', number: 1 })],
            }),
            linked({ sessionId: 'sess-2', prLinks: [pr()] }),
          ],
        ],
      ]),
    );
    const fixture = render();
    const selected = jest.fn();
    fixture.componentInstance.selectTask.subscribe(selected);
    const host: HTMLElement = fixture.nativeElement;
    const link = q(host, 'task-card-session-pr') as HTMLAnchorElement;

    expect(link.getAttribute('href')).toBe(
      'https://github.com/acme/app/pull/42',
    );
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(link.textContent?.trim()).toBe('#42');
    expect(link.getAttribute('aria-label')).toBe(
      'Open pull request #42 in acme/app, open in the browser',
    );
    expect(link.getAttribute('tabindex')).toBe('0');

    link.addEventListener('click', (event) => event.preventDefault());
    link.click();
    expect(selected).not.toHaveBeenCalled();
  });

  it('labels a PR without a parsed number as "PR"', () => {
    links.set(
      new Map([
        [
          'TASK_2026_200',
          [
            linked({
              prLinks: [
                pr({
                  url: 'https://example.com/x',
                  number: null,
                  repo: null,
                  state: null,
                }),
              ],
            }),
          ],
        ],
      ]),
    );
    const link = q(render().nativeElement, 'task-card-session-pr');
    expect(link?.textContent?.trim()).toBe('PR');
    expect(link?.getAttribute('aria-label')).toBe(
      'Open pull request PR in the browser',
    );
  });

  it('renders no PR link when no session has one', () => {
    links.set(new Map([['TASK_2026_200', [linked()]]]));
    const host: HTMLElement = render().nativeElement;
    expect(q(host, 'task-card-sessions')).not.toBeNull();
    expect(q(host, 'task-card-session-pr')).toBeNull();
  });

  it('keeps the PR link out of the tab order on a non-roving card', () => {
    links.set(new Map([['TASK_2026_200', [linked({ prLinks: [pr()] })]]]));
    const link = q(render(false).nativeElement, 'task-card-session-pr');
    expect(link?.getAttribute('tabindex')).toBe('-1');
  });
  it('marks sessions past the dot cap with an accessible "+N"', () => {
    const phases = [
      'idle',
      'generating',
      'awaiting-background',
      'idle',
      'failed',
      'idle',
      'sleeping',
    ] as const;
    links.set(
      new Map([
        [
          'TASK_2026_200',
          phases.map((livePhase, index) =>
            linked({
              sessionId: `sess-${index}`,
              livePhase,
              prLinks: [pr({ number: 1234 })],
            }),
          ),
        ],
      ]),
    );
    const host: HTMLElement = render().nativeElement;

    expect(
      host.querySelectorAll('[data-testid="task-card-session-dot"]'),
    ).toHaveLength(5);
    const overflow = q(host, 'task-card-session-overflow');
    expect(overflow?.textContent?.trim()).toBe('+2');
    expect(overflow?.getAttribute('aria-label')).toBe(
      '2 more sessions not shown as dots',
    );
    expect(q(host, 'task-card-session-count')?.textContent?.trim()).toBe(
      '7 sessions',
    );
    // Every phase is written out, failures first; nothing is truncated away.
    expect(phaseText(host)).toBe(
      '1 failed · 1 running · 1 background work · 1 sleeping · 3 idle',
    );
    expect(q(host, 'task-card-session-phase')?.className).not.toContain(
      'truncate',
    );
  });

  it('gives every dot a high-contrast ring and a hollow fill for "not open"', () => {
    links.set(
      new Map([
        [
          'TASK_2026_200',
          [linked(), linked({ sessionId: 'sess-2', livePhase: null })],
        ],
      ]),
    );
    const dots = Array.from(
      render().nativeElement.querySelectorAll(
        '[data-testid="task-card-session-dot"]',
      ),
    ) as HTMLElement[];
    for (const dot of dots) {
      expect(dot.classList).toContain('border-base-content/70');
    }
    expect(dots[1].classList).toContain('bg-transparent');
  });

  // -------------------------------------------------------------------------
  // TASK_2026_871 B4 — sibling controls and the approved card tokens
  // -------------------------------------------------------------------------
  describe('approved card structure', () => {
    function renderCard(selected: boolean, checked = false) {
      const fixture = TestBed.createComponent(TaskCardComponent);
      fixture.componentRef.setInput('task', makeTask());
      fixture.componentRef.setInput('selected', selected);
      fixture.componentRef.setInput('checked', checked);
      fixture.componentRef.setInput('focused', true);
      fixture.detectChanges();
      return fixture.nativeElement as HTMLElement;
    }

    it('keeps the checkbox and the title button as siblings, never nested', () => {
      const host = renderCard(false);
      const title = host.querySelector('[data-testid="task-card-open"]');
      const checkbox = host.querySelector('[data-testid="task-card-select"]');

      expect(title?.tagName).toBe('BUTTON');
      expect(title?.querySelector('button, input, a')).toBeNull();
      expect(checkbox?.closest('button')).toBeNull();
      expect(host.querySelector('[role="button"]')).toBeNull();
      // The title is the roving focus root the board moves between.
      expect(title?.getAttribute('data-task-id')).toBe('TASK_2026_200');
      expect(title?.getAttribute('tabindex')).toBe('0');
    });

    it('shows the mono folder id under the title', () => {
      const host = renderCard(false);
      const id = host
        .querySelector('[data-testid="task-card-open"]')
        ?.parentElement?.querySelector('.font-mono');
      expect(id?.textContent?.trim()).toBe('TASK_2026_200/');
    });

    it('uses the card surface tokens at rest', () => {
      const card = renderCard(false).querySelector('[data-testid="task-card"]');
      for (const token of [
        'bg-surface-2',
        'border-surface-border',
        'rounded-box',
        'p-2.5',
        'shadow-[var(--elev-shadow)]',
        'hover:bg-surface-3',
      ]) {
        expect(card?.className).toContain(token);
      }
      expect(card?.classList.contains('ring-2')).toBe(false);
    });

    it('marks the open task with a primary ring AND a base-content outline', () => {
      const card = renderCard(true).querySelector('[data-testid="task-card"]');
      for (const token of [
        'ring-2',
        'ring-primary',
        'outline',
        'outline-2',
        'outline-offset-2',
        'outline-base-content',
      ]) {
        expect(card?.classList.contains(token)).toBe(true);
      }
    });

    it('marks a checked card with the selected surface', () => {
      const card = renderCard(false, true).querySelector(
        '[data-testid="task-card"]',
      );
      expect(card?.classList.contains('bg-surface-3')).toBe(true);
    });
  });
});

// ---------------------------------------------------------------------------
// Sibling-worktree rows (TASK_2026_2412 0f.1-0f.3, design-spec 3.4)
// ---------------------------------------------------------------------------
describe('TaskCardComponent — sibling worktree markers', () => {
  let links: ReturnType<typeof signal<Map<string, TaskLinkedSession[]>>>;

  function linked(worktreePath: string | null): TaskLinkedSession {
    return {
      sessionId: 'sess-1',
      name: 'Board start',
      role: 'primary',
      source: 'board-start',
      livePhase: 'generating',
      prLinks: [],
      todos: null,
      worktreePath,
    };
  }

  function linkTo(taskId: string, ...worktreePaths: string[]): void {
    links.set(
      new Map([
        [taskId, worktreePaths.map((worktreePath) => linked(worktreePath))],
      ]),
    );
  }

  beforeEach(() => {
    links = signal(new Map<string, TaskLinkedSession[]>());
    TestBed.configureTestingModule({
      imports: [TaskCardComponent],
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

  function render(task: TaskSpecSummary) {
    const fixture = TestBed.createComponent(TaskCardComponent);
    fixture.componentRef.setInput('task', task);
    fixture.detectChanges();
    return fixture;
  }

  const query = (host: HTMLElement, id: string) =>
    host.querySelector<HTMLElement>(`[data-testid="${id}"]`);

  it('0f.1: a sibling row shows its branch with the worktree path and routing in its accessible name', () => {
    const host = render(
      makeTask({
        worktree: {
          path: 'C:/repo/.claude-worktrees/feature-x',
          branch: 'feature/x',
        },
      }),
    ).nativeElement as HTMLElement;
    const badge = query(host, 'task-card-worktree');

    expect(badge?.textContent?.trim()).toBe('feature/x');
    expect(badge?.getAttribute('role')).toBe('note');
    expect(badge?.getAttribute('aria-label')).toBe(
      'Lives in worktree C:/repo/.claude-worktrees/feature-x on branch feature/x. Opening, editing and status changes act on that worktree.',
    );
    expect(badge?.getAttribute('title')).toBe(
      badge?.getAttribute('aria-label'),
    );
    // Existing badge family, neutral outline (info ink fails AA here).
    expect(badge?.hasAttribute('ptahbadge')).toBe(true);
    expect(badge?.classList.contains('max-w-full')).toBe(true);
    expect(query(host, 'task-card-sibling-copies')).toBeNull();
  });

  it('0f.1: a detached sibling worktree is named by its folder', () => {
    const host = render(
      makeTask({
        worktree: {
          path: 'C:\\repo\\.claude-worktrees\\spike\\',
          branch: null,
        },
      }),
    ).nativeElement as HTMLElement;
    const badge = query(host, 'task-card-worktree');

    expect(badge?.textContent?.trim()).toBe('spike');
    expect(badge?.getAttribute('aria-label')).toContain('(detached HEAD)');
    // D2: the Start reason names the worktree, falling back to its folder
    // name for a detached HEAD, exactly like the list row and the header.
    expect(
      query(host, 'task-card-start-disabled-reason')?.textContent?.trim(),
    ).toBe('Open worktree "spike" to start the task.');
  });

  it('0f.2: an open row with one sibling copy says "also in 1 worktree" and names it', () => {
    linkTo('TASK_2026_200', 'C:/repo-wt/a');
    const host = render(
      makeTask({
        siblingCopies: [{ path: 'C:/repo-wt/a', branch: 'feat/a' }],
      }),
    ).nativeElement as HTMLElement;
    const badge = query(host, 'task-card-sibling-copies');

    expect(badge?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'also in 1 worktree',
    );
    expect(badge?.getAttribute('aria-label')).toBe(
      'A copy also exists in C:/repo-wt/a (branch feat/a). This card shows the copy in this checkout.',
    );
    const count = query(host, 'task-card-sibling-copies-count');
    expect(count?.classList.contains('tabular-nums')).toBe(true);
    expect(query(host, 'task-card-worktree')).toBeNull();
  });

  it('0f.2: several copies are counted and every one is listed', () => {
    linkTo('TASK_2026_200', 'C:/wt/a', 'C:/wt/b');
    const host = render(
      makeTask({
        siblingCopies: [
          { path: 'C:/wt/a', branch: 'feat/a' },
          { path: 'C:/wt/b', branch: null },
        ],
      }),
    ).nativeElement as HTMLElement;
    const badge = query(host, 'task-card-sibling-copies');

    expect(badge?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'also in 2 worktrees',
    );
    expect(badge?.getAttribute('aria-label')).toBe(
      'Copies also exist in: C:/wt/a (branch feat/a); C:/wt/b (detached HEAD). This card shows the copy in this checkout.',
    );
  });

  it('visual review 3: a sibling row with copies names the worktree it shows, not this checkout', () => {
    linkTo('TASK_2026_200', 'C:/wt/b');
    const host = render(
      makeTask({
        worktree: { path: 'C:/wt/a', branch: 'feat/a' },
        siblingCopies: [{ path: 'C:/wt/b', branch: 'feat/b' }],
      }),
    ).nativeElement as HTMLElement;
    expect(
      query(host, 'task-card-sibling-copies')?.getAttribute('aria-label'),
    ).toBe(
      'A copy also exists in C:/wt/b (branch feat/b). This card shows the copy in C:/wt/a.',
    );
  });

  it('GitHub #1771 D1: counts only copies whose worktree is linked to the task', () => {
    linkTo('TASK_2026_200', 'C:/wt/a');
    const host = render(
      makeTask({
        siblingCopies: [
          { path: 'C:/wt/a', branch: 'feat/a' },
          { path: 'C:/wt/plain', branch: 'feat/plain' },
        ],
      }),
    ).nativeElement as HTMLElement;
    const badge = query(host, 'task-card-sibling-copies');

    expect(badge?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'also in 1 worktree',
    );
    expect(badge?.getAttribute('aria-label')).toContain('C:/wt/a');
    expect(badge?.getAttribute('aria-label')).not.toContain('C:/wt/plain');
  });

  it('GitHub #1771 D1: no copy badge when no copy is linked to the task', () => {
    const host = render(
      makeTask({
        siblingCopies: [{ path: 'C:/wt/plain', branch: 'feat/plain' }],
      }),
    ).nativeElement as HTMLElement;

    expect(query(host, 'task-card-sibling-copies')).toBeNull();
    expect(query(host, 'task-card-worktree-row')).toBeNull();
  });

  it('visual review 4: open-root Start controls carry no title attribute at all', () => {
    const host = render(makeTask({ status: 'backlog' }))
      .nativeElement as HTMLElement;
    const group = query(host, 'task-card-start-group');
    expect(group?.querySelectorAll('button').length).toBeGreaterThan(0);
    const titled = Array.from(host.querySelectorAll('button')).filter(
      (button) => button.getAttribute('title') === 'null',
    );
    expect(titled).toHaveLength(0);
  });

  it('renders no worktree row for an ordinary open-root card', () => {
    const host = render(makeTask({ siblingCopies: [] }))
      .nativeElement as HTMLElement;
    expect(query(host, 'task-card-worktree-row')).toBeNull();
  });

  it('bulk skip: a sibling card left by a bulk run says "not attempted" and why', () => {
    const fixture = render(
      makeTask({ worktree: { path: 'C:/wt/a', branch: 'feat/a' } }),
    );
    fixture.componentRef.setInput('checked', true);
    fixture.componentRef.setInput('bulkOutcome', 'untouched');
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const badge = query(host, 'task-card-outcome-untouched');

    expect(badge?.textContent).toContain('not attempted');
    expect(badge?.getAttribute('aria-label')).toContain(
      'it lives in another worktree',
    );
    expect(badge?.getAttribute('aria-label')).not.toContain('cancelled');
  });

  it('0f.3: the status menu on a sibling card keeps all items and emits the change', () => {
    const fixture = render(
      makeTask({ worktree: { path: 'C:/wt/a', branch: 'feat/a' } }),
    );
    const changes: TaskStatusChange[] = [];
    fixture.componentInstance.statusChange.subscribe((c) => changes.push(c));
    const items = (fixture.nativeElement as HTMLElement).querySelectorAll(
      '.task-action-menu .menu li button',
    );
    expect(items.length).toBe(TASK_STATUSES.length);
    (items[TASK_STATUSES.indexOf('done')] as HTMLButtonElement).click();
    expect(changes).toEqual([{ taskId: 'TASK_2026_200', status: 'done' }]);
  });

  it('Finding 8: disables Start, Assign and Isolate on a sibling card with an accessible reason and never emits startTask', () => {
    const fixture = render(
      makeTask({
        status: 'backlog',
        worktree: {
          path: 'C:/repo/.claude-worktrees/feature-x',
          branch: 'feature/x',
        },
      }),
    );
    fixture.componentRef.setInput('agentTargets', [
      { id: 'orch-1', name: 'Orchestrator', category: 'orchestrator' },
    ]);
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    const startBtn = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Start task TASK_2026_200"]',
    );
    const assignBtn = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Assign task TASK_2026_200 to an agent"]',
    );
    const isolateToggle = host.querySelector<HTMLInputElement>(
      'input[aria-label="Run implementation in an isolated git worktree"]',
    );
    const reason = query(host, 'task-card-start-disabled-reason');

    expect(startBtn).not.toBeNull();
    expect(startBtn?.disabled).toBe(true);
    expect(startBtn?.getAttribute('title')).toBe(
      'Open worktree "feature/x" to start the task.',
    );
    expect(assignBtn?.disabled).toBe(true);
    expect(assignBtn?.getAttribute('title')).toBe(
      'Open worktree "feature/x" to start the task.',
    );
    expect(isolateToggle?.disabled).toBe(true);
    expect(
      host.querySelector('ul[aria-label="Available task agents"]'),
    ).toBeNull();

    expect(reason?.textContent?.trim()).toBe(
      'Open worktree "feature/x" to start the task.',
    );
    const reasonId = reason?.getAttribute('id');
    expect(reasonId).toBeTruthy();
    expect(startBtn?.getAttribute('aria-describedby')).toBe(reasonId);
    expect(assignBtn?.getAttribute('aria-describedby')).toBe(reasonId);
    expect(isolateToggle?.getAttribute('aria-describedby')).toBe(reasonId);

    const starts: TaskStartRequest[] = [];
    const opens: string[] = [];
    fixture.componentInstance.startTask.subscribe((r) => starts.push(r));
    fixture.componentInstance.selectTask.subscribe((id) => opens.push(id));

    startBtn?.click();
    assignBtn?.click();
    query(host, 'task-card-start-group')?.click();
    expect(starts).toEqual([]);
    expect(opens).toEqual([]);
  });

  it('Finding 8: keeps Start enabled on an open-root card that also has sibling copies', () => {
    const fixture = render(
      makeTask({
        status: 'backlog',
        siblingCopies: [{ path: 'C:/repo-wt/a', branch: 'feat/a' }],
      }),
    );
    const host = fixture.nativeElement as HTMLElement;
    const startBtn = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Start task TASK_2026_200"]',
    );

    expect(startBtn?.disabled).toBe(false);
    expect(startBtn?.getAttribute('aria-describedby')).toBeNull();
    expect(query(host, 'task-card-start-disabled-reason')).toBeNull();

    const starts: TaskStartRequest[] = [];
    fixture.componentInstance.startTask.subscribe((r) => starts.push(r));
    startBtn?.click();
    expect(starts).toEqual([
      { taskId: 'TASK_2026_200', isolate: false, targetAgent: undefined },
    ]);
  });
});

describe('TaskCardComponent — archived card and restore (0e.7, 0e.9)', () => {
  const query = (host: HTMLElement, id: string): HTMLElement | null =>
    host.querySelector(`[data-testid="${id}"]`);

  it('gives an archived card a dashed border, neutral outline archived badge, and no opacity drop', () => {
    TestBed.configureTestingModule({ imports: [TaskCardComponent] });
    const fixture = TestBed.createComponent(TaskCardComponent);
    fixture.componentRef.setInput(
      'task',
      makeTask({
        status: 'cancelled',
        labels: ['archived'],
        archived: true,
      }),
    );
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const article = query(host, 'task-card');
    const badge = query(host, 'task-card-archived');

    expect(article?.classList.contains('border-dashed')).toBe(true);
    expect(
      Array.from(article?.classList ?? []).some((cls) =>
        cls.startsWith('opacity-'),
      ),
    ).toBe(false);
    expect(badge?.textContent?.trim()).toBe('archived');
    expect(badge?.getAttribute('title')).toBe(
      'Retired: hidden from the board unless Show archived is on. task.md stays in .ptah/specs.',
    );
  });

  it('renders a navigable "Replaced by" crumb when supersededBy resolves and emits selectTask', () => {
    const target = makeTask({
      id: 'TASK_2026_2413',
      folderName: 'TASK_2026_2413',
    });
    const archived = makeTask({
      id: 'TASK_2026_702',
      folderName: 'TASK_2026_702',
      status: 'cancelled',
      archived: true,
      supersededBy: 'TASK_2026_2413',
    });
    const graph = buildTaskGraph([target, archived]);

    TestBed.configureTestingModule({ imports: [TaskCardComponent] });
    const fixture = TestBed.createComponent(TaskCardComponent);
    fixture.componentRef.setInput('task', archived);
    fixture.componentRef.setInput('graph', graph);
    fixture.detectChanges();

    const opens: string[] = [];
    fixture.componentInstance.selectTask.subscribe((id) => opens.push(id));

    const host = fixture.nativeElement as HTMLElement;
    const crumb = query(host, 'task-card-superseded-by');
    const link = query(
      host,
      'task-card-superseded-by-link',
    ) as HTMLButtonElement;
    expect(crumb?.textContent).toContain('Replaced by');
    expect(link?.textContent?.trim()).toBe('TASK_2026_2413');
    expect(link?.getAttribute('aria-label')).toBe(
      'Open replacing task TASK_2026_2413',
    );

    link.click();
    expect(opens).toEqual(['TASK_2026_2413']);
  });

  it('renders a non-interactive "Replaced by" crumb when supersededBy is dangling', () => {
    const archived = makeTask({
      id: 'TASK_2026_702',
      status: 'cancelled',
      archived: true,
      supersededBy: 'TASK_2026_MISSING',
    });
    const graph = buildTaskGraph([archived]);

    TestBed.configureTestingModule({ imports: [TaskCardComponent] });
    const fixture = TestBed.createComponent(TaskCardComponent);
    fixture.componentRef.setInput('task', archived);
    fixture.componentRef.setInput('graph', graph);
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    expect(query(host, 'task-card-superseded-by')?.textContent).toContain(
      'TASK_2026_MISSING',
    );
    expect(query(host, 'task-card-superseded-by-link')).toBeNull();
  });

  it('offers "Restore from archive" only on archived cards and invokes TasksStore.restoreTask', () => {
    const restoreTask = jest.fn(async () => ({
      ok: true as const,
      taskId: 'TASK_2026_702',
      status: 'backlog' as const,
      statusInferred: false,
      targetBranch: 'chore/task-hygiene-20261209-120000',
      targetWorktree: 'C:/repo/.claude-worktrees/task-hygiene-20261209-120000',
      commitSha: 'a'.repeat(40),
    }));
    TestBed.configureTestingModule({
      imports: [TaskCardComponent],
      providers: [{ provide: TasksStore, useValue: { restoreTask } }],
    });

    const regularFixture = TestBed.createComponent(TaskCardComponent);
    regularFixture.componentRef.setInput('task', makeTask());
    regularFixture.detectChanges();
    expect(
      query(regularFixture.nativeElement as HTMLElement, 'task-card-restore'),
    ).toBeNull();

    const archivedFixture = TestBed.createComponent(TaskCardComponent);
    archivedFixture.componentRef.setInput(
      'task',
      makeTask({
        id: 'TASK_2026_702',
        status: 'cancelled',
        archived: true,
      }),
    );
    archivedFixture.detectChanges();

    const restored: string[] = [];
    archivedFixture.componentInstance.restoreTask.subscribe((id) =>
      restored.push(id),
    );
    const btn = query(
      archivedFixture.nativeElement as HTMLElement,
      'task-card-restore',
    ) as HTMLButtonElement;
    expect(btn?.textContent?.trim()).toBe('Restore from archive');

    btn.click();
    expect(restored).toEqual(['TASK_2026_702']);
    expect(restoreTask).toHaveBeenCalledWith('TASK_2026_702');
  });

  it('Finding 1: disables Restore on a sibling archived card with an accessible reason and never invokes restoreTask', () => {
    const restoreTask = jest.fn();
    TestBed.configureTestingModule({
      imports: [TaskCardComponent],
      providers: [{ provide: TasksStore, useValue: { restoreTask } }],
    });

    const fixture = TestBed.createComponent(TaskCardComponent);
    fixture.componentRef.setInput(
      'task',
      makeTask({
        id: 'TASK_2026_703',
        status: 'cancelled',
        archived: true,
        worktree: {
          path: 'C:/repo/.claude-worktrees/feature-x',
          branch: 'feature/x',
        },
      }),
    );
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    const btn = query(host, 'task-card-restore') as HTMLButtonElement | null;
    const reason = query(host, 'task-card-restore-disabled-reason');

    expect(btn).not.toBeNull();
    expect(btn?.disabled).toBe(true);
    expect(btn?.getAttribute('title')).toBe(
      'Open this worktree to restore the task.',
    );
    expect(reason?.textContent?.trim()).toBe(
      'Open this worktree to restore the task.',
    );
    const reasonId = reason?.getAttribute('id');
    expect(reasonId).toBeTruthy();
    expect(btn?.getAttribute('aria-describedby')).toBe(reasonId);

    const emitted: string[] = [];
    fixture.componentInstance.restoreTask.subscribe((id) => emitted.push(id));
    btn?.click();
    expect(emitted).toEqual([]);
    expect(restoreTask).not.toHaveBeenCalled();
  });

  it('Finding 2: keeps the card archived and shows pending-merge receipt text instead of claiming "Restored"', () => {
    const receiptSignal = signal<{
      taskId: string;
      workspaceRoot: string | undefined;
      status: 'backlog';
      statusInferred: false;
      targetBranch: string;
      targetWorktree: string;
      commitSha: string;
      refresh: { state: 'ok' };
    } | null>({
      taskId: 'TASK_2026_704',
      workspaceRoot: 'C:/repo',
      status: 'backlog',
      statusInferred: false,
      targetBranch: 'chore/task-hygiene-20261209-120000',
      targetWorktree: 'C:/repo/.claude-worktrees/task-hygiene-20261209-120000',
      commitSha: '1234567abcdef',
      refresh: { state: 'ok' },
    });
    const restoreTask = jest.fn(async () => ({
      ok: true as const,
      taskId: 'TASK_2026_704',
      status: 'backlog' as const,
      statusInferred: false,
      targetBranch: 'chore/task-hygiene-20261209-120000',
      targetWorktree: 'C:/repo/.claude-worktrees/task-hygiene-20261209-120000',
      commitSha: '1234567abcdef',
    }));
    TestBed.configureTestingModule({
      imports: [TaskCardComponent],
      providers: [
        {
          provide: TasksStore,
          useValue: {
            restoreTask,
            restoreReceipt: (id: string) =>
              receiptSignal()?.taskId === id ? receiptSignal() : null,
          },
        },
      ],
    });

    const fixture = TestBed.createComponent(TaskCardComponent);
    fixture.componentRef.setInput(
      'task',
      makeTask({
        id: 'TASK_2026_704',
        status: 'cancelled',
        archived: true,
      }),
    );
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    const article = query(host, 'task-card');
    const btn = query(host, 'task-card-restore') as HTMLButtonElement | null;
    const pendingNote = query(host, 'task-card-restore-pending');

    expect(article?.getAttribute('data-archived')).toBe('true');
    expect(btn?.textContent?.trim()).toBe('Restore pending merge');
    expect(pendingNote?.textContent?.trim()).toBe(
      'Committed on chore/task-hygiene-20261209-120000 — pending merge.',
    );
    expect(host.textContent).not.toContain('Restored');
  });
});
