import { TestBed } from '@angular/core/testing';
import { Component, output, signal } from '@angular/core';

import { AppStateManager, VSCodeService } from '@ptah-extension/core';
import {
  WorkspaceIndexingService,
  type IndexingActionMessage,
  type IndexingUiState,
} from '@ptah-extension/workspace-indexing';

import {
  MemoryStateService,
  type MemoryPurgeStatus,
} from '../services/memory-state.service';
import { MemoryGraphStateService } from '../services/memory-graph-state.service';
import { MemoryRpcService } from '../services/memory-rpc.service';
import { MemoryDiagnosticsStateService } from '../services/memory-diagnostics-state.service';
import { TimelineStateService } from '../services/timeline-state.service';
import { VecEmbedderRecoveryService } from '../services/vec-embedder-recovery.service';

import { MemoryCuratorTabComponent } from './memory-curator-tab.component';
import { MemoryGraphViewComponent } from './graph/memory-graph-view.component';

@Component({
  selector: 'ptah-memory-graph-view',
  standalone: true,
  template: '<div data-testid="graph-stub"></div>',
})
class StubMemoryGraphViewComponent {
  public readonly openHealth = output<void>();
}

function stubGraphView(): void {
  TestBed.overrideComponent(MemoryCuratorTabComponent, {
    remove: { imports: [MemoryGraphViewComponent] },
    add: { imports: [StubMemoryGraphViewComponent] },
  });
}

import { MemoryPauseSwitchComponent } from './memory-pause-switch.component';
import { By } from '@angular/platform-browser';

function diagnosticsStateStub(): Partial<MemoryDiagnosticsStateService> {
  return {
    memoryEnabled: signal<boolean | null>(true).asReadonly(),
    memoryEnabledCommitted: signal<boolean | null>(true).asReadonly(),
    memoryPaused: signal(false).asReadonly(),
    memorySwitchSaving: signal(false).asReadonly(),
    memorySwitchError: signal<string | null>(null).asReadonly(),
    pausedNotice: signal<string | null>(null).asReadonly(),
    loadMemoryEnabled: jest.fn(() => Promise.resolve()),
    setMemoryEnabled: jest.fn(() => Promise.resolve()),
    triggers: signal(null).asReadonly(),
    lastRun: signal(null).asReadonly(),
    lastManualRun: signal(null).asReadonly(),
    recentEvents: signal([]).asReadonly(),
    dbHealth: signal(null).asReadonly(),
    storage: signal(null).asReadonly(),
    loading: signal(false).asReadonly(),
    error: signal(null).asReadonly(),
    loadError: signal(null).asReadonly(),
    hasActiveSession: signal(false).asReadonly(),
    curatorRunning: signal(false).asReadonly(),
    startPolling: jest.fn(),
    stopPolling: jest.fn(),
    refresh: jest.fn(() => Promise.resolve()),
    runNow: jest.fn(() => Promise.resolve()),
    setTriggers: jest.fn(() => Promise.resolve()),
  } as unknown as Partial<MemoryDiagnosticsStateService>;
}

function indexingServiceStub(
  uiState: IndexingUiState,
  actionMessage: IndexingActionMessage | null = null,
): Partial<WorkspaceIndexingService> {
  return {
    uiState: signal(
      uiState,
    ).asReadonly() as WorkspaceIndexingService['uiState'],
    status: signal(null).asReadonly() as WorkspaceIndexingService['status'],
    progress: signal(null).asReadonly() as WorkspaceIndexingService['progress'],
    completedAt: signal<number | null>(
      null,
    ).asReadonly() as WorkspaceIndexingService['completedAt'],
    handledMessageTypes:
      [] as unknown as WorkspaceIndexingService['handledMessageTypes'],
    handleMessage: jest.fn(),
    setWorkspaceAvailability: jest.fn(),
    loadStatus: jest.fn(() => Promise.resolve()),
    start: jest.fn(() => Promise.resolve()),
    pause: jest.fn(() => Promise.resolve()),
    resume: jest.fn(() => Promise.resolve()),
    cancel: jest.fn(() => Promise.resolve()),
    setPipelineEnabled: jest.fn(() => Promise.resolve()),
    dismissStale: jest.fn(() => Promise.resolve()),
    acknowledgeDisclosure: jest.fn(() => Promise.resolve()),
    isBusy: signal(false).asReadonly(),
    starting: signal(false).asReadonly(),
    runningOrigin: signal(null).asReadonly(),
    lastRun: signal(null).asReadonly(),
    actionMessage: signal(actionMessage).asReadonly(),
  } as unknown as Partial<WorkspaceIndexingService>;
}

function vscodeServiceStub(
  isElectron: boolean,
  unavailable: readonly string[] = [],
): Partial<VSCodeService> {
  return {
    config: signal({ isElectron }),
    isAvailableRemotely: (method: string) => !unavailable.includes(method),
    postMessage: jest.fn(),
  } as unknown as Partial<VSCodeService>;
}

/**
 * Smoke tests for {@link MemoryCuratorTabComponent}. Stubs the entire
 * {@link MemoryStateService} surface so no real RPC traffic is generated.
 */
/** Signal-backed purge status, like the real MemoryStateService. */
function purgeStub(): Pick<MemoryStateService, 'purge' | 'patchPurge'> {
  const purge = signal<MemoryPurgeStatus>({
    running: false,
    error: null,
    info: null,
  });
  return {
    purge,
    patchPurge: (patch) => purge.update((status) => ({ ...status, ...patch })),
  };
}

