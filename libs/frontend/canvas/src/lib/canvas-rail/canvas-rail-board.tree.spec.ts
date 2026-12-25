import { Component, input, NO_ERRORS_SCHEMA, signal } from '@angular/core';
import { DeferBlockBehavior, DeferBlockState, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  AgentPermissionResponder,
  ChatStore,
  ChildTabCloseBlocker,
  ConfirmationDialogService,
  PreviousSessionsDialogService,
  RecentSessionsStore,
  SessionGitDockOpener,
  SessionGitStatsStore,
  SessionOrganizationCache,
  SessionOrganizerService,
  SessionRowActionsService,
  SessionWorktreeLookup,
  TabManagerService,
} from '@ptah-extension/chat';
// Exercise the same private dialog used by the global app shell.
// eslint-disable-next-line @nx/enforce-module-boundaries
import { ConfirmationDialogComponent } from '../../../../chat/src/lib/components/molecules/confirmation-dialog.component';
import { ChildTabCloseService, ConversationRegistry, TabSessionBinding } from '@ptah-extension/chat-state';
import { AgentMonitorStore, BackgroundAgentStore, PermissionHandlerService } from '@ptah-extension/chat-streaming';
import type { TabState } from '@ptah-extension/chat-types';
import { AuthStateService, ClockService, PlanLimitsStore } from '@ptah-extension/core';
import type { ChildTabCloseResult, ChildTabCloseSkipReason } from '@ptah-extension/shared';
import { provideMarkdown } from 'ngx-markdown';
import { DEFAULT_BOARD_STATE } from '../canvas-board-mode';
import { CanvasDetailService } from '../canvas-detail/canvas-detail.service';
import { CanvasLayoutPersistenceService, type CanvasLayoutLoadResult } from '../canvas-layout-persistence.service';
import { CanvasLayoutService } from '../canvas-layout.service';
import { CanvasRenderMetricsService } from '../canvas-render-metrics.service';
import { CanvasStore } from '../canvas.store';
import { CanvasEmptyBoardComponent } from './canvas-empty-board.component';
import { CanvasFocusAreaComponent } from './canvas-focus-area.component';
import { CanvasInspectorDockComponent } from './canvas-inspector-dock.component';
import { CanvasRailBoardComponent } from './canvas-rail-board.component';
import { CanvasRailCardComponent } from './canvas-rail-card.component';
import { CanvasRailComponent } from './canvas-rail.component';
import { railCardHeight } from './canvas-rail-geometry';

const workspacePath = '/board';

function tab(id: string, parent?: string, overrides: Partial<TabState> = {}): TabState {
  return {
    id,
    title: id,
    status: 'loaded',
    claudeSessionId: 'sdk-' + id,
    agentOrigin: parent ? { parentTabId: parent } : undefined,
    messages: [],
    streamingState: null,
    sessionStats: null,
    liveModelStats: null,
    ...overrides,
  } as TabState;
}

@Component({
  selector: 'ptah-canvas-focus-area',
  standalone: true,
  template: '<button type="button" data-pane-control>{{ focusedTabId() }}</button>',
})
class PaneStub {
  readonly focusedTabId = input.required<string>();
}

@Component({
  selector: 'ptah-canvas-empty-board',
  standalone: true,
  template: '<button type="button" data-testid="canvas-hero-new-session">New session</button>',
})
class EmptyBoardStub {}

