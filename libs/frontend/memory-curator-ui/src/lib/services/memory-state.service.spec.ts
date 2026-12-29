/**
 * MemoryStateService — scopeFilter behavior.
 *
 * Verifies:
 *  1. Default scope is `'workspace'`.
 *  2. `setScopeFilter('all')` causes `refresh()` to omit `workspaceRoot`.
 *  3. `setScopeFilter('workspace')` causes `refresh()` to pass the active
 *     workspace path through `MemoryRpcService.list`.
 *  4. `loadStats()` honors the same scope decision (passes `null` in `'all'`
 *     mode, the workspace path in `'workspace'` mode) AND forwards the explicit
 *     `scope` wire field alongside it.
 *  5. `loadSymbols()` forwards `scope` too — `'all'` there is expressed by an
 *     ABSENT `workspaceRoot`, which the backend cannot tell apart from "no
 *     folder open" without it (TASK_2026_315 A4 revision).
 */
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import type { MemoryWire } from '@ptah-extension/shared';
import { AppStateManager } from '@ptah-extension/core';
import { MemoryRpcService } from './memory-rpc.service';
import {
  MEMORY_REBUILD_FAILED_MESSAGE,
  MemoryStateService,
  memoryFailureMessage,
} from './memory-state.service';

describe('MemoryStateService pagination', () => {
  const memory = (id: string): MemoryWire => ({
    id,
    sessionId: null,
    workspaceRoot: null,
    tier: 'core',
    kind: 'fact',
    subject: id,
    content: id,
    sourceMessageIds: [],
    salience: 0.5,
    decayRate: 0,
    hits: 0,
    pinned: false,
    createdAt: 0,
    updatedAt: 0,
    lastUsedAt: 0,
    expiresAt: null,
  });
  let service: MemoryStateService;
  let list: jest.Mock;
  let pin: jest.Mock;
  let unpin: jest.Mock;
  let forget: jest.Mock;

  beforeEach(() => {
    list = jest.fn();
    pin = jest.fn();
    unpin = jest.fn();
    forget = jest.fn();
    TestBed.configureTestingModule({
      providers: [
        MemoryStateService,
        { provide: MemoryRpcService, useValue: { list, pin, unpin, forget } },
        {
          provide: AppStateManager,
          useValue: { workspaceInfo: signal({ path: '/ws' }) },
        },
      ],
    });
    service = TestBed.inject(MemoryStateService);
  });

  it('loads beyond row 200, deduplicates ids, and clears hasMore at the total', async () => {
    list.mockResolvedValueOnce({
      memories: Array.from({ length: 200 }, (_, i) => memory(String(i))),
      total: 201,
    });
    list.mockResolvedValueOnce({
      memories: [memory('199'), memory('200')],
      total: 201,
    });
    await service.refresh();
    expect(service.hasMore()).toBe(true);
    await service.loadMore();
    expect(list.mock.calls[1][0]).toMatchObject({
      workspaceRoot: '/ws',
      offset: 200,
      limit: 200,
    });
    expect(service.entries()).toHaveLength(201);
    expect(service.hasMore()).toBe(false);
    expect(service.loadingMore()).toBe(false);
  });

  it('drops a stale page when refresh completes first', async () => {
    let resolvePage: (value: {
      memories: MemoryWire[];
      total: number;
    }) => void = () => undefined;
    list.mockResolvedValueOnce({ memories: [memory('old')], total: 2 });
    list.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePage = resolve;
        }),
    );
    list.mockResolvedValueOnce({ memories: [memory('new')], total: 1 });
    await service.refresh();
    const page = service.loadMore();
    expect(service.loadingMore()).toBe(true);
    await service.refresh();
    resolvePage({ memories: [memory('stale')], total: 2 });
    await page;
    expect(service.entries().map((entry) => entry.id)).toEqual(['new']);
    expect(service.loadingMore()).toBe(false);
    expect(service.hasMore()).toBe(false);
  });
  it('returns action failures and decrements total only after a successful forget', async () => {
    pin.mockResolvedValue({ success: false });
    unpin.mockResolvedValue({ success: false });
    forget
      .mockResolvedValueOnce({ success: false })
      .mockResolvedValueOnce({ success: true });
    list.mockResolvedValue({ memories: [memory('a')], total: 1 });
    await service.refresh();
    expect(await service.pin('a')).toBe(false);
    expect(service.error()).toBeTruthy();
    expect(await service.unpin('a')).toBe(false);
    expect(service.error()).toBeTruthy();
    expect(await service.forget('a')).toBe(false);
    expect(service.total()).toBe(1);
    expect(await service.forget('a')).toBe(true);
    expect(service.total()).toBe(0);
    expect(service.entries()).toEqual([]);
  });

  it('keeps the total when the forgotten memory is not in the rows', async () => {
    forget.mockResolvedValue({ success: true });
    list.mockResolvedValue({ memories: [memory('a')], total: 2 });
    await service.refresh();
    expect(await service.forget('other')).toBe(true);
    expect(service.total()).toBe(2);
    expect(service.hasMore()).toBe(true);
  });

  it('does not page the list after a failed search', async () => {
    const search = jest.fn().mockRejectedValue(new Error('secret'));
    (
      TestBed.inject(MemoryRpcService) as unknown as { search: jest.Mock }
    ).search = search;
    list.mockResolvedValue({ memories: [memory('a')], total: 5 });
    await service.refresh();
    expect(service.hasMore()).toBe(true);
    await service.search('query');
    expect(service.hasMore()).toBe(false);
    await service.loadMore();
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('drops the rows when a refresh for another tier fails', async () => {
    list
      .mockResolvedValueOnce({ memories: [memory('a')], total: 5 })
      .mockRejectedValueOnce(new Error('secret'))
      .mockRejectedValueOnce(new Error('secret'));
    await service.refresh();
    await service.refresh();
    expect(service.entries()).toHaveLength(1);
    service.setTierFilter('recall');
    await service.refresh();
    expect(service.entries()).toEqual([]);
    expect(service.hasMore()).toBe(false);
    expect(service.error()).toBeTruthy();
  });
});

