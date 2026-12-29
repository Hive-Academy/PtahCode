import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  ATTENTION_ACTION_DISPATCHER,
  NavigationDrawerService,
  NotificationService,
  type AttentionItem,
} from '@ptah-extension/core';
import { CanvasRailFactsSource } from './canvas-rail-facts.source';
import type { RailTabFacts } from './canvas-rail-parent-resolver';
import { By } from '@angular/platform-browser';
import { ChildTabCloseBlocker } from '@ptah-extension/chat';
import type {
  CompactRailDensity,
  CompactRailRelation,
  CompactRailState,
} from '@ptah-extension/chat-ui';
import type { CanvasTile } from '../canvas.store';
import type { ChildTabCloseSkipReason } from '@ptah-extension/shared';
import { railWidthPx } from '../canvas-board-mode';
import { DEFAULT_TILE_WIDTH } from '../canvas-layout-intent';
import { runningCapMessage } from '../canvas-running-cap';

const RUNNING_CAP_MESSAGE = runningCapMessage(15);
import {
  CanvasRailCardComponent,
  SPLIT_ALREADY_FOCUSED_REASON,
  SPLIT_NEEDS_TWO_SESSIONS_REASON,
} from './canvas-rail-card.component';
import { CanvasRailComponent } from './canvas-rail.component';
import { CanvasRailFlip } from './canvas-rail-flip';

@Component({
  // eslint-disable-next-line @angular-eslint/component-selector
  selector: '[ptah-canvas-rail-card]',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[attr.data-tab-id]': 'tabId()', 'data-rail-card': '' },
  template: `<span [id]="nameId()">{{ tabId() }}</span>
    <button
      type="button"
      class="rail-actions-trigger"
      [tabIndex]="tabStop() ? 0 : -1"
    >
      Actions
    </button>`,
})
class CardStub {
  readonly tabId = input.required<string>();
  readonly density = input<CompactRailDensity>('comfortable');
  readonly collapsed = input(false);
  readonly index = input(1);
  readonly focused = input(false);
  readonly tabStop = input(false);
  readonly relation = input<CompactRailRelation | null>(null);
  readonly nameId = input<string | null>(null);
  readonly tintParentId = input<string | null | undefined>();
  readonly rowFocused = input<boolean | undefined>();
  readonly moveScope = input<'group' | 'parent'>('group');
  readonly clearFinishedCount = input(0);
  readonly clearFinishedRequested = output<string>();
  readonly holdText = input(false);
  readonly state = input<CompactRailState>('idle');
  readonly attentionItems = input<readonly AttentionItem[]>([]);
  readonly submittingKeys = input<ReadonlySet<string>>(new Set());
  readonly blockedKeys = input<ReadonlySet<string>>(new Set());
  readonly attentionAction = output<{
    item: AttentionItem;
    actionId: string;
    reason?: string;
  }>();
  readonly otherRequests = output<void>();
  readonly focusRequested = output<string>();
  readonly railState = output<CompactRailState>();
  readonly staleAction = output<string>();
  readonly lanesRequested = output<string>();
  readonly reorderable = input(true);
  readonly canMoveUp = input(false);
  readonly canMoveDown = input(false);
  readonly splitDisabledReason = input<string | null>(null);
  readonly openBesideRequested = output<string>();
  readonly moveUpRequested = output<string>();
  readonly moveDownRequested = output<string>();
  readonly closeRequested = output<string>();
}

const tile = (tabId: string, order: number): CanvasTile => ({
  tabId,
  order,
  width: DEFAULT_TILE_WIDTH,
  rowBreakBefore: false,
});