function mount(model: TabState[], selected: string | undefined = model[0]?.id) {
  const tabs = signal(model);
  const width = signal(1400);
  const writeFailed = signal(false);
  const agents = signal<{ parentSessionId: string; status: string }[]>([]);
  const activeWorkspacePath = signal(workspacePath);
  const hiddenTabs = signal<TabState[]>([]);
  const blockers = signal<ReadonlyMap<string, ChildTabCloseSkipReason>>(new Map());
  const closeIfSafe = jest.fn<Promise<ChildTabCloseResult>, Parameters<ChildTabCloseService['closeIfSafe']>>();
  const closeTab = jest.fn(async (id: string) => {
    tabs.update(list => list.filter(item => item.id !== id));
  });
  let saved: Pick<CanvasLayoutLoadResult, 'tiles' | 'board'> = { tiles: null, board: null };
  const persistence = {
    writeFailed,
    load: (): CanvasLayoutLoadResult => ({
      ...saved, writable: true, needsWrite: false, readOnlyReason: null,
    }),
    schedule: jest.fn<ReturnType<CanvasLayoutPersistenceService['schedule']>, Parameters<CanvasLayoutPersistenceService['schedule']>>(
      (_path, snapshot) => {
        saved = JSON.parse(JSON.stringify(snapshot())) as typeof saved;
      },
    ),
    markHydrated: jest.fn(),
    remove: jest.fn(),
  };
  TestBed.configureTestingModule({
    imports: [CanvasRailBoardComponent, ConfirmationDialogComponent],
    deferBlockBehavior: DeferBlockBehavior.Manual,
    providers: [
      { provide: ChildTabCloseBlocker, useValue: { blockerOf: (id: string) => blockers().get(id) ?? null } },
      { provide: ChildTabCloseService, useValue: { closeIfSafe } },
      provideMarkdown(),
      CanvasRenderMetricsService,
      CanvasStore,
      { provide: CanvasLayoutService, useValue: { containerWidth: width } },
      { provide: CanvasLayoutPersistenceService, useValue: persistence },
      { provide: CanvasDetailService, useValue: { laneKeyFor: () => 'orchestrator' } },
      { provide: PreviousSessionsDialogService, useValue: { isOpen: signal(false) } },
      { provide: RecentSessionsStore, useValue: { load: jest.fn().mockResolvedValue(undefined) } },
      { provide: AuthStateService, useValue: { isLoaded: () => true, isLoading: () => false, activeProviderId: () => 'anthropic' } },
      { provide: PlanLimitsStore, useValue: { snapshot: () => null } },
      { provide: ClockService, useValue: { now: signal(0), acquire: () => () => undefined } },
      { provide: BackgroundAgentStore, useValue: { agents: signal([]) } },
      { provide: TabManagerService, useValue: {
        tabs: () => activeWorkspacePath() === workspacePath ? tabs() : hiddenTabs(),
        getWorkspaceTabs: (path: string) => path === workspacePath ? tabs() : hiddenTabs(),
        backgroundTabsRevision: signal(0),
        activeWorkspacePath$: activeWorkspacePath,
        activeTabId: () => selected,
        onTabClosed: () => () => undefined,
        switchTab: jest.fn(),
        closeTab,
        findTabByIdAcrossWorkspaces: (id: string) => {
          const found = tabs().find(item => item.id === id);
          return found ? { tab: found, workspacePath } : null;
        },
        findTabBySessionId: (id: string) => tabs().find(item => item.claudeSessionId === id),
      } },
      { provide: SessionOrganizerService, useValue: { available: () => false } },
      { provide: SessionRowActionsService, useValue: { rename: jest.fn() } },
      { provide: ChatStore, useValue: { sessions: signal([]) } },
      { provide: SessionOrganizationCache, useValue: { organizationFor: () => () => null } },
      { provide: PermissionHandlerService, useValue: {
        permissionRequests: () => [], questionRequests: () => [], routingTargetRevision: () => 0,
      } },
      { provide: TabSessionBinding, useValue: { conversationFor: () => null } },
      { provide: ConversationRegistry, useValue: {} },
      { provide: AgentMonitorStore, useValue: { agents, agentsOwnedBySession: () => [], subagents: () => new Map() } },
      { provide: SessionGitStatsStore, useValue: {
        track: () => () => undefined, stateFor: () => ({ kind: 'none' }),
      } },
      { provide: SessionWorktreeLookup, useValue: { worktreeFor: () => ({ worktreePath: null }) } },
      { provide: SessionGitDockOpener, useValue: {} },
      { provide: AgentPermissionResponder, useValue: {} },
    ],
  });
  TestBed.overrideComponent(CanvasRailBoardComponent, {
    remove: { imports: [CanvasFocusAreaComponent, CanvasInspectorDockComponent, CanvasEmptyBoardComponent] },
    add: { imports: [PaneStub, EmptyBoardStub] },
  });
  TestBed.overrideComponent(CanvasRailBoardComponent, {
    set: { schemas: [NO_ERRORS_SCHEMA] },
  });
  const store = TestBed.inject(CanvasStore);
  const removeClosedTab = (id: string) => {
    tabs.update(list => list.filter(item => item.id !== id));
    store.removeTileFromAnyWorkspace(id);
  };
  closeIfSafe.mockImplementation(async tabId => {
    removeClosedTab(tabId);
    return { tabId, outcome: 'closed' };
  });
  const hydrate = () => store.hydrateWorkspace(workspacePath, model.map(({ id }) => id));
  hydrate();
  store.setRailSort(workspacePath, 'manual');
  const focus = jest.spyOn(store, 'focusTile');
  const fixture = TestBed.createComponent(CanvasRailBoardComponent);
  fixture.componentRef.setInput('workspacePath', workspacePath);
  fixture.componentRef.setInput('visible', true);
  const board = fixture.componentInstance;
  const host: HTMLElement = fixture.nativeElement;
  const confirmation = TestBed.inject(ConfirmationDialogService);
  let dialogFixture: ReturnType<typeof TestBed.createComponent<ConfirmationDialogComponent>> | undefined;
  const render = () => {
    fixture.detectChanges();
    dialogFixture?.detectChanges();
  };
  const mountConfirmation = () => {
    dialogFixture = TestBed.createComponent(ConfirmationDialogComponent);
    // TestBed replaces the previous fixture's root when creating a new one.
    document.body.append(host);
    const dialogHost: HTMLElement = dialogFixture.nativeElement;
    dialogFixture.detectChanges();
    return dialogHost;
  };
  const settle = async () => {
    render();
    await fixture.whenStable();
    render();
    await fixture.whenStable();
    render();
  };
  const query = <T extends HTMLElement = HTMLElement>(selector: string) => host.querySelector<T>(selector);
  const row = (id: string) => query('[data-rail-row-id="' + id + '"]')!;
  const rail = () => fixture.debugElement.query(By.directive(CanvasRailComponent)).injector.get(CanvasRailComponent);
  const group = (name: string) => query<HTMLButtonElement>('[data-rail-group-toggle="' + name + '"]')!;
  const key = (target: HTMLElement, key: string) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event;
  };
  const setStates = (states: Record<string, 'done' | 'running' | 'idle'>) => {
    tabs.update((items) => items.map((item) => {
      const state = states[item.id];
      return state ? {
        ...item,
        status: state === 'running' ? 'streaming' : 'loaded',
        hasLiveSession: state === 'done',
      } : item;
    }));
    render();
  };
  const liveText = () => query('[data-canvas-rail-announcement][aria-live="polite"]')?.textContent?.trim();
  render();
  focus.mockClear();
  return {
    fixture, board, store, focus, tabs, width, writeFailed, persistence, agents, activeWorkspacePath,
    hiddenTabs, closeTab, hydrate, render, settle, query, row, rail, group, key, setStates, liveText,
    blockers, closeIfSafe, removeClosedTab, confirmation, mountConfirmation,
  };
}

afterEach(() => jest.restoreAllMocks());