describe('MemoryStateService — scopeFilter', () => {
  let service: MemoryStateService;
  let listMock: jest.Mock;
  let statsMock: jest.Mock;
  const workspaceSignal = signal<{
    path: string;
    name: string;
    type: string;
  } | null>({
    path: 'D:/ws',
    name: 'ws',
    type: 'workspace',
  });

  beforeEach(() => {
    listMock = jest.fn().mockResolvedValue({ memories: [] });
    statsMock = jest.fn().mockResolvedValue({
      core: 0,
      recall: 0,
      archival: 0,
      codeIndex: 0,
      lastCuratedAt: null,
    });

    TestBed.configureTestingModule({
      providers: [
        MemoryStateService,
        {
          provide: MemoryRpcService,
          useValue: { list: listMock, stats: statsMock },
        },
        {
          provide: AppStateManager,
          useValue: { workspaceInfo: workspaceSignal },
        },
      ],
    });
    service = TestBed.inject(MemoryStateService);
  });

  it('defaults to scopeFilter === "workspace"', () => {
    expect(service.scopeFilter()).toBe('workspace');
  });

  it('setScopeFilter("all") makes refresh() omit workspaceRoot', async () => {
    service.setScopeFilter('all');
    await service.refresh();

    expect(listMock).toHaveBeenCalledTimes(1);
    const args = listMock.mock.calls[0][0];
    expect(args.workspaceRoot).toBeUndefined();
  });

  it('refresh() in "workspace" scope forwards the active workspace path', async () => {
    service.setScopeFilter('workspace');
    await service.refresh();

    expect(listMock).toHaveBeenCalledTimes(1);
    const args = listMock.mock.calls[0][0];
    expect(args.workspaceRoot).toBe('D:/ws');
  });

  it('loadStats() passes null in "all" scope, the workspace path otherwise', async () => {
    service.setScopeFilter('all');
    await service.loadStats();
    expect(statsMock).toHaveBeenLastCalledWith(null, 'all');

    service.setScopeFilter('workspace');
    await service.loadStats();
    expect(statsMock).toHaveBeenLastCalledWith('D:/ws', 'workspace');
  });

  /**
   * Regression for the A4 revision. `null` on its own means "global/unscoped
   * rows only" to the backend; without the explicit `scope: 'all'` the stats
   * tile's `codeIndex` reads a hard 0 in all-scope, because
   * `code_symbols.workspace_root` is never NULL.
   */
  it('loadStats() in "all" scope sends scope:"all" so the total stays cross-workspace', async () => {
    service.setScopeFilter('all');
    await service.loadStats();

    const [workspaceRoot, scope] = statsMock.mock.calls[0];
    expect(workspaceRoot).toBeNull();
    expect(scope).toBe('all');
  });

  it('switching scope "all" → "workspace" restores workspace-scoped list calls', async () => {
    service.setScopeFilter('all');
    await service.refresh();
    expect(listMock.mock.calls[0][0].workspaceRoot).toBeUndefined();

    service.setScopeFilter('workspace');
    await service.refresh();
    expect(listMock.mock.calls[1][0].workspaceRoot).toBe('D:/ws');
  });

  it('clears previous workspace stats on failed workspace B read and keeps statsStatus error after an independent List refresh succeeds', async () => {
    try {
      statsMock.mockResolvedValueOnce({
        core: 10,
        recall: 20,
        archival: 5,
        codeIndex: 42,
        lastCuratedAt: 1700000000000,
      });
      await service.loadStats();
      expect(service.stats()?.codeIndex).toBe(42);
      expect(service.statsStatus()).toBe('loaded');

      // Switch to workspace B where stats fails, then List refresh succeeds independently.
      workspaceSignal.set({ path: 'D:/ws-b', name: 'ws-b', type: 'workspace' });
      statsMock.mockRejectedValueOnce(new Error('stats failed'));
      await service.loadStats();

      expect(service.stats()).toBeNull();
      expect(service.statsStatus()).toBe('error');
      expect(service.error()).toBe(memoryFailureMessage('stats'));

      listMock.mockResolvedValueOnce({ memories: [], total: 0 });
      await service.refresh();
      expect(service.error()).toBeNull();
      expect(service.stats()).toBeNull();
      expect(service.statsStatus()).toBe('error');

      // Scope changes invalidate stale stats immediately.
      statsMock.mockResolvedValueOnce({
        core: 1,
        recall: 2,
        archival: 3,
        codeIndex: 4,
        lastCuratedAt: null,
      });
      await service.loadStats();
      expect(service.statsStatus()).toBe('loaded');
      service.setScopeFilter('all');
      expect(service.stats()).toBeNull();
      expect(service.statsStatus()).toBe('idle');
    } finally {
      workspaceSignal.set({ path: 'D:/ws', name: 'ws', type: 'workspace' });
    }
  });

  it('loadStats() keeps a list error that it does not own, whether stats succeed or fail', async () => {
    listMock.mockRejectedValueOnce(new Error('list failed'));
    await service.refresh();
    expect(service.error()).toBe(memoryFailureMessage('list'));

    await service.loadStats();
    expect(service.statsStatus()).toBe('loaded');
    expect(service.error()).toBe(memoryFailureMessage('list'));

    statsMock.mockRejectedValueOnce(new Error('stats failed'));
    await service.loadStats();
    expect(service.statsStatus()).toBe('error');
    expect(service.error()).toBe(memoryFailureMessage('list'));
  });

  it('loadStats() clears its own error when a later stats read succeeds', async () => {
    statsMock.mockRejectedValueOnce(new Error('stats failed'));
    await service.loadStats();
    expect(service.error()).toBe(memoryFailureMessage('stats'));

    await service.loadStats();
    expect(service.statsStatus()).toBe('loaded');
    expect(service.error()).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// MemoryStateService — search() scopeFilter wiring
// ---------------------------------------------------------------------------

describe('MemoryStateService — search() scopeFilter', () => {
  let service: MemoryStateService;
  let searchMock: jest.Mock;
  let listMock: jest.Mock;
  const workspaceSignal = signal<{
    path: string;
    name: string;
    type: string;
  } | null>({
    path: 'D:/ws',
    name: 'ws',
    type: 'workspace',
  });

  beforeEach(() => {
    searchMock = jest.fn().mockResolvedValue({ hits: [], bm25Only: false });
    listMock = jest.fn().mockResolvedValue({ memories: [] });

    TestBed.configureTestingModule({
      providers: [
        MemoryStateService,
        {
          provide: MemoryRpcService,
          useValue: {
            list: listMock,
            search: searchMock,
            stats: jest.fn().mockResolvedValue({
              core: 0,
              recall: 0,
              archival: 0,
              codeIndex: 0,
              lastCuratedAt: null,
            }),
          },
        },
        {
          provide: AppStateManager,
          useValue: { workspaceInfo: workspaceSignal },
        },
      ],
    });
    service = TestBed.inject(MemoryStateService);
  });

  it('search() in "workspace" scope passes the active workspace path as workspaceRoot', async () => {
    service.setScopeFilter('workspace');
    await service.search('hello');

    expect(searchMock).toHaveBeenCalledTimes(1);
    const workspaceRoot = (
      searchMock.mock.calls[0] as [string, number, string | undefined]
    )[2];
    expect(workspaceRoot).toBe('D:/ws');
  });

  it('search() in "all" scope omits workspaceRoot (undefined)', async () => {
    service.setScopeFilter('all');
    await service.search('hello');

    expect(searchMock).toHaveBeenCalledTimes(1);
    const workspaceRoot = (
      searchMock.mock.calls[0] as [string, number, string | undefined]
    )[2];
    expect(workspaceRoot).toBeUndefined();
  });

  it('search() with empty query falls back to refresh() instead of calling search RPC', async () => {
    service.setScopeFilter('workspace');
    await service.search('   ');

    expect(searchMock).not.toHaveBeenCalled();
    expect(listMock).toHaveBeenCalledTimes(1);
  });

  it('switching scope from "workspace" to "all" makes subsequent search() global', async () => {
    service.setScopeFilter('workspace');
    await service.search('hello');
    const firstRoot = (
      searchMock.mock.calls[0] as [string, number, string | undefined]
    )[2];
    expect(firstRoot).toBe('D:/ws');

    service.setScopeFilter('all');
    await service.search('hello');
    const secondRoot = (
      searchMock.mock.calls[1] as [string, number, string | undefined]
    )[2];
    expect(secondRoot).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// MemoryStateService — workspace-scope race guard
//
// When the user has scope set to 'workspace' but `appState.workspaceInfo()`
// has not yet resolved (early-mount race), the RPC MUST NOT silently fall
// through to a global call. Instead the service surfaces a user-facing error
// and clears entries/leaves stats untouched.
// ---------------------------------------------------------------------------

describe('MemoryStateService — workspace-scope race guard', () => {
  let service: MemoryStateService;
  let searchMock: jest.Mock;
  let listMock: jest.Mock;
  let statsMock: jest.Mock;
  const workspaceSignal = signal<{
    path: string;
    name: string;
    type: string;
  } | null>(null);

  const EXPECTED_ERROR =
    'No workspace is open — switch to "All workspaces" to see cross-workspace memories.';

  beforeEach(() => {
    workspaceSignal.set(null);
    searchMock = jest.fn().mockResolvedValue({ hits: [], bm25Only: false });
    listMock = jest.fn().mockResolvedValue({ memories: [] });
    statsMock = jest.fn().mockResolvedValue({
      core: 0,
      recall: 0,
      archival: 0,
      codeIndex: 0,
      lastCuratedAt: null,
    });

    TestBed.configureTestingModule({
      providers: [
        MemoryStateService,
        {
          provide: MemoryRpcService,
          useValue: { list: listMock, search: searchMock, stats: statsMock },
        },
        {
          provide: AppStateManager,
          useValue: { workspaceInfo: workspaceSignal },
        },
      ],
    });
    service = TestBed.inject(MemoryStateService);
  });

  it('search() in "workspace" scope with unresolved workspaceInfo does NOT call RPC, sets error, clears loading', async () => {
    service.setScopeFilter('workspace');
    await service.search('hello');

    expect(searchMock).not.toHaveBeenCalled();
    expect(service.error()).toBe(EXPECTED_ERROR);
    expect(service.loading()).toBe(false);
    expect(service.entries()).toEqual([]);
  });

  it('refresh() in "workspace" scope with unresolved workspaceInfo does NOT call RPC, sets error', async () => {
    service.setScopeFilter('workspace');
    await service.refresh();

    expect(listMock).not.toHaveBeenCalled();
    expect(service.error()).toBe(EXPECTED_ERROR);
    expect(service.loading()).toBe(false);
  });

  it('loadStats() in "workspace" scope with unresolved workspaceInfo does NOT call RPC, sets error, leaves stats untouched', async () => {
    service.setScopeFilter('workspace');
    await service.loadStats();

    expect(statsMock).not.toHaveBeenCalled();
    expect(service.error()).toBe(EXPECTED_ERROR);
    expect(service.stats()).toBeNull();
  });

  it('guard fires only for "workspace" scope: search() in "all" scope with null workspaceInfo proceeds normally', async () => {
    service.setScopeFilter('all');
    await service.search('hello');

    expect(searchMock).toHaveBeenCalledTimes(1);
    const workspaceRoot = (
      searchMock.mock.calls[0] as [string, number, string | undefined]
    )[2];
    expect(workspaceRoot).toBeUndefined();
    expect(service.error()).toBeNull();
  });

  it('after workspaceInfo resolves, a subsequent search() proceeds and resets the sticky error', async () => {
    service.setScopeFilter('workspace');
    await service.search('hello');
    expect(service.error()).toBe(EXPECTED_ERROR);
    expect(searchMock).not.toHaveBeenCalled();

    // Workspace becomes available (e.g. AppStateManager signal resolves).
    workspaceSignal.set({ path: 'D:/ws', name: 'ws', type: 'workspace' });
    await service.search('hello');

    expect(searchMock).toHaveBeenCalledTimes(1);
    const workspaceRoot = (
      searchMock.mock.calls[0] as [string, number, string | undefined]
    )[2];
    expect(workspaceRoot).toBe('D:/ws');
    expect(service.error()).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// MemoryStateService — stale-response race guard
//
// A workspace/scope switch fires a fresh refresh while an earlier one may still
// be in flight. The slow (previous-workspace) response must never overwrite the
// list the user is now looking at. Each loader stamps its request and drops a
// superseded result.
// ---------------------------------------------------------------------------

describe('MemoryStateService — stale-response race guard', () => {
  let service: MemoryStateService;
  let listMock: jest.Mock;
  const workspaceSignal = signal<{
    path: string;
    name: string;
    type: string;
  } | null>({ path: 'D:/ws-a', name: 'a', type: 'workspace' });

  beforeEach(() => {
    listMock = jest.fn();
    TestBed.configureTestingModule({
      providers: [
        MemoryStateService,
        {
          provide: MemoryRpcService,
          useValue: {
            list: listMock,
            stats: jest.fn().mockResolvedValue({
              core: 0,
              recall: 0,
              archival: 0,
              codeIndex: 0,
              lastCuratedAt: null,
            }),
          },
        },
        {
          provide: AppStateManager,
          useValue: { workspaceInfo: workspaceSignal },
        },
      ],
    });
    service = TestBed.inject(MemoryStateService);
  });

  it('drops a slow refresh once a newer refresh has already resolved', async () => {
    let resolveFirst: (v: unknown) => void = () => undefined;
    listMock.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolveFirst = r;
        }),
    );
    listMock.mockResolvedValueOnce({
      memories: [{ id: 'fresh', tier: 'core' }],
    });

    const slow = service.refresh(); // seq 1 — pending (previous workspace)
    await service.refresh(); // seq 2 — resolves with the new workspace's list
    expect(service.entries().map((m) => m.id)).toEqual(['fresh']);

    // The stale seq-1 response lands last and must be ignored.
    resolveFirst({ memories: [{ id: 'stale', tier: 'core' }] });
    await slow;
    expect(service.entries().map((m) => m.id)).toEqual(['fresh']);
    expect(service.loading()).toBe(false);
  });
});

describe('MemoryStateService — loadSymbols', () => {
  let service: MemoryStateService;
  let searchSymbolsMock: jest.Mock;
  const workspaceSignal = signal<{
    path: string;
    name: string;
    type: string;
  } | null>({
    path: 'D:/ws',
    name: 'ws',
    type: 'workspace',
  });

  beforeEach(() => {
    workspaceSignal.set({ path: 'D:/ws', name: 'ws', type: 'workspace' });
    searchSymbolsMock = jest.fn().mockResolvedValue({
      items: [
        {
          id: 's1',
          workspaceRoot: 'D:/ws',
          filePath: 'D:/ws/src/a.ts',
          kind: 'function',
          symbolName: 'doThing',
          subject: 'doThing',
          tokenCount: 12,
          updatedAt: 1,
        },
      ],
      total: 1,
    });

    TestBed.configureTestingModule({
      providers: [
        MemoryStateService,
        {
          provide: MemoryRpcService,
          useValue: { searchSymbols: searchSymbolsMock },
        },
        {
          provide: AppStateManager,
          useValue: { workspaceInfo: workspaceSignal },
        },
      ],
    });
    service = TestBed.inject(MemoryStateService);
  });

  it('loadSymbols() forwards scoped workspaceRoot, query, offset and limit', async () => {
    service.setSymbolQuery('foo');
    service.setSymbolPage(100);
    await service.loadSymbols();

    expect(searchSymbolsMock).toHaveBeenCalledTimes(1);
    const args = searchSymbolsMock.mock.calls[0][0];
    expect(args.workspaceRoot).toBe('D:/ws');
    expect(args.query).toBe('foo');
    expect(args.offset).toBe(100);
    expect(args.limit).toBe(50);
    expect(args.scope).toBe('workspace');
    expect(service.symbolItems().length).toBe(1);
    expect(service.symbolTotal()).toBe(1);
  });

  /**
   * Regression for the A4 revision. All-scope symbol search is expressed by
   * OMITTING `workspaceRoot`, which the backend reads as "use the current
   * root" — so without `scope: 'all'` the search silently narrowed from every
   * indexed workspace to the active one.
   */
  it('loadSymbols() in "all" scope omits workspaceRoot AND sends scope:"all"', async () => {
    service.setScopeFilter('all');
    await service.loadSymbols();

    const args = searchSymbolsMock.mock.calls[0][0];
    expect(args.workspaceRoot).toBeUndefined();
    expect(args.scope).toBe('all');
  });

  it('loadSymbols() in "all" scope works with no workspace open', async () => {
    workspaceSignal.set(null);
    service.setScopeFilter('all');
    await service.loadSymbols();

    expect(searchSymbolsMock).toHaveBeenCalledTimes(1);
    expect(searchSymbolsMock.mock.calls[0][0].scope).toBe('all');
    expect(service.symbolError()).toBeNull();
  });

  it.each(['resolves', 'rejects'] as const)(
    'drops an in-flight reply that %s after the workspace closed',
    async (outcome) => {
      let settle: () => void = () => undefined;
      searchSymbolsMock.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            settle = () =>
              outcome === 'resolves'
                ? resolve({ items: [{ id: 'stale' }], total: 1 })
                : reject(new Error('late failure'));
          }),
      );
      const slow = service.loadSymbols();
      expect(service.symbolLoading()).toBe(true);

      workspaceSignal.set(null);
      await service.loadSymbols();
      const noScopeError = service.symbolError();
      expect(noScopeError).toContain('No workspace is open');
      expect(service.symbolLoading()).toBe(false);

      settle();
      await slow;
      expect(service.symbolItems()).toEqual([]);
      expect(service.symbolTotal()).toBe(0);
      expect(service.symbolError()).toBe(noScopeError);
      expect(service.symbolLoading()).toBe(false);
    },
  );
});

describe('MemoryStateService — rebuildIndex', () => {
  let service: MemoryStateService;
  let rebuildMock: jest.Mock;
  let listMock: jest.Mock;
  let statsMock: jest.Mock;

  beforeEach(() => {
    rebuildMock = jest.fn();
    listMock = jest.fn().mockResolvedValue({ memories: [] });
    statsMock = jest.fn();
    TestBed.configureTestingModule({
      providers: [
        MemoryStateService,
        {
          provide: MemoryRpcService,
          useValue: {
            rebuildIndex: rebuildMock,
            list: listMock,
            stats: statsMock,
          },
        },
        {
          provide: AppStateManager,
          useValue: {
            workspaceInfo: signal({
              path: 'D:/ws',
              name: 'ws',
              type: 'workspace',
            }),
          },
        },
      ],
    });
    service = TestBed.inject(MemoryStateService);
  });

  it('tracks rebuilding separately from loading and stores the result', async () => {
    let release: (value: unknown) => void = () => undefined;
    rebuildMock.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const pending = service.rebuildIndex();
    expect(service.rebuilding()).toBe(true);
    expect(service.loading()).toBe(false);
    release({ rebuiltFts: true, rebuiltVec: false });
    await pending;
    expect(rebuildMock).toHaveBeenCalledWith('both');
    expect(service.rebuilding()).toBe(false);
    expect(service.rebuildResult()).toEqual({
      at: expect.any(Number),
      rebuiltFts: true,
      rebuiltVec: false,
    });
    expect(service.rebuildError()).toBeNull();
  });

  it('ignores a second rebuild while one is in flight', async () => {
    let release: (value: unknown) => void = () => undefined;
    rebuildMock.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const first = service.rebuildIndex();
    await service.rebuildIndex();
    expect(rebuildMock).toHaveBeenCalledTimes(1);
    release({ rebuiltFts: true, rebuiltVec: true });
    await first;
  });

  it('surfaces a failure through error() with the fixed sentence only', async () => {
    rebuildMock.mockRejectedValue(
      new Error('SQLITE_CORRUPT: /home/secret/ptah.sqlite'),
    );
    await service.rebuildIndex();
    expect(service.rebuildError()).toBe(MEMORY_REBUILD_FAILED_MESSAGE);
    expect(service.error()).toBeNull();
    expect(service.rebuildError()).toBe(
      'Could not rebuild the memory search index. See the logs for details.',
    );
    expect(service.rebuildResult()).toBeNull();
    expect(service.rebuilding()).toBe(false);
    expect(service.loading()).toBe(false);
  });

  it('keeps the rebuild error when a stats load starts or fails meanwhile', async () => {
    rebuildMock.mockRejectedValue(new Error('x'));
    statsMock.mockRejectedValue(new Error('SQLITE_IOERR /home/secret'));
    await service.rebuildIndex();
    await service.loadStats();
    expect(service.rebuildError()).toBe(MEMORY_REBUILD_FAILED_MESSAGE);
    expect(service.error()).toBe(memoryFailureMessage('stats'));
    expect(service.error()).not.toContain('SQLITE');
  });

  it('shows a fixed sentence for a list failure and logs the detail', async () => {
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    try {
      listMock.mockRejectedValue(new Error('ECONNRESET raw'));
      await service.refresh();
      expect(service.error()).toBe('Could not load memories. Try again.');
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('keeps the rebuild result across a refresh', async () => {
    rebuildMock.mockResolvedValue({ rebuiltFts: true, rebuiltVec: true });
    await service.rebuildIndex();
    await service.refresh();
    expect(service.rebuildResult()?.rebuiltVec).toBe(true);
  });
});
