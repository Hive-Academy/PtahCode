import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { OverlayContainer } from '@angular/cdk/overlay';
import {
  ApplicationRef,
  ChangeDetectionStrategy,
  Component,
  Injector,
  afterNextRender,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { VoiceOwnerService } from '@ptah-extension/chat-state';
import {
  LoggingService,
  LAYOUT_BREAKPOINT_QUERIES,
  type AttentionItem,
} from '@ptah-extension/core';
import { By } from '@angular/platform-browser';
import {
  ChatStore,
  CompactSessionCardComponent,
  SendToMessagingComponent,
  SESSION_CARD_ACTIONS,
  SessionOrganizationCache,
  SessionOrganizerService,
  SessionRowActionsService,
  TabManagerService,
} from '@ptah-extension/chat';
import type { TabState } from '@ptah-extension/chat-types';
import {
  COMPACT_RAIL_CARD_HEIGHT,
  CompactRailCardComponent,
  type CompactLaneSummary,
  type CompactRailDensity,
  type CompactRailState,
  type CompactSessionSummary,
} from '@ptah-extension/chat-ui';
import { NativePopoverComponent } from '@ptah-extension/ui';
import {
  SESSION_ORGANIZATION_DEFAULTS,
  SessionId,
  type SessionOrganizationSummary,
} from '@ptah-extension/shared';
import { CanvasStore } from '../canvas.store';
import { CanvasDetailService } from '../canvas-detail/canvas-detail.service';
import {
  CanvasRailCardComponent,
  SPLIT_ALREADY_FOCUSED_REASON,
  SPLIT_NEEDS_TWO_SESSIONS_REASON,
} from './canvas-rail-card.component';
import type { CompactRailRelation } from '@ptah-extension/chat-ui';
import { focusRailRow } from './canvas-rail-keyboard';
import { CanvasRailRenameSessions } from './canvas-rail-rename-sessions';

// jsdom has no layout or ResizeObserver: position the menu at the origin.
jest.mock('@floating-ui/dom', () => ({
  ...jest.requireActual('@floating-ui/dom'),
  computePosition: jest.fn(async () => ({ x: 0, y: 0 })),
  autoUpdate: jest.fn(() => () => undefined),
}));

const tabState = signal<CompactRailState>('idle');
/** Hover may repaint, never resize: these properties cannot move layout. */
const PAINT_ONLY = ['background-color', 'border-color', 'box-shadow', 'color'];
// jest-preset-angular strips component styles, so read the inline CSS source.
const hoverRules = () =>
  [
    ...readFileSync(
      join(__dirname, 'canvas-rail-card.component.ts'),
      'utf8',
    ).matchAll(/([^{}]*)\{([^{}]*)\}/g),
  ]
    .map(([, selector, body]) => ({
      selector: selector.replace(/\/\*[\s\S]*?\*\//g, '').trim(),
      props: body
        .split(';')
        .map((part) => part.split(':')[0].trim())
        .filter(Boolean),
    }))
    .filter((rule) => rule.selector.includes(':hover'));

@Component({
  selector: 'ptah-compact-session-card',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<button
      class="rc-select"
      type="button"
      (click)="expandToFull.emit()"
    >
      Select
    </button>
    <button type="button" (click)="actions?.openLane('orchestrator')">
      Lane
    </button>
    <button
      type="button"
      class="rc-action rc-lane-overflow"
      (click)="lanesRequested.emit()"
    >
      +2 more
    </button>`,
})
class CardStub {
  readonly actions = inject(SESSION_CARD_ACTIONS, { optional: true });
  readonly tab = input.required<unknown>();
  readonly variant = input('rail');
  readonly density = input<CompactRailDensity>('comfortable');
  readonly focused = input(false);
  readonly tabStop = input(false);
  readonly reserveActionCorner = input(false);
  readonly railRelation = input<unknown>(null);
  readonly railNameId = input<string | null>(null);
  readonly railTintParentId = input<string | null | undefined>(undefined);
  readonly railRowFocused = input<boolean | undefined>(undefined);
  readonly expandToFull = output<void>();
  readonly railState = output<CompactRailState>();
  readonly staleAction = output<void>();
  readonly lanesRequested = output<void>();
  constructor() {
    effect(() => this.railState.emit(tabState()));
  }
}

/** Five running lanes: three rows plus two in the overflow. */
const FIVE_LANES: CompactLaneSummary = {
  rows: [0, 1, 2].map((i) => ({
    id: `lane-${i}`,
    name: `Lane ${i}`,
    kind: 'cli' as const,
    status: 'running' as const,
    startedAt: 1,
    endedAt: null,
  })),
  moreCount: 2,
  total: 5,
  counts: { running: 5, waiting: 0, error: 0, done: 0, stopped: 0 },
  kinds: { cli: 5, subagent: 0, background: 0 },
};
const RAIL_SUMMARY: CompactSessionSummary = {
  status: {
    text: 'Running',
    icon: '●',
    tone: 'live',
    sessionColor: '#123456',
    workspaceLabel: 'work',
  },
  marks: [],
  content: {
    kind: 'prose',
    text: 'Working now',
    format: 'plain',
    additionalPromptCount: 0,
    actionable: false,
  },
  metrics: {
    model: 'sonnet',
    tokens: 42,
    cost: 0.01,
    agentCount: 0,
    compactionCount: 0,
  },
};

/**
 * Stands in for the smart chat wrapper only (its store injections), with the
 * same host classes and rail bindings, and renders the REAL presentational
 * `ptah-compact-rail-card` from chat-ui, so the N6(b) case sees the real
 * lane overflow control.
 */
@Component({
  selector: 'ptah-compact-session-card',
  standalone: true,
  imports: [CompactRailCardComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block h-full min-h-0 overflow-hidden' },
  template: `<ptah-compact-rail-card
    title="Alpha"
    [summary]="summary"
    [lanes]="lanes"
    [density]="density()"
    [focused]="focused()"
    [tabStop]="tabStop()"
    [innerTabbable]="tabStop()"
    [relation]="railRelation()"
    [nameId]="railNameId()"
    [reserveActionCorner]="reserveActionCorner()"
    (selectRequested)="expandToFull.emit()"
    (moreLanes)="lanesRequested.emit()"
  />`,
})
class RealRailCardHost {
  readonly summary = RAIL_SUMMARY;
  readonly lanes = FIVE_LANES;
  readonly tab = input.required<unknown>();
  readonly variant = input('rail');
  readonly density = input<CompactRailDensity>('comfortable');
  readonly focused = input(false);
  readonly tabStop = input(false);
  readonly reserveActionCorner = input(false);
  readonly railRelation = input<CompactRailRelation | null>(null);
  readonly railNameId = input<string | null>(null);
  readonly railTintParentId = input<string | null | undefined>(undefined);
  readonly railRowFocused = input<boolean | undefined>(undefined);
  readonly expandToFull = output<void>();
  readonly railState = output<CompactRailState>();
  readonly staleAction = output<void>();
  readonly lanesRequested = output<void>();
}

@Component({
  selector: 'ptah-send-to-messaging',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template:
    '<button type="button" role="menuitem" data-action="hand-off">Hand off session to…</button>',
  host: { '[attr.data-tab-id]': 'tabId()' },
})
class HandOffStub {
  readonly tabId = input.required<string>();
}

describe('CanvasRailCardComponent', () => {
  const focusTile = jest.fn();
  const running = signal(false);
  const viewMode = signal<'full' | 'compact'>('full');
  const activeTabId = signal('a');
  const toggleTabViewMode = jest.fn();
  const abortWithConfirmation = jest.fn();
  const logError = jest.fn();
  const open = jest.fn();
  const sessionId = SessionId.create();
  const available = signal(false);
  const organization = signal<SessionOrganizationSummary | null>(null);
  const organizationFor = jest.fn(() => organization);
  const marker = { workspaceId: '/local', createdAt: 1, version: 1 } as const;
  let tabOrigins: Pick<TabState, 'agentOrigin' | 'commandCenterOrigin' | 'bot'>;
  let loaded = false;
  const rowFor = jest.fn(() => (loaded ? { id: sessionId } : null));
  const organizeOpen = jest.fn(
    (_id: typeof sessionId, _restore: () => void) => undefined,
  );
  const organizeClose = jest.fn(() => {
    const restore = organizeOpen.mock.calls.at(-1)?.[1];
    afterNextRender(() => restore?.(), { injector: TestBed.inject(Injector) });
  });
  const openForSession = jest.fn(
    async (_id: typeof sessionId, _name: string, _restore: () => void) =>
      'opened',
  );
  const rename = jest.fn().mockResolvedValue('renamed');
  let persisted = true;
  let workflow: 'harness-configure' | undefined;
  beforeEach(() => {
    jest.clearAllMocks();
    workflow = undefined;
    persisted = true;
    loaded = false;
    available.set(false);
    organization.set(null);
    tabOrigins = {};
    tabState.set('idle');
    running.set(false);
    viewMode.set('full');
    activeTabId.set('a');
    abortWithConfirmation.mockResolvedValue(true);
    TestBed.configureTestingModule({
      imports: [CanvasRailCardComponent],
      providers: [
        {
          provide: TabManagerService,
          useValue: {
            findTabByIdAcrossWorkspaces: () => ({
              tab: {
                id: 'a',
                title: 'Alpha',
                claudeSessionId: persisted ? sessionId : null,
                workflow,
                viewMode: viewMode(),
                ...tabOrigins,
              },
            }),
            activeTabId,
            toggleTabViewMode,
          },
        },
        {
          provide: CanvasStore,
          useValue: {
            focusTile,
            isSessionRunning: (id: string) => id === 'a' && running(),
          },
        },
        {
          provide: ChatStore,
          useValue: {
            abortWithConfirmation,
            organizationAvailable: () => true,
          },
        },
        { provide: SessionOrganizationCache, useValue: { organizationFor } },
        { provide: LoggingService, useValue: { error: logError } },
        { provide: CanvasDetailService, useValue: { open } },
        {
          provide: SessionOrganizerService,
          useValue: {
            available,
            rowFor,
            open: organizeOpen,
            openForSession,
            close: organizeClose,
          },
        },
        { provide: SessionRowActionsService, useValue: { rename } },
      ],
    });
    TestBed.overrideComponent(CanvasRailCardComponent, {
      remove: {
        imports: [CompactSessionCardComponent, SendToMessagingComponent],
      },
      add: { imports: [CardStub, HandOffStub] },
    });
  });

  function mount() {
    const fixture = TestBed.createComponent(CanvasRailCardComponent);
    fixture.componentRef.setInput('tabId', 'a');
    fixture.detectChanges();
    return fixture;
  }
  function setOrganization(overrides: Partial<SessionOrganizationSummary>) {
    organization.set({
      ...SESSION_ORGANIZATION_DEFAULTS,
      worktreePath: null,
      branch: null,
      parentSessionId: null,
      forkOfSessionId: null,
      tasks: [],
      prLinks: [],
      childCount: 0,
      updatedAt: null,
      todos: null,
      ...overrides,
    });
  }

  function originBadge(host: HTMLElement) {
    return host.querySelector(
      '[data-ptah-badge][data-testid="rail-command-center-badge"]',
    );
  }

  it.each([false, true])(
    'shows the cached origin without changing geometry (workflow present: %s)',
    (withWorkflow) => {
      if (withWorkflow) workflow = 'harness-configure';
      const fixture = mount();
      const host = fixture.nativeElement as HTMLElement;
      for (const collapsed of [false, true]) {
        fixture.componentRef.setInput('collapsed', collapsed);
        organization.set(null);
        fixture.detectChanges();
        const height = host.style.height;
        const heightAttributes = host
          .getAttributeNames()
          .filter((name) => name.startsWith('data-'));
        expect(originBadge(host)).toBeNull();

        setOrganization({ origin: 'command-center' });
        fixture.detectChanges();
        const badge = originBadge(host);
        expect(badge?.textContent?.trim()).toBe('CC');
        expect(badge?.getAttribute('aria-hidden')).toBe('true');
        expect(badge?.getAttribute('data-size')).toBe('xs');
        if (collapsed) {
          const button = host.querySelector('.rail-collapsed');
          expect(button?.getAttribute('aria-label')).toContain(
            'Command Center',
          );
          expect(button?.getAttribute('title')).toContain('Command Center');
        } else {
          expect(badge?.getAttribute('title')).toBe('Command Center');
          const select = host.querySelector('button.rc-select');
          const suffix = host.querySelector('[hidden][id$="-origin"]');
          if (!select || !suffix)
            throw new Error('Missing select button or origin label');
          expect(select.getAttribute('aria-labelledby')).toBe(
            select.id + ' ' + suffix.id,
          );
          expect(suffix.textContent).toBe(', Command Center');
          if (withWorkflow) {
            expect(badge?.previousElementSibling?.tagName).toBe(
              'PTAH-WORKFLOW-BADGE',
            );
          } else {
            expect(badge?.classList.contains('w-[24px]')).toBe(true);
            expect(badge?.classList.contains('absolute')).toBe(true);
          }
        }
        expect(host.style.height).toBe(height);
        expect(
          host.getAttributeNames().filter((name) => name.startsWith('data-')),
        ).toEqual(heightAttributes);
      }
      expect(organizationFor).toHaveBeenCalledWith(sessionId);
    },
  );

  it('keeps a valid root marker while the cache still reports the default chat origin', () => {
    tabOrigins = { commandCenterOrigin: marker };
    const fixture = mount();
    const host = fixture.nativeElement as HTMLElement;
    expect(originBadge(host)?.textContent?.trim()).toBe('CC');

    setOrganization({ origin: 'chat' });
    fixture.detectChanges();
    expect(originBadge(host)?.textContent?.trim()).toBe('CC');

    setOrganization({ origin: 'chat', startedBy: 'agent' });
    fixture.detectChanges();
    expect(originBadge(host)).toBeNull();
    expect(
      host.querySelector('.rc-select')?.hasAttribute('aria-labelledby'),
    ).toBe(false);
  });

  it('shows a marked draft without an organization lookup', () => {
    persisted = false;
    tabOrigins = { commandCenterOrigin: marker };
    const host = mount().nativeElement as HTMLElement;
    expect(originBadge(host)).not.toBeNull();
    expect(organizationFor).not.toHaveBeenCalled();
  });

  it('hides the badge for an invalid local marker', () => {
    tabOrigins = { commandCenterOrigin: { ...marker, workspaceId: '' } };
    expect(originBadge(mount().nativeElement as HTMLElement)).toBeNull();
  });

  it.each<Partial<SessionOrganizationSummary>>([
    { parentSessionId: SessionId.create() },
    { startedBy: 'agent' },
  ])(
    'hides the badge for a cached child even with stale origin markers (%o)',
    (child) => {
      tabOrigins = { commandCenterOrigin: marker };
      setOrganization({ origin: 'command-center', ...child });
      expect(originBadge(mount().nativeElement as HTMLElement)).toBeNull();
    },
  );

  it('hides a local marker on an agent tab while cached origin is unknown', () => {
    tabOrigins = {
      commandCenterOrigin: marker,
      agentOrigin: {
        parentTabId: 'root',
        parentSessionId: null,
        label: 'Child',
        branch: 'child',
        worktreePath: '/local/child',
        startedAt: 1,
      },
    };
    expect(originBadge(mount().nativeElement as HTMLElement)).toBeNull();
  });

  function wrapInTreeitem(fixture: ReturnType<typeof mount>) {
    const host = fixture.nativeElement as HTMLElement;
    const row = document.createElement('div');
    row.setAttribute('role', 'treeitem');
    row.setAttribute('data-rail-row-id', 'a');
    row.tabIndex = 0;
    host.before(row);
    row.append(host);
    fixture.componentRef.onDestroy(() => row.remove());
    return row;
  }
  it('shows the pending chip and emits the inline action without selecting the session', () => {
    const fixture = mount();
    const item: AttentionItem = {
      key: 'question:one',
      generation: 1,
      kind: 'question',
      source: 'chat',
      workspacePath: '/local',
      workspaceName: 'local',
      sessionId,
      severity: 'info',
      title: 'Question needs an answer',
      detail: 'Which approach?',
      actions: [{ id: 'answer', label: 'Answer' }],
      actionable: true,
      soundEligible: false,
    };
    const emitted = jest.fn();
    fixture.componentInstance.attentionAction.subscribe(emitted);
    fixture.componentRef.setInput('attentionItems', [item]);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    expect(host.dataset['attentionExtra']).toBe('88');
    expect(host.style.height).toBe(
      `${COMPACT_RAIL_CARD_HEIGHT.comfortable + 88}px`,
    );
    expect(
      host.querySelector('[data-testid="rail-card-needs-you"]')?.textContent,
    ).toContain('Needs you');
    const frame = host.querySelector(
      '[data-testid="rail-attention-frame"]',
    ) as HTMLElement;
    expect(frame).not.toBeNull();
    expect(
      frame.contains(host.querySelector('ptah-compact-session-card')),
    ).toBe(true);
    expect(
      frame.contains(host.querySelector('[data-testid="rail-card-needs-you"]')),
    ).toBe(true);
    expect([...frame.classList]).toEqual(
      expect.arrayContaining(['rounded-lg', 'border']),
    );
    expect(frame.classList.contains('bg-base-200')).toBe(false);
    (
      host.querySelector(
        '[data-testid="rail-card-needs-you"] button',
      ) as HTMLButtonElement
    ).click();
    expect(emitted).toHaveBeenCalledWith({ item, actionId: 'answer' });
    expect(focusTile).not.toHaveBeenCalled();
  });
  it('offers every permission option inline and grows while the menu and denial form are open', () => {
    const fixture = mount();
    const item: AttentionItem = {
      key: 'permission:full',
      generation: 1,
      kind: 'permission',
      source: 'chat',
      workspacePath: '/local',
      workspaceName: 'local',
      sessionId,
      severity: 'warning',
      title: 'Permission required',
      detail: 'Tool: Bash',
      permissionPreview: 'Input: npm run test',
      actions: [
        { id: 'allow', label: 'Allow' },
        { id: 'always_allow', label: 'Always allow' },
        { id: 'deny', label: 'Deny' },
        { id: 'deny_with_message', label: 'Deny with message' },
        { id: 'open', label: 'Show in canvas' },
      ],
      actionable: true,
      soundEligible: false,
    };
    const emitted = jest.fn();
    fixture.componentInstance.attentionAction.subscribe(emitted);
    fixture.componentRef.setInput('attentionItems', [item]);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const button = (label: string) =>
      [
        ...host.querySelectorAll<HTMLButtonElement>(
          '[data-testid="rail-card-needs-you"] button',
        ),
      ].find((candidate) => candidate.textContent?.trim() === label);
    // The operation is visible before Always allow can be chosen.
    expect(
      host.querySelector('[data-testid="rail-card-needs-you"]')?.textContent,
    ).toContain('Input: npm run test');
    expect(host.dataset['attentionExtra']).toBe('136');
    button('More')!.click();
    fixture.detectChanges();
    expect(host.dataset['attentionExtra']).toBe('200');
    button('Always allow')!.click();
    expect(emitted).toHaveBeenLastCalledWith({
      item,
      actionId: 'always_allow',
      reason: undefined,
    });
    fixture.detectChanges();
    button('More')!.click();
    fixture.detectChanges();
    button('Deny with message')!.click();
    fixture.detectChanges();
    expect(host.dataset['attentionExtra']).toBe('248');
    const reason = host.querySelector<HTMLInputElement>(
      '[data-testid="rail-card-needs-you"] input',
    )!;
    reason.value = 'Use the staging database';
    reason.dispatchEvent(new Event('input'));
    button('Send denial')!.click();
    expect(emitted).toHaveBeenLastCalledWith({
      item,
      actionId: 'deny_with_message',
      reason: 'Use the staging database',
    });
  });
  it.each(['permission', 'question'] as const)(
    'follows the roving row for %s actions and +N more',
    (kind) => {
      const fixture = mount();
      const request = {
        key: 'one',
        generation: 1,
        kind,
        title: 'Request',
        workspaceName: 'Board',
        actions: [
          { id: 'allow', label: 'Allow' },
          { id: 'open', label: 'Open' },
        ],
      };
      fixture.componentRef.setInput('attentionItems', [
        request,
        { ...request, key: 'two' },
      ]);
      for (const tabStop of [false, true]) {
        fixture.componentRef.setInput('tabStop', tabStop);
        fixture.detectChanges();
        const host = fixture.nativeElement as HTMLElement;
        const buttons = [
          ...host.querySelectorAll<HTMLButtonElement>(
            '[data-testid="rail-card-needs-you"] button',
          ),
        ];
        expect(
          buttons.some((button) => button.textContent?.includes('+1 more')),
        ).toBe(true);
        expect(
          buttons.some((button) => button.textContent?.includes('Allow')),
        ).toBe(true);
        expect(
          buttons.every((button) => button.tabIndex === (tabStop ? 0 : -1)),
        ).toBe(true);
        expect(trigger(host).tabIndex).toBe(tabStop ? 0 : -1);
      }
    },
  );

  it.each([
    ['permission:second', 1],
    ['permission:first', 2],
  ])(
    'gives request %s generation %d fresh controls and no old denial reason',
    (key, generation) => {
      const fixture = mount();
      const first: AttentionItem = {
        key: 'permission:first',
        generation: 1,
        kind: 'permission',
        source: 'chat',
        workspacePath: '/local',
        workspaceName: 'local',
        sessionId,
        severity: 'warning',
        title: 'Permission required',
        actions: [
          { id: 'allow', label: 'Allow' },
          { id: 'deny', label: 'Deny' },
          { id: 'deny_with_message', label: 'Deny with message' },
        ],
        actionable: true,
        soundEligible: false,
      };
      fixture.componentRef.setInput('attentionItems', [first]);
      fixture.detectChanges();
      const host = fixture.nativeElement as HTMLElement;
      const button = (label: string) =>
        [
          ...host.querySelectorAll<HTMLButtonElement>(
            '[data-testid="rail-card-needs-you"] button',
          ),
        ].find((candidate) => candidate.textContent?.trim() === label);
      button('More')!.click();
      fixture.detectChanges();
      button('Deny with message')!.click();
      fixture.detectChanges();
      host.querySelector<HTMLInputElement>(
        '[data-testid="rail-card-needs-you"] input',
      )!.value = 'not this repo';
      expect(host.dataset['attentionExtra']).toBe('248');
      fixture.componentRef.setInput('attentionItems', [
        { ...first, key, generation },
      ]);
      fixture.detectChanges();
      expect(
        host.querySelector('[data-testid="rail-card-needs-you"] input'),
      ).toBeNull();
      expect(host.dataset['attentionExtra']).toBe('136');
      button('More')?.click();
      fixture.detectChanges();
      button('Deny with message')?.click();
      fixture.detectChanges();
      expect(
        host.querySelector<HTMLInputElement>(
          '[data-testid="rail-card-needs-you"] input',
        )?.value,
      ).toBe('');
    },
  );
  it('reports the larger attention height once and clears it when collapsed', () => {
    const fixture = mount();
    const item: AttentionItem = {
      key: 'permission:height',
      generation: 1,
      kind: 'permission',
      source: 'chat',
      workspacePath: '/local',
      workspaceName: 'local',
      sessionId,
      severity: 'warning',
      title: 'Permission required',
      actions: [
        { id: 'allow', label: 'Allow' },
        { id: 'deny', label: 'Deny' },
        { id: 'open', label: 'Show in canvas' },
      ],
      actionable: true,
      soundEligible: false,
    };
    const host = fixture.nativeElement as HTMLElement;
    expect(host.dataset['attentionExtra']).toBe('0');
    fixture.componentRef.setInput('attentionItems', [item]);
    fixture.detectChanges();
    expect(host.dataset['attentionExtra']).toBe('136');
    expect(host.style.height).toBe(
      `${COMPACT_RAIL_CARD_HEIGHT.comfortable + 136}px`,
    );
    fixture.componentRef.setInput('collapsed', true);
    fixture.detectChanges();
    expect(host.dataset['attentionExtra']).toBe('0');
    expect(host.style.height).toBe('56px');
  });
  it('promotes the enabled decision, then Show in canvas when the decision is disabled', () => {
    const fixture = mount();
    const item: AttentionItem = {
      key: 'permission:card',
      generation: 1,
      kind: 'permission',
      source: 'chat',
      workspacePath: '/local',
      workspaceName: 'local',
      sessionId,
      severity: 'warning',
      title: 'Permission required',
      actions: [
        { id: 'allow', label: 'Allow' },
        { id: 'open', label: 'Show in canvas' },
      ],
      actionable: true,
      soundEligible: false,
    };
    fixture.componentRef.setInput('attentionItems', [item]);
    fixture.detectChanges();
    const buttons = () =>
      (
        fixture.nativeElement as HTMLElement
      ).querySelectorAll<HTMLButtonElement>(
        '[data-testid="rail-card-needs-you"] button',
      );
    expect(buttons()[0].classList).toContain('btn-primary');
    expect(buttons()[0].classList).not.toContain('btn-ghost');
    fixture.componentRef.setInput('attentionItems', [
      {
        ...item,
        actions: [
          { id: 'allow', label: 'Allow', disabledReason: 'Already decided' },
          { id: 'open', label: 'Show in canvas' },
        ],
      },
    ]);
    fixture.detectChanges();
    expect(buttons()[0].disabled).toBe(true);
    expect(buttons()[0].classList).not.toContain('btn-primary');
    expect(buttons()[0].classList).toContain('btn-ghost');
    expect(buttons()[1].classList).toContain('btn-primary');
    expect(buttons()[1].classList).not.toContain('btn-ghost');
    fixture.componentRef.setInput('submittingKeys', new Set([item.key]));
    fixture.detectChanges();
    expect([...buttons()].every((button) => button.disabled)).toBe(true);
    fixture.componentRef.setInput('submittingKeys', new Set());
    fixture.componentRef.setInput('blockedKeys', new Set([item.key]));
    fixture.detectChanges();
    expect([...buttons()].every((button) => button.disabled)).toBe(true);
  });

  it('shows the workflow badge on an expanded tagged card only', () => {
    workflow = 'harness-configure';
    const fixture = mount();
    const host = fixture.nativeElement as HTMLElement;
    const badge = host.querySelector('ptah-workflow-badge');
    expect(badge?.textContent?.trim()).toBe('Workflow: Configure Harness');
    expect(badge?.querySelector('.sr-only')?.textContent?.trim()).toBe(
      'Workflow:',
    );
    expect(host.classList).toContain('flex-col');
    expect(host.style.height).toBe(
      `${COMPACT_RAIL_CARD_HEIGHT.comfortable + 20}px`,
    );
    expect(badge?.classList).not.toContain('absolute');
    expect(badge?.nextElementSibling?.tagName.toLowerCase()).toBe(
      'ptah-compact-session-card',
    );

    expect(
      (fixture.nativeElement as HTMLElement).dataset['workflowExtra'],
    ).toBe('20');
    fixture.componentRef.setInput('collapsed', true);
    fixture.detectChanges();
    expect(host.querySelector('ptah-workflow-badge')).toBeNull();
    expect(host.classList).not.toContain('flex-col');
    expect(host.querySelector('button.rail-collapsed')?.classList).toContain(
      'h-14',
    );
    expect(host.style.height).toBe('56px');
    expect(
      (fixture.nativeElement as HTMLElement).dataset['workflowExtra'],
    ).toBe('0');
  });

  it('keeps an untagged expanded card badge free', () => {
    const fixture = mount();
    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('ptah-workflow-badge')).toBeNull();
    expect(host.classList).not.toContain('flex-col');
    expect(host.style.height).toBe(`${COMPACT_RAIL_CARD_HEIGHT.comfortable}px`);
    expect(host.querySelector('ptah-compact-session-card')).not.toBeNull();
  });

  it('does not focus on selection or an inner button click, but focuses on a plain host click', () => {
    const fixture = mount();
    const host = fixture.nativeElement as HTMLElement;
    const selection = window.getSelection();
    const text = document.createTextNode('Alpha');
    host.append(text);
    selection?.selectAllChildren(host);
    host.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(focusTile).not.toHaveBeenCalled();
    selection?.removeAllRanges();
    host
      .querySelectorAll('button')[1]
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(focusTile).not.toHaveBeenCalled();
    host.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(focusTile).toHaveBeenCalledWith('a');
  });

  it('resolves the wrapper self-provider from the child and routes a lane to detail.open (A2)', () => {
    const fixture = mount();
    expect(fixture.debugElement.children[0].componentInstance.actions).toBe(
      fixture.componentInstance,
    );
    (fixture.nativeElement as HTMLElement)
      .querySelectorAll('button')[1]
      .click();
    expect(open).toHaveBeenCalledWith('a', 'orchestrator');
  });

  it('routes a CLI turn-chip key through the Rail action to detail.open', () => {
    const fixture = mount();
    const actions = (
      fixture.debugElement.children[0].componentInstance as CardStub
    ).actions;
    actions?.openLane('cli:agent-1');
    expect(open).toHaveBeenCalledWith('a', 'cli:agent-1');
  });

  it('forwards repeated stale actions and rerenders the live notice', async () => {
    const fixture = mount();
    const live = (
      fixture.nativeElement as HTMLElement
    ).querySelector<HTMLElement>('[aria-live="polite"]')!;
    const stale = jest.fn();
    fixture.componentInstance.staleAction.subscribe(stale);
    (
      fixture.debugElement.children[0].componentInstance as CardStub
    ).staleAction.emit();
    fixture.detectChanges();
    expect(stale).toHaveBeenCalledWith('a');
    expect(live.textContent).toBe('');
    await settle();
    fixture.detectChanges();
    expect(live.textContent).toBe(
      'This request has changed. Open the current request.',
    );
    (
      fixture.debugElement.children[0].componentInstance as CardStub
    ).staleAction.emit();
    fixture.detectChanges();
    expect(live.textContent).toBe('');
    await settle();
    fixture.detectChanges();
    expect(live.textContent).toBe(
      'This request has changed. Open the current request.',
    );
  });

  it('forwards +N to lanes while leaving lane choice alone and sizes by density', () => {
    const fixture = mount();
    const lanes = jest.fn();
    fixture.componentInstance.lanesRequested.subscribe(lanes);
    expect((fixture.nativeElement as HTMLElement).style.height).toBe(
      `${COMPACT_RAIL_CARD_HEIGHT.comfortable}px`,
    );
    fixture.componentRef.setInput('density', 'dense');
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).style.height).toBe(
      `${COMPACT_RAIL_CARD_HEIGHT.dense}px`,
    );
    (fixture.nativeElement as HTMLElement)
      .querySelectorAll('button')[2]
      .click();
    expect(lanes).toHaveBeenCalledWith('a');
    expect(open).not.toHaveBeenCalled();
  });

  it('marks the host as a rail row wrapper and leaves its role to the treeitem', () => {
    const fixture = mount();
    const host = fixture.nativeElement as HTMLElement;
    expect(host.hasAttribute('role')).toBe(false);
    expect(host.hasAttribute('data-rail-row')).toBe(true);
    expect(host.classList.contains('cursor-pointer')).toBe(true);
    expect(host.querySelector('button.rc-select')).not.toBeNull();
  });

  it('shows the voice mark on the collapsed card of the owner only', async () => {
    const fixture = mount();
    const host = fixture.nativeElement as HTMLElement;
    const voice = TestBed.inject(VoiceOwnerService);
    const controls = { toggleMute: jest.fn(), release: async () => undefined };
    const visibleMark = () =>
      host.querySelector('.rail-collapsed ptah-session-voice-mark');
    expect(visibleMark()).toBeNull();
    await voice.claim('chat', fixture.componentInstance.tabId(), controls);
    fixture.detectChanges();
    fixture.componentRef.setInput('collapsed', true);
    fixture.detectChanges();
    const button = host.querySelector('.rail-collapsed');
    expect(button?.querySelector('ptah-session-voice-mark')).not.toBeNull();
    expect(button?.querySelector('.rounded-full')).not.toBeNull();
    expect(button?.getAttribute('aria-label')).toContain(
      'Live voice — listening',
    );
    await voice.claim('chat', 'another-tab', controls);
    fixture.detectChanges();
    expect(button?.querySelector('ptah-session-voice-mark')).toBeNull();
    expect(button?.getAttribute('aria-label')).not.toContain('Live voice');
  });

  it('gives the collapsed button a paint-only hover and keeps its 56px height', () => {
    const fixture = mount();
    fixture.componentRef.setInput('collapsed', true);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const collapsed = host.querySelector<HTMLButtonElement>(
      'button.rail-collapsed',
    );
    expect(collapsed?.classList.contains('h-14')).toBe(true);
    expect(host.style.height).toBe('56px');
    const rules = hoverRules();
    expect(rules.map((rule) => rule.selector)).toEqual([
      '.rail-collapsed:hover',
    ]);
    for (const rule of rules) {
      for (const prop of rule.props) expect(PAINT_ONLY).toContain(prop);
    }
    collapsed?.click();
    expect(focusTile).toHaveBeenCalledTimes(1);
    expect(focusTile).toHaveBeenCalledWith('a');
  });

  it('announces focus on a collapsed card only when focused', () => {
    const fixture = mount();
    fixture.componentRef.setInput('collapsed', true);
    fixture.detectChanges();
    const button = fixture.nativeElement.querySelector(
      'button.rail-collapsed',
    ) as HTMLButtonElement;
    expect(button.getAttribute('aria-label')).not.toContain('in focus');
    fixture.componentRef.setInput('focused', true);
    fixture.componentRef.setInput('tabStop', true);
    fixture.detectChanges();
    expect(button.getAttribute('aria-label')).toContain('in focus');
  });

  it('focuses the enclosing treeitem in both rail widths', () => {
    const fixture = mount();
    const host = fixture.nativeElement as HTMLElement;
    const row = wrapInTreeitem(fixture);
    focusRailRow(host);
    expect(document.activeElement).toBe(row);
    fixture.componentRef.setInput('collapsed', true);
    fixture.detectChanges();
    trigger(host).focus();
    focusRailRow(host);
    expect(document.activeElement).toBe(row);
  });

  it('forwards tree relation, name and tint to both compact session producers', () => {
    const fixture = mount();
    const relation = {
      level: 2,
      total: 0,
      totalRunning: 0,
      board: null,
      missingParentLabel: null,
      parentTitle: 'Parent',
    };
    fixture.componentRef.setInput('relation', relation);
    fixture.componentRef.setInput('nameId', 'row-name');
    fixture.componentRef.setInput('tintParentId', 'parent');
    fixture.componentRef.setInput('rowFocused', true);
    for (const collapsed of [false, true]) {
      fixture.componentRef.setInput('collapsed', collapsed);
      fixture.detectChanges();
      const producer = fixture.debugElement.children[0]
        .componentInstance as CardStub;
      expect(producer.railRelation()).toBe(relation);
      expect(producer.railNameId()).toBe('row-name');
      expect(producer.railTintParentId()).toBe('parent');
      expect(producer.railRowFocused()).toBe(true);
    }
  });

  it('keeps the state producer mounted while collapsed and updates the dot', () => {
    const fixture = mount();
    fixture.componentRef.setInput('collapsed', true);
    fixture.detectChanges();
    const emitted = jest.fn();
    fixture.componentInstance.railState.subscribe(emitted);
    const card = fixture.nativeElement.querySelector(
      'ptah-compact-session-card',
    ) as HTMLElement;
    expect(card.style.display).toBe('none');
    tabState.set('needs');
    fixture.detectChanges();
    expect(emitted).toHaveBeenCalledWith('needs');
    fixture.componentRef.setInput('state', 'needs');
    fixture.detectChanges();
    expect(fixture.nativeElement.getAttribute('data-state')).toBe('needs');
    expect(
      fixture.nativeElement.querySelector('button span')?.getAttribute('style'),
    ).toContain('var(--rail-state-ink)');
  });
  const trigger = (host: HTMLElement) =>
    host.querySelector<HTMLButtonElement>(
      'button[aria-label="Session actions"][aria-haspopup="menu"]',
    ) as HTMLButtonElement;
  const overlay = (): HTMLElement =>
    TestBed.inject(OverlayContainer).getContainerElement();
  const query = <T extends Element = HTMLElement>(
    host: HTMLElement,
    selector: string,
  ): T | null =>
    host.querySelector<T>(selector) ?? overlay().querySelector<T>(selector);
  const queryAll = <T extends Element = HTMLElement>(
    host: HTMLElement,
    selector: string,
  ): T[] => [
    ...host.querySelectorAll<T>(selector),
    ...overlay().querySelectorAll<T>(selector),
  ];
  const item = (host: HTMLElement, action: string) =>
    query<HTMLButtonElement>(
      host,
      `[data-action="${action}"]`,
    ) as HTMLButtonElement;
  const settle = () => new Promise((resolve) => setTimeout(resolve));

  async function openMenu(fixture: ReturnType<typeof mount>) {
    const host = fixture.nativeElement as HTMLElement;
    trigger(host).focus();
    trigger(host).click();
    fixture.detectChanges();
    await settle();
    fixture.detectChanges();
    expect(query(host, '[role="menu"]')).not.toBeNull();
    return host;
  }

  it('shows Rename but no Delete or Organize on hosts without organization', async () => {
    const fixture = mount();
    const host = await openMenu(fixture);
    expect(item(host, 'rename').textContent).toContain('Rename');
    expect(item(host, 'rename').getAttribute('aria-haspopup')).toBe('dialog');
    expect(query(host, '[data-action="organize"]')).toBeNull();
    expect(query(host, '[data-action="delete"]')).toBeNull();
    expect(
      [...queryAll(host, '[role="menuitem"]')].map((node) =>
        node.getAttribute('data-action'),
      ),
    ).toEqual([
      'open-beside',
      'rename',
      'move-up',
      'move-down',
      'toggle-view',
      'hand-off',
      'close-session',
    ]);
  });

  it('drops Move up and Move down, and their keys, while the rail is not in manual order', async () => {
    const fixture = mount();
    fixture.componentRef.setInput('reorderable', false);
    fixture.componentRef.setInput('canMoveUp', true);
    fixture.componentRef.setInput('canMoveDown', true);
    fixture.detectChanges();
    const up = jest.fn();
    fixture.componentInstance.moveUpRequested.subscribe(up);
    const row = wrapInTreeitem(fixture);
    expect(
      keydown(row, 'ArrowUp', { altKey: true, shiftKey: true })
        .defaultPrevented,
    ).toBe(false);
    fixture.componentInstance.moveUp();
    expect(up).not.toHaveBeenCalled();
    const host = await openMenu(fixture);
    expect(
      [...queryAll(host, '[role="menuitem"]')].map((node) =>
        node.getAttribute('data-action'),
      ),
    ).toEqual([
      'open-beside',
      'rename',
      'toggle-view',
      'hand-off',
      'close-session',
    ]);
  });

  it('keeps draft Rename and Organize focusable with the save reason', async () => {
    persisted = false;
    available.set(true);
    const fixture = mount();
    const host = await openMenu(fixture);
    for (const action of ['rename', 'organize']) {
      expect(item(host, action).getAttribute('aria-disabled')).toBe('true');
      expect(item(host, action).textContent).toContain(
        'Send a first message to save this session.',
      );
      item(host, action).click();
    }
    expect(query(host, '[role="menu"]')).not.toBeNull();
    expect(organizeOpen).not.toHaveBeenCalled();
    expect(openForSession).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'disables Rename on a bot card and names the reason (session saved: %s)',
    async (saved) => {
      persisted = saved;
      available.set(true);
      tabOrigins = {
        bot: {
          botId: 'bot-1',
          botName: 'Alpha',
          workspaceRoot: '/repo',
          conversationId: 'conversation-1',
        },
      };
      const fixture = mount();
      const host = await openMenu(fixture);
      const action = item(host, 'rename');
      expect(action.getAttribute('aria-disabled')).toBe('true');
      expect(action.textContent).toContain(
        'A bot chat has the name of its bot.',
      );
      // Only the label is dimmed: the reason has to stay readable.
      expect(action.querySelector('.opacity-60')?.textContent).toBe('Rename');
      action.click();
      fixture.detectChanges();
      expect(query(host, '[role="menu"]')).not.toBeNull();
      expect(query(host, 'input[aria-label="Session name"]')).toBeNull();
      expect(item(host, 'organize').getAttribute('aria-disabled')).toBe(
        saved ? null : 'true',
      );
    },
  );

  it('opens Rename after the menu closes, saves on Enter, and restores trigger focus', async () => {
    const fixture = mount();
    const host = await openMenu(fixture);
    item(host, 'rename').click();
    fixture.detectChanges();
    expect(query(host, '[role="menu"]')).toBeNull();
    await settle();
    fixture.detectChanges();
    await settle();
    fixture.detectChanges();
    const input = query<HTMLInputElement>(
      host,
      'input[aria-label="Session name"]',
    )!;
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);
    input.value = 'Renamed';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    keydown(input, 'Enter');
    await settle();
    fixture.detectChanges();
    expect(rename).toHaveBeenCalledWith(sessionId, 'Alpha', 'Renamed');
    expect(query(host, '[role="dialog"]')).toBeNull();
    await settle();
    expect(document.activeElement).toBe(trigger(host));
  });

  it('cancels Rename on Escape without saving', async () => {
    const fixture = mount();
    const host = await openMenu(fixture);
    item(host, 'rename').click();
    fixture.detectChanges();
    await settle();
    fixture.detectChanges();
    await settle();
    fixture.detectChanges();
    const input = query<HTMLInputElement>(
      host,
      'input[aria-label="Session name"]',
    )!;
    keydown(input, 'Escape');
    fixture.detectChanges();
    await settle();
    expect(rename).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger(host));
  });

  it('cycles Tab inside Rename and ignores composition Enter', async () => {
    const fixture = mount();
    const host = await openMenu(fixture);
    item(host, 'rename').click();
    fixture.detectChanges();
    await settle();
    fixture.detectChanges();
    await settle();
    fixture.detectChanges();
    const input = query<HTMLInputElement>(host, '[role="dialog"] input')!;
    const buttons = queryAll<HTMLButtonElement>(host, '[role="dialog"] button');
    input.focus();
    expect(keydown(input, 'Tab', { shiftKey: true }).defaultPrevented).toBe(
      true,
    );
    expect(document.activeElement).toBe(buttons[1]);
    expect(keydown(buttons[1], 'Tab').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input);
    document.body.focus();
    input.blur();
    expect(keydown(document.body, 'Tab').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input);
    input.blur();
    expect(
      keydown(document.body, 'Tab', { shiftKey: true }).defaultPrevented,
    ).toBe(true);
    expect(document.activeElement).toBe(buttons[1]);
    keydown(input, 'Enter', { isComposing: true });
    const sessions = TestBed.inject(CanvasRailRenameSessions);
    input.dispatchEvent(new Event('compositionstart', { bubbles: true }));
    expect(sessions.composing()).toEqual(new Set(['a']));
    keydown(input, 'Enter');
    expect(rename).not.toHaveBeenCalled();
    input.dispatchEvent(new Event('compositionend', { bubbles: true }));
    expect(sessions.composing().size).toBe(0);
  });

  it('uses the specified Rename geometry and a single input focus treatment', async () => {
    const fixture = mount();
    const host = await openMenu(fixture);
    item(host, 'rename').click();
    fixture.detectChanges();
    await settle();
    fixture.detectChanges();
    await settle();
    fixture.detectChanges();
    const panel = query(host, '[role="dialog"]')!;
    expect(panel.classList).toContain('w-72');
    // FU-12: never wider than the viewport minus the 8 px shift padding per side,
    // and placed below the trigger so shift can move it along x into view.
    expect(panel.classList).toContain('max-w-[calc(100vw-1rem)]');
    expect(panel.classList).toContain('p-4');
    const renamePopover = fixture.debugElement
      .queryAll(By.directive(NativePopoverComponent))
      .map((node) => node.componentInstance as NativePopoverComponent)
      .find((popover) => popover.isOpen());
    expect(renamePopover?.panel()?.nativeElement.classList).toContain('p-0');
    expect(renamePopover?.placement()).toBe('bottom-end');
    expect(panel.querySelector('h3')?.classList).toContain(
      'text-base-content-muted',
    );
    // ptahInput owner provides the form control styling.
    const input = panel.querySelector('input');
    expect(input?.hasAttribute('ptahInput')).toBe(true);
    expect(input?.classList).toContain('input-sm');
    // Directive adds base input class and size class; no custom focus borders.
    expect(input?.classList).toContain('input');
    const inputClasses = [...(input?.classList ?? [])];
    expect(inputClasses.some((name) => name.startsWith('focus:border-'))).toBe(
      false,
    );
    // Equal-width actions: two equal grid columns, not flex-1 (border skew).
    const actionRow = panel.querySelector('button')?.parentElement;
    expect([...(actionRow?.classList ?? [])]).toEqual(
      expect.arrayContaining(['grid', 'grid-cols-2']),
    );
    expect(
      [...panel.querySelectorAll('button')].every(
        (button) =>
          button.classList.contains('w-full') &&
          !button.classList.contains('flex-1'),
      ),
    ).toBe(true);
  });

  it('raises the actions cell above later page content only while a panel is open', async () => {
    const fixture = mount();
    const host = fixture.nativeElement as HTMLElement;
    const cell = () => host.querySelector('[data-rail-actions]') as HTMLElement;
    expect(cell().classList).toContain('z-10');
    expect(cell().classList).not.toContain('z-50');
    await openMenu(fixture);
    expect(cell().classList).toContain('z-50');
    expect(cell().classList).not.toContain('z-10');
    item(host, 'rename').click();
    fixture.detectChanges();
    await settle();
    fixture.detectChanges();
    await settle();
    fixture.detectChanges();
    expect(query(host, '[role="dialog"]')).not.toBeNull();
    expect(cell().classList).toContain('z-50');
    queryAll<HTMLButtonElement>(host, '[role="dialog"] button')[0].click();
    fixture.detectChanges();
    expect(cell().classList).toContain('z-10');
    expect(cell().classList).not.toContain('z-50');
  });

  describe('Rename in flight (M4, D74)', () => {
    let resolveRename: (result: string) => void = () => undefined;

    beforeEach(() => {
      rename.mockImplementation(
        () =>
          new Promise<string>((resolve) => {
            resolveRename = resolve;
          }),
      );
    });
    afterEach(() => rename.mockResolvedValue('renamed'));

    async function openRename(fixture: ReturnType<typeof mount>) {
      const host = await openMenu(fixture);
      item(host, 'rename').click();
      fixture.detectChanges();
      await settle();
      fixture.detectChanges();
      await settle();
      fixture.detectChanges();
      const input = query<HTMLInputElement>(
        host,
        'input[aria-label="Session name"]',
      )!;
      expect(document.activeElement).toBe(input);
      input.value = 'Renamed';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return { host, input };
    }
    const saveButton = (host: HTMLElement) =>
      [...queryAll<HTMLButtonElement>(host, '[role="dialog"] button')].find(
        (button) => button.textContent?.trim() === 'Save',
      ) as HTMLButtonElement;
    const cancelButton = (host: HTMLElement) =>
      [...queryAll<HTMLButtonElement>(host, '[role="dialog"] button')].find(
        (button) => button.textContent?.trim() === 'Cancel',
      ) as HTMLButtonElement;

    async function finish(fixture: ReturnType<typeof mount>) {
      resolveRename('renamed');
      await settle();
      fixture.detectChanges();
      await settle();
    }

    it('sends one rename for two Enters before it resolves', async () => {
      const fixture = mount();
      const { input } = await openRename(fixture);
      keydown(input, 'Enter');
      keydown(input, 'Enter');
      expect(rename).toHaveBeenCalledTimes(1);
      await finish(fixture);
      expect(rename).toHaveBeenCalledTimes(1);
    });

    it('sends one rename for Enter then Save', async () => {
      const fixture = mount();
      const { host, input } = await openRename(fixture);
      const save = saveButton(host);
      keydown(input, 'Enter');
      save.click();
      expect(rename).toHaveBeenCalledTimes(1);
      expect(rename).toHaveBeenCalledWith(sessionId, 'Alpha', 'Renamed');
      await finish(fixture);
    });

    it('makes the field read-only and disables Save while pending', async () => {
      const fixture = mount();
      const { host, input } = await openRename(fixture);
      expect(input.readOnly).toBe(false);
      expect(saveButton(host).disabled).toBe(false);
      keydown(input, 'Enter');
      fixture.detectChanges();
      expect(input.readOnly).toBe(true);
      expect(saveButton(host).disabled).toBe(true);
      // Cancel stays available.
      expect(cancelButton(host).disabled).toBe(false);
      await finish(fixture);
    });

    it('closes the popover and focuses the trigger once the rename resolves', async () => {
      const fixture = mount();
      const { host, input } = await openRename(fixture);
      keydown(input, 'Enter');
      fixture.detectChanges();
      await settle();
      expect(query(host, '[role="dialog"]')).not.toBeNull();
      await finish(fixture);
      expect(query(host, '[role="dialog"]')).toBeNull();
      expect(document.activeElement).toBe(trigger(host));
    });

    it('does not move focus when the rename resolves after a Cancel', async () => {
      const fixture = mount();
      const { host, input } = await openRename(fixture);
      keydown(input, 'Enter');
      cancelButton(host).click();
      fixture.detectChanges();
      await settle();
      expect(query(host, '[role="dialog"]')).toBeNull();
      const elsewhere = document.createElement('button');
      document.body.appendChild(elsewhere);
      elsewhere.focus();

      await finish(fixture);

      expect(document.activeElement).toBe(elsewhere);
      elsewhere.remove();
    });

    it('keeps a reopened Rename focused when the previous request fails', async () => {
      const fixture = mount();
      const first = await openRename(fixture);
      keydown(first.input, 'Enter');
      cancelButton(first.host).click();
      fixture.detectChanges();
      await settle();
      const second = await openRename(fixture);
      resolveRename('failed');
      await settle();
      fixture.detectChanges();
      expect(query(second.host, '[role="dialog"]')).not.toBeNull();
      expect(document.activeElement).toBe(second.input);
      expect(fixture.componentInstance.renaming()).toBe(false);
      expect(fixture.componentInstance.renameError()).toBe('');
    });

    it('keeps a failed rename draft and announces its inline error', async () => {
      const fixture = mount();
      const { host, input } = await openRename(fixture);
      const live = host.querySelector<HTMLElement>('[aria-live="polite"]')!;
      keydown(input, 'Enter');
      resolveRename('failed');
      await Promise.resolve();
      fixture.detectChanges();
      expect(live.textContent).toBe('');
      await settle();
      fixture.detectChanges();
      expect(query(host, '[role="dialog"]')).not.toBeNull();
      expect(input.value).toBe('Renamed');
      expect(input.getAttribute('aria-describedby')).toBe(
        'rail-rename-error-a',
      );
      expect(query(host, '#rail-rename-error-a')?.textContent?.trim()).toBe(
        "Couldn't rename. Try again.",
      );
      expect(live.textContent).toBe("Couldn't rename. Try again.");
      keydown(input, 'Enter');
      resolveRename('failed');
      await Promise.resolve();
      fixture.detectChanges();
      expect(live.textContent).toBe('');
      await settle();
      fixture.detectChanges();
      expect(live.textContent).toBe("Couldn't rename. Try again.");
      input.value = 'New draft';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      fixture.detectChanges();
      expect(fixture.componentInstance.renameError()).toBe('');
      expect(input.getAttribute('aria-describedby')).toBeNull();
    });

    it('returns focus to the input after Save fails in the current Rename dialog', async () => {
      const fixture = mount();
      const { host, input } = await openRename(fixture);
      const save = saveButton(host);
      save.focus();
      save.click();
      fixture.detectChanges();
      expect(save.disabled).toBe(true);
      input.blur();
      resolveRename('failed');
      await settle();
      fixture.detectChanges();
      expect(document.activeElement).toBe(input);
      expect(input.value).toBe('Renamed');
    });

    it('lets a second rename through after the first resolves', async () => {
      const fixture = mount();
      const { input } = await openRename(fixture);
      keydown(input, 'Enter');
      await finish(fixture);
      expect(rename).toHaveBeenCalledTimes(1);

      const again = await openRename(fixture);
      expect(again.input.readOnly).toBe(false);
      keydown(again.input, 'Enter');
      expect(rename).toHaveBeenCalledTimes(2);
      await finish(fixture);
    });
  });

  it('reopens a remounted Rename with the stored draft and caret at the end', async () => {
    rename.mockImplementationOnce(
      () => new Promise<'renamed'>(() => undefined),
    );
    const first = mount();
    const host = await openMenu(first);
    item(host, 'rename').click();
    first.detectChanges();
    await settle();
    first.detectChanges();

    const originalInput = query<HTMLInputElement>(
      host,
      '[role="dialog"] input',
    );
    if (!originalInput)
      throw new Error('Rename should open before remounting the card');
    expect(originalInput.selectionStart).toBe(0);
    expect(originalInput.selectionEnd).toBe(originalInput.value.length);
    originalInput.value = 'Saved draft';
    originalInput.dispatchEvent(new Event('input', { bubbles: true }));
    keydown(originalInput, 'Enter');
    expect(rename).toHaveBeenCalledWith(sessionId, 'Alpha', 'Saved draft');
    first.destroy();

    const fixture = mount();
    await settle();
    fixture.detectChanges();
    const input = query<HTMLInputElement>(
      fixture.nativeElement,
      '[role="dialog"] input',
    );
    if (!input)
      throw new Error('Rename should reopen after remounting the card');
    expect(input.value).toBe('Saved draft');
    expect(input.readOnly).toBe(true);
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(input.value.length);
    expect(input.selectionEnd).toBe(input.value.length);
    keydown(input, 'Enter');
    expect(rename).toHaveBeenCalledTimes(1);
  });

  it('opens Organize for a loaded row and restores the menu trigger after editor close render (D30)', async () => {
    available.set(true);
    loaded = true;
    const fixture = mount();
    const host = await openMenu(fixture);
    expect(item(host, 'organize').getAttribute('aria-haspopup')).toBe('dialog');
    item(host, 'organize').click();
    fixture.detectChanges();
    expect(organizeOpen).toHaveBeenCalledWith(sessionId, expect.any(Function));
    expect(openForSession).not.toHaveBeenCalled();
    const editorClose = document.createElement('button');
    host.append(editorClose);
    editorClose.focus();
    TestBed.inject(SessionOrganizerService).close();
    editorClose.focus();
    fixture.detectChanges();
    await settle();
    expect(document.activeElement).toBe(trigger(host));
    editorClose.remove();
  });

  it('falls back to the treeitem when Organize closes after its trigger disconnects', async () => {
    available.set(true);
    loaded = true;
    const fixture = mount();
    const row = wrapInTreeitem(fixture);
    const host = await openMenu(fixture);
    item(host, 'organize').click();
    fixture.detectChanges();
    trigger(host).remove();
    TestBed.inject(SessionOrganizerService).close();
    fixture.detectChanges();
    await settle();
    expect(document.activeElement).toBe(row);
  });

  it('loads an excluded persisted card and announces only a failed read', async () => {
    available.set(true);
    openForSession.mockResolvedValueOnce('failed');
    const fixture = mount();
    const host = await openMenu(fixture);
    const live = host.querySelector<HTMLElement>('[aria-live="polite"]')!;
    item(host, 'organize').click();
    await settle();
    await settle();
    fixture.detectChanges();
    expect(openForSession).toHaveBeenCalledWith(
      sessionId,
      'Alpha',
      expect.any(Function),
    );
    expect(live.textContent).toBe(
      "Could not load this session's organization.",
    );
    openForSession.mockResolvedValueOnce('failed');
    await openMenu(fixture);
    item(host, 'organize').click();
    fixture.detectChanges();
    expect(live.textContent).toBe('');
    await settle();
    await settle();
    fixture.detectChanges();
    expect(live.textContent).toBe(
      "Could not load this session's organization.",
    );
  });

  it.each(['cancelled', 'unavailable'])(
    'does not announce or move focus for %s Organize result',
    async (result) => {
      available.set(true);
      openForSession.mockResolvedValueOnce(result);
      const fixture = mount();
      const host = await openMenu(fixture);
      item(host, 'organize').click();
      const focusedAfterClick = document.activeElement;
      await settle();
      fixture.detectChanges();
      expect(fixture.componentInstance.announcement()).toBe('');
      expect(document.activeElement).toBe(focusedAfterClick);
    },
  );

  function keydown(
    target: Element,
    key: string,
    init: KeyboardEventInit = {},
  ): KeyboardEvent {
    const event = new KeyboardEvent('keydown', {
      key,
      bubbles: true,
      cancelable: true,
      ...init,
    });
    target.dispatchEvent(event);
    return event;
  }

  it('emits the tab id from Open beside, Move up and Move down (payload forwarding, card side)', async () => {
    const fixture = mount();
    fixture.componentRef.setInput('canMoveUp', true);
    fixture.componentRef.setInput('canMoveDown', true);
    fixture.detectChanges();
    const card = fixture.componentInstance;
    const beside = jest.fn();
    const up = jest.fn();
    const down = jest.fn();
    card.openBesideRequested.subscribe(beside);
    card.moveUpRequested.subscribe(up);
    card.moveDownRequested.subscribe(down);
    for (const [action, spy] of [
      ['open-beside', beside],
      ['move-up', up],
      ['move-down', down],
    ] as const) {
      const host = await openMenu(fixture);
      expect(trigger(host).getAttribute('aria-expanded')).toBe('true');
      item(host, action).click();
      fixture.detectChanges();
      expect(spy).toHaveBeenCalledWith('a');
      expect(query(host, '[role="menu"]')).toBeNull();
      expect(document.activeElement).toBe(trigger(host));
    }
    expect([beside, up, down].map((spy) => spy.mock.calls.length)).toEqual([
      1, 1, 1,
    ]);
    expect(focusTile).not.toHaveBeenCalled();
  });

  it.each([SPLIT_NEEDS_TWO_SESSIONS_REASON, SPLIT_ALREADY_FOCUSED_REASON])(
    'shows the disabled reason "%s" and does not emit Open beside',
    async (reason) => {
      expect([
        'Open another session first to split',
        'This session is already in the focused pane',
      ]).toContain(reason);
      const fixture = mount();
      fixture.componentRef.setInput('splitDisabledReason', reason);
      fixture.detectChanges();
      const beside = jest.fn();
      fixture.componentInstance.openBesideRequested.subscribe(beside);
      const host = await openMenu(fixture);
      const openBeside = item(host, 'open-beside');
      expect(openBeside.getAttribute('role')).toBe('menuitem');
      expect(openBeside.getAttribute('aria-disabled')).toBe('true');
      const describedBy = openBeside.getAttribute('aria-describedby');
      expect(query(host, `[id="${describedBy}"]`)?.textContent?.trim()).toBe(
        reason,
      );
      expect(openBeside.textContent).toContain(reason);
      expect(
        openBeside.querySelector('span[aria-hidden="true"]')?.classList,
      ).toContain('truncate');
      expect(
        openBeside
          .querySelector('span[aria-hidden="true"]')
          ?.getAttribute('title'),
      ).toBe(reason);
      openBeside.click();
      fixture.detectChanges();
      expect(beside).not.toHaveBeenCalled();
      expect(query(host, '[role="menu"]')).not.toBeNull();
    },
  );

  it.each([
    ['group', 'first in group', 'last in group'],
    ['parent', 'first under parent', 'last under parent'],
  ])(
    'names the disabled move boundaries in %s scope',
    async (scope, first, last) => {
      const fixture = mount();
      fixture.componentRef.setInput('moveScope', scope);
      const host = await openMenu(fixture);
      for (const [action, label] of [
        ['move-up', `Move up — ${first}`],
        ['move-down', `Move down — ${last}`],
      ]) {
        const button = item(host, action);
        expect(button.getAttribute('aria-label')).toBe(label);
        expect(button.title).toBe(label);
        expect(button.getAttribute('aria-disabled')).toBe('true');
        expect(button.tabIndex).toBe(0);
      }
    },
  );

  it.each([
    ['comfortable', false, 1, 'session'],
    ['dense', false, 2, 'sessions'],
    ['comfortable', true, 2, 'sessions'],
  ])(
    'shows Clear finished in the %s menu (collapsed %s) and emits the tab id',
    async (density, collapsed, count, noun) => {
      const fixture = mount();
      const row = wrapInTreeitem(fixture);
      fixture.componentRef.setInput('density', density);
      fixture.componentRef.setInput('collapsed', collapsed);
      fixture.componentRef.setInput('tabStop', true);
      fixture.componentRef.setInput('clearFinishedCount', count);
      fixture.detectChanges();
      const clear = jest.fn();
      fixture.componentInstance.clearFinishedRequested.subscribe(clear);
      row.focus();
      expect(document.activeElement).toBe(row);
      const host = fixture.nativeElement as HTMLElement;
      expect(trigger(host).tabIndex).toBe(0);
      trigger(host).focus();
      await openMenu(fixture);
      const button = item(host, 'clear-finished');
      expect(button.textContent?.trim()).toBe(`Clear finished (${count})`);
      expect(button.title).toBe(
        `Close the ${count} finished child ${noun} of this session`,
      );
      expect(button.getAttribute('aria-haspopup')).toBe('dialog');
      expect(button.nextElementSibling).toBe(item(host, 'close-session'));
      keydown(document.activeElement as HTMLElement, 'End');
      expect(document.activeElement).toBe(item(host, 'close-session'));
      keydown(document.activeElement as HTMLElement, 'ArrowUp');
      expect(document.activeElement).toBe(button);
      button.click();
      expect(clear).toHaveBeenCalledWith('a');
    },
  );

  it('omits Clear finished with zero candidates', async () => {
    const host = await openMenu(mount());
    expect(query(host, '[data-action="clear-finished"]')).toBeNull();
  });

  const menuLabels = (host: HTMLElement) =>
    Array.from(
      queryAll(
        host,
        '[role="menu"] [role="menuitem"], [role="menu"] [role="separator"]',
      ),
    ).map((element) =>
      element.getAttribute('role') === 'separator'
        ? '---'
        : (
            element.querySelector('span')?.textContent ?? element.textContent
          )?.trim(),
    );

  it('lists the session actions in order, with Stop only while this session runs', async () => {
    const fixture = mount();
    let host = await openMenu(fixture);
    expect(menuLabels(host)).toEqual([
      'Open beside',
      'Rename',
      '---',
      'Move up',
      'Move down',
      '---',
      'Switch to compact view',
      'Hand off session to…',
      '---',
      'Close session',
    ]);
    expect(
      query(host, 'ptah-send-to-messaging')?.getAttribute('data-tab-id'),
    ).toBe('a');
    fixture.componentInstance.closeMenu();
    fixture.detectChanges();
    running.set(true);
    viewMode.set('compact');
    host = await openMenu(fixture);
    expect(menuLabels(host)).toEqual([
      'Open beside',
      'Rename',
      '---',
      'Move up',
      'Move down',
      '---',
      'Switch to full view',
      'Hand off session to…',
      'Stop session',
      '---',
      'Close session',
    ]);
  });

  it("applies view toggle, Stop and Close to this card's tab and returns focus to the trigger", async () => {
    const fixture = mount();
    const closed = jest.fn();
    fixture.componentInstance.closeRequested.subscribe(closed);
    let host = await openMenu(fixture);
    item(host, 'toggle-view').click();
    fixture.detectChanges();
    expect(toggleTabViewMode).toHaveBeenCalledWith('a');
    expect(query(host, '[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(trigger(host));
    // Another tile is active: Stop focuses this card's tile before aborting.
    running.set(true);
    activeTabId.set('b');
    host = await openMenu(fixture);
    item(host, 'stop').click();
    fixture.detectChanges();
    await settle();
    expect(focusTile).toHaveBeenCalledWith('a');
    expect(abortWithConfirmation).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(trigger(host));
    host = await openMenu(fixture);
    item(host, 'close-session').click();
    fixture.detectChanges();
    expect(closed).toHaveBeenCalledWith('a');
    expect(query(host, '[role="menu"]')).toBeNull();
  });

  it('logs and announces a failed Stop instead of leaving the rejection unhandled', async () => {
    running.set(true);
    const failure = new Error('abort failed');
    abortWithConfirmation.mockRejectedValueOnce(failure);
    const fixture = mount();
    await expect(fixture.componentInstance.stop()).resolves.toBeUndefined();
    expect(focusTile).not.toHaveBeenCalled();
    expect(logError).toHaveBeenCalledWith(
      'CanvasRailCard',
      'Could not stop session',
      failure,
    );
    await settle();
    fixture.detectChanges();
    expect(fixture.componentInstance.announcement()).toBe(
      'Could not stop this session.',
    );
    const live = (fixture.nativeElement as HTMLElement).querySelector(
      '[aria-live="polite"]',
    );
    expect(live?.textContent).toContain('Could not stop this session.');
  });

  it('Close session by keyboard leaves focus on the trigger, so the board can move it to a neighbour', async () => {
    const fixture = mount();
    const host = await openMenu(fixture);
    item(host, 'close-session').dispatchEvent(
      new MouseEvent('click', { bubbles: true, detail: 0 }),
    );
    fixture.detectChanges();
    expect(document.activeElement).toBe(trigger(host));
  });

  it('Close session by pointer returns focus to where it was before the menu opened (the composer)', async () => {
    const composer = document.createElement('textarea');
    document.body.appendChild(composer);
    const fixture = mount();
    // As in the app, one tick renders the card (the popover's own focus return) before after-render hooks.
    TestBed.inject(ApplicationRef).attachView(fixture.componentRef.hostView);
    const closed = jest.fn();
    fixture.componentInstance.closeRequested.subscribe(closed);
    const host = fixture.nativeElement as HTMLElement;
    composer.focus();
    // A press runs before the trigger takes focus; the click then opens the menu.
    trigger(host).dispatchEvent(new Event('pointerdown', { bubbles: true }));
    trigger(host).focus();
    trigger(host).dispatchEvent(
      new MouseEvent('click', { bubbles: true, detail: 1 }),
    );
    fixture.detectChanges();
    await settle();
    fixture.detectChanges();
    item(host, 'close-session').dispatchEvent(
      new MouseEvent('click', { bubbles: true, detail: 1 }),
    );
    TestBed.tick();
    expect(closed).toHaveBeenCalledWith('a');
    expect(document.activeElement).toBe(composer);
    // A keyboard reopen forgets the earlier press: a later pointer close keeps the trigger.
    trigger(host).focus();
    trigger(host).dispatchEvent(
      new MouseEvent('click', { bubbles: true, detail: 0 }),
    );
    fixture.detectChanges();
    await settle();
    fixture.detectChanges();
    item(host, 'close-session').dispatchEvent(
      new MouseEvent('click', { bubbles: true, detail: 1 }),
    );
    TestBed.tick();
    expect(document.activeElement).toBe(trigger(host));
    composer.remove();
  });

  it('leaves arrow keys inside the nested Hand off picker to the picker', async () => {
    const fixture = mount();
    const host = await openMenu(fixture);
    const listbox = document.createElement('div');
    listbox.setAttribute('role', 'listbox');
    const option = document.createElement('button');
    listbox.appendChild(option);
    query(host, '[role="menu"]')!.appendChild(listbox);
    option.focus();
    const event = keydown(option, 'ArrowDown');
    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(option);
  });

  it('enables Open beside without a reason (a stale id is never a disabled reason)', async () => {
    const fixture = mount();
    const host = await openMenu(fixture);
    const openBeside = item(host, 'open-beside');
    expect(openBeside.getAttribute('aria-disabled')).toBeNull();
    expect(openBeside.getAttribute('aria-describedby')).toBeNull();
  });

  it('does not select the session from a trigger, menu or backdrop click', async () => {
    const fixture = mount();
    const host = fixture.nativeElement as HTMLElement;
    expect(trigger(host).closest('ptah-compact-session-card')).toBeNull();
    expect(trigger(host).closest('.rc-select, .rc-lane-overflow')).toBeNull();
    host
      .querySelector('[data-rail-actions]')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await openMenu(fixture);
    query(host, '[role="menu"]')?.dispatchEvent(
      new MouseEvent('click', { bubbles: true }),
    );
    item(host, 'move-up').click();
    expect(focusTile).not.toHaveBeenCalled();
    overlay()
      .querySelector('.cdk-overlay-backdrop')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    fixture.detectChanges();
    expect(query(host, '[role="menu"]')).toBeNull();
    expect(focusTile).not.toHaveBeenCalled();
  });

  it('closes the menu on Escape and returns focus to the trigger', async () => {
    const fixture = mount();
    fixture.componentRef.setInput('canMoveDown', true);
    fixture.detectChanges();
    const host = await openMenu(fixture);
    expect(document.activeElement).toBe(item(host, 'open-beside'));
    keydown(item(host, 'open-beside'), 'ArrowDown');
    expect(document.activeElement).toBe(item(host, 'rename'));
    const escape = keydown(item(host, 'rename'), 'Escape');
    fixture.detectChanges();
    expect(escape.defaultPrevented).toBe(true);
    expect(query(host, '[role="menu"]')).toBeNull();
    expect(trigger(host).getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger(host));
  });

  it('ignores a late opened after the menu closed (no focus pulled into the menu)', async () => {
    const fixture = mount();
    const host = await openMenu(fixture);
    // Closed in the card, not yet re-rendered: the items are still in the DOM.
    fixture.componentInstance.closeMenu();
    expect(document.activeElement).toBe(trigger(host));
    expect(item(host, 'open-beside')).not.toBeNull();
    fixture.debugElement
      .query(By.directive(NativePopoverComponent))
      .componentInstance.opened.emit();
    expect(document.activeElement).toBe(trigger(host));
  });

  it('puts the collapsed treeitem first and the kebab second in Tab order only on the roving row', () => {
    const fixture = mount();
    const row = wrapInTreeitem(fixture);
    fixture.componentRef.setInput('collapsed', true);
    fixture.componentRef.setInput('focused', true);
    fixture.componentRef.setInput('tabStop', true);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const select = host.querySelector<HTMLButtonElement>(
      'button.rail-collapsed',
    );
    if (!select)
      throw new Error('The collapsed select button should be present');
    const tabbable = () =>
      [row, ...row.querySelectorAll<HTMLElement>('button')].filter(
        (element) =>
          !element.closest('[aria-hidden="true"]') && element.tabIndex === 0,
      );
    expect(tabbable()).toEqual([row, trigger(host)]);
    expect(select.classList.contains('rail-current')).toBe(true);
    expect(select.hasAttribute('aria-current')).toBe(false);
    row.tabIndex = -1;
    fixture.componentRef.setInput('tabStop', false);
    fixture.detectChanges();
    expect(tabbable()).toEqual([]);
    expect(select.tabIndex).toBe(-1);
    expect(trigger(host).tabIndex).toBe(-1);
  });

  it('leaves move shortcuts and Enter to the treeitem controller', () => {
    const fixture = mount();
    const row = wrapInTreeitem(fixture);
    const host = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('canMoveUp', true);
    fixture.componentRef.setInput('canMoveDown', true);
    fixture.detectChanges();
    const move = jest.fn();
    fixture.componentInstance.moveUpRequested.subscribe(move);
    fixture.componentInstance.moveDownRequested.subscribe(move);
    const select = host.querySelector<HTMLElement>('.rc-select');
    if (!select) throw new Error('The rail select button should be present');
    for (const target of [row, host, select, trigger(host)]) {
      expect(
        keydown(target, 'ArrowUp', { altKey: true, shiftKey: true })
          .defaultPrevented,
      ).toBe(false);
      expect(
        keydown(target, 'ArrowDown', { altKey: true, shiftKey: true })
          .defaultPrevented,
      ).toBe(false);
      expect(keydown(target, 'Enter').defaultPrevented).toBe(false);
    }
    expect(move).not.toHaveBeenCalled();
    expect(focusTile).not.toHaveBeenCalled();
  });

  it('leaves plain arrows alone (no move, not prevented)', () => {
    const fixture = mount();
    fixture.componentRef.setInput('canMoveUp', true);
    fixture.componentRef.setInput('canMoveDown', true);
    fixture.detectChanges();
    const up = jest.fn();
    const down = jest.fn();
    fixture.componentInstance.moveUpRequested.subscribe(up);
    fixture.componentInstance.moveDownRequested.subscribe(down);
    const select = (fixture.nativeElement as HTMLElement).querySelector(
      '.rc-select',
    ) as HTMLElement;
    expect(keydown(select, 'ArrowUp').defaultPrevented).toBe(false);
    expect(
      keydown(select, 'ArrowDown', { shiftKey: true }).defaultPrevented,
    ).toBe(false);
    expect(
      keydown(select, 'ArrowDown', { altKey: true }).defaultPrevented,
    ).toBe(false);
    expect(up).not.toHaveBeenCalled();
    expect(down).not.toHaveBeenCalled();
  });

  it('resolves the treeitem name to the collapsed compact rail producer', () => {
    TestBed.overrideComponent(CanvasRailCardComponent, {
      remove: { imports: [CardStub] },
      add: { imports: [RealRailCardHost] },
    });
    const fixture = mount();
    const row = wrapInTreeitem(fixture);
    row.setAttribute('aria-labelledby', 'alpha-row-name');
    fixture.componentRef.setInput('nameId', 'alpha-row-name');
    fixture.componentRef.setInput('relation', {
      level: 2,
      total: 0,
      totalRunning: 0,
      board: null,
      missingParentLabel: null,
      parentTitle: 'Parent',
    });
    fixture.componentRef.setInput('collapsed', true);
    fixture.detectChanges();
    const name = document.getElementById('alpha-row-name');
    expect(
      name?.closest('ptah-compact-session-card')?.getAttribute('aria-hidden'),
    ).toBe('true');
    expect(name?.textContent).toContain('Alpha');
  });

  it('keeps 128/56/56 px heights with a full-width card, the trigger in its corner and +N more still fitting (N6b)', () => {
    expect(COMPACT_RAIL_CARD_HEIGHT).toEqual({ comfortable: 128, dense: 56 });
    // The real chat-ui compact card, not CardStub: its own overflow control.
    TestBed.overrideComponent(CanvasRailCardComponent, {
      remove: { imports: [CardStub] },
      add: { imports: [RealRailCardHost] },
    });
    const fixture = mount();
    fixture.componentRef.setInput('focused', true);
    const host = fixture.nativeElement as HTMLElement;
    // Comfortable renders "+N more" for the lanes beyond the three rows;
    // dense has no rows and renders "+N" for all lanes.
    const expected = { comfortable: '+2 more', dense: '+5' } as const;
    for (const density of ['comfortable', 'dense'] as const) {
      fixture.componentRef.setInput('density', density);
      fixture.detectChanges();
      expect(host.style.height).toBe(`${COMPACT_RAIL_CARD_HEIGHT[density]}px`);
      const card = host.querySelector(
        'ptah-compact-session-card',
      ) as HTMLElement;
      const railCard = card.querySelector('ptah-compact-rail-card');
      expect(railCard?.classList.contains('rc-dense')).toBe(
        density === 'dense',
      );
      // The focused card carries the focused frame (decision row 111).
      expect(railCard?.classList.contains('rc-focused')).toBe(true);
      const corner = host.querySelector('[data-rail-actions]') as HTMLElement;
      // No gutter: the card is the only in-flow child and takes the full li.
      expect(host.classList.contains('flex')).toBe(true);
      expect(host.classList.contains('relative')).toBe(true);
      expect([...card.classList]).toEqual(
        expect.arrayContaining(['flex-1', 'min-w-0']),
      );
      expect(
        [...host.children].filter(
          (child) =>
            !child.classList.contains('absolute') &&
            !child.classList.contains('sr-only'),
        ),
      ).toEqual([card]);
      // The trigger sits in the card frame's top-right corner, 6 px inside it,
      // above the card's content layer, with no width taken from the row.
      expect([...corner.classList]).toEqual(
        expect.arrayContaining(['absolute', 'right-1.5', 'top-1.5', 'z-10']),
      );
      for (const gutterClass of ['w-7', 'w-6', 'shrink-0', 'pt-1']) {
        expect(corner.classList).not.toContain(gutterClass);
      }
      expect(corner.parentElement).toBe(host);
      expect(corner.contains(trigger(host))).toBe(true);
      expect([...trigger(host).classList]).toEqual(
        expect.arrayContaining(['h-6', 'w-6']),
      );
      // Never nested in the select button or any other interactive element,
      // and outside the card's overflow-hidden box, so its ring is not clipped.
      expect(card.contains(trigger(host))).toBe(false);
      expect(
        trigger(host).parentElement?.closest('button, a, [role="button"]'),
      ).toBeNull();
      // The title line under the corner reserves the trigger's width.
      expect(railCard?.classList.contains('rc-corner-reserved')).toBe(true);
      const title = railCard?.querySelector('.rc-body > .rc-title');
      expect(title?.querySelector('.rc-pill')).not.toBeNull();
      // The real overflow control: the lanes button of this density.
      const overflow = [
        ...card.querySelectorAll<HTMLButtonElement>(
          'ptah-compact-rail-meta button',
        ),
      ].find((button) => button.textContent?.trim().startsWith('+'));
      expect(overflow?.textContent?.trim()).toBe(expected[density]);
      expect(overflow?.classList).toContain('rc-action');
      expect(overflow?.classList.contains('rc-lane-overflow')).toBe(
        density === 'comfortable',
      );
      expect(overflow?.tabIndex).toBe(-1);
      fixture.componentRef.setInput('tabStop', true);
      fixture.detectChanges();
      expect(overflow?.tabIndex).toBe(0);
      fixture.componentRef.setInput('tabStop', false);
      fixture.detectChanges();
      expect(corner.contains(overflow as HTMLElement)).toBe(false);
      // It closes its lane line, below the title line, so the corner trigger
      // never sits over it.
      expect(overflow?.parentElement?.classList).toContain('rc-line');
      expect(overflow?.parentElement?.firstElementChild).toBe(overflow);
      expect(title?.contains(overflow as HTMLElement)).toBe(false);
    }
    // jsdom has no layout, so the pixel fit at the narrowest (sm, 272 px)
    // rail is not measured here; it stays with the Electron visual re-check
    // (decisions row 102). Budget: aside border 1, scrollbar gutter 8, list
    // padding 16, card padding 14 + 10 and border 2 leave a 221 px lane line
    // for "Lanes" (about 30 px) and the overflow button (min 39 px; "+99
    // more" about 50 px); the corner trigger costs only the title line 22 px.
    fixture.componentRef.setInput('focused', false);
    fixture.detectChanges();
    expect(
      host
        .querySelector('ptah-compact-rail-card')
        ?.classList.contains('rc-focused'),
    ).toBe(false);
    fixture.componentRef.setInput('collapsed', true);
    fixture.detectChanges();
    expect(host.style.height).toBe('56px');
    const select = host.querySelector('button.rail-collapsed') as HTMLElement;
    const cell = host.querySelector('[data-rail-actions]') as HTMLElement;
    expect([...select.classList]).toEqual(
      expect.arrayContaining(['w-8', 'shrink-0', 'h-14']),
    );
    expect([...cell.classList]).toEqual(
      expect.arrayContaining(['w-6', 'shrink-0']),
    );
    for (const overlay of ['absolute', 'z-10', 'w-7']) {
      expect(cell.classList).not.toContain(overlay);
    }
    expect(select.nextElementSibling).toBe(cell);
    expect(trigger(host).classList).toContain('h-14');
  });

  it('keeps row actions visible (not hover-only) and enforces 44px compact targets', () => {
    const source = readFileSync(
      join(__dirname, 'canvas-rail-card.component.ts'),
      'utf8',
    );
    expect(source).not.toContain('opacity-0');
    expect(source).toContain('compact:w-11');
    expect(source).toContain('compact:h-11');
    expect(source).toContain('min-width: 44px;');
    expect(source).toContain('min-height: 44px;');
    expect(source).toMatch(
      /:host ::ng-deep ptah-compact-rail-card \.rc-action[\s\S]*?min-width:\s*44px;[\s\S]*?min-height:\s*44px;/,
    );
    expect(source).toMatch(
      /\[placement\]="\s*breakpoints\?\.isBelowExpanded\(\)\s*\?\s*'bottom-end'\s*:\s*'right-start'\s*"/,
    );
  });

  it('omits Open beside from the compact overlay menu so initial focus and arrow navigation skip it while keeping it on desktop', async () => {
    const prevMatchMedia = window.matchMedia;
    let compact = true;
    Object.defineProperty(window, 'matchMedia', {
      value: jest.fn((query: string) => ({
        matches:
          query === LAYOUT_BREAKPOINT_QUERIES.compact
            ? compact
            : query === LAYOUT_BREAKPOINT_QUERIES.expanded
              ? !compact
              : false,
        media: query,
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
      })),
      configurable: true,
    });
    try {
      const compactFixture = mount();
      const overlayContainer =
        TestBed.inject(OverlayContainer).getContainerElement();
      await openMenu(compactFixture);
      expect(
        overlayContainer.querySelector('[data-action="open-beside"]'),
      ).toBeNull();
      const compactItems = [
        ...overlayContainer.querySelectorAll<HTMLElement>('[role="menuitem"]'),
      ];
      expect(compactItems.map((el) => el.getAttribute('data-action'))).toEqual([
        'rename',
        'move-up',
        'move-down',
        'toggle-view',
        'hand-off',
        'close-session',
      ]);
      expect(document.activeElement).toBe(compactItems[0]);

      const menuEl =
        overlayContainer.querySelector<HTMLElement>('[role="menu"]');
      expect(menuEl).not.toBeNull();
      menuEl?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      );
      expect(document.activeElement).toBe(compactItems[1]);
      menuEl?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }),
      );
      expect(document.activeElement).toBe(compactItems[0]);
      compactFixture.destroy();
      TestBed.resetTestingModule();

      compact = false;
      TestBed.configureTestingModule({
        imports: [CanvasRailCardComponent],
        providers: [
          {
            provide: TabManagerService,
            useValue: {
              findTabByIdAcrossWorkspaces: () => ({
                tab: {
                  id: 'a',
                  title: 'Alpha',
                  claudeSessionId: sessionId,
                  workflow,
                  viewMode: viewMode(),
                  ...tabOrigins,
                },
              }),
              activeTabId,
              toggleTabViewMode,
            },
          },
          {
            provide: CanvasStore,
            useValue: {
              focusTile,
              isSessionRunning: (id: string) => id === 'a' && running(),
            },
          },
          {
            provide: ChatStore,
            useValue: {
              abortWithConfirmation,
              organizationAvailable: () => true,
            },
          },
          { provide: SessionOrganizationCache, useValue: { organizationFor } },
          { provide: LoggingService, useValue: { error: logError } },
          { provide: CanvasDetailService, useValue: { open } },
          {
            provide: SessionOrganizerService,
            useValue: {
              available,
              rowFor,
              open: organizeOpen,
              openForSession,
              close: organizeClose,
            },
          },
          { provide: SessionRowActionsService, useValue: { rename } },
        ],
      });
      TestBed.overrideComponent(CanvasRailCardComponent, {
        remove: {
          imports: [CompactSessionCardComponent, SendToMessagingComponent],
        },
        add: { imports: [CardStub, HandOffStub] },
      });
      const desktopFixture = mount();
      await openMenu(desktopFixture);
      const desktopOverlay =
        TestBed.inject(OverlayContainer).getContainerElement();
      const firstDesktop = desktopOverlay.querySelector<HTMLElement>(
        '[data-action="open-beside"]',
      );
      expect(firstDesktop).not.toBeNull();
      expect(document.activeElement).toBe(firstDesktop);
      desktopFixture.destroy();
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        value: prevMatchMedia,
        configurable: true,
      });
    }
  });
});