describe('Canvas rail Clear finished', () => {
  const openMenu = async (mounted: ReturnType<typeof mount>, parentId: string) => {
    const trigger = mounted.row(parentId).querySelector<HTMLButtonElement>('.rail-actions-trigger')!;
    trigger.focus();
    trigger.click();
    await mounted.settle();
    return {
      trigger,
      item: document.querySelector<HTMLButtonElement>('[role="menu"] [data-action="clear-finished"]')!,
    };
  };

  // The first test of this file also pays the one-time TestBed compile of the
  // rail and its imports, which exceeds Jest's 5 s default on CI runners.
  it('uses the opening title and count for copy and freezes the replacement child at confirm', async () => {
    const mounted = mount([tab('P', undefined, { title: 'Parent title' }), tab('A', 'P'), tab('B', 'P'), tab('C', 'P')]);
    const { board, confirmation, closeIfSafe, setStates, settle, row } = mounted;
    const view = jest.spyOn(board.railView()!, 'clearFinishedView');
    const check = jest.spyOn(board.railView()!, 'clearFinishedCheck');
    const announce = jest.spyOn(board, 'announce');
    const dialog = mounted.mountConfirmation();
    setStates({ A: 'done', B: 'done' });
    const { item } = await openMenu(mounted, 'P');
    expect(item.textContent?.trim()).toBe('Clear finished (2)');
    mounted.key(item, 'Enter');
    // The native button click is the activation produced by Enter in Electron.
    item.click();
    await settle();
    expect(view.mock.calls).toEqual([['P']]);
    expect(dialog.querySelector('h3')?.textContent).toBe('Close 2 finished sessions?');
    expect(dialog.querySelector('p')?.textContent).toContain('the 2 finished child sessions of “Parent title”');
    setStates({ A: 'running', B: 'idle', C: 'done' });
    confirmation.handleConfirm();
    await settle();
    expect(view.mock.calls).toEqual([['P'], ['P']]);
    expect(check.mock.calls).toEqual([['P', { tabId: 'C', sessionId: 'sdk-C' }]]);
    expect(check.mock.invocationCallOrder[0]).toBeLessThan(closeIfSafe.mock.invocationCallOrder[0]);
    expect(closeIfSafe).toHaveBeenCalledTimes(1);
    expect(closeIfSafe).toHaveBeenCalledWith('C', 'sdk-C', { extraBlocker: expect.any(Function) });
    expect(announce.mock.calls).toEqual([['Closed 1 finished session']]);
    expect(document.activeElement).toBe(row('P'));
  }, 20_000);

  it.each(['Cancel', 'Escape'])('%s restores the originating kebab without closing or announcing', async action => {
    const mounted = mount([tab('P'), tab('A', 'P')]);
    const { board, closeIfSafe, setStates, settle, key } = mounted;
    const announce = jest.spyOn(board, 'announce');
    const dialog = mounted.mountConfirmation();
    setStates({ A: 'done' });
    const { trigger, item } = await openMenu(mounted, 'P');
    item.click();
    await settle();
    const cancel = dialog.querySelector<HTMLButtonElement>('.modal-action button')!;
    expect(cancel.textContent?.trim()).toBe('Keep Open');
    expect(document.activeElement).toBe(cancel);
    if (action === 'Escape') expect(key(cancel, 'Escape').defaultPrevented).toBe(true);
    else cancel.click();
    await settle();
    expect(document.activeElement).toBe(trigger);
    expect(closeIfSafe).not.toHaveBeenCalled();
    expect(announce).not.toHaveBeenCalled();
  });

  it('announces an empty confirm-time set without dispatching', async () => {
    const { board, confirmation, closeIfSafe, setStates, settle, row } = mount([tab('P'), tab('A', 'P')]);
    setStates({ A: 'done' });
    const announce = jest.spyOn(board, 'announce');
    const view = jest.spyOn(board.railView()!, 'clearFinishedView');
    const pending = board.clearFinished('P');
    setStates({ A: 'running' });
    confirmation.handleConfirm();
    await pending;
    await settle();
    expect(view.mock.calls).toEqual([['P'], ['P']]);
    expect(closeIfSafe).not.toHaveBeenCalled();
    expect(announce.mock.calls).toEqual([['No finished sessions to close']]);
    expect(document.activeElement).toBe(row('P'));
  });

  it('closes sequentially through the shared seam and announces a draft skip without another dialog', async () => {
    const { board, confirmation, closeIfSafe, closeTab, removeClosedTab, setStates, settle, store } =
      mount([tab('P'), tab('A', 'P'), tab('B', 'P')], 'A');
    const confirm = jest.spyOn(confirmation, 'confirm');
    const removeTile = jest.spyOn(store, 'removeTile');
    const check = jest.spyOn(board.railView()!, 'clearFinishedCheck');
    const announce = jest.spyOn(board, 'announce');
    closeIfSafe.mockImplementationOnce(async tabId => {
      expect(board.closeRepairHold()).toBe(true);
      removeClosedTab(tabId);
      return { tabId, outcome: 'closed' };
    }).mockImplementationOnce(async tabId => {
      expect(board.closeRepairHold()).toBe(true);
      expect(store.tiles().some(tile => tile.tabId === 'A')).toBe(false);
      return { tabId, outcome: 'skipped', reason: 'unsent-input' };
    });
    setStates({ A: 'done', B: 'done' });
    const pending = board.clearFinished('P');
    confirmation.handleConfirm();
    await pending;
    await settle();
    expect(closeIfSafe.mock.calls.map(([id]) => id)).toEqual(['A', 'B']);
    expect(check.mock.calls.map(([, candidate]) => candidate.tabId)).toEqual(['A', 'B']);
    expect(check.mock.invocationCallOrder[1]).toBeGreaterThan(closeIfSafe.mock.invocationCallOrder[0]);
    expect(check.mock.invocationCallOrder[1]).toBeLessThan(closeIfSafe.mock.invocationCallOrder[1]);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(closeTab).not.toHaveBeenCalled();
    expect(removeTile).not.toHaveBeenCalled();
    expect(announce.mock.calls).toEqual([['Closed 1 of 2 finished sessions; 1 skipped: draft']]);
    expect(board.closeRepairHold()).toBe(false);
  });

  it.each([
    ['streams', 'no longer finished'],
    ['rebinds', 'session changed'],
    ['gets blocked', 'permission request'],
    ['loses the workspace', 'workspace changed'],
  ] as const)('rechecks the second child when it %s while the first close is pending', async (change, reason) => {
    const {
      board, confirmation, closeIfSafe, removeClosedTab, blockers, activeWorkspacePath, setStates, tabs, settle,
    } = mount([tab('P'), tab('A', 'P'), tab('B', 'P'), tab('C', 'P')]);
    setStates({ A: 'done', B: 'done' });
    const announce = jest.spyOn(board, 'announce');
    let finishFirst!: () => void;
    const firstClose = new Promise<void>(resolve => { finishFirst = resolve; });
    closeIfSafe.mockImplementationOnce(async tabId => {
      await firstClose;
      removeClosedTab(tabId);
      return { tabId, outcome: 'closed' };
    });
    const pending = board.clearFinished('P');
    confirmation.handleConfirm();
    await Promise.resolve();
    expect(closeIfSafe.mock.calls.map(([id]) => id)).toEqual(['A']);
    expect(board.closeRepairHold()).toBe(true);
    setStates({ C: 'done' });
    if (change === 'streams') setStates({ B: 'running' });
    if (change === 'rebinds') tabs.update(items => items.map(item => item.id === 'B'
      ? tab('B', 'P', { ...item, claudeSessionId: 'new-sdk' as TabState['claudeSessionId'] }) : item));
    if (change === 'gets blocked') blockers.set(new Map([['B', 'permission-prompt']]));
    if (change === 'loses the workspace') activeWorkspacePath.set('/other');
    finishFirst();
    await pending;
    await settle();
    expect(closeIfSafe.mock.calls.map(([id]) => id)).toEqual(['A']);
    expect(announce.mock.calls).toEqual([[`Closed 1 of 2 finished sessions; 1 skipped: ${reason}`]]);
  });

  it('skips remaining candidates when the confirming Rail is replaced mid-loop', async () => {
    const { board, fixture, confirmation, closeIfSafe, removeClosedTab, rail, render, setStates } =
      mount([tab('P'), tab('A', 'P'), tab('B', 'P'), tab('C', 'P')]);
    setStates({ A: 'done', B: 'done', C: 'done' });
    const original = rail();
    const check = jest.spyOn(original, 'clearFinishedCheck');
    const announce = jest.spyOn(board, 'announce');
    closeIfSafe.mockImplementationOnce(async tabId => {
      removeClosedTab(tabId);
      fixture.componentRef.setInput('visible', false);
      render();
      fixture.componentRef.setInput('visible', true);
      render();
      expect(board.railView()).toBeDefined();
      expect(board.railView()).not.toBe(original);
      return { tabId, outcome: 'closed' };
    });
    const bulk = board.clearFinished('P');
    confirmation.handleConfirm();
    await bulk;
    expect(closeIfSafe.mock.calls.map(([id]) => id)).toEqual(['A']);
    expect(check.mock.calls.map(([, candidate]) => candidate.tabId)).toEqual(['A']);
    expect(announce.mock.calls).toEqual([['Closed 1 of 3 finished sessions; 2 skipped: workspace changed, workspace changed']]);
  });

  it('queues a user close through the bulk apply and settles both pane selections', async () => {
    const { board, confirmation, closeIfSafe, removeClosedTab, closeTab, focus, rail, row, setStates, settle, store } =
      mount([tab('X'), tab('P'), tab('A', 'P'), tab('B', 'P'), tab('Y')]);
    board.openBeside('A');
    setStates({ A: 'done', B: 'done' });
    await settle();
    row('A').focus();
    focus.mockClear();
    const announce = jest.spyOn(board, 'announce');
    const focusRows = jest.spyOn(rail(), 'focusRow');
    let finishFirst!: () => void;
    const firstClose = new Promise<void>(resolve => { finishFirst = resolve; });
    closeIfSafe.mockImplementationOnce(async tabId => {
      await firstClose;
      removeClosedTab(tabId);
      return { tabId, outcome: 'closed' };
    });
    const bulk = board.clearFinished('P');
    confirmation.handleConfirm();
    await Promise.resolve();
    expect(closeIfSafe.mock.calls.map(([id]) => id)).toEqual(['A']);
    const single = board.close('X');
    const dispatchedDuringBulk = closeTab.mock.calls.length;
    finishFirst();
    await bulk;
    await settle();
    await single;
    await settle();
    expect(dispatchedDuringBulk).toBe(0);
    expect(closeIfSafe.mock.calls.map(([id]) => id)).toEqual(['A', 'B']);
    expect(closeTab.mock.calls.map(([id]) => id)).toEqual(['X']);
    expect(focus.mock.calls).toEqual([['X', { reveal: false }], ['P', { reveal: false }]]);
    expect(store.focusedTabId()).toBe('P');
    expect(board.paneTab('left')).toBe('P');
    expect(board.splitDisplayed()).toBe(false);
    expect(focusRows.mock.calls).toEqual([['P']]);
    expect(document.activeElement).toBe(row('P'));
    expect(announce.mock.calls).toEqual([['Closed 2 finished sessions']]);
  });

  it('holds focus repair between finished children and focuses the parent once after the bulk close', async () => {
    const { board, confirmation, closeIfSafe, focus, rail, row, render, setStates, settle, store } =
      mount([tab('P'), tab('A', 'P'), tab('B', 'P')], 'A');
    setStates({ A: 'done', B: 'done' });
    row('A').focus();
    const focusRows = jest.spyOn(rail(), 'focusRow');
    const announce = jest.spyOn(board, 'announce');
    const between: { held: boolean; focusLost: boolean }[] = [];
    const focusIn = jest.fn();
    row('P').parentElement?.addEventListener('focusin', focusIn);
    focus.mockImplementation((id, options) => {
      CanvasStore.prototype.focusTile.call(store, id, options);
      if (id === 'B') queueMicrotask(() => {
        render();
        between.push({ held: board.closeRepairHold(), focusLost: document.activeElement === document.body });
      });
    });
    const bulk = board.clearFinished('P');
    confirmation.handleConfirm();
    await bulk;
    await settle();
    expect(closeIfSafe.mock.calls.map(([id]) => id)).toEqual(['A', 'B']);
    expect(between).toEqual([{ held: true, focusLost: true }]);
    expect(focusRows.mock.calls).toEqual([['P']]);
    expect(focusIn.mock.calls.map(([event]) => event.target)).toEqual([row('P')]);
    expect(document.activeElement).toBe(row('P'));
    expect(board.closeRepairHold()).toBe(false);
    expect(announce.mock.calls).toEqual([['Closed 2 finished sessions']]);
  });

  it('counts a gone recheck and a not-open result without adding a skip suffix', async () => {
    const { board, confirmation, closeIfSafe, removeClosedTab, setStates, settle, liveText } =
      mount([tab('P'), tab('A', 'P'), tab('B', 'P'), tab('C', 'P')]);
    setStates({ A: 'done', B: 'done', C: 'done' });
    const check = jest.spyOn(board.railView()!, 'clearFinishedCheck')
      .mockReturnValueOnce('eligible').mockReturnValueOnce('gone').mockReturnValueOnce('eligible');
    closeIfSafe.mockImplementationOnce(async tabId => {
      removeClosedTab(tabId);
      return { tabId, outcome: 'closed' };
    })
      .mockResolvedValueOnce({ tabId: 'C', outcome: 'not-open' });
    const pending = board.clearFinished('P');
    confirmation.handleConfirm();
    await pending;
    await settle();
    expect(check).toHaveBeenCalledTimes(3);
    expect(closeIfSafe.mock.calls.map(([id]) => id)).toEqual(['A', 'C']);
    expect(liveText()).toBe('Closed 1 of 3 finished sessions');
  });

  it('clears an orphan parent’s finished child and updates its roll-up, relationship total and chips', async () => {
    const mounted = mount([tab('X', 'Missing'), tab('Y', 'X')]);
    const { confirmation, closeIfSafe, setStates, settle, row, query, rail, liveText } = mounted;
    setStates({ Y: 'done' });
    const parent = row('X');
    expect(rail().relations().get('X')).toMatchObject({
      total: 1, board: { boardCount: 1, rollup: [{ state: 'done', count: 1 }] },
    });
    expect(parent.querySelector('[data-testid="rail-child-count"]')?.textContent?.trim()).toBe('⑂ 1');
    expect(parent.querySelector('.rc-rollup-dot[data-state="done"]')).not.toBeNull();
    const { item } = await openMenu(mounted, 'X');
    expect(item.textContent?.trim()).toBe('Clear finished (1)');
    item.click();
    expect(confirmation.options()?.title).toBe('Close 1 finished session?');
    confirmation.handleConfirm();
    await settle();
    expect(closeIfSafe.mock.calls.map(([id]) => id)).toEqual(['Y']);
    expect(liveText()).toBe('Closed 1 finished session');
    expect(query('[data-rail-row-id="Y"]')).toBeNull();
    expect(row('X')).toBe(parent);
    expect(document.activeElement).toBe(parent);
    expect(parent.hasAttribute('aria-expanded')).toBe(false);
    expect(parent.querySelector('[data-testid="rail-child-count"]')).toBeNull();
    expect(parent.querySelector('.rc-rollup-dot')).toBeNull();
    expect(rail().relations().get('X')).toMatchObject({ total: 0, board: null });
  });
});

