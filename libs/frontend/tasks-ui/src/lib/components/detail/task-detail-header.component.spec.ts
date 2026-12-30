import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  CARRIER_FILE,
  CONTEXT_FILE,
  type TaskSpecDetail,
  type TaskStatus,
} from '@ptah-extension/shared';
import { TaskDetailHeaderComponent } from './task-detail-header.component';

function makeDetail(overrides: Partial<TaskSpecDetail> = {}): TaskSpecDetail {
  return {
    id: 'TASK_2026_871_0d04',
    folderName: 'TASK_2026_871_0d04',
    status: 'backlog',
    type: 'FEATURE',
    title: 'Revamp the Tasks UI',
    dependsOn: [],
    labels: [],
    duplicates: [],
    relatesTo: [],
    created: null,
    updated: null,
    frontmatterValid: true,
    validationIssues: [],
    body: '',
    artifacts: [CARRIER_FILE, CONTEXT_FILE],
    ...overrides,
  };
}

describe('TaskDetailHeaderComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [TaskDetailHeaderComponent] });
  });

  function render(
    detail: TaskSpecDetail | null,
    inputs: {
      busy?: boolean;
      starting?: boolean;
      isSibling?: boolean;
      folderHint?: string;
    } = {},
  ) {
    const fixture = TestBed.createComponent(TaskDetailHeaderComponent);
    fixture.componentRef.setInput('detail', detail);
    for (const [name, value] of Object.entries(inputs)) {
      fixture.componentRef.setInput(name, value);
    }
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const at = (id: string) =>
      host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    return { fixture, host, at };
  }

  it('shows Back, the breadcrumb, title, badges and the folder path', () => {
    const { at, host } = render(makeDetail());
    expect(at('task-detail-back')?.textContent).toContain('Board');
    expect(at('task-detail-breadcrumb')?.textContent).toContain(
      '.ptah / specs / TASK_2026_871_0d04',
    );
    expect(host.querySelector('h2')?.textContent).toContain(
      'Revamp the Tasks UI',
    );
    expect(at('task-detail-status')?.textContent).toContain('Backlog');
    expect(host.textContent).toContain('FEATURE');
    expect(at('task-detail-path')?.textContent?.trim()).toBe(
      '.ptah/specs/TASK_2026_871_0d04/',
    );
  });

  it('reads "Back" on a phone and "Board" elsewhere under one accessible name', () => {
    const { at } = render(makeDetail());
    const back = at('task-detail-back');
    const labels = Array.from(back?.querySelectorAll('span') ?? []).map(
      (span) => [span.textContent?.trim(), span.className],
    );
    expect(labels).toEqual([
      ['Board', 'compact:hidden'],
      ['Back', 'hidden compact:inline'],
    ]);
    expect(back?.getAttribute('aria-label')).toBe('Back to board');
  });

  it('names the whole folder on the breadcrumb, before and after the load', () => {
    const { fixture, at } = render(null, { folderHint: 'TASK_2026_hint' });
    expect(at('task-detail-breadcrumb')?.getAttribute('title')).toBe(
      'TASK_2026_hint',
    );
    fixture.componentRef.setInput('detail', makeDetail());
    fixture.detectChanges();
    expect(at('task-detail-breadcrumb')?.getAttribute('title')).toBe(
      'TASK_2026_871_0d04',
    );
  });

  it('gives each status menu item 44 px on a phone', () => {
    const { host } = render(makeDetail());
    for (const item of host.querySelectorAll('[role="menuitem"]')) {
      expect(item.classList).toContain('compact:min-h-11');
    }
  });

  it('names the enabled Start button with its visible phrase', () => {
    const { at } = render(makeDetail());
    const start = at('task-detail-start');
    expect(start?.hasAttribute('disabled')).toBe(false);
    expect(start?.getAttribute('aria-disabled')).toBeNull();
    expect(
      start?.getAttribute('aria-label') ?? start?.textContent?.trim(),
    ).toBe('Start in chat');
  });

  it('moves focus to Back when the page opens', () => {
    const { at } = render(makeDetail());
    TestBed.inject(ApplicationRef).tick();
    expect(document.activeElement).toBe(at('task-detail-back'));
  });

  it('emits back, and the card payloads for Start and a new status', () => {
    const { fixture, at, host } = render(makeDetail());
    const events: unknown[] = [];
    fixture.componentInstance.back.subscribe(() => events.push('back'));
    fixture.componentInstance.startTask.subscribe((r) => events.push(r));
    fixture.componentInstance.statusChange.subscribe((c) => events.push(c));

    at('task-detail-back')?.click();
    at('task-detail-start')?.click();
    host.querySelector<HTMLElement>('[data-status="in_progress"]')?.click();

    expect(events).toEqual([
      'back',
      { taskId: 'TASK_2026_871_0d04', isolate: false },
      { taskId: 'TASK_2026_871_0d04', status: 'in_progress' },
    ]);
  });

  it('does not emit a status change for the current status', () => {
    const { fixture, host } = render(makeDetail());
    const changes: unknown[] = [];
    fixture.componentInstance.statusChange.subscribe((c) => changes.push(c));
    const current = host.querySelector<HTMLElement>('[data-status="backlog"]');
    expect(current?.getAttribute('aria-current')).toBe('true');
    current?.click();
    expect(changes).toEqual([]);
  });

  it.each<TaskStatus>(['in_progress', 'in_review', 'done', 'cancelled'])(
    'offers Start only where the card does (not for %s)',
    (status) => {
      const { at } = render(makeDetail({ status }));
      expect(at('task-detail-start')).toBeNull();
      expect(at('task-detail-status-trigger')).not.toBeNull();
    },
  );

  it('disables Start while launching and the menu while a write runs', () => {
    const { at } = render(makeDetail({ status: 'blocked' }), {
      busy: true,
      starting: true,
    });
    expect(at('task-detail-start')?.hasAttribute('disabled')).toBe(true);
    // The trigger stays focusable during a write; it is aria-disabled.
    const trigger = at('task-detail-status-trigger');
    expect(trigger?.hasAttribute('disabled')).toBe(false);
    expect(trigger?.getAttribute('aria-disabled')).toBe('true');
  });

  describe('keyboard access (visual review N2, N3)', () => {
    const FOCUS_RING = [
      'focus-visible:outline',
      'focus-visible:outline-2',
      'focus-visible:outline-base-content',
    ];

    /** Natively tabbable, not removed by tabindex, and not display:none. */
    function tabbable(root: HTMLElement): HTMLElement[] {
      return Array.from(
        root.querySelectorAll<HTMLElement>(
          'button, a[href], input, select, textarea, summary, [tabindex]',
        ),
      ).filter(
        (el) =>
          el.getAttribute('tabindex') !== '-1' &&
          !el.hasAttribute('disabled') &&
          !el.closest('.hidden'),
      );
    }

    function menuItems(host: HTMLElement): HTMLElement[] {
      return Array.from(
        host.querySelectorAll<HTMLElement>(
          '[data-testid="task-detail-status-menu"] [role="menuitem"]',
        ),
      );
    }

    function key(target: HTMLElement, name: string): void {
      target.dispatchEvent(
        new KeyboardEvent('keydown', { key: name, bubbles: true }),
      );
    }

    function openWithClick(
      fixture: ReturnType<typeof render>['fixture'],
      trigger: HTMLElement,
    ): void {
      trigger.click();
      fixture.detectChanges();
      TestBed.inject(ApplicationRef).tick();
    }

    it('gives Back, Start, the trigger and every menu item a focus ring', () => {
      const { at, host } = render(makeDetail());
      const targets = [
        at('task-detail-back'),
        at('task-detail-start'),
        at('task-detail-status-trigger'),
        ...menuItems(host),
      ];
      expect(menuItems(host)).toHaveLength(6);
      for (const el of targets) {
        expect(el).not.toBeNull();
      }
      // The button directive supplies its focus ring. Menu items still use
      // their own inward ring so the menu does not clip it.
      for (const el of targets.slice(0, 3)) {
        expect(el?.hasAttribute('data-ptah-button')).toBe(true);
        expect(el?.classList).not.toContain('focus-visible:-outline-offset-2');
      }
      for (const item of menuItems(host)) {
        for (const cls of FOCUS_RING) expect(item.classList).toContain(cls);
        expect(item.classList).toContain('focus-visible:-outline-offset-2');
        expect(item.classList).not.toContain('focus-visible:outline-offset-2');
      }
    });

    it('stays closed when a status write starts and finishes', () => {
      const { fixture, at } = render(makeDetail());
      const trigger = at('task-detail-status-trigger') as HTMLElement;
      const menu = at('task-detail-status-menu') as HTMLElement;
      openWithClick(fixture, trigger);
      expect(trigger.getAttribute('aria-expanded')).toBe('true');

      fixture.componentRef.setInput('busy', true);
      fixture.detectChanges();
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      fixture.componentRef.setInput('busy', false);
      fixture.detectChanges();

      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(menu.classList).toContain('hidden');
    });

    it('lets Escape bubble while the menu is hidden', () => {
      const { fixture, at, host } = render(makeDetail());
      const trigger = at('task-detail-status-trigger') as HTMLElement;
      const bubbled: string[] = [];
      const listener = (e: KeyboardEvent) => bubbled.push(e.key);
      document.addEventListener('keydown', listener);
      try {
        // Never opened.
        key(trigger, 'Escape');
        // Opened, then hidden by a status write.
        openWithClick(fixture, trigger);
        fixture.componentRef.setInput('busy', true);
        fixture.detectChanges();
        key(menuItems(host)[0], 'Escape');
        // Open and visible: consumed.
        fixture.componentRef.setInput('busy', false);
        fixture.detectChanges();
        openWithClick(fixture, trigger);
        key(menuItems(host)[0], 'Escape');
      } finally {
        document.removeEventListener('keydown', listener);
      }
      expect(bubbled).toEqual(['Escape', 'Escape']);
    });

    it('moves focus to Back with the focus ring forced visible', () => {
      // The render hook can already run inside the first detectChanges, so
      // the spy goes on before render.
      const focus = jest.spyOn(HTMLElement.prototype, 'focus');
      try {
        const { at } = render(makeDetail());
        TestBed.inject(ApplicationRef).tick();
        const back = at('task-detail-back');
        const call = focus.mock.contexts.findIndex((el) => el === back);
        expect(call).toBeGreaterThanOrEqual(0);
        expect(focus.mock.calls[call]).toEqual([{ focusVisible: true }]);
      } finally {
        focus.mockRestore();
      }
    });

    it('makes Change status a single Tab stop, open or closed', () => {
      const { fixture, at, host } = render(makeDetail());
      const trigger = at('task-detail-status-trigger') as HTMLElement;
      const named = (root: HTMLElement) =>
        tabbable(root).filter(
          (el) =>
            el.textContent?.includes('Change status') ||
            el.getAttribute('aria-label') === 'Change status',
        );
      expect(named(host)).toEqual([trigger]);

      openWithClick(fixture, trigger);
      expect(named(host)).toEqual([trigger]);
      // Items are focusable by script (roving), never extra Tab stops.
      for (const item of menuItems(host)) {
        expect(item.getAttribute('tabindex')).toBe('-1');
      }
    });

    it('announces a menu button whose aria-expanded follows the menu', () => {
      const { fixture, at } = render(makeDetail());
      const trigger = at('task-detail-status-trigger') as HTMLElement;
      const menu = at('task-detail-status-menu') as HTMLElement;
      expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
      expect(trigger.getAttribute('aria-controls')).toBe(menu.id);
      expect(menu.getAttribute('role')).toBe('menu');
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(menu.classList).toContain('hidden');

      openWithClick(fixture, trigger);
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(menu.classList).not.toContain('hidden');

      openWithClick(fixture, trigger);
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(menu.classList).toContain('hidden');
    });

    it('opens onto the first item and moves with the arrow keys', () => {
      const { fixture, at, host } = render(makeDetail());
      const trigger = at('task-detail-status-trigger') as HTMLElement;
      openWithClick(fixture, trigger);
      const items = menuItems(host);
      expect(document.activeElement).toBe(items[0]);

      key(items[0], 'ArrowDown');
      expect(document.activeElement).toBe(items[1]);
      key(items[1], 'End');
      expect(document.activeElement).toBe(items[items.length - 1]);
      key(items[items.length - 1], 'ArrowDown');
      expect(document.activeElement).toBe(items[0]);
      key(items[0], 'ArrowUp');
      expect(document.activeElement).toBe(items[items.length - 1]);
    });

    it('opens onto the last item with ArrowUp on the trigger', () => {
      const { fixture, at, host } = render(makeDetail());
      const trigger = at('task-detail-status-trigger') as HTMLElement;
      key(trigger, 'ArrowUp');
      fixture.detectChanges();
      TestBed.inject(ApplicationRef).tick();
      const items = menuItems(host);
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(document.activeElement).toBe(items[items.length - 1]);
    });

    it('closes on Escape and returns focus to the trigger', () => {
      const { fixture, at, host } = render(makeDetail());
      const trigger = at('task-detail-status-trigger') as HTMLElement;
      openWithClick(fixture, trigger);
      const item = menuItems(host)[2];
      item.focus();

      key(item, 'Escape');
      fixture.detectChanges();

      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(trigger);
    });

    it('keeps focus on the trigger through the write a keyboard pick starts', () => {
      const { fixture, at, host } = render(makeDetail());
      const changes: unknown[] = [];
      fixture.componentInstance.statusChange.subscribe((c) => changes.push(c));
      const trigger = at('task-detail-status-trigger') as HTMLButtonElement;
      key(trigger, 'ArrowDown');
      fixture.detectChanges();
      TestBed.inject(ApplicationRef).tick();
      const done = host.querySelector<HTMLElement>('[data-status="done"]');
      done?.focus();
      // Enter or Space on a native button fires its click.
      done?.click();
      fixture.detectChanges();
      expect(changes).toEqual([
        { taskId: 'TASK_2026_871_0d04', status: 'done' },
      ]);
      expect(document.activeElement).toBe(trigger);

      // The host starts the write.
      fixture.componentRef.setInput('busy', true);
      fixture.detectChanges();
      expect(trigger.disabled).toBe(false);
      expect(trigger.getAttribute('aria-disabled')).toBe('true');
      expect(document.activeElement).toBe(trigger);

      // Enter / Space (click) and ArrowDown do not open the menu meanwhile.
      trigger.click();
      key(trigger, 'ArrowDown');
      fixture.detectChanges();
      TestBed.inject(ApplicationRef).tick();
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(trigger);

      fixture.componentRef.setInput('busy', false);
      fixture.detectChanges();
      expect(trigger.hasAttribute('aria-disabled')).toBe(false);
      expect(document.activeElement).toBe(trigger);
    });

    it('closes after a pick and gives focus back to the trigger', () => {
      const { fixture, at, host } = render(makeDetail());
      const changes: unknown[] = [];
      fixture.componentInstance.statusChange.subscribe((c) => changes.push(c));
      const trigger = at('task-detail-status-trigger') as HTMLElement;
      openWithClick(fixture, trigger);

      host.querySelector<HTMLElement>('[data-status="done"]')?.click();
      fixture.detectChanges();

      expect(changes).toEqual([
        { taskId: 'TASK_2026_871_0d04', status: 'done' },
      ]);
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(trigger);
    });

    it('closes when focus leaves the trigger and menu', () => {
      const { fixture, at } = render(makeDetail());
      const trigger = at('task-detail-status-trigger') as HTMLElement;
      openWithClick(fixture, trigger);

      at('task-detail-back')?.focus();
      fixture.detectChanges();

      expect(trigger.getAttribute('aria-expanded')).toBe('false');
    });
  });

  it('keeps Back and the folder hint while the detail loads', () => {
    const { at } = render(null, { folderHint: 'TASK_2026_871_0d04' });
    expect(at('task-detail-back')).not.toBeNull();
    expect(at('task-detail-breadcrumb')?.textContent).toContain(
      'TASK_2026_871_0d04',
    );
    expect(at('task-detail-start')).toBeNull();
    expect(at('task-detail-status-trigger')).toBeNull();
  });

  it('Finding 8: disables Start in chat for a sibling detail with an accessible reason and never emits startTask', () => {
    const { fixture, at } = render(makeDetail({ status: 'backlog' }), {
      isSibling: true,
    });
    fixture.componentRef.setInput('worktree', {
      path: 'C:/repo/.claude-worktrees/feature-x',
      branch: 'feature/x',
    });
    fixture.detectChanges();

    const startBtn = at('task-detail-start') as HTMLButtonElement | null;
    const reason = at('task-detail-start-disabled-reason');

    expect(startBtn).not.toBeNull();
    // aria-disabled, not the native attribute: the button keeps its place in
    // the Tab order so the reason it describes is announced.
    expect(startBtn?.disabled).toBe(false);
    expect(startBtn?.getAttribute('aria-disabled')).toBe('true');
    startBtn?.focus();
    expect(document.activeElement).toBe(startBtn);
    expect(startBtn?.getAttribute('title')).toBe(
      'Open worktree "feature/x" to start the task.',
    );
    // A long unbreakable branch name wraps inside the column, not past it.
    expect(reason?.className).toContain('[overflow-wrap:anywhere]');
    expect(reason?.className).toContain('min-w-0');
    expect(reason?.textContent?.trim()).toBe(
      'Open worktree "feature/x" to start the task.',
    );
    expect(reason?.parentElement).toBe(startBtn?.parentElement);
    expect(
      startBtn?.parentElement?.contains(at('task-detail-status-trigger')),
    ).toBe(false);
    const reasonId = reason?.getAttribute('id');
    expect(reasonId).toBeTruthy();
    expect(startBtn?.getAttribute('aria-describedby')).toBe(reasonId);

    const starts: unknown[] = [];
    fixture.componentInstance.startTask.subscribe((r) => starts.push(r));
    startBtn?.click();
    expect(starts).toEqual([]);

    // Status trigger remains enabled for sibling details.
    expect(at('task-detail-status-trigger')?.hasAttribute('disabled')).toBe(
      false,
    );

    fixture.componentRef.setInput('worktree', {
      path: 'C:/repo/.claude-worktrees/detached-copy/',
      branch: null,
    });
    fixture.detectChanges();
    expect(reason?.textContent?.trim()).toBe(
      'Open worktree "detached-copy" to start the task.',
    );

    // Non-startable sibling tasks omit both the Start button and its disabled reason.
    fixture.componentRef.setInput('detail', makeDetail({ status: 'done' }));
    fixture.detectChanges();
    expect(at('task-detail-start')).toBeNull();
    expect(at('task-detail-start-disabled-reason')).toBeNull();
  });
});