describe('MemoryCuratorTabComponent', () => {
  let stateMock: jest.Mocked<MemoryStateService>;

  beforeEach(async () => {
    const baseState = {
      entries: jest.fn(() => []),
      query: jest.fn(() => ''),
      tierFilter: jest.fn(() => 'all'),
      ...purgeStub(),
      scopeFilter: jest.fn(() => 'workspace'),
      stats: jest.fn(() => null),
      loading: jest.fn(() => false),
      error: jest.fn(() => null),
      filteredEntries: jest.fn(() => []),
      total: jest.fn(() => 0),
      hasMore: jest.fn(() => false),
      loadingMore: jest.fn(() => false),
      loadMore: jest.fn(() => Promise.resolve()),
      totalsByTier: jest.fn(() => ({
        core: 0,
        recall: 0,
        archival: 0,
        codeIndex: 0,
        total: 0,
      })),
      setQuery: jest.fn(),
      setTierFilter: jest.fn(),
      setScopeFilter: jest.fn(),
      refresh: jest.fn(() => Promise.resolve()),
      search: jest.fn(() => Promise.resolve()),
      pin: jest.fn(() => Promise.resolve()),
      unpin: jest.fn(() => Promise.resolve()),
      forget: jest.fn(() => Promise.resolve()),
      rebuildIndex: jest.fn(() => Promise.resolve()),
      rebuilding: jest.fn(() => false),
      rebuildResult: jest.fn(() => null),
      rebuildError: jest.fn(() => null),
      loadStats: jest.fn(() => Promise.resolve()),
      symbolQuery: jest.fn(() => ''),
      symbolItems: jest.fn(() => []),
      symbolTotal: jest.fn(() => 0),
      symbolLoading: jest.fn(() => false),
      symbolError: jest.fn(() => null),
      symbolOffset: jest.fn(() => 0),
      symbolLimit: jest.fn(() => 50),
      setSymbolQuery: jest.fn(),
      setSymbolPage: jest.fn(),
      loadSymbols: jest.fn(() => Promise.resolve()),
    } as unknown as jest.Mocked<MemoryStateService>;

    stateMock = baseState;

    stubGraphView();
    await TestBed.configureTestingModule({
      imports: [MemoryCuratorTabComponent],
      providers: [
        { provide: MemoryStateService, useValue: stateMock },
        { provide: VSCodeService, useValue: vscodeServiceStub(true) },
        {
          provide: MemoryDiagnosticsStateService,
          useValue: diagnosticsStateStub(),
        },
        {
          provide: MemoryRpcService,
          useValue: {
            listCorpora: jest.fn().mockResolvedValue({ corpora: [] }),
            searchIndex: jest
              .fn()
              .mockResolvedValue({ rows: [], bm25Only: false }),
            timeline: jest.fn().mockResolvedValue({ rows: [], anchorIndex: 0 }),
          },
        },
      ],
    }).compileComponents();
  });

  it('renders the tab and triggers refresh + loadStats on init', () => {
    const fixture = TestBed.createComponent(MemoryCuratorTabComponent);
    fixture.detectChanges();

    expect(stateMock.refresh).toHaveBeenCalled();
    expect(stateMock.loadStats).toHaveBeenCalled();

    const root = fixture.nativeElement as HTMLElement;
    (root.querySelector('[data-tab-id="list"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    const input = root.querySelector(
      'input[type="search"]',
    ) as HTMLInputElement | null;
    expect(input).not.toBeNull();
    expect(input?.placeholder ?? '').toContain('Search memory');

    const codeTab = root.querySelector(
      '[data-tab-id="code"]',
    ) as HTMLButtonElement;
    expect(codeTab).not.toBeNull();
    codeTab.click();
    fixture.detectChanges();
    expect(root.textContent ?? '').toContain('Rebuild memory search index');
  });
  it('removes a List forgotten node from graph state only after success', async () => {
    const fixture = TestBed.createComponent(MemoryCuratorTabComponent);
    const graph = TestBed.inject(MemoryGraphStateService);
    const remove = jest.spyOn(graph, 'removeNodes');
    stateMock.forget.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await fixture.componentInstance['onForget']('a');
    expect(remove).not.toHaveBeenCalled();
    await fixture.componentInstance['onForget']('a');
    expect(remove).toHaveBeenCalledWith(['a']);
  });

  it('opens Health from the graph view and emits viewChange', () => {
    const fixture = TestBed.createComponent(MemoryCuratorTabComponent);
    fixture.detectChanges();
    const emitted: string[] = [];
    fixture.componentInstance.viewChange.subscribe((v) => emitted.push(v));
    const graph = fixture.debugElement.query(
      By.directive(StubMemoryGraphViewComponent),
    );
    (graph.componentInstance as StubMemoryGraphViewComponent).openHealth.emit();
    fixture.detectChanges();
    expect(fixture.componentInstance['activeView']()).toBe('health');
    expect(emitted).toEqual(['health']);
    expect(
      (fixture.nativeElement as HTMLElement).querySelector(
        'ptah-memory-health-pane',
      ),
    ).not.toBeNull();
  });

  it('puts the inline Memory switch in the header and re-emits its pausedChange', () => {
    const fixture = TestBed.createComponent(MemoryCuratorTabComponent);
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const switchEl = root.querySelector('ptah-memory-pause-switch');
    expect(switchEl).not.toBeNull();
    expect(switchEl?.closest('header')).not.toBeNull();

    const emitted: boolean[] = [];
    fixture.componentInstance.pausedChange.subscribe((p) => emitted.push(p));
    const child = fixture.debugElement.query(
      By.directive(MemoryPauseSwitchComponent),
    ).componentInstance as MemoryPauseSwitchComponent;
    child.pausedChange.emit(true);

    expect(emitted).toEqual([true]);
  });

  it('schedules a debounced search when the input changes', () => {
    jest.useFakeTimers();
    try {
      const fixture = TestBed.createComponent(MemoryCuratorTabComponent);
      fixture.detectChanges();

      (
        (fixture.nativeElement as HTMLElement).querySelector(
          '[data-tab-id="list"]',
        ) as HTMLButtonElement
      ).click();
      fixture.detectChanges();
      const input = (fixture.nativeElement as HTMLElement).querySelector(
        'input[type="search"]',
      ) as HTMLInputElement;
      expect(input).not.toBeNull();

      input.value = 'auth flow';
      input.dispatchEvent(new Event('input'));
      expect(stateMock.search).not.toHaveBeenCalled();

      jest.advanceTimersByTime(400);
      expect(stateMock.search).toHaveBeenCalledWith('auth flow');
    } finally {
      jest.useRealTimers();
    }
  });

  it('clears pending List search debounce on destroy', () => {
    jest.useFakeTimers();
    try {
      const fixture = TestBed.createComponent(MemoryCuratorTabComponent);
      fixture.detectChanges();

      (
        (fixture.nativeElement as HTMLElement).querySelector(
          '[data-tab-id="list"]',
        ) as HTMLButtonElement
      ).click();
      fixture.detectChanges();
      const input = (fixture.nativeElement as HTMLElement).querySelector(
        'input[type="search"]',
      ) as HTMLInputElement;

      input.value = 'stale query';
      input.dispatchEvent(new Event('input'));
      fixture.destroy();

      jest.advanceTimersByTime(400);
      expect(stateMock.search).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('defaults to graph, excludes Knowledge boards/library, and switches to list and timeline on tab click', () => {
    const fixture = TestBed.createComponent(MemoryCuratorTabComponent);
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const tabIds = Array.from(
      root.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    ).map((b) => b.dataset['tabId']);
    expect(tabIds).toEqual(['graph', 'list', 'timeline', 'code', 'health']);

    expect(root.querySelector('[data-testid="graph-stub"]')).not.toBeNull();
    expect(fixture.componentInstance['activeView']()).toBe('graph');
    const listTab = root.querySelector(
      '[data-tab-id="list"]',
    ) as HTMLButtonElement;
    listTab.click();
    fixture.detectChanges();
    expect(
      root.querySelector('input[aria-label="Search memory entries"]'),
    ).not.toBeNull();

    const timelineTab = root.querySelector(
      '[data-tab-id="timeline"]',
    ) as HTMLButtonElement;
    expect(timelineTab).not.toBeNull();
    timelineTab.click();
    fixture.detectChanges();

    expect(root.querySelector('ptah-timeline-view')).not.toBeNull();
    expect(
      root.querySelector('input[aria-label="Search memory entries"]'),
    ).toBeNull();
  });

  it('accepts view input from the shell to select the active pane', () => {
    const fixture = TestBed.createComponent(MemoryCuratorTabComponent);
    fixture.componentRef.setInput('view', 'timeline');
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('ptah-timeline-view')).not.toBeNull();
    expect(root.querySelector('[data-testid="graph-stub"]')).toBeNull();
  });

  it('derives activeView from view input in routed mode so canceled navigation keeps the settled panel', () => {
    const fixture = TestBed.createComponent(MemoryCuratorTabComponent);
    fixture.componentRef.setInput('routed', true);
    fixture.componentRef.setInput('view', 'graph');
    fixture.detectChanges();

    const emitted: string[] = [];
    fixture.componentInstance.viewChange.subscribe((v) => emitted.push(v));

    const root = fixture.nativeElement as HTMLElement;
    const timelineTab = root.querySelector<HTMLButtonElement>(
      '[data-tab-id="timeline"]',
    );
    timelineTab?.focus();
    timelineTab?.click();
    fixture.detectChanges();

    expect(emitted).toEqual(['timeline']);
    expect(fixture.componentInstance['activeView']()).toBe('graph');
    expect(root.querySelector('[data-testid="graph-stub"]')).not.toBeNull();
    expect(root.querySelector('ptah-timeline-view')).toBeNull();

    // Parent notifies cancellation; focus returns to the settled Graph tab.
    fixture.componentRef.setInput('syncRevision', 1);
    fixture.detectChanges();
    expect(document.activeElement).toBe(
      root.querySelector('[data-tab-id="graph"]'),
    );
  });

  it('shows desktop-only placeholder when not on Electron and skips RPC init', async () => {
    TestBed.resetTestingModule();
    const stateMockNonElectron = {
      entries: jest.fn(() => []),
      query: jest.fn(() => ''),
      tierFilter: jest.fn(() => 'all'),
      ...purgeStub(),
      scopeFilter: jest.fn(() => 'workspace'),
      stats: jest.fn(() => null),
      loading: jest.fn(() => false),
      error: jest.fn(() => null),
      filteredEntries: jest.fn(() => []),
      total: jest.fn(() => 0),
      hasMore: jest.fn(() => false),
      loadingMore: jest.fn(() => false),
      loadMore: jest.fn(() => Promise.resolve()),
      totalsByTier: jest.fn(() => ({
        core: 0,
        recall: 0,
        archival: 0,
        codeIndex: 0,
        total: 0,
      })),
      setQuery: jest.fn(),
      setTierFilter: jest.fn(),
      setScopeFilter: jest.fn(),
      refresh: jest.fn(() => Promise.resolve()),
      search: jest.fn(() => Promise.resolve()),
      pin: jest.fn(() => Promise.resolve()),
      unpin: jest.fn(() => Promise.resolve()),
      forget: jest.fn(() => Promise.resolve()),
      rebuildIndex: jest.fn(() => Promise.resolve()),
      rebuilding: jest.fn(() => false),
      rebuildResult: jest.fn(() => null),
      rebuildError: jest.fn(() => null),
      loadStats: jest.fn(() => Promise.resolve()),
      symbolQuery: jest.fn(() => ''),
      symbolItems: jest.fn(() => []),
      symbolTotal: jest.fn(() => 0),
      symbolLoading: jest.fn(() => false),
      symbolError: jest.fn(() => null),
      symbolOffset: jest.fn(() => 0),
      symbolLimit: jest.fn(() => 50),
      setSymbolQuery: jest.fn(),
      setSymbolPage: jest.fn(),
      loadSymbols: jest.fn(() => Promise.resolve()),
    } as unknown as jest.Mocked<MemoryStateService>;

    stubGraphView();
    await TestBed.configureTestingModule({
      imports: [MemoryCuratorTabComponent],
      providers: [
        { provide: MemoryStateService, useValue: stateMockNonElectron },
        { provide: VSCodeService, useValue: vscodeServiceStub(false) },
        {
          provide: MemoryDiagnosticsStateService,
          useValue: diagnosticsStateStub(),
        },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(MemoryCuratorTabComponent);
    fixture.detectChanges();

    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('PtahCode desktop');

    // Verify no RPC traffic was issued in the non-Electron branch.
    expect(stateMockNonElectron.refresh).not.toHaveBeenCalled();
    expect(stateMockNonElectron.loadStats).not.toHaveBeenCalled();

    // Search box must not render in placeholder mode.
    const input = (fixture.nativeElement as HTMLElement).querySelector(
      'input[type="search"]',
    );
    expect(input).toBeNull();
  });
});

describe('MemoryCuratorTabComponent — purge toolbar', () => {
  let stateMock: jest.Mocked<MemoryStateService>;
  let rpcMock: { purgeBySubjectPattern: jest.Mock; stats: jest.Mock };

  async function flush(): Promise<void> {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  }
  let workspaceInfoSignal: ReturnType<
    typeof signal<{ name: string; path: string; type: string } | null>
  >;

  function setupTestBed(): void {
    stateMock = {
      entries: jest.fn(() => []),
      query: jest.fn(() => ''),
      tierFilter: jest.fn(() => 'all'),
      ...purgeStub(),
      scopeFilter: jest.fn(() => 'workspace'),
      stats: jest.fn(() => null),
      loading: jest.fn(() => false),
      error: jest.fn(() => null),
      filteredEntries: jest.fn(() => []),
      total: jest.fn(() => 0),
      hasMore: jest.fn(() => false),
      loadingMore: jest.fn(() => false),
      loadMore: jest.fn(() => Promise.resolve()),
      totalsByTier: jest.fn(() => ({
        core: 0,
        recall: 0,
        archival: 0,
        codeIndex: 0,
        total: 0,
      })),
      setQuery: jest.fn(),
      setTierFilter: jest.fn(),
      setScopeFilter: jest.fn(),
      refresh: jest.fn(() => Promise.resolve()),
      search: jest.fn(() => Promise.resolve()),
      pin: jest.fn(() => Promise.resolve()),
      unpin: jest.fn(() => Promise.resolve()),
      forget: jest.fn(() => Promise.resolve()),
      rebuildIndex: jest.fn(() => Promise.resolve()),
      rebuilding: jest.fn(() => false),
      rebuildResult: jest.fn(() => null),
      rebuildError: jest.fn(() => null),
      loadStats: jest.fn(() => Promise.resolve()),
      symbolQuery: jest.fn(() => ''),
      symbolItems: jest.fn(() => []),
      symbolTotal: jest.fn(() => 0),
      symbolLoading: jest.fn(() => false),
      symbolError: jest.fn(() => null),
      symbolOffset: jest.fn(() => 0),
      symbolLimit: jest.fn(() => 50),
      setSymbolQuery: jest.fn(),
      setSymbolPage: jest.fn(),
      loadSymbols: jest.fn(() => Promise.resolve()),
    } as unknown as jest.Mocked<MemoryStateService>;

    rpcMock = {
      purgeBySubjectPattern: jest.fn(),
      stats: jest.fn(() => Promise.resolve({})),
    };

    stubGraphView();
    TestBed.configureTestingModule({
      imports: [MemoryCuratorTabComponent],
      providers: [
        { provide: MemoryStateService, useValue: stateMock },
        { provide: MemoryRpcService, useValue: rpcMock },
        {
          provide: AppStateManager,
          useValue: { workspaceInfo: workspaceInfoSignal },
        },
        { provide: VSCodeService, useValue: vscodeServiceStub(true) },
        {
          provide: MemoryDiagnosticsStateService,
          useValue: diagnosticsStateStub(),
        },
      ],
    });
  }

  beforeEach(() => {
    TestBed.resetTestingModule();
    workspaceInfoSignal = signal<{
      name: string;
      path: string;
      type: string;
    } | null>({ name: 'w', path: '/ws', type: 'workspace' });
  });

  function gotoMaintenance(root: HTMLElement): void {
    const maintenanceTab = root.querySelector(
      '[data-tab-id="health"]',
    ) as HTMLButtonElement | null;
    if (!maintenanceTab) {
      throw new Error('Health tab not found in rendered template');
    }
    maintenanceTab.click();
  }

  function getPurgeButton(root: HTMLElement): HTMLButtonElement {
    const buttons = Array.from(root.querySelectorAll('button'));
    const purgeBtn = buttons.find((b) =>
      (b.textContent ?? '').trim().startsWith('Purge'),
    );
    if (!purgeBtn) {
      throw new Error('Purge button not found in rendered template');
    }
    return purgeBtn as HTMLButtonElement;
  }

  function getPurgeInput(root: HTMLElement): HTMLInputElement {
    const input = root.querySelector('#memory-purge-pattern');
    if (!input) throw new Error('Purge pattern input not found');
    return input as HTMLInputElement;
  }

  it('disables the Purge button when pattern is empty even if workspace is present', () => {
    setupTestBed();
    const fixture = TestBed.createComponent(MemoryCuratorTabComponent);
    fixture.detectChanges();
    gotoMaintenance(fixture.nativeElement as HTMLElement);
    fixture.detectChanges();

    const btn = getPurgeButton(fixture.nativeElement as HTMLElement);
    expect(btn.disabled).toBe(true);
  });

  it('disables the Purge button when workspaceRoot is null even if pattern is non-empty', () => {
    workspaceInfoSignal = signal<{
      name: string;
      path: string;
      type: string;
    } | null>(null);
    setupTestBed();
    const fixture = TestBed.createComponent(MemoryCuratorTabComponent);
    fixture.detectChanges();
    gotoMaintenance(fixture.nativeElement as HTMLElement);
    fixture.detectChanges();

    const input = getPurgeInput(fixture.nativeElement as HTMLElement);
    input.value = 'foo';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const btn = getPurgeButton(fixture.nativeElement as HTMLElement);
    expect(btn.disabled).toBe(true);
    expect(btn.getAttribute('title')).toBe('Open a workspace to purge memory.');
  });

  const worktree = { checkout: 'PtahCode', worktree: 'fix-memory' };

  async function confirmText(): Promise<string> {
    const fixture = TestBed.createComponent(MemoryCuratorTabComponent);
    fixture.detectChanges();
    gotoMaintenance(fixture.nativeElement as HTMLElement);
    fixture.detectChanges();
    const input = getPurgeInput(fixture.nativeElement as HTMLElement);
    input.value = 'foo';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(false);
    try {
      getPurgeButton(fixture.nativeElement as HTMLElement).click();
      await flush();
      return String(confirmSpy.mock.calls[0]?.[0] ?? '');
    } finally {
      confirmSpy.mockRestore();
    }
  }

  it('names both folders and the quarantined entries before a purge from a worktree', async () => {
    setupTestBed();
    rpcMock.stats.mockResolvedValue({ linkedWorktree: worktree });
    expect(await confirmText()).toBe(
      "Delete all memory entries whose subject matches 'foo' (mode: substring) from two folders: the main checkout 'PtahCode', which all its worktrees share, and this worktree 'fix-memory'? Quarantined entries, which the list does not show, are deleted too. This cannot be undone.",
    );
    expect(rpcMock.stats).toHaveBeenCalledWith('/ws', 'workspace');
    expect(rpcMock.purgeBySubjectPattern).not.toHaveBeenCalled();
  });

  it('keeps the question short from the main checkout', async () => {
    setupTestBed();
    expect(await confirmText()).toBe(
      "Delete all memory entries whose subject matches 'foo' (mode: substring) in this workspace? Quarantined entries, which the list does not show, are deleted too. This cannot be undone.",
    );
  });

  it('asks nothing and deletes nothing when the folders cannot be read', async () => {
    setupTestBed();
    rpcMock.stats.mockRejectedValue(new Error('offline'));
    const warn = jest.spyOn(console, 'warn').mockImplementation();
    expect(await confirmText()).toBe('');
    expect(rpcMock.purgeBySubjectPattern).not.toHaveBeenCalled();
    expect(stateMock.purge?.()).toMatchObject({
      running: false,
      error: 'Could not check which folders this deletes from. Try again.',
    });
    warn.mockRestore();
  });

  it.each([
    [null, 'Match memory subjects in this workspace'],
    [
      {
        core: 0,
        recall: 0,
        archival: 0,
        codeIndex: 0,
        lastCuratedAt: null,
        linkedWorktree: worktree,
      },
      "Match memory subjects in the main checkout 'PtahCode', which all its worktrees share, and in this worktree 'fix-memory'",
    ],
  ])('the hint names what the purge covers (%#)', (stats, hint) => {
    setupTestBed();
    stateMock.stats.mockReturnValue(stats);
    const fixture = TestBed.createComponent(MemoryCuratorTabComponent);
    fixture.detectChanges();
    gotoMaintenance(fixture.nativeElement as HTMLElement);
    fixture.detectChanges();
    const text = (fixture.nativeElement as HTMLElement).textContent?.replace(
      /\s+/g,
      ' ',
    );
    expect(text).toContain(hint);
    expect(text).toContain(
      'including quarantined entries hidden from the list',
    );
  });

  it('does not call RPC when window.confirm returns false', async () => {
    setupTestBed();
    const fixture = TestBed.createComponent(MemoryCuratorTabComponent);
    fixture.detectChanges();
    gotoMaintenance(fixture.nativeElement as HTMLElement);
    fixture.detectChanges();

    const input = getPurgeInput(fixture.nativeElement as HTMLElement);
    input.value = 'node_modules';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(false);
    try {
      const btn = getPurgeButton(fixture.nativeElement as HTMLElement);
      btn.click();
      // Flush the scope check and confirm=false path microtasks rather
      // than awaiting zone stability (WorkspaceIndexingService is unstubbed here
      // and keeps the zone busy, so whenStable() never resolves).
      await flush();

      expect(rpcMock.purgeBySubjectPattern).not.toHaveBeenCalled();
    } finally {
      confirmSpy.mockRestore();
    }
  });

  it('sets the info banner and refreshes state on successful purge', async () => {
    setupTestBed();
    rpcMock.purgeBySubjectPattern.mockResolvedValue({ deleted: 4 });
    const fixture = TestBed.createComponent(MemoryCuratorTabComponent);
    fixture.detectChanges();
    gotoMaintenance(fixture.nativeElement as HTMLElement);
    fixture.detectChanges();

    const input = getPurgeInput(fixture.nativeElement as HTMLElement);
    input.value = 'foo';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(true);
    try {
      const btn = getPurgeButton(fixture.nativeElement as HTMLElement);
      btn.click();
      // flush microtasks for the async runPurge chain
      await flush();
      fixture.detectChanges();

      expect(rpcMock.purgeBySubjectPattern).toHaveBeenCalledWith(
        'foo',
        'substring',
        '/ws',
      );
      const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(text).toContain('Deleted 4 entries.');
      expect(stateMock.refresh).toHaveBeenCalled();
      expect(stateMock.loadStats).toHaveBeenCalled();
    } finally {
      confirmSpy.mockRestore();
    }
  });

  it('sets the error banner when RPC rejects', async () => {
    setupTestBed();
    rpcMock.purgeBySubjectPattern.mockRejectedValue(
      new Error('store unavailable'),
    );
    const fixture = TestBed.createComponent(MemoryCuratorTabComponent);
    fixture.detectChanges();
    gotoMaintenance(fixture.nativeElement as HTMLElement);
    fixture.detectChanges();

    const input = getPurgeInput(fixture.nativeElement as HTMLElement);
    input.value = 'foo';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(true);
    try {
      const btn = getPurgeButton(fixture.nativeElement as HTMLElement);
      btn.click();
      await flush();
      fixture.detectChanges();

      const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(text).toContain(
        'Could not delete the matching memories. See the logs for details.',
      );
      expect(text).not.toContain('store unavailable');
    } finally {
      confirmSpy.mockRestore();
    }
  });

  it('prevents re-entrant purge while one is in flight', async () => {
    setupTestBed();
    let resolveRpc: (value: { deleted: number }) => void = () => {
      /* assigned below */
    };
    rpcMock.purgeBySubjectPattern.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRpc = resolve;
        }),
    );

    const fixture = TestBed.createComponent(MemoryCuratorTabComponent);
    fixture.detectChanges();
    gotoMaintenance(fixture.nativeElement as HTMLElement);
    fixture.detectChanges();

    const input = getPurgeInput(fixture.nativeElement as HTMLElement);
    input.value = 'foo';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(true);
    try {
      const btn = getPurgeButton(fixture.nativeElement as HTMLElement);
      btn.click();
      await flush();
      fixture.detectChanges();

      // Second click while in flight: onPurge() should early-return.
      btn.click();
      await flush();

      expect(rpcMock.purgeBySubjectPattern).toHaveBeenCalledTimes(1);

      resolveRpc({ deleted: 1 });
      await flush();
    } finally {
      confirmSpy.mockRestore();
    }
  });

  it('clears purgeInfo and purgeError banners when the pattern input changes', async () => {
    setupTestBed();
    rpcMock.purgeBySubjectPattern.mockResolvedValue({ deleted: 2 });
    const fixture = TestBed.createComponent(MemoryCuratorTabComponent);
    fixture.detectChanges();
    gotoMaintenance(fixture.nativeElement as HTMLElement);
    fixture.detectChanges();

    const input = getPurgeInput(fixture.nativeElement as HTMLElement);
    input.value = 'foo';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(true);
    try {
      const btn = getPurgeButton(fixture.nativeElement as HTMLElement);
      btn.click();
      await flush();
      fixture.detectChanges();

      let text = (fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(text).toContain('Deleted 2 entries.');

      // After successful purge, pattern is cleared; typing a new pattern
      // must clear the success banner.
      const inputAfter = getPurgeInput(fixture.nativeElement as HTMLElement);
      inputAfter.value = 'bar';
      inputAfter.dispatchEvent(new Event('input'));
      fixture.detectChanges();

      text = (fixture.nativeElement as HTMLElement).textContent ?? '';
      expect(text).not.toContain('Deleted 2 entries.');
    } finally {
      confirmSpy.mockRestore();
    }
  });
});

describe('MemoryCuratorTabComponent — workspace switch', () => {
  let workspaceInfoSignal: ReturnType<
    typeof signal<{ name: string; path: string; type: string } | null>
  >;
  let scope: 'workspace' | 'all';

  function buildStateMock(): jest.Mocked<MemoryStateService> {
    return {
      entries: jest.fn(() => []),
      query: jest.fn(() => ''),
      tierFilter: jest.fn(() => 'all'),
      ...purgeStub(),
      scopeFilter: jest.fn(() => scope),
      stats: jest.fn(() => null),
      loading: jest.fn(() => false),
      error: jest.fn(() => null),
      filteredEntries: jest.fn(() => []),
      total: jest.fn(() => 0),
      hasMore: jest.fn(() => false),
      loadingMore: jest.fn(() => false),
      loadMore: jest.fn(() => Promise.resolve()),
      totalsByTier: jest.fn(() => ({
        core: 0,
        recall: 0,
        archival: 0,
        codeIndex: 0,
        total: 0,
      })),
      setQuery: jest.fn(),
      setTierFilter: jest.fn(),
      setScopeFilter: jest.fn(),
      refresh: jest.fn(() => Promise.resolve()),
      search: jest.fn(() => Promise.resolve()),
      pin: jest.fn(() => Promise.resolve()),
      unpin: jest.fn(() => Promise.resolve()),
      forget: jest.fn(() => Promise.resolve()),
      rebuildIndex: jest.fn(() => Promise.resolve()),
      rebuilding: jest.fn(() => false),
      rebuildResult: jest.fn(() => null),
      rebuildError: jest.fn(() => null),
      loadStats: jest.fn(() => Promise.resolve()),
      symbolQuery: jest.fn(() => ''),
      symbolItems: jest.fn(() => []),
      symbolTotal: jest.fn(() => 0),
      symbolLoading: jest.fn(() => false),
      symbolError: jest.fn(() => null),
      symbolOffset: jest.fn(() => 0),
      symbolLimit: jest.fn(() => 50),
      setSymbolQuery: jest.fn(),
      setSymbolPage: jest.fn(),
      loadSymbols: jest.fn(() => Promise.resolve()),
    } as unknown as jest.Mocked<MemoryStateService>;
  }

  function render(state: jest.Mocked<MemoryStateService>) {
    TestBed.resetTestingModule();
    stubGraphView();
    TestBed.configureTestingModule({
      imports: [MemoryCuratorTabComponent],
      providers: [
        { provide: MemoryStateService, useValue: state },
        {
          provide: MemoryRpcService,
          useValue: { purgeBySubjectPattern: jest.fn() },
        },
        { provide: VSCodeService, useValue: vscodeServiceStub(true) },
        {
          provide: MemoryDiagnosticsStateService,
          useValue: diagnosticsStateStub(),
        },
        {
          provide: AppStateManager,
          useValue: { workspaceInfo: workspaceInfoSignal },
        },
        {
          provide: WorkspaceIndexingService,
          useValue: indexingServiceStub({ kind: 'never-indexed' }),
        },
      ],
    });
    return TestBed.createComponent(MemoryCuratorTabComponent);
  }

  beforeEach(() => {
    workspaceInfoSignal = signal<{
      name: string;
      path: string;
      type: string;
    } | null>({ name: 'a', path: '/ws-a', type: 'workspace' });
  });

  it('performs one list, stats, and symbol load on initial mount', () => {
    scope = 'workspace';
    const state = buildStateMock();
    const fixture = render(state);

    fixture.detectChanges();

    expect(state.refresh).toHaveBeenCalledTimes(1);
    expect(state.loadStats).toHaveBeenCalledTimes(1);
    expect(state.loadSymbols).toHaveBeenCalledTimes(1);
  });

  it('reloads list + stats when the active workspace switches (workspace scope)', () => {
    scope = 'workspace';
    const state = buildStateMock();
    const fixture = render(state);
    fixture.detectChanges(); // ngOnInit + first effect run (records /ws-a)

    state.refresh.mockClear();
    state.loadStats.mockClear();
    state.loadSymbols.mockClear();

    workspaceInfoSignal.set({ name: 'b', path: '/ws-b', type: 'workspace' });
    fixture.detectChanges(); // flush the workspace-switch effect

    expect(state.refresh).toHaveBeenCalled();
    expect(state.loadStats).toHaveBeenCalled();
    expect(state.loadSymbols).toHaveBeenCalled();
  });

  it('skips the refetch on switch when scope is "all" (data is identical)', () => {
    scope = 'all';
    const state = buildStateMock();
    const fixture = render(state);
    fixture.detectChanges();

    state.refresh.mockClear();
    state.loadStats.mockClear();

    workspaceInfoSignal.set({ name: 'b', path: '/ws-b', type: 'workspace' });
    fixture.detectChanges();

    expect(state.refresh).not.toHaveBeenCalled();
    expect(state.loadStats).not.toHaveBeenCalled();
  });

  it('still refreshes the indexing status and diagnostics on switch when scope is "all"', () => {
    scope = 'all';
    const state = buildStateMock();
    const fixture = render(state);
    fixture.detectChanges();
    const indexing = TestBed.inject(WorkspaceIndexingService);
    const diagnostics = TestBed.inject(MemoryDiagnosticsStateService);
    jest.mocked(indexing.loadStatus).mockClear();
    jest.mocked(diagnostics.refresh).mockClear();
    state.loadSymbols.mockClear();

    workspaceInfoSignal.set({ name: 'b', path: '/ws-b', type: 'workspace' });
    fixture.detectChanges();

    expect(indexing.loadStatus).toHaveBeenCalledTimes(1);
    expect(indexing.loadStatus).toHaveBeenCalledWith('/ws-b');
    expect(diagnostics.refresh).toHaveBeenCalledTimes(1);
    expect(state.loadSymbols).not.toHaveBeenCalled();
  });

  // Issue 7 — baseline-mismatch-at-first-flush. A switch that lands between
  // component construction and the effect's first flush must be treated as a
  // real switch (extra fetch), not silently recorded as the baseline. The
  // switch effect's onWorkspaceSwitch adds one load pass on top of the single
  // ngOnInit pass.
  it('fetches for the post-switch workspace when a switch races the first flush', () => {
    scope = 'workspace';
    const state = buildStateMock();
    const fixture = render(state); // constructs, seeding the baseline as '/ws-a'

    // Switch BEFORE the first change detection (which runs ngOnInit + every
    // constructor effect's first flush together).
    workspaceInfoSignal.set({ name: 'b', path: '/ws-b', type: 'workspace' });

    fixture.detectChanges();

    expect(state.loadSymbols).toHaveBeenCalledTimes(2);
  });

  it('clears pending List search debounce when the workspace changes', () => {
    jest.useFakeTimers();
    try {
      scope = 'workspace';
      const state = buildStateMock();
      const fixture = render(state);
      fixture.detectChanges();

      (
        (fixture.nativeElement as HTMLElement).querySelector(
          '[data-tab-id="list"]',
        ) as HTMLButtonElement
      ).click();
      fixture.detectChanges();

      const input = (fixture.nativeElement as HTMLElement).querySelector(
        'input[type="search"]',
      ) as HTMLInputElement;
      input.value = 'ws-a query';
      input.dispatchEvent(new Event('input'));

      workspaceInfoSignal.set({ name: 'b', path: '/ws-b', type: 'workspace' });
      fixture.detectChanges();

      jest.advanceTimersByTime(400);
      expect(state.search).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('MemoryCuratorTabComponent — indexing banner three-state predicate', () => {
  function buildStateMock(): jest.Mocked<MemoryStateService> {
    return {
      entries: jest.fn(() => []),
      query: jest.fn(() => ''),
      tierFilter: jest.fn(() => 'all'),
      ...purgeStub(),
      scopeFilter: jest.fn(() => 'workspace'),
      stats: jest.fn(() => null),
      loading: jest.fn(() => false),
      error: jest.fn(() => null),
      filteredEntries: jest.fn(() => []),
      total: jest.fn(() => 0),
      hasMore: jest.fn(() => false),
      loadingMore: jest.fn(() => false),
      loadMore: jest.fn(() => Promise.resolve()),
      totalsByTier: jest.fn(() => ({
        core: 0,
        recall: 0,
        archival: 0,
        codeIndex: 0,
        total: 0,
      })),
      setQuery: jest.fn(),
      setTierFilter: jest.fn(),
      setScopeFilter: jest.fn(),
      refresh: jest.fn(() => Promise.resolve()),
      search: jest.fn(() => Promise.resolve()),
      pin: jest.fn(() => Promise.resolve()),
      unpin: jest.fn(() => Promise.resolve()),
      forget: jest.fn(() => Promise.resolve()),
      rebuildIndex: jest.fn(() => Promise.resolve()),
      rebuilding: jest.fn(() => false),
      rebuildResult: jest.fn(() => null),
      rebuildError: jest.fn(() => null),
      loadStats: jest.fn(() => Promise.resolve()),
      symbolQuery: jest.fn(() => ''),
      symbolItems: jest.fn(() => []),
      symbolTotal: jest.fn(() => 0),
      symbolLoading: jest.fn(() => false),
      symbolError: jest.fn(() => null),
      symbolOffset: jest.fn(() => 0),
      symbolLimit: jest.fn(() => 50),
      setSymbolQuery: jest.fn(),
      setSymbolPage: jest.fn(),
      loadSymbols: jest.fn(() => Promise.resolve()),
    } as unknown as jest.Mocked<MemoryStateService>;
  }

  function renderWith(uiState: IndexingUiState): HTMLElement {
    TestBed.resetTestingModule();
    const workspaceInfoSignal = signal<{
      name: string;
      path: string;
      type: string;
    } | null>({ name: 'w', path: '/ws', type: 'workspace' });

    stubGraphView();
    TestBed.configureTestingModule({
      imports: [MemoryCuratorTabComponent],
      providers: [
        { provide: MemoryStateService, useValue: buildStateMock() },
        {
          provide: MemoryRpcService,
          useValue: { purgeBySubjectPattern: jest.fn() },
        },
        { provide: VSCodeService, useValue: vscodeServiceStub(true) },
        {
          provide: MemoryDiagnosticsStateService,
          useValue: diagnosticsStateStub(),
        },
        {
          provide: AppStateManager,
          useValue: { workspaceInfo: workspaceInfoSignal },
        },
        {
          provide: WorkspaceIndexingService,
          useValue: indexingServiceStub(uiState),
        },
      ],
    });

    const fixture = TestBed.createComponent(MemoryCuratorTabComponent);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('renders the warning banner when both indexes are empty (never-indexed)', () => {
    const root = renderWith({ kind: 'never-indexed' });
    const neverIndexed = root.querySelector(
      '[data-testid="memory-banner-never-indexed"]',
    );
    const codeOnly = root.querySelector(
      '[data-testid="memory-banner-code-only"]',
    );
    expect(neverIndexed).not.toBeNull();
    expect(codeOnly).toBeNull();
    expect(neverIndexed?.textContent ?? '').toContain(
      'This workspace has no code index yet.',
    );
  });

  it('renders the informational code-only banner without an action button', () => {
    const root = renderWith({
      kind: 'code-only-no-memory',
      codeSymbolCount: 6992,
    });
    const codeOnly = root.querySelector(
      '[data-testid="memory-banner-code-only"]',
    );
    const neverIndexed = root.querySelector(
      '[data-testid="memory-banner-never-indexed"]',
    );
    expect(codeOnly).not.toBeNull();
    expect(neverIndexed).toBeNull();

    const text = codeOnly?.textContent ?? '';
    expect(text).toContain('Code index ready — chat to populate memory');
    expect(text).toContain('6992 symbols');

    expect(codeOnly?.querySelector('button')).toBeNull();
  });

  it('hides both banners when the indexed state is reported', () => {
    const root = renderWith({
      kind: 'indexed',
      lastIndexedAt: 1700000000000,
      isNonGit: false,
    });
    expect(
      root.querySelector('[data-testid="memory-banner-never-indexed"]'),
    ).toBeNull();
    expect(
      root.querySelector('[data-testid="memory-banner-code-only"]'),
    ).toBeNull();
  });
});

describe('MemoryCuratorTabComponent — rebuild state and banner action message', () => {
  const rebuilding = signal(false);
  const rebuildResult = signal<{
    at: number;
    rebuiltFts: boolean;
    rebuiltVec: boolean;
  } | null>(null);
  const error = signal<string | null>(null);
  const rebuildError = signal<string | null>(null);

  function buildStateMock(): jest.Mocked<MemoryStateService> {
    return {
      entries: jest.fn(() => []),
      query: jest.fn(() => ''),
      tierFilter: jest.fn(() => 'all'),
      ...purgeStub(),
      scopeFilter: jest.fn(() => 'workspace'),
      stats: jest.fn(() => null),
      loading: jest.fn(() => false),
      error: error.asReadonly(),
      filteredEntries: jest.fn(() => []),
      total: jest.fn(() => 0),
      hasMore: jest.fn(() => false),
      loadingMore: jest.fn(() => false),
      loadMore: jest.fn(() => Promise.resolve()),
      totalsByTier: jest.fn(() => ({
        core: 0,
        recall: 0,
        archival: 0,
        codeIndex: 0,
        total: 0,
      })),
      setQuery: jest.fn(),
      setTierFilter: jest.fn(),
      setScopeFilter: jest.fn(),
      refresh: jest.fn(() => Promise.resolve()),
      search: jest.fn(() => Promise.resolve()),
      pin: jest.fn(() => Promise.resolve()),
      unpin: jest.fn(() => Promise.resolve()),
      forget: jest.fn(() => Promise.resolve()),
      rebuildIndex: jest.fn(() => Promise.resolve()),
      rebuilding: rebuilding.asReadonly(),
      rebuildResult: rebuildResult.asReadonly(),
      rebuildError: rebuildError.asReadonly(),
      loadStats: jest.fn(() => Promise.resolve()),
      symbolQuery: jest.fn(() => ''),
      symbolItems: jest.fn(() => []),
      symbolTotal: jest.fn(() => 0),
      symbolLoading: jest.fn(() => false),
      symbolError: jest.fn(() => null),
      symbolOffset: jest.fn(() => 0),
      symbolLimit: jest.fn(() => 50),
      setSymbolQuery: jest.fn(),
      setSymbolPage: jest.fn(),
      loadSymbols: jest.fn(() => Promise.resolve()),
    } as unknown as jest.Mocked<MemoryStateService>;
  }

  function render(
    uiState: IndexingUiState = {
      kind: 'indexed',
      lastIndexedAt: 1,
      isNonGit: false,
    },
    actionMessage: IndexingActionMessage | null = null,
    unavailable: readonly string[] = [],
  ) {
    TestBed.resetTestingModule();
    const state = buildStateMock();
    const indexing = indexingServiceStub(uiState, actionMessage);
    stubGraphView();
    TestBed.configureTestingModule({
      imports: [MemoryCuratorTabComponent],
      providers: [
        { provide: MemoryStateService, useValue: state },
        {
          provide: MemoryRpcService,
          useValue: {
            listCorpora: jest.fn().mockResolvedValue({ corpora: [] }),
            searchIndex: jest
              .fn()
              .mockResolvedValue({ rows: [], bm25Only: false }),
            timeline: jest.fn().mockResolvedValue({ rows: [], anchorIndex: 0 }),
          },
        },
        {
          provide: VSCodeService,
          useValue: vscodeServiceStub(true, unavailable),
        },
        {
          provide: MemoryDiagnosticsStateService,
          useValue: diagnosticsStateStub(),
        },
        {
          provide: AppStateManager,
          useValue: {
            workspaceInfo: signal({
              name: 'w',
              path: '/ws',
              type: 'workspace',
            }),
          },
        },
        { provide: WorkspaceIndexingService, useValue: indexing },
      ],
    });
    const fixture = TestBed.createComponent(MemoryCuratorTabComponent);
    fixture.detectChanges();
    return { fixture, state, indexing };
  }

  function openCodeView(root: HTMLElement): void {
    const codeTab = root.querySelector(
      '[data-tab-id="code"]',
    ) as HTMLButtonElement;
    codeTab.click();
  }

  beforeEach(() => {
    rebuilding.set(false);
    rebuildResult.set(null);
    error.set(null);
    rebuildError.set(null);
  });

  it('labels the rebuild button and binds busy to rebuilding()', () => {
    const { fixture, state } = render();
    const root = fixture.nativeElement as HTMLElement;
    openCodeView(root);
    fixture.detectChanges();
    const button = root.querySelector(
      '[data-testid="memory-rebuild-index"]',
    ) as HTMLButtonElement;
    expect(button.getAttribute('aria-label')).toBe(
      'Rebuild memory search index',
    );
    expect(button.textContent?.trim()).toBe('Rebuild memory search index');
    expect(button.disabled).toBe(false);
    button.click();
    expect(state.rebuildIndex).toHaveBeenCalled();

    rebuilding.set(true);
    fixture.detectChanges();
    expect(button.disabled).toBe(true);
    expect(button.querySelector('.loading-spinner')).not.toBeNull();
  });

  it.each([
    [true, true, 'Memory search index rebuilt (full-text: yes, vectors: yes)'],
    [
      true,
      false,
      'Memory search index rebuilt (full-text: yes, vectors: unavailable)',
    ],
  ])('renders the rebuild result (fts %s, vec %s)', (fts, vec, text) => {
    const { fixture } = render();
    const root = fixture.nativeElement as HTMLElement;
    openCodeView(root);
    rebuildResult.set({ at: 1, rebuiltFts: fts, rebuiltVec: vec });
    fixture.detectChanges();
    const line = root.querySelector('[data-testid="memory-rebuild-result"]');
    expect(line?.getAttribute('role')).toBe('status');
    expect(line?.textContent?.trim()).toBe(text);
  });

  it('does not show the shared list/stats error() in the code view', () => {
    const { fixture } = render();
    const root = fixture.nativeElement as HTMLElement;
    openCodeView(root);
    error.set('Could not load memories. Try again.');
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="memory-code-error"]')).toBeNull();
  });

  it('shows a rebuild failure from rebuildError() as an alert in the code view', () => {
    const { fixture } = render();
    const root = fixture.nativeElement as HTMLElement;
    openCodeView(root);
    rebuildError.set(
      'Could not rebuild the memory search index. See the logs for details.',
    );
    fixture.detectChanges();
    const alert = root.querySelector('[data-testid="memory-code-error"]');
    expect(alert?.getAttribute('role')).toBe('alert');
    expect(alert?.textContent?.trim()).toBe(
      'Could not rebuild the memory search index. See the logs for details.',
    );
  });

  it('passes the indexing action message to the banner as role="alert"', () => {
    const { fixture } = render(
      { kind: 'never-indexed' },
      {
        tone: 'error',
        text: 'The code indexer is not ready yet. Open a workspace folder and try again.',
      },
    );
    const message = (fixture.nativeElement as HTMLElement).querySelector(
      '[data-testid="memory-banner-action-message"]',
    );
    expect(message?.getAttribute('role')).toBe('alert');
    expect(message?.textContent?.trim()).toBe(
      'The code indexer is not ready yet. Open a workspace folder and try again.',
    );
  });

  it('renders the banner error with a fixed sentence, not the raw message', () => {
    const { fixture } = render({
      kind: 'error',
      message: 'SQLITE_BUSY at /home/secret/db',
    });
    const banner = (fixture.nativeElement as HTMLElement).querySelector(
      '[data-testid="memory-banner-error"]',
    );
    expect(banner?.textContent).toContain(
      'Code indexing failed. Details are in Code index → Advanced indexing.',
    );
    expect(banner?.textContent).not.toContain('SQLITE_BUSY');
  });

  it('banner Index now calls the indexing service start directly', () => {
    const { fixture, indexing } = render({ kind: 'never-indexed' });
    const button = (fixture.nativeElement as HTMLElement).querySelector(
      '[aria-label="Index workspace now"]',
    ) as HTMLButtonElement;
    button.click();
    expect(indexing.start).toHaveBeenCalledWith('/ws', false);
  });

  it('offers no Dismiss when the client cannot dismiss a stale index', () => {
    const { fixture } = render(
      {
        kind: 'stale',
        prevSha: 'a',
        currentSha: 'b',
        lastDismissedSha: null,
      },
      null,
      ['indexing:dismissStale'],
    );
    const banner = (fixture.nativeElement as HTMLElement).querySelector(
      '[data-testid="memory-banner-stale"]',
    );
    const labels = Array.from(banner?.querySelectorAll('button') ?? []).map(
      (b) => b.textContent?.trim(),
    );
    expect(labels).toEqual(['Re-index']);
  });

  it('stale banner Dismiss calls dismissStale on the indexing service', () => {
    const { fixture, indexing } = render({
      kind: 'stale',
      prevSha: 'a',
      currentSha: 'b',
      lastDismissedSha: null,
    });
    const banner = (fixture.nativeElement as HTMLElement).querySelector(
      '[data-testid="memory-banner-stale"]',
    );
    const dismiss = Array.from(banner?.querySelectorAll('button') ?? []).find(
      (b) => b.textContent?.trim() === 'Dismiss',
    ) as HTMLButtonElement;
    dismiss.click();
    expect(indexing.dismissStale).toHaveBeenCalledWith('/ws');
  });
});

describe('MemoryCuratorTabComponent — tab meta states and alert row cap', () => {
  it('derives Graph, List, Timeline, Code index, and Health tab metas without mounting panes', () => {
    TestBed.resetTestingModule();
    stubGraphView();
    const statsSig = signal<{
      core: number;
      recall: number;
      archival: number;
      codeIndex: number;
      lastCuratedAt: number | null;
    } | null>(null);
    const statsErrorSig = signal<string | null>(null);
    const diagDbHealth = signal<{
      memories: number;
      memory_chunks: number;
      memory_chunks_vec: number;
      memory_chunks_fts: number;
      code_symbols: number;
      code_symbols_vec: number;
      coherent: boolean;
      mismatches: readonly string[];
      countErrors?: readonly string[];
    } | null>(null);
    const diagError = signal<string | null>(null);
    const diagLoadError = signal<string | null>(null);
    const memoryPausedSig = signal(true);
    const tlDateRange = signal<{ fromMs?: number; toMs?: number } | null>(null);
    const tlError = signal<string | null>(null);
    const tlLoading = signal(false);
    const tlRows = signal<readonly unknown[]>([]);
    const tlExhausted = signal(false);
    const vecDiagnostic = signal<{ ok: boolean } | null>(null);

    const stateStub = {
      entries: jest.fn(() => []),
      query: jest.fn(() => ''),
      tierFilter: jest.fn(() => 'all'),
      ...purgeStub(),
      scopeFilter: jest.fn(() => 'workspace'),
      stats: statsSig.asReadonly(),
      loading: jest.fn(() => false),
      error: statsErrorSig.asReadonly(),
      filteredEntries: jest.fn(() => []),
      total: jest.fn(() => 0),
      hasMore: jest.fn(() => false),
      loadingMore: jest.fn(() => false),
      loadMore: jest.fn(() => Promise.resolve()),
      totalsByTier: jest.fn(() => ({
        core: 0,
        recall: 0,
        archival: 0,
        codeIndex: 0,
        total: 0,
      })),
      setQuery: jest.fn(),
      setTierFilter: jest.fn(),
      setScopeFilter: jest.fn(),
      refresh: jest.fn(() => Promise.resolve()),
      search: jest.fn(() => Promise.resolve()),
      pin: jest.fn(() => Promise.resolve()),
      unpin: jest.fn(() => Promise.resolve()),
      forget: jest.fn(() => Promise.resolve()),
      rebuildIndex: jest.fn(() => Promise.resolve()),
      rebuilding: jest.fn(() => false),
      rebuildResult: jest.fn(() => null),
      rebuildError: jest.fn(() => null),
      loadStats: jest.fn(() => Promise.resolve()),
      symbolQuery: jest.fn(() => ''),
      symbolItems: jest.fn(() => []),
      symbolTotal: jest.fn(() => 0),
      symbolLoading: jest.fn(() => false),
      symbolError: jest.fn(() => null),
      symbolOffset: jest.fn(() => 0),
      symbolLimit: jest.fn(() => 50),
      setSymbolQuery: jest.fn(),
      setSymbolPage: jest.fn(),
      loadSymbols: jest.fn(() => Promise.resolve()),
    } as unknown as jest.Mocked<MemoryStateService>;

    TestBed.configureTestingModule({
      imports: [MemoryCuratorTabComponent],
      providers: [
        { provide: MemoryStateService, useValue: stateStub },
        { provide: VSCodeService, useValue: vscodeServiceStub(true) },
        {
          provide: MemoryDiagnosticsStateService,
          useValue: {
            ...diagnosticsStateStub(),
            memoryPaused: memoryPausedSig.asReadonly(),
            dbHealth: diagDbHealth.asReadonly(),
            error: diagError.asReadonly(),
            loadError: diagLoadError.asReadonly(),
          },
        },
        {
          provide: TimelineStateService,
          useValue: {
            dateRange: tlDateRange.asReadonly(),
            error: tlError.asReadonly(),
            loading: tlLoading.asReadonly(),
            rows: tlRows.asReadonly(),
            exhausted: tlExhausted.asReadonly(),
          },
        },
        {
          provide: VecEmbedderRecoveryService,
          useValue: {
            vecDiagnostic: vecDiagnostic.asReadonly(),
            embedderStatus: signal(null).asReadonly(),
            prime: jest.fn(() => Promise.resolve()),
          },
        },
        {
          provide: AppStateManager,
          useValue: {
            workspaceInfo: signal({
              name: 'w',
              path: '/ws',
              type: 'workspace',
            }),
          },
        },
        {
          provide: WorkspaceIndexingService,
          useValue: indexingServiceStub(
            {
              kind: 'indexed',
              lastIndexedAt: 1,
              isNonGit: false,
            },
            { tone: 'info', text: 'Joined background scan.' },
          ),
        },
      ],
    });

    const fixture = TestBed.createComponent(MemoryCuratorTabComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const tab = (id: string) =>
      root.querySelector<HTMLButtonElement>(`[data-tab-id="${id}"]`);

    // Initial loading / checking state: no OK until diagnostics succeeds, "—" for memory stats.
    expect(tab('graph')?.getAttribute('aria-label')).toBe('Graph, —');
    expect(tab('timeline')?.getAttribute('aria-label')).toBe(
      'Timeline, All time',
    );
    expect(tab('health')?.getAttribute('aria-label')).toBe('Health, Checking…');

    // At most two alert rows when paused + actionMessage are both active.
    const alertRows = root.querySelectorAll(
      '[data-testid="memory-paused-alert"], [data-testid="memory-banner-action-message"], [data-testid="memory-banner-never-indexed"]',
    );
    expect(alertRows.length).toBeLessThanOrEqual(2);

    // Populated stats + successful diagnostics + 7-day range.
    statsSig.set({
      core: 212,
      recall: 2486,
      archival: 100,
      codeIndex: 12408,
      lastCuratedAt: null,
    });
    const today = new Date();
    const todayMs = Date.UTC(
      today.getFullYear(),
      today.getMonth(),
      today.getDate(),
    );
    tlDateRange.set({ fromMs: todayMs - 6 * 86_400_000, toMs: todayMs });
    diagDbHealth.set({
      memories: 10,
      memory_chunks: 10,
      memory_chunks_vec: 10,
      memory_chunks_fts: 10,
      code_symbols: 10,
      code_symbols_vec: 10,
      coherent: true,
      mismatches: [],
    });
    fixture.detectChanges();

    expect(tab('graph')?.getAttribute('aria-label')).toBe('Graph, 2,798');
    expect(tab('list')?.getAttribute('aria-label')).toBe('List, 2,798');
    expect(tab('timeline')?.getAttribute('aria-label')).toBe(
      'Timeline, Last 7 days',
    );
    expect(tab('code')?.getAttribute('aria-label')).toBe(
      'Code index, 12,408 symbols · Indexed',
    );
    expect(tab('health')?.getAttribute('aria-label')).toBe('Health, OK');

    // A historical range of the same length keeps its explicit dates.
    tlDateRange.set({
      fromMs: Date.parse('2020-01-01'),
      toMs: Date.parse('2020-01-07'),
    });
    fixture.detectChanges();
    expect(tab('timeline')?.getAttribute('aria-label')).toBe(
      'Timeline, 2020-01-01 – 2020-01-07',
    );

    // Vector degradation flips Health to Check; diagnostics error flips to Error.
    vecDiagnostic.set({ ok: false });
    fixture.detectChanges();
    expect(tab('health')?.getAttribute('aria-label')).toBe('Health, Check');

    // A failed action writes error(); only a failed load marks Health.
    diagError.set('Could not save the trigger settings.');
    fixture.detectChanges();
    expect(tab('health')?.getAttribute('aria-label')).toBe('Health, Check');

    diagLoadError.set('Could not load the curator diagnostics. Try again.');
    fixture.detectChanges();
    expect(tab('health')?.getAttribute('aria-label')).toBe('Health, Error');
  });

  it('renders the phone Details disclosure button at 14 px (!text-sm) and toggles the stats disclosure', () => {
    TestBed.configureTestingModule({
      imports: [MemoryCuratorTabComponent],
      providers: [
        { provide: VSCodeService, useValue: vscodeServiceStub(true) },
        {
          provide: MemoryDiagnosticsStateService,
          useValue: diagnosticsStateStub(),
        },
      ],
    });
    const fixture = TestBed.createComponent(MemoryCuratorTabComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const detailsBtn = root.querySelector<HTMLButtonElement>(
      '[data-testid="memory-stats-details-btn"]',
    );
    expect(detailsBtn).not.toBeNull();
    expect(detailsBtn?.classList).toContain('!text-sm');
    expect(detailsBtn?.getAttribute('aria-expanded')).toBe('false');
    expect(root.querySelector('#memory-stats-disclosure')).toBeNull();

    detailsBtn?.click();
    fixture.detectChanges();
    expect(detailsBtn?.getAttribute('aria-expanded')).toBe('true');
    expect(root.querySelector('#memory-stats-disclosure')).not.toBeNull();

    // Compact phone header keeps the pause switch and Details on one row.
    const card = root.querySelector('[data-testid="thoth-section-memory"]');
    expect(card?.classList).toContain('max-sm:gap-1');
    expect(card?.classList).toContain('max-sm:py-1');
    const header = card?.querySelector('header');
    expect(header?.classList).toContain('max-sm:min-h-8');
    expect(header?.classList).toContain('max-sm:gap-x-2');
    expect(detailsBtn?.closest('header')).toBe(header);
    expect(
      root.querySelector('ptah-memory-pause-switch')?.closest('header'),
    ).toBe(header);
  });

  it('shows Unavailable on Graph, List, and Code index after workspace A stats succeed, workspace B stats fail, and List refresh succeeds', async () => {
    const wsInfo = signal<{ name: string; path: string; type: string } | null>({
      name: 'a',
      path: '/ws-a',
      type: 'workspace',
    });
    const statsRpc = jest.fn().mockResolvedValueOnce({
      core: 100,
      recall: 200,
      archival: 50,
      codeIndex: 12408,
      lastCuratedAt: null,
    });
    const listRpc = jest.fn().mockResolvedValue({ memories: [], total: 0 });

    TestBed.configureTestingModule({
      imports: [MemoryCuratorTabComponent],
      providers: [
        MemoryStateService,
        {
          provide: MemoryRpcService,
          useValue: {
            list: listRpc,
            stats: statsRpc,
            search: jest.fn().mockResolvedValue({ hits: [], bm25Only: false }),
            searchSymbols: jest.fn().mockResolvedValue({ items: [], total: 0 }),
            listCorpora: jest.fn().mockResolvedValue({ corpora: [] }),
            searchIndex: jest
              .fn()
              .mockResolvedValue({ rows: [], bm25Only: false }),
            timeline: jest.fn().mockResolvedValue({ rows: [], anchorIndex: 0 }),
          },
        },
        { provide: VSCodeService, useValue: vscodeServiceStub(true) },
        {
          provide: MemoryDiagnosticsStateService,
          useValue: diagnosticsStateStub(),
        },
        { provide: AppStateManager, useValue: { workspaceInfo: wsInfo } },
        {
          provide: WorkspaceIndexingService,
          useValue: indexingServiceStub({
            kind: 'indexed',
            lastIndexedAt: 1,
            isNonGit: false,
          }),
        },
      ],
    });

    const fixture = TestBed.createComponent(MemoryCuratorTabComponent);
    fixture.detectChanges();
    await new Promise((r) => setTimeout(r, 0));
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const tab = (id: string) =>
      root.querySelector<HTMLButtonElement>(`[data-tab-id="${id}"]`);

    expect(tab('graph')?.getAttribute('aria-label')).toBe('Graph, 350');
    expect(tab('list')?.getAttribute('aria-label')).toBe('List, 350');
    expect(tab('code')?.getAttribute('aria-label')).toBe(
      'Code index, 12,408 symbols · Indexed',
    );

    // Switch to workspace B: stats fails, while independent List refresh succeeds.
    statsRpc.mockRejectedValueOnce(new Error('stats failed'));
    listRpc.mockResolvedValueOnce({ memories: [], total: 0 });
    wsInfo.set({ name: 'b', path: '/ws-b', type: 'workspace' });
    fixture.detectChanges();
    await new Promise((r) => setTimeout(r, 0));
    fixture.detectChanges();

    expect(tab('graph')?.getAttribute('aria-label')).toBe('Graph, Unavailable');
    expect(tab('list')?.getAttribute('aria-label')).toBe('List, Unavailable');
    expect(tab('code')?.getAttribute('aria-label')).toBe(
      'Code index, Unavailable',
    );
    expect(tab('code')?.textContent).not.toContain('0 symbols');
  });

  describe('header statistics', () => {
    const CORE_ROW = { id: 'm-1', tier: 'core' };

    function setup(statsRpc: jest.Mock) {
      stubGraphView();
      TestBed.configureTestingModule({
        imports: [MemoryCuratorTabComponent],
        providers: [
          {
            provide: MemoryRpcService,
            useValue: {
              list: jest
                .fn()
                .mockResolvedValue({ memories: [CORE_ROW], total: 1000 }),
              stats: statsRpc,
              searchSymbols: jest
                .fn()
                .mockResolvedValue({ items: [], total: 0 }),
            },
          },
          { provide: VSCodeService, useValue: vscodeServiceStub(true) },
          {
            provide: MemoryDiagnosticsStateService,
            useValue: diagnosticsStateStub(),
          },
          {
            provide: AppStateManager,
            useValue: {
              workspaceInfo: signal({
                name: 'a',
                path: '/ws-a',
                type: 'workspace',
              }),
            },
          },
          {
            provide: WorkspaceIndexingService,
            useValue: indexingServiceStub({
              kind: 'indexed',
              lastIndexedAt: 1,
              isNonGit: false,
            }),
          },
        ],
      });
      const fixture = TestBed.createComponent(MemoryCuratorTabComponent);
      const root = fixture.nativeElement as HTMLElement;
      return { fixture, header: () => root.querySelector('header') };
    }

    function statsResult(lastCuratedAt: number | null) {
      return {
        core: 1000,
        recall: 0,
        archival: 0,
        codeIndex: 0,
        lastCuratedAt,
      };
    }

    it('shows statistics as unavailable, not partial counts or never, when the stats read fails', async () => {
      const statsRpc = jest
        .fn()
        .mockResolvedValueOnce(statsResult(Date.now()))
        .mockRejectedValueOnce(new Error('stats failed'));
      const { fixture, header } = setup(statsRpc);
      fixture.detectChanges();
      await new Promise((r) => setTimeout(r, 0));
      fixture.detectChanges();
      expect(header()?.textContent).toContain('1,000');
      expect(header()?.textContent).not.toContain('Statistics unavailable');

      await TestBed.inject(MemoryStateService).loadStats();
      fixture.detectChanges();

      expect(header()?.textContent).toContain('Statistics unavailable');
      expect(header()?.textContent).not.toContain('never');
      expect(
        header()?.querySelector('[data-testid="memory-stat-core"]'),
      ).toBeNull();

      // The phone disclosure shows the same value.
      (
        header()?.querySelector(
          '[data-testid="memory-stats-details-btn"]',
        ) as HTMLButtonElement
      ).click();
      fixture.detectChanges();
      expect(
        header()?.querySelector('#memory-stats-disclosure')?.textContent,
      ).toContain('Statistics unavailable');
    });

    it('updates the last curated label as time passes', async () => {
      jest.useFakeTimers();
      try {
        const start = Date.now();
        const { fixture, header } = setup(
          jest.fn().mockResolvedValue(statsResult(start)),
        );
        const label = () =>
          header()
            ?.querySelector('[data-testid="memory-stat-last-curated"] dd')
            ?.textContent?.trim();
        fixture.detectChanges();
        await jest.advanceTimersByTimeAsync(0);
        fixture.detectChanges();
        expect(label()).toBe('just now');

        await jest.advanceTimersByTimeAsync(5 * 60_000);
        fixture.detectChanges();
        expect(label()).toBe('5m ago');
      } finally {
        jest.useRealTimers();
      }
    });

    it('reads just now for a run newer than the last clock tick', async () => {
      jest.useFakeTimers();
      try {
        const statsRpc = jest.fn().mockResolvedValue(statsResult(null));
        const { fixture, header } = setup(statsRpc);
        fixture.detectChanges();
        await jest.advanceTimersByTimeAsync(20_000);
        statsRpc.mockResolvedValue(statsResult(Date.now()));
        await TestBed.inject(MemoryStateService).loadStats();
        fixture.detectChanges();
        expect(
          header()
            ?.querySelector('[data-testid="memory-stat-last-curated"] dd')
            ?.textContent?.trim(),
        ).toBe('just now');
      } finally {
        jest.useRealTimers();
      }
    });
  });
});