describe('CanvasRailBoardComponent with the real Rail tree', () => {
  it('ignores an already consumed reveal on Rail remount and handles the next request', async () => {
    const { board, fixture, group, rail, row, setStates, settle, store } =
      mount([tab('Selected'), tab('A'), tab('B'), tab('C'), tab('D')]);
    setStates({ A: 'done', B: 'done', C: 'done', D: 'done' });
    expect(group('finished').getAttribute('aria-expanded')).toBe('false');
    store.focusTile('D');
    await settle();
    expect(document.activeElement).toBe(row('D'));
    expect(group('finished').getAttribute('aria-expanded')).toBe('true');
    store.focusTile('Selected', { reveal: false });
    const original = board.railView();
    fixture.componentRef.setInput('visible', false);
    await settle();
    expect(document.activeElement).toBe(document.body);
    fixture.componentRef.setInput('visible', true);
    await settle();
    expect(board.railView()).not.toBe(original);
    expect(group('finished').getAttribute('aria-expanded')).toBe('false');
    expect(rail().keyboardRow()).toBe('Selected');
    expect(row('Selected').tabIndex).toBe(0);
    expect(document.activeElement).toBe(document.body);

    store.focusTile('D');
    await settle();
    expect(group('finished').getAttribute('aria-expanded')).toBe('true');
    expect(rail().keyboardRow()).toBe('D');
    expect(document.activeElement).toBe(row('D'));
  });

  it('closes child B to C in P/B/C, with one passive selection and no announcement', async () => {
    const { store, focus, row, settle, liveText } = mount([tab('P'), tab('B', 'P'), tab('C', 'P')], 'B');
    const trigger = row('B').querySelector<HTMLButtonElement>('.rail-actions-trigger')!;
    trigger.focus();
    trigger.click();
    await settle();
    const close = document.querySelector<HTMLButtonElement>('[role="menu"] [data-action="close-session"]')!;
    close.click();
    await settle();
    expect(store.focusedTabId()).toBe('C');
    expect(focus.mock.calls).toEqual([['C', { reveal: false }]]);
    expect(document.activeElement).toBe(row('C'));
    expect(store.revealRequest()).toBeNull();
    expect(liveText()).toBe('');
  });

  it('holds selection through a render before dispatch resolves and uses the regrouped neighbour', async () => {
    const { board, store, focus, row, settle, closeTab, tabs, setStates, rail } =
      mount([tab('A'), tab('P'), tab('B', 'P'), tab('C', 'P'), tab('D')], 'B');
    let release!: () => void;
    let finish!: () => void;
    const dispatched = new Promise<void>(resolve => { release = resolve; });
    const pending = new Promise<void>(resolve => { finish = resolve; });
    closeTab.mockImplementation(async id => {
      tabs.update(list => list.filter(item => item.id !== id));
      release();
      await pending;
    });
    // An independent tab-close notification can reach the store before closeTab settles.
    row('B').focus();
    const close = board.close('B');
    await dispatched;
    store.removeTileOnly('B');
    setStates({ P: 'done', C: 'done' });
    rail().groupChoice.set({ finished: false });
    await settle();
    expect(board.closeRepairHold()).toBe(true);
    expect(board.focusedId()).toBe('C');
    expect(focus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(document.body);
    finish();
    await close;
    await settle();
    expect(focus.mock.calls).toEqual([['D', { reveal: false }]]);
    expect(document.activeElement).toBe(row('D'));
    expect(board.closeRepairHold()).toBe(false);
  });

  it('removes a closed row and permits a move while Rename composition keeps the surviving order', async () => {
    const { board, focus, fixture, key, row, rail, settle, query, store, tabs } =
      mount([tab('P'), tab('B', 'P'), tab('C', 'P'), tab('D', 'P')], 'B');
    const card = fixture.debugElement.queryAll(By.directive(CanvasRailCardComponent))
      .map(node => node.injector.get(CanvasRailCardComponent)).find(card => card.tabId() === 'P')!;
    row('P').focus();
    card.startRename();
    await settle();
    const editor = query<HTMLInputElement>('input[aria-label="Session name"]') ??
      document.querySelector<HTMLInputElement>('input[aria-label="Session name"]')!;
    expect(document.activeElement).toBe(editor);
    editor.dispatchEvent(new Event('compositionstart', { bubbles: true }));
    await board.close('B');
    await settle();
    expect(row('B')).toBeNull();
    expect(rail().consumedTileIds().has('B')).toBe(false);
    expect(board.closeRepairHold()).toBe(false);
    expect(focus.mock.calls).toEqual([['C', { reveal: false }]]);
    expect(document.activeElement).toBe(editor);
    expect(rail().visibleIds()).toEqual(['P', 'C', 'D']);
    key(row('P'), 'ArrowDown');
    expect(document.activeElement).toBe(row('C'));
    board.move('D', -1);
    await settle();
    expect(store.tilesFor(workspacePath)().map(tile => tile.tabId)).toEqual(['P', 'D', 'C']);
    expect(rail().visibleIds()).toEqual(['P', 'C', 'D']);
    tabs.update(list => [...list, tab('E', 'P')]);
    store.adoptTab('E');
    await settle();
    expect(rail().visibleIds()).toEqual(['P', 'C', 'D', 'E']);
    expect(row('E').getAttribute('aria-level')).toBe('2');
    expect(document.querySelector('input[aria-label="Session name"]')).toBe(editor);
    editor.dispatchEvent(new Event('compositionend', { bubbles: true }));
    await settle();
    expect(rail().visibleIds()).toEqual(['P', 'D', 'C', 'E']);
  });

  it('repairs to a folded group toggle without unfolding its parent or issuing a reveal', async () => {
    const { board, store, focus, row, group, rail, settle, setStates, liveText } =
      mount([tab('P'), tab('C', 'P'), tab('B')], 'B');
    setStates({ P: 'done', C: 'done', B: 'running' });
    group('finished').click();
    await settle();
    row('B').focus();
    await board.close('B');
    await settle();
    expect(document.activeElement).toBe(group('finished'));
    expect(rail().visibleIds()).toEqual([]);
    expect(['P', 'C']).toContain(store.focusedTabId());
    expect(focus.mock.calls).toEqual([[store.focusedTabId(), { reveal: false }]]);
    expect(store.revealRequest()).toBeNull();
    expect(liveText()).toBe('');
  });

  it.each(['cancel', 'rejection', 'workspace change'])('releases a %s without selecting or moving focus', async reason => {
    const { board, fixture, row, focus, closeTab, settle } = mount([tab('P'), tab('B', 'P')]);
    const outside = document.createElement('button');
    document.body.append(outside);
    try {
      outside.focus();
      let finish!: () => void;
      closeTab.mockImplementation(() => new Promise<void>((resolve, reject) => {
        finish = reason === 'rejection' ? () => reject(new Error('close failed')) : resolve;
      }));
      const close = board.close('P');
      expect(board.closeRepairHold()).toBe(true);
      if (reason === 'workspace change') {
        fixture.componentRef.setInput('workspacePath', '/other');
        fixture.componentRef.setInput('visible', false);
        await settle();
      }
      finish();
      if (reason === 'rejection') await expect(close).rejects.toThrow('close failed');
      else await close;
      await settle();
      expect(board.closeRepairHold()).toBe(false);
      expect(focus).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(outside);
      if (reason !== 'workspace change') expect(row('P').isConnected).toBe(true);
    } finally {
      outside.remove();
    }
  });

  it('keeps the composer focused while closing an inactive pane and keeps the active selection', async () => {
    const { board, store, focus, row, settle, liveText } = mount([tab('P'), tab('B', 'P'), tab('C')]);
    board.openBeside('B');
    await settle();
    const composer = document.createElement('textarea');
    document.body.append(composer);
    try {
      composer.focus();
      focus.mockClear();
      const trigger = row('P').querySelector<HTMLButtonElement>('.rail-actions-trigger')!;
      trigger.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      document.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
      trigger.focus();
      trigger.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
      await settle();
      document.querySelector('[role="menu"] [data-action="close-session"]')!
        .dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
      await settle();
      expect(store.focusedTabId()).toBe('B');
      expect(focus).not.toHaveBeenCalled();
      expect(board.splitDisplayed()).toBe(false);
      expect(liveText()).toBe('Split closed because a session was removed.');
      expect(document.activeElement).toBe(composer);
      expect(row('B').getAttribute('aria-level')).toBe('1');
    } finally {
      composer.remove();
    }
  });

  it('keeps the split survivor in its host and announces the close once', async () => {
    const { board, store, focus, row, settle, liveText } = mount([tab('P'), tab('B', 'P'), tab('C')]);
    board.openBeside('B');
    await settle();
    expect(liveText()).toBe('B opened beside P.');
    expect(row('B').getAttribute('aria-current')).toBe('true');
    const announce = jest.spyOn(board, 'announce');
    focus.mockClear();
    await board.close('B');
    await settle();
    expect(focus.mock.calls).toEqual([['P', { reveal: false }]]);
    expect(store.focusedTabId()).toBe('P');
    expect(board.paneTab('left')).toBe('P');
    expect(board.splitDisplayed()).toBe(false);
    expect(row('P').hasAttribute('aria-expanded')).toBe(false);
    expect(row('P').querySelector('[data-rail-parent-attention]')).toBeNull();
    expect(announce.mock.calls).toEqual([['Split closed because a session was removed.']]);
  });

  it('moves lost focus to New session on removal of the final tree and never focuses null', async () => {
    const { board, fixture, focus, row, query, settle } = mount([tab('P')]);
    row('P').focus();
    const close = board.close('P');
    await close;
    fixture.detectChanges();
    for (const block of await fixture.getDeferBlocks()) {
      await block.render(DeferBlockState.Complete);
    }
    await settle();
    expect(board.focusedId()).toBeNull();
    expect(focus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(query('[data-testid="canvas-hero-new-session"]'));
  });

  it.each([
    ['P', 1, ['Q', 'X', 'p1', 'P', 'q1', 'p2'], 'P moved to position 2 of 2.'],
    ['p2', -1, ['P', 'X', 'p2', 'Q', 'q1', 'p1'], 'p2 moved to position 1 of 2.'],
  ] as const)('moves %s within sibling slots and restores its persisted order', async (id, direction, expected, message) => {
    const { board, store, focus, row, rail, query, settle, setStates, hydrate, liveText, persistence } =
      mount([tab('P'), tab('X'), tab('p1', 'P'), tab('Q'), tab('q1', 'Q'), tab('p2', 'P')]);
    setStates({ X: 'running' });
    const list = query('[data-rail-scroll]')!;
    Object.defineProperty(list, 'clientHeight', { value: 100 });
    jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return (this.dataset['tabId'] === id ? { top: 350 - list.scrollTop, height: 60 } : { top: 0, height: 0 }) as DOMRect;
    });
    board.move(id, direction);
    await settle();
    const order = () => store.tiles().map(tile => tile.tabId);
    expect(order()).toEqual(expected);
    expect(focus).not.toHaveBeenCalled();
    expect(liveText()).toBe(message);
    expect(document.activeElement).toBe(row(id));
    expect(list.scrollTop).toBe(310);
    expect(rail().moveBounds(id)).toEqual({
      scope: id === 'P' ? 'group' : 'parent',
      canMoveUp: direction === 1,
      canMoveDown: direction === -1,
    });
    expect(persistence.schedule).toHaveBeenLastCalledWith(workspacePath, expect.any(Function));
    store.removeWorkspaceTileState(workspacePath);
    hydrate();
    await settle();
    expect(order()).toEqual(expected);
    board.move(id, direction);
    expect(board.announcement()).toBe('This session cannot move in that direction.');
  });

  it('refuses a move in Recent and announces a failed save after a tree move', async () => {
    const { board, store, writeFailed, settle, liveText } = mount([tab('P'), tab('B', 'P'), tab('C', 'P')]);
    board.toggleSort();
    await settle();
    expect(liveText()).toBe('Sessions sorted by recent activity.');
    board.move('B', 1);
    await settle();
    expect(liveText()).toBe('Switch the rail to manual order to move sessions.');
    board.toggleSort();
    await settle();
    expect(liveText()).toBe('Sessions in manual order.');
    board.move('B', 1);
    writeFailed.set(true);
    await settle();
    expect(store.tiles().map(tile => tile.tabId)).toEqual(['P', 'C', 'B']);
    expect(liveText()).toBe('Layout changes could not be saved.');
  });

  it('jumps to a folded child in complete order and reveals an external selection via the request', async () => {
    const { store, row, group, rail, query, key, settle, setStates, liveText } =
      mount([tab('P'), tab('B', 'P'), tab('C', 'P'), tab('D')]);
    setStates({ B: 'running', D: 'running' });
    await settle();
    row('P').focus();
    expect(row('P').getAttribute('aria-expanded')).toBe('true');
    expect(key(row('P'), 'ArrowLeft').defaultPrevented).toBe(true);
    await settle();
    expect(liveText()).toBe('P collapsed');
    key(row('P'), 'ArrowRight');
    await settle();
    expect(liveText()).toBe('P expanded');
    key(row('P'), 'ArrowLeft');
    await settle();
    group('running').click();
    await settle();
    const jump = query<HTMLButtonElement>('button[aria-label="2 running, jump to the next session"]')!;
    jump.click();
    await settle();
    expect(store.revealRequest()?.tabId).toBe('B');
    expect(rail().visibleIds()).toContain('B');
    expect(document.activeElement).toBe(row('B'));
    expect(liveText()).toBe('B shown: opened Running and P');
    jump.click();
    await settle();
    expect(store.focusedTabId()).toBe('D');
    jump.click();
    await settle();
    expect(store.focusedTabId()).toBe('B');
    key(row('P'), 'ArrowLeft');
    await settle();
    store.focusTile('C');
    await settle();
    expect(rail().visibleIds()).toContain('C');
    expect(liveText()).toBe('C shown: opened P');
  });

  it('keeps railShifts zero through folds, tree reorder and streaming, and counts bad height and reordered DOM', async () => {
    const { board, row, rail, key, settle, setStates, query } = mount([tab('P'), tab('B', 'P'), tab('C', 'P')]);
    let extraHeight = 0;
    jest.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function (this: HTMLElement) {
      return (this.closest('[hidden]') ? [] : [this.getBoundingClientRect()]) as unknown as DOMRectList;
    });
    jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const height = railCardHeight(board.board().railDensity, board.effectiveCollapsed()) +
        Number(this.dataset['attentionExtra'] ?? 0) + Number(this.dataset['workflowExtra'] ?? 0) +
        (this.dataset['tabId'] === 'B' ? extraHeight : 0);
      return { top: 0, height } as DOMRect;
    });
    key(row('P'), 'ArrowLeft');
    await settle();
    key(row('P'), 'ArrowRight');
    await settle();
    board.move('C', -1);
    await settle();
    setStates({ C: 'running' });
    await settle();
    expect(board.metrics.snapshot().railShifts).toBe(0);
    extraHeight = 12;
    board.railStates.update((states) => new Map(states));
    await settle();
    expect(board.metrics.snapshot().railShifts).toBeGreaterThan(0);
    extraHeight = 0;
    const group = query('[data-rail-children]')!;
    group.append(row('C'));
    expect(rail().visibleIds()).toEqual(['P', 'C', 'B']);
    const before = board.metrics.snapshot();
    const beforeOrderMismatches = board.railOrderMismatches();
    board.railStates.update((states) => new Map(states));
    await settle();
    expect(board.railOrderMismatches()).toBeGreaterThan(beforeOrderMismatches);
    expect(board.metrics.snapshot().railShifts).toBe(before.railShifts);
  });

  it('uses 384/368/352/56 px across width boundaries and keeps the manual preference', async () => {
    const { board, width, query, store, settle } = mount([tab('P'), tab('B', 'P')]);
    const cases = [
      [0, 'sm', 352], [719, 'sm', 56], [720, 'sm', 352],
      [1119, 'sm', 352], [1120, 'md', 368], [1279, 'md', 368],
      [1280, 'lg', 384], [1759, 'lg', 384], [1760, 'xl', 384],
    ] as const;
    for (const [px, band, railWidth] of cases) {
      width.set(px);
      await settle();
      expect(board.band()).toBe(band);
      expect(query('ptah-canvas-rail aside')?.classList).toContain('w-[' + railWidth + 'px]');
    }
    board.toggleCollapse();
    width.set(719);
    await settle();
    board.toggleCollapse();
    width.set(720);
    await settle();
    expect(board.effectiveCollapsed()).toBe(true);
    expect(store.boardFor(workspacePath)).toEqual({ ...DEFAULT_BOARD_STATE, railSort: 'manual', railCollapsed: true });
    expect(query('ptah-canvas-rail [role="separator"]')).toBeNull();
    board.toggleCollapse();
    board.openBeside('B');
    board.dockOpen.set(true);
    await settle();
    expect(board.effectiveCollapsed()).toBe(false);
  });

  it('shows the running count with duplicate SDK tiles, a hidden workspace turn, agent-only activity and an untiled parent', async () => {
    const streaming = tab('P', undefined, { status: 'streaming' });
    const { store, hydrate, activeWorkspacePath, hiddenTabs, agents, query, row, settle } = mount([
      streaming, tab('Duplicate', undefined, { status: 'streaming', claudeSessionId: streaming.claudeSessionId }),
      tab('Agent', 'Untiled'), tab('Untiled', undefined, { status: 'streaming' }),
    ]);
    hiddenTabs.set([tab('Hidden', undefined, { status: 'streaming' })]);
    activeWorkspacePath.set('/hidden');
    store.hydrateWorkspace('/hidden', ['Hidden']);
    activeWorkspacePath.set(workspacePath);
    hydrate();
    store.removeTileOnly('Untiled');
    agents.set([{ parentSessionId: 'sdk-Agent', status: 'running' }]);
    await settle();
    expect(query('ptah-canvas-rail')?.textContent).toContain('3 / 15 running');
    expect(store.runningSessionCount()).toBe(3);
    expect(row('Untiled')).toBeNull();
    expect(row('Agent').getAttribute('aria-level')).toBe('1');
  });

  it('Tabs from the last Rail control to the first visible pane in swapped stacked order', async () => {
    const { board, key, row, query, settle } = mount([tab('P'), tab('B', 'P')]);
    board.openBeside('B');
    await settle();
    expect(row('B').getAttribute('aria-current')).toBe('true');
    expect(query('[data-pane-side="right"] [data-pane-control]')?.textContent).toBe('B');
    board.swapPanes();
    await settle();
    expect(board.announcement()).toContain('Panes swapped.');
    const last = query('[data-testid="rail-previous-sessions"]')!;
    last.focus();
    expect(key(last, 'Tab').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(query('[data-pane-side="right"] [data-pane-control]'));
    board.closePane('left');
    await settle();
    expect(board.announcement()).toBe('Pane closed. B stays open.');
  });

  it('keeps the child text and selection in place through a parent fold during a press', async () => {
    const { board, fixture, row, rail, key, settle } = mount([tab('P'), tab('Child', 'P')]);
    const child = row('Child');
    const label = child.querySelector<HTMLElement>('.rc-name') ?? child.querySelector<HTMLElement>('.rc-title')!;
    const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
    let text = walker.nextNode();
    while (text && !text.textContent?.includes('Child')) text = walker.nextNode();
    expect(text).toBeTruthy();
    const selection = document.getSelection()!;
    const pointer = (type: string) => Object.assign(new Event(type, { bubbles: true }), { pointerId: 7 });
    label.dispatchEvent(pointer('pointerdown'));
    selection.setBaseAndExtent(text!, 0, text!, text!.textContent!.length);
    document.dispatchEvent(new Event('selectionchange'));
    try {
      key(row('P'), 'ArrowLeft');
      await settle();
      expect(rail().visibleIds()).toEqual(['P']);
      expect(row('Child')).toBe(child);
      expect(selection.toString().trim()).toBe('Child');
      expect(board.holdTabId()).toBe('Child');
      const card = fixture.debugElement.queryAll(By.directive(CanvasRailCardComponent))
        .map(node => node.injector.get(CanvasRailCardComponent)).find(card => card.tabId() === 'Child');
      expect(card?.holdText()).toBe(true);
    } finally {
      selection.removeAllRanges();
      document.dispatchEvent(pointer('pointerup'));
    }
    await settle();
    expect(board.holdTabId()).toBeNull();
    expect(row('Child').closest('[hidden]')).not.toBeNull();
  });
});