describe('CanvasRailComponent', () => {
  it('passes an eligible layout update to play under reduced motion', async () => {
    const originalRects = Element.prototype.getClientRects;
    const originalMatchMedia = window.matchMedia;
    const play = jest
      .spyOn(CanvasRailFlip.prototype, 'play')
      .mockImplementation(() => undefined);
    Element.prototype.getClientRects = () =>
      Object.assign({} as DOMRectList, { length: 1 });
    Object.defineProperty(window, 'matchMedia', {
      value: (media: string) =>
        Object.assign(new EventTarget(), {
          media,
          matches:
            media.includes('prefers-reduced-motion') ||
            media.includes('min-width'),
        }),
      configurable: true,
    });
    try {
      const fixture = mount([tile('a', 0), tile('b', 1)]);
      await fixture.whenStable();
      fixture.componentRef.setInput('tiles', [tile('b', 0), tile('a', 1)]);
      fixture.detectChanges();
      await fixture.whenStable();
      expect(play).toHaveBeenCalled();
    } finally {
      Element.prototype.getClientRects = originalRects;
      Object.defineProperty(window, 'matchMedia', {
        value: originalMatchMedia,
        configurable: true,
      });
      play.mockRestore();
    }
  });
  const dispatchOutcome = jest.fn().mockResolvedValue({ kind: 'completed' });
  const closeBlocker = signal<ChildTabCloseSkipReason | null>(null);
  beforeEach(() => {
    closeBlocker.set(null);
    dispatchOutcome.mockReset().mockResolvedValue({ kind: 'completed' });
    TestBed.configureTestingModule({
      imports: [CanvasRailComponent],
      providers: [
        {
          provide: ChildTabCloseBlocker,
          useValue: { blockerOf: () => closeBlocker() },
        },
        {
          provide: CanvasRailFactsSource,
          useValue: {
            boardIndex: (workspacePath: string) =>
              signal({
                workspacePath,
                factsFor: (id: string): RailTabFacts => ({
                  sessionId: id === 'a' ? 'session-a' : null,
                  lastActivityAt: undefined,
                  parentTabId: id === 'finished-child' ? 'a' : null,
                  parentSessionId: null,
                  handoffFrom: [],
                  status: 'loaded',
                  hasQueuedInput: false,
                  hasBackgroundWork: false,
                }),
                organizationParent: () => null,
                knownChildren: () => [],
              }),
            title: (id: string) => id,
          },
        },
        { provide: ATTENTION_ACTION_DISPATCHER, useValue: { dispatchOutcome } },
      ],
    });
    TestBed.overrideComponent(CanvasRailComponent, {
      remove: { imports: [CanvasRailCardComponent] },
      add: { imports: [CardStub] },
    });
  });
  function mount(tiles: readonly CanvasTile[] = []) {
    const fixture = TestBed.createComponent(CanvasRailComponent);
    fixture.componentRef.setInput('tiles', tiles);
    fixture.detectChanges();
    return fixture;
  }
  it('updates a parent card count when its finished child is blocked without rebuilding the tree', () => {
    const fixture = mount([tile('a', 0), tile('finished-child', 1)]);
    fixture.componentRef.setInput(
      'states',
      new Map([['finished-child', 'done']]),
    );
    fixture.detectChanges();
    const rail = fixture.componentInstance;
    const tree = rail.tree();
    const parent = stubs(fixture).find((card) => card.tabId() === 'a');
    expect(parent?.clearFinishedCount()).toBe(1);
    closeBlocker.set('permission-prompt');
    fixture.detectChanges();
    expect(parent?.clearFinishedCount()).toBe(0);
    expect(rail.clearFinishedView('a')?.candidates).toEqual([]);
    expect(rail.tree()).toBe(tree);
  });
  const request = (
    key: string,
    overrides: Partial<AttentionItem> = {},
  ): AttentionItem => ({
    key,
    generation: 1,
    kind: 'permission',
    source: 'chat',
    workspacePath: '/local',
    workspaceName: 'local',
    sessionId: 'session-a',
    severity: 'warning',
    title: 'Permission required',
    detail: 'Tool: Bash',
    actionable: true,
    soundEligible: false,
    actions: [
      { id: 'allow', label: 'Allow' },
      { id: 'deny', label: 'Deny' },
      { id: 'open', label: 'Show in canvas' },
    ],
    ...overrides,
  });
  it('projects a request onto its card only and dispatches the authoritative action', async () => {
    const notifications = TestBed.inject(NotificationService);
    notifications.upsert(request('permission:one'));
    const fixture = mount([tile('a', 1)]);
    fixture.componentRef.setInput('workspacePath', '/local');
    fixture.detectChanges();
    expect(
      (fixture.nativeElement as HTMLElement).querySelector(
        '[data-testid="rail-needs-you"]',
      ),
    ).toBeNull();
    expect(
      stubs(fixture)[0]
        .attentionItems()
        .map((item) => item.key),
    ).toEqual(['permission:one']);
    stubs(fixture)[0].attentionAction.emit({
      item: request('permission:one'),
      actionId: 'allow',
    });
    expect(dispatchOutcome).toHaveBeenCalledWith('permission:one', 1, 'allow');
    await fixture.whenStable();
  });
  it('leaves a request without a matching session card to the bell', () => {
    TestBed.inject(NotificationService).upsert(
      request('permission:closed', { sessionId: 'closed-session' }),
    );
    const fixture = mount([tile('a', 0)]);
    fixture.componentRef.setInput('workspacePath', '/local');
    fixture.detectChanges();
    expect(stubs(fixture)[0].attentionItems()).toEqual([]);
    expect(
      (fixture.nativeElement as HTMLElement).querySelector(
        '[data-attention-key]',
      ),
    ).toBeNull();
  });
  it('suppresses the snackbar for the request each open card shows inline', () => {
    const notifications = TestBed.inject(NotificationService);
    notifications.upsert(request('shown', { tabId: 'a' }));
    notifications.upsert(request('queued', { tabId: 'a', generation: 2 }));
    const snackbarKeys = () =>
      notifications
        .snackbars()
        .map((item) => item.key)
        .sort();
    expect(snackbarKeys()).toEqual(['queued', 'shown']);
    const fixture = mount([tile('a', 0)]);
    fixture.componentRef.setInput('workspacePath', '/local');
    fixture.detectChanges();
    const inline = stubs(fixture)[0].attentionItems()[0].key;
    expect(snackbarKeys()).toEqual(
      ['queued', 'shown'].filter((key) => key !== inline),
    );
    fixture.componentRef.setInput('collapsed', true);
    fixture.detectChanges();
    expect(snackbarKeys()).toEqual(['queued', 'shown']);
    fixture.componentRef.setInput('collapsed', false);
    fixture.detectChanges();
    expect(snackbarKeys()).toHaveLength(1);
    fixture.destroy();
    expect(snackbarKeys()).toEqual(['queued', 'shown']);
  });
  it('opens other requests idempotently and reports a missing bell', () => {
    TestBed.inject(NotificationService).upsert(
      request('overflow', { tabId: 'a' }),
    );
    const fixture = mount([tile('a', 0)]);
    fixture.componentRef.setInput('workspacePath', '/local');
    fixture.detectChanges();
    stubs(fixture)[0].otherRequests.emit();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain(
      'Notifications are unavailable.',
    );
    const bell = document.createElement('button');
    bell.dataset['testid'] = 'notification-center-bell';
    bell.setAttribute('aria-expanded', 'false');
    const clicked = jest.fn(() => bell.setAttribute('aria-expanded', 'true'));
    bell.addEventListener('click', clicked);
    document.body.appendChild(bell);
    try {
      stubs(fixture)[0].otherRequests.emit();
      stubs(fixture)[0].otherRequests.emit();
      expect(clicked).toHaveBeenCalledTimes(1);
    } finally {
      bell.remove();
    }
  });
  it.each([
    [{ kind: 'stale' }, 'Request changed. Open the current request.'],
    [{ kind: 'unavailable', reason: 'No handler' }, 'No handler'],
  ])(
    'blocks %s actions, reports them, and clears the block when the generation changes',
    async (outcome, message) => {
      const notifications = TestBed.inject(NotificationService);
      notifications.upsert(request('stale'));
      dispatchOutcome.mockResolvedValueOnce(outcome);
      const fixture = mount([tile('a', 0)]);
      fixture.componentRef.setInput('workspacePath', '/local');
      fixture.detectChanges();
      const host = fixture.nativeElement as HTMLElement;
      expect(notifications.snackbars()).toEqual([]);
      stubs(fixture)[0].attentionAction.emit({
        item: request('stale'),
        actionId: 'allow',
      });
      await fixture.whenStable();
      fixture.detectChanges();
      expect(
        host.querySelector('[data-testid="rail-attention-status"]')
          ?.textContent,
      ).toContain(message);
      expect(stubs(fixture)[0].blockedKeys().has('stale')).toBe(true);
      // The blocked callout cannot act, so the snackbar takes the request back.
      expect(notifications.snackbars().map((item) => item.key)).toEqual([
        'stale',
      ]);
      stubs(fixture)[0].attentionAction.emit({
        item: request('stale'),
        actionId: 'allow',
      });
      expect(dispatchOutcome).toHaveBeenCalledTimes(1);
      notifications.upsert(request('stale', { generation: 2 }));
      fixture.detectChanges();
      expect(host.textContent).not.toContain(message);
      expect(stubs(fixture)[0].blockedKeys().has('stale')).toBe(false);
    },
  );
  it('prefers tab id and assigns a session fallback to only the first tile', () => {
    const notifications = TestBed.inject(NotificationService);
    notifications.upsert(request('direct', { tabId: 'b' }));
    const fixture = mount([tile('a', 0), tile('b', 1)]);
    fixture.componentRef.setInput('workspacePath', '/local');
    fixture.detectChanges();
    expect(
      stubs(fixture).map((card) =>
        card.attentionItems().map((item) => item.key),
      ),
    ).toEqual([[], ['direct']]);
    notifications.upsert(request('fallback', { tabId: 'missing' }));
    fixture.detectChanges();
    expect(
      stubs(fixture).map((card) =>
        card.attentionItems().map((item) => item.key),
      ),
    ).toEqual([['fallback'], ['direct']]);
  });
  it('renders a list in stable order and counts state chips on one line', () => {
    const fixture = mount([tile('b', 2), tile('a', 1)]);
    fixture.componentRef.setInput(
      'states',
      new Map([
        ['a', 'needs'],
        ['b', 'running'],
      ]),
    );
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('ul[role="tree"]')).not.toBeNull();
    expect(
      [...host.querySelectorAll('[data-tab-id]')].map((el) =>
        el.getAttribute('data-tab-id'),
      ),
    ).toEqual(['b', 'a']);
    expect(host.querySelector('.rail-chips')?.className).toContain(
      'whitespace-nowrap',
    );
    expect(host.textContent).toContain('Needs input');
    fixture.componentRef.setInput(
      'states',
      new Map([
        ['a', 'done'],
        ['b', 'error'],
      ]),
    );
    fixture.detectChanges();
    expect(
      [...host.querySelectorAll('[data-tab-id]')].map((el) =>
        el.getAttribute('data-tab-id'),
      ),
    ).toEqual(['b', 'a']);
  });
  it('keeps a capped New session focusable and refuses its click', () => {
    const fixture = mount([tile('a', 1)]);
    const emit = jest.fn();
    fixture.componentInstance.newSession.subscribe(emit);
    fixture.componentRef.setInput('canStart', false);
    fixture.detectChanges();
    const button = (fixture.nativeElement as HTMLElement).querySelector(
      'footer button',
    )!;
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.getAttribute('aria-describedby')).toBe(
      'rail-new-session-reason',
    );
    expect((fixture.nativeElement as HTMLElement).textContent).toContain(
      RUNNING_CAP_MESSAGE,
    );
    (button as HTMLButtonElement).click();
    expect(emit).not.toHaveBeenCalled();
    fixture.componentRef.setInput('canAdd', false);
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain(
      'The board holds 20 sessions. Close one to add another.',
    );
  });
  it('emits the actual secondary footer button as the popover anchor', () => {
    const fixture = mount();
    const emitted = jest.fn();
    fixture.componentInstance.newSession.subscribe(emitted);
    const button = (
      fixture.nativeElement as HTMLElement
    ).querySelector<HTMLButtonElement>(
      '[data-testid="canvas-footer-new-session"]',
    )!;
    expect(button.hasAttribute('data-ptah-button')).toBe(true);
    expect(button.classList).toContain('btn-outline');
    button.click();
    expect(emitted).toHaveBeenCalledWith(button);
  });
  it('opens Previous sessions in both footer forms even when New session is capped', () => {
    const fixture = mount();
    const requested = jest.fn();
    fixture.componentInstance.previousSessionsRequested.subscribe(requested);
    fixture.componentRef.setInput('canStart', false);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const footer = host.querySelector('footer')!;
    const previous = host.querySelector<HTMLButtonElement>(
      '[data-previous-sessions-trigger]',
    )!;
    expect(footer.classList.contains('min-h-[120px]')).toBe(true);
    expect(footer.classList.contains('h-[120px]')).toBe(false);
    expect(
      host.querySelector('#rail-new-session-reason')?.textContent?.trim(),
    ).toBeTruthy();
    expect(previous.previousElementSibling?.textContent).toContain(
      'New session',
    );
    expect(previous.textContent).toContain('Previous sessions');
    expect(previous.getAttribute('aria-haspopup')).toBe('dialog');
    expect(previous.getAttribute('aria-expanded')).toBe('false');
    // Design 2.1: lucide History icon (not a text glyph) and the ghost + hairline class string.
    const icon = previous.querySelector('lucide-angular');
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
    expect(icon?.querySelector('svg')).not.toBeNull();
    expect(icon?.classList).toContain('w-3.5');
    expect(icon?.classList).toContain('h-3.5');
    expect(previous.textContent).not.toContain('◷');
    for (const cls of [
      'gap-1.5',
      'font-medium',
      'min-h-[30px]',
      'border-[color:var(--surface-border-strong)]',
      'hover:!bg-surface-2',
      'hover:!border-[color:var(--surface-border-strong)]',
      '[&[aria-expanded=true]]:!bg-surface-3',
    ]) {
      expect(previous.classList).toContain(cls);
    }
    expect(previous.classList).not.toContain('border-base-content/10');
    previous.click();
    expect(requested).toHaveBeenCalledTimes(1);
    fixture.componentRef.setInput('previousSessionsOpen', true);
    fixture.componentRef.setInput('collapsed', true);
    fixture.detectChanges();
    expect(footer.classList.contains('h-[82px]')).toBe(true);
    expect(previous.getAttribute('aria-label')).toBe('Previous sessions');
    expect(previous.getAttribute('title')).toBe('Previous sessions');
    expect(previous.textContent?.trim()).toBe('');
    expect(previous.querySelector('lucide-angular svg')).not.toBeNull();
    expect(previous.getAttribute('aria-expanded')).toBe('true');
    expect(previous.getAttribute('aria-controls')).toBe(
      'previous-sessions-dialog',
    );
    expect(
      host
        .querySelector('#rail-new-session-reason')
        ?.classList.contains('sr-only'),
    ).toBe(true);
    previous.click();
    expect(requested).toHaveBeenCalledTimes(2);
  });
  it('collapse toggle: aria-expanded follows the visible state and a click emits', () => {
    const fixture = mount([tile('a', 1)]);
    const emit = jest.fn();
    fixture.componentInstance.collapseToggled.subscribe(emit);
    const host = fixture.nativeElement as HTMLElement;
    const toggle = () =>
      host.querySelector(
        '[data-testid="rail-collapse-toggle"]',
      ) as HTMLButtonElement;
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(toggle().getAttribute('aria-label')).toBe('Collapse rail');
    expect(toggle().getAttribute('aria-disabled')).toBeNull();
    expect(toggle().hasAttribute('title')).toBe(false);
    toggle().click();
    expect(emit).toHaveBeenCalledTimes(1);
    fixture.componentRef.setInput('collapsed', true);
    fixture.detectChanges();
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(toggle().getAttribute('aria-label')).toBe('Expand rail');
    toggle().click();
    expect(emit).toHaveBeenCalledTimes(2);
  });
  it('collapse toggle: auto-collapsed it stays focusable, explains why and refuses its click', () => {
    const fixture = mount([tile('a', 1)]);
    const emit = jest.fn();
    fixture.componentInstance.collapseToggled.subscribe(emit);
    fixture.componentRef.setInput('collapsed', true);
    fixture.componentRef.setInput('autoCollapsed', true);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const toggle = host.querySelector(
      '[data-testid="rail-collapse-toggle"]',
    ) as HTMLButtonElement;
    expect(toggle.disabled).toBe(false);
    expect(toggle.getAttribute('aria-disabled')).toBe('true');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('title')).toBe(
      'Widen the canvas to expand the Rail',
    );
    expect(toggle.getAttribute('aria-describedby')).toBe(
      'rail-collapse-reason',
    );
    expect(
      host.querySelector('#rail-collapse-reason')?.textContent?.trim(),
    ).toBe('Widen the canvas to expand the Rail');
    toggle.focus();
    expect(document.activeElement).toBe(toggle);
    toggle.click();
    expect(emit).not.toHaveBeenCalled();
  });
  it('toggles density, hides it when collapsed, and shows the large-list hint', () => {
    const fixture = mount(
      Array.from({ length: 12 }, (_, i) => tile(String(i), i)),
    );
    const host = fixture.nativeElement as HTMLElement;
    const density = host.querySelector<HTMLButtonElement>(
      '[aria-label="Dense cards"]',
    )!;
    expect(density.getAttribute('aria-pressed')).toBe('false');
    expect(density.getAttribute('aria-describedby')).toBe('rail-density-hint');
    fixture.componentRef.setInput('collapsed', true);
    fixture.detectChanges();
    expect(host.querySelector('[aria-label="Dense cards"]')).toBeNull();
  });
  it('shows the zero state and permits New session', () => {
    const fixture = mount();
    const emit = jest.fn();
    fixture.componentInstance.newSession.subscribe(emit);
    expect((fixture.nativeElement as HTMLElement).textContent).toContain(
      'No sessions yet',
    );
    (fixture.nativeElement as HTMLElement)
      .querySelector('footer button')!
      .dispatchEvent(new MouseEvent('click'));
    expect(emit).toHaveBeenCalledTimes(1);
  });
  it('shows a compact zero state in the collapsed 56 px rail and keeps its words for screen readers', () => {
    const fixture = mount();
    const host = fixture.nativeElement as HTMLElement;
    const empty = () =>
      host.querySelector('[data-testid="rail-empty"]') as HTMLElement;
    expect(empty().textContent?.trim()).toBe('No sessions yet');
    expect(empty().querySelector('.sr-only')).toBeNull();
    fixture.componentRef.setInput('collapsed', true);
    fixture.detectChanges();
    const visible = empty().querySelector(
      '[aria-hidden="true"]',
    ) as HTMLElement;
    expect(visible.textContent?.trim()).toBe('—');
    expect(empty().querySelector('.sr-only')?.textContent?.trim()).toBe(
      'No sessions yet',
    );
    expect(empty().classList).not.toContain('px-3');
  });
  it('gives the collapse toggle at least a 24 x 24 px target in both rail widths (WCAG 2.5.8)', () => {
    const fixture = mount([tile('a', 1)]);
    const host = fixture.nativeElement as HTMLElement;
    const toggle = () =>
      host.querySelector(
        '[data-testid="rail-collapse-toggle"]',
      ) as HTMLButtonElement;
    for (const collapsed of [false, true]) {
      fixture.componentRef.setInput('collapsed', collapsed);
      fixture.detectChanges();
      expect(toggle().classList).toContain('min-w-6');
      expect(toggle().classList).toContain('min-h-6');
    }
  });
  it('moves DOM focus through collapsed treeitems with repeated ArrowDown and ArrowUp', () => {
    const fixture = mount([tile('a', 0), tile('b', 1), tile('c', 2)]);
    fixture.componentRef.setInput('collapsed', true);
    fixture.componentRef.setInput('surfaceActive', true);
    fixture.detectChanges();
    const rows = [
      ...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(
        '[role=treeitem]',
      ),
    ];
    const visible = (index: number) => rows[index];
    visible(0).focus();
    for (const [key, index] of [
      ['ArrowDown', 1],
      ['ArrowDown', 2],
      ['ArrowUp', 1],
      ['ArrowUp', 0],
    ] as const) {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
      );
      expect(document.activeElement).toBe(visible(index));
    }
  });
  const stubs = (fixture: ReturnType<typeof mount>) =>
    fixture.debugElement
      .queryAll(By.directive(CardStub))
      .map((debug) => debug.componentInstance as CardStub);
  it('forwards openBeside, moveUp, moveDown and close payloads from the card unchanged (payload forwarding, Rail side)', () => {
    const fixture = mount([tile('a', 0), tile('b', 1), tile('c', 2)]);
    const rail = fixture.componentInstance;
    const beside = jest.fn();
    const up = jest.fn();
    const down = jest.fn();
    const close = jest.fn();
    rail.openBesideRequested.subscribe(beside);
    rail.moveUpRequested.subscribe(up);
    rail.moveDownRequested.subscribe(down);
    rail.closeRequested.subscribe(close);
    const [, middle] = stubs(fixture);
    middle.openBesideRequested.emit('b');
    middle.moveUpRequested.emit('b');
    middle.moveDownRequested.emit('b');
    middle.closeRequested.emit('b');
    expect(beside.mock.calls).toEqual([['b']]);
    expect(up.mock.calls).toEqual([['b']]);
    expect(down.mock.calls).toEqual([['b']]);
    expect(close.mock.calls).toEqual([['b']]);
  });
  it('computes Move up/down from the sorted ids: first card no Move up, last no Move down', () => {
    const fixture = mount([tile('c', 2), tile('a', 0), tile('b', 1)]);
    const cards = stubs(fixture);
    expect(cards.map((card) => card.tabId())).toEqual(['a', 'b', 'c']);
    expect(cards.map((card) => [card.canMoveUp(), card.canMoveDown()])).toEqual(
      [
        [false, true],
        [true, true],
        [true, false],
      ],
    );
    fixture.componentRef.setInput('tiles', [tile('a', 0)]);
    fixture.detectChanges();
    expect(
      stubs(fixture).map((card) => [card.canMoveUp(), card.canMoveDown()]),
    ).toEqual([[false, false]]);
  });
  it('passes the board reason to every card, else the focused-pane reason to the focused card only (B6)', () => {
    const fixture = mount([tile('a', 0), tile('b', 1), tile('c', 2)]);
    expect(stubs(fixture).map((card) => card.splitDisabledReason())).toEqual([
      null,
      null,
      null,
    ]);
    fixture.componentRef.setInput('focusedTabId', 'b');
    fixture.detectChanges();
    expect(stubs(fixture).map((card) => card.splitDisabledReason())).toEqual([
      null,
      'This session is already in the focused pane',
      null,
    ]);
    expect(SPLIT_ALREADY_FOCUSED_REASON).toBe(
      'This session is already in the focused pane',
    );
    fixture.componentRef.setInput(
      'splitDisabledReason',
      SPLIT_NEEDS_TWO_SESSIONS_REASON,
    );
    fixture.detectChanges();
    expect(stubs(fixture).map((card) => card.splitDisabledReason())).toEqual(
      Array(3).fill('Open another session first to split'),
    );
    // A focused id that is not on this board (stale or another workspace) is never a reason.
    fixture.componentRef.setInput('splitDisabledReason', null);
    fixture.componentRef.setInput('focusedTabId', 'gone');
    fixture.detectChanges();
    expect(stubs(fixture).map((card) => card.splitDisabledReason())).toEqual([
      null,
      null,
      null,
    ]);
  });
  it('drops the horizontal list padding and the scrollbar gutter only in the collapsed 56 px rail', () => {
    const fixture = mount([tile('a', 0)]);
    const host = fixture.nativeElement as HTMLElement;
    const list = host.querySelector('ul[role="tree"]') as HTMLElement;
    const scroller = host.querySelector('.overflow-y-auto') as HTMLElement;
    expect(list.classList).toContain('px-2');
    expect(scroller.classList).not.toContain('rail-scroll-collapsed');
    fixture.componentRef.setInput('collapsed', true);
    fixture.detectChanges();
    expect(host.querySelector('aside')?.classList).toContain('w-[56px]');
    expect(list.classList).not.toContain('px-2');
    expect(scroller.classList).toContain('rail-scroll-collapsed');
  });
  it('routes plain arrows from inner actions and handles Alt+Shift moves only on the row', () => {
    const fixture = mount([tile('a', 0), tile('b', 1), tile('c', 2)]);
    const rail = fixture.componentInstance;
    const selected = jest.fn();
    const moved = jest.fn();
    rail.focusRequested.subscribe(selected);
    rail.moveDownRequested.subscribe(moved);
    const host: HTMLElement = fixture.nativeElement;
    const middle = host.querySelector<HTMLElement>('[data-rail-row-id="b"]')!;
    const inner = middle.querySelector<HTMLButtonElement>(
      '.rail-actions-trigger',
    )!;
    const key = (target: HTMLElement, altKey = false) => {
      const event = new KeyboardEvent('keydown', {
        key: 'ArrowDown',
        altKey,
        shiftKey: altKey,
        bubbles: true,
        cancelable: true,
      });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    inner.focus();
    expect(key(inner, true)).toBe(false);
    expect(key(middle, true)).toBe(true);
    expect(moved.mock.calls).toEqual([['b']]);
    fixture.componentRef.setInput('sort', 'recent');
    fixture.detectChanges();
    expect(key(middle, true)).toBe(true);
    expect(moved).toHaveBeenCalledTimes(1);
    expect(key(inner)).toBe(true);
    expect(document.activeElement).toBe(
      host.querySelector('[data-rail-row-id="c"]'),
    );
    expect(selected).not.toHaveBeenCalled();
  });
  it.each([
    [false, 'xl'],
    [false, 'lg'],
    [false, 'md'],
    [false, 'sm'],
    [true, 'lg'],
    [true, 'sm'],
  ] as const)(
    'renders the width railWidthPx gives (collapsed %p, band %p)',
    (collapsed, band) => {
      const fixture = mount([tile('a', 1)]);
      fixture.componentRef.setInput('collapsed', collapsed);
      fixture.componentRef.setInput('band', band);
      fixture.detectChanges();
      const aside = (fixture.nativeElement as HTMLElement).querySelector(
        'aside[aria-label="Sessions"]',
      )!;
      const widths = [...aside.classList].filter((name) =>
        /^w-\[\d+px\]$/.test(name),
      );
      expect(widths).toEqual([`w-[${railWidthPx(collapsed, band)}px]`]);
    },
  );
  it('renders three groups in display order and updates them after a live status change', () => {
    const fixture = mount(
      ['a', 'b', 'c', 'd'].map((id, order) => tile(id, order)),
    );
    fixture.componentRef.setInput(
      'states',
      new Map<string, CompactRailState>([
        ['a', 'done'],
        ['b', 'needs'],
        ['c', 'running'],
        ['d', 'idle'],
      ]),
    );
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const ids = () =>
      [...host.querySelectorAll('[data-rail-row-id]')].map((card) =>
        card.getAttribute('data-rail-row-id'),
      );
    expect(ids()).toEqual(['c', 'b', 'd', 'a']);
    expect(
      [...host.querySelectorAll('section')].map(
        (section) => section.querySelector('h2 button .flex-1')?.textContent,
      ),
    ).toEqual(['Running', 'Waiting / Needs input / Error / Idle', 'Finished']);
    fixture.componentRef.setInput(
      'states',
      new Map<string, CompactRailState>([
        ['a', 'done'],
        ['b', 'needs'],
        ['c', 'idle'],
        ['d', 'running'],
      ]),
    );
    fixture.detectChanges();
    expect(ids()).toEqual(['d', 'b', 'c', 'a']);
    expect(
      stubs(fixture).map((card) => [card.canMoveUp(), card.canMoveDown()]),
    ).toEqual([
      [false, false],
      [false, true],
      [true, false],
      [false, false],
    ]);
  });
  it('groups background work between Running and Waiting and offers its jump chip', () => {
    const fixture = mount(['a', 'b', 'c'].map((id, order) => tile(id, order)));
    fixture.componentRef.setInput(
      'states',
      new Map<string, CompactRailState>([
        ['a', 'idle'],
        ['b', 'background'],
        ['c', 'running'],
      ]),
    );
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    expect(
      [...host.querySelectorAll('[data-rail-row-id]')].map((card) =>
        card.getAttribute('data-rail-row-id'),
      ),
    ).toEqual(['c', 'b', 'a']);
    expect(
      [...host.querySelectorAll('section')].map(
        (section) => section.querySelector('h2 button .flex-1')?.textContent,
      ),
    ).toEqual([
      'Running',
      'Background work',
      'Waiting / Needs input / Error / Idle',
    ]);
    const chip = [
      ...host.querySelectorAll<HTMLButtonElement>('.rail-chips button'),
    ].find((button) => button.textContent?.includes('Background'))!;
    expect(chip.getAttribute('aria-label')).toBe(
      '1 background, jump to the next session',
    );
    expect(chip.classList).toContain('state-background');
    const jumps = jest.fn();
    fixture.componentInstance.jumpTo.subscribe(jumps);
    chip.click();
    expect(jumps).toHaveBeenCalledWith('background');
  });
  it('shows the sort choice, emits its toggle and offers manual moves only in manual order', () => {
    const fixture = mount([tile('a', 0), tile('b', 1)]);
    const host = fixture.nativeElement as HTMLElement;
    const toggle = () =>
      host.querySelector<HTMLButtonElement>(
        '[data-testid="rail-sort-toggle"]',
      )!;
    expect(toggle().textContent?.trim()).toBe('Manual');
    expect(stubs(fixture).map((card) => card.reorderable())).toEqual([
      true,
      true,
    ]);
    fixture.componentRef.setInput('sort', 'recent');
    fixture.detectChanges();
    expect(toggle().textContent?.trim()).toBe('Recent');
    expect(toggle().getAttribute('aria-label')).toBe(
      'Sort: recent activity first. Switch to manual order',
    );
    expect(stubs(fixture).map((card) => card.reorderable())).toEqual([
      false,
      false,
    ]);
    const toggled = jest.fn();
    fixture.componentInstance.sortToggled.subscribe(toggled);
    toggle().click();
    expect(toggled).toHaveBeenCalledTimes(1);
    fixture.componentRef.setInput('collapsed', true);
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="rail-sort-toggle"]')).toBeNull();
  });
  it('offers five labeled jump actions and keeps Finished preference while mounted', () => {
    const fixture = mount(
      ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id, order) => tile(id, order)),
    );
    fixture.componentRef.setInput(
      'states',
      new Map<string, CompactRailState>([
        ['a', 'needs'],
        ['b', 'error'],
        ['c', 'running'],
        ['d', 'done'],
        ['e', 'idle'],
        ['f', 'done'],
        ['g', 'done'],
      ]),
    );
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const jumps = jest.fn();
    fixture.componentInstance.jumpTo.subscribe(jumps);
    const chips = [
      ...host.querySelectorAll<HTMLButtonElement>('.rail-chips button'),
    ];
    expect(
      chips.map((chip) => chip.textContent?.trim().replace(/\s+/g, ' ')),
    ).toEqual(['Needs input 1', 'Error 1', 'Running 1', 'Done 3', 'Idle 1']);
    expect(chips.map((chip) => chip.getAttribute('aria-label'))).toEqual([
      '1 needs input, jump to the next session',
      '1 error, jump to the next session',
      '1 running, jump to the next session',
      '3 done, jump to the next session',
      '1 idle, jump to the next session',
    ]);
    chips.forEach((chip) => {
      chip.focus();
      expect(document.activeElement).toBe(chip);
      chip.click();
    });
    expect(jumps.mock.calls).toEqual([
      ['needs'],
      ['error'],
      ['running'],
      ['done'],
      ['idle'],
    ]);
    const finished = host.querySelector<HTMLButtonElement>(
      '[data-rail-group-toggle="finished"]',
    )!;
    expect(finished.getAttribute('aria-expanded')).toBe('true');
    finished.click();
    fixture.detectChanges();
    expect(finished.getAttribute('aria-expanded')).toBe('false');
    fixture.componentRef.setInput('collapsed', true);
    fixture.detectChanges();
    expect(host.querySelectorAll('[data-rail-row-id]').length).toBe(7);
    fixture.componentRef.setInput('collapsed', false);
    fixture.detectChanges();
    expect(
      host
        .querySelector('[data-rail-group-toggle="finished"]')
        ?.getAttribute('aria-expanded'),
    ).toBe('false');
  });
  it('collapses and expands every status group and keeps the count visible', () => {
    const fixture = mount(
      ['a', 'b', 'c', 'd'].map((id, order) => tile(id, order)),
    );
    fixture.componentRef.setInput(
      'states',
      new Map<string, CompactRailState>([
        ['a', 'running'],
        ['b', 'background'],
        ['c', 'needs'],
        ['d', 'done'],
      ]),
    );
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    for (const key of ['running', 'background', 'waiting', 'finished']) {
      const toggle = host.querySelector<HTMLButtonElement>(
        `[data-rail-group-toggle="${key}"]`,
      )!;
      const list = toggle.ownerDocument.getElementById(
        toggle.getAttribute('aria-controls')!,
      )!;
      expect(toggle.getAttribute('aria-controls')).toBe(list.id);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      toggle.click();
      fixture.detectChanges();
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(list.hidden).toBe(true);
      expect(toggle.textContent).toContain('1');
      toggle.click();
      fixture.detectChanges();
      expect(list.hidden).toBe(false);
    }
  });
  it('drops the cards of a collapsed group from the keyboard order', () => {
    const fixture = mount(['a', 'b'].map((id, order) => tile(id, order)));
    fixture.componentRef.setInput(
      'states',
      new Map<string, CompactRailState>([
        ['a', 'running'],
        ['b', 'idle'],
      ]),
    );
    fixture.detectChanges();
    expect(fixture.componentInstance.visibleIds()).toEqual(['a', 'b']);
    fixture.componentInstance.toggleGroup('running');
    fixture.detectChanges();
    expect(fixture.componentInstance.visibleIds()).toEqual(['b']);
  });
  it('starts Finished collapsed above three cards and opens it on the Done jump reveal', () => {
    const fixture = mount(
      ['a', 'b', 'c', 'd'].map((id, order) => tile(id, order)),
    );
    fixture.componentRef.setInput(
      'states',
      new Map<string, CompactRailState>(
        ['a', 'b', 'c', 'd'].map((id) => [id, 'done']),
      ),
    );
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    expect(
      host
        .querySelector('[data-rail-group-toggle="finished"]')
        ?.getAttribute('aria-expanded'),
    ).toBe('false');
    expect(
      host.querySelectorAll(
        '[data-rail-group="finished"] [role="tree"] [data-rail-row-id]',
      ).length,
    ).toBe(4);
    expect(
      (
        host.querySelector(
          '[data-rail-group="finished"] [role="tree"]',
        ) as HTMLElement
      ).hidden,
    ).toBe(true);
    fixture.componentInstance.jumpTo.subscribe(() =>
      fixture.componentRef.setInput('revealRequest', {
        workspacePath: '',
        tabId: 'a',
        revision: 1,
      }),
    );
    host.querySelector<HTMLButtonElement>('.rail-chips button')!.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.visibleIds()).toEqual([
      'a',
      'b',
      'c',
      'd',
    ]);
  });
  it('keeps collapsed Finished cards emitting state and leaves their requests unsuppressed', () => {
    const notifications = TestBed.inject(NotificationService);
    notifications.upsert(request('permission:finished', { tabId: 'a' }));
    const fixture = mount(
      ['a', 'b', 'c', 'd'].map((id, order) => tile(id, order)),
    );
    fixture.componentRef.setInput('workspacePath', '/local');
    fixture.componentRef.setInput(
      'states',
      new Map<string, CompactRailState>(
        ['a', 'b', 'c', 'd'].map((id) => [id, 'done']),
      ),
    );
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    expect(
      (
        host.querySelector(
          '[data-rail-group="finished"] [role="tree"]',
        ) as HTMLElement
      ).hidden,
    ).toBe(true);
    expect(stubs(fixture)).toHaveLength(4);
    const emitted = jest.fn();
    fixture.componentInstance.railState.subscribe(emitted);
    stubs(fixture)[0].railState.emit('running');
    expect(emitted).toHaveBeenCalledWith({ tabId: 'a', state: 'running' });
    expect(notifications.snackbars().map((item) => item.key)).toContain(
      'permission:finished',
    );
  });
  it('moves keyboard focus to the removed card’s next displayed neighbour, then its predecessor', async () => {
    const fixture = mount(
      ['a', 'b', 'c', 'd'].map((id, order) => tile(id, order)),
    );
    fixture.componentRef.setInput(
      'states',
      new Map<string, CompactRailState>([
        ['a', 'done'],
        ['b', 'running'],
        ['c', 'idle'],
        ['d', 'running'],
      ]),
    );
    fixture.detectChanges();
    const cardButton = (id: string) =>
      (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(
        `[data-rail-row-id="${id}"]`,
      );
    fixture.componentInstance.keyboardFocusTabId.set('d');
    fixture.detectChanges();
    cardButton('d')?.focus();
    fixture.componentRef.setInput('tiles', [
      tile('a', 0),
      tile('b', 1),
      tile('c', 2),
    ]);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.componentInstance.keyboardFocusTabId()).toBe('c');
    expect(document.activeElement).toBe(cardButton('c'));

    fixture.componentInstance.keyboardFocusTabId.set('a');
    fixture.detectChanges();
    cardButton('a')?.focus();
    fixture.componentRef.setInput('tiles', [tile('b', 1), tile('c', 2)]);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.componentInstance.keyboardFocusTabId()).toBe('c');
    expect(document.activeElement).toBe(cardButton('c'));
  });

  it('renders drawer presentation full-width, comfortable, without collapse or dense toggles, and includes 44px compact target rules', () => {
    const fixture = mount([tile('a', 0), tile('b', 1)]);
    fixture.componentRef.setInput('presentation', 'drawer');
    fixture.componentRef.setInput('collapsed', true);
    fixture.componentRef.setInput('density', 'dense');
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    const aside = host.querySelector('aside');
    expect(aside?.getAttribute('data-rail-presentation')).toBe('drawer');
    expect(aside?.classList.contains('w-full')).toBe(true);
    expect(aside?.classList.contains('w-[56px]')).toBe(false);
    expect(aside?.classList.contains('w-[384px]')).toBe(false);
    expect(aside?.classList.contains('border-r')).toBe(false);
    expect(
      host.querySelector('[data-testid="rail-collapse-toggle"]'),
    ).toBeNull();
    expect(host.querySelector('[aria-label="Dense cards"]')).toBeNull();
    expect(host.querySelector('ul.rail-tree-dense')).toBeNull();
    expect(stubs(fixture)[0].density()).toBe('comfortable');
    expect(stubs(fixture)[0].collapsed()).toBe(false);

    const source = readFileSync(
      join(__dirname, 'canvas-rail.component.ts'),
      'utf8',
    );
    expect(source).toContain('compact:!min-h-[44px]');
    expect(source).toContain('min-height: 44px');
  });

  it('does not suppress action snackbars when drawer rail is projected while drawer is closed or surface is hidden', () => {
    const notifications = TestBed.inject(NotificationService);
    const navDrawer = TestBed.inject(NavigationDrawerService);
    notifications.upsert(request('shown', { tabId: 'a' }));

    const fixture = mount([tile('a', 0)]);
    fixture.componentRef.setInput('workspacePath', '/local');
    fixture.componentRef.setInput('presentation', 'drawer');
    fixture.componentRef.setInput('surfaceActive', true);
    fixture.detectChanges();

    expect(navDrawer.isOpen()).toBe(false);
    expect(notifications.snackbars().map((item) => item.key)).toEqual([
      'shown',
    ]);

    navDrawer.open();
    fixture.detectChanges();
    expect(notifications.snackbars()).toEqual([]);

    fixture.componentRef.setInput('surfaceActive', false);
    fixture.detectChanges();
    expect(notifications.snackbars().map((item) => item.key)).toEqual([
      'shown',
    ]);

    fixture.componentRef.setInput('surfaceActive', true);
    fixture.detectChanges();
    expect(notifications.snackbars()).toEqual([]);

    navDrawer.close({ restoreFocus: false });
    fixture.detectChanges();
    expect(notifications.snackbars().map((item) => item.key)).toEqual([
      'shown',
    ]);
  });
});
