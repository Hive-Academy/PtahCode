/**
 * TasksStore — signal store tests.
 *
 * Stubs `ClaudeRpcService.call` so board load, push-triggered refresh, and the
 * (non-optimistic) status-change path are exercised against the real `tasks:*`
 * RPC names without the message bus.
 */
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  AppStateManager,
  ClaudeRpcService,
  FILE_LINK_OPENER,
} from '@ptah-extension/core';
import { TaskMetadataPatchSchema } from '@ptah-extension/shared/schemas';
import {
  BULK_CHUNK_SIZE,
  EMPTY_TASK_FILTER,
  TASK_STATUSES,
  type TaskMetadataPatch,
  type TaskSpecSummary,
  type TaskStatus,
  type TasksBoardResult,
  type TasksBulkResultItem,
  type DoctorBatchPlan,
  type DoctorBatchResult,
} from '@ptah-extension/shared';
import {
  BULK_CONFIRM_THRESHOLD,
  DELTA_REFRESH_MAX,
  TasksStore,
  TASKS_CHANGED_MESSAGE_TYPE,
  normalizeRootKey,
} from './tasks-store.service';
import { TasksChangedFeed } from './tasks-changed-feed.service';

/**
 * `TasksStore` opens artifacts through the `FILE_LINK_OPENER` port. It is a
 * required dependency with no default provider — the composition root binds it
 * — so every TestBed that builds the store supplies this fake.
 */
const fileLinkOpener = { open: jest.fn(async () => undefined) };

function makeTask(
  id: string,
  status: TaskStatus,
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
    created: '2026-07-14T10:00:00.000Z',
    updated: '2026-07-14T10:00:00.000Z',
    frontmatterValid: true,
    validationIssues: [],
    ...overrides,
  };
}

function makeBoard(
  partial: Partial<Record<TaskStatus, TaskSpecSummary[]>>,
  meta: Partial<
    Pick<TasksBoardResult, 'excludedCount' | 'specsDirExists'>
  > = {},
): TasksBoardResult {
  const columns = TASK_STATUSES.reduce(
    (acc, status) => {
      acc[status] = partial[status] ?? [];
      return acc;
    },
    {} as Record<TaskStatus, TaskSpecSummary[]>,
  );
  return {
    columns,
    excludedCount: meta.excludedCount ?? 0,
    specsDirExists: meta.specsDirExists ?? true,
  };
}

/**
 * Median wall-clock cost of `run`, over `samples` timed iterations after one
 * untimed warm-up.
 *
 * ## This file's failure was a genuine outlier, not a clock artifact
 *
 * The single-sample form of the filter budget below flaked at a measured
 * 1-in-2 rate, once reporting **62.07 ms** against 16 ms. It already used
 * `performance.now()`, which is sub-millisecond — so that 62 ms was a real
 * 62 ms of wall clock: a GC pause or a descheduled slice landing entirely
 * inside the one sample that decided the result. One sample on a loaded
 * machine measures the scheduler rather than the code.
 *
 * A median over nine discards such an outlier by construction — it would take
 * five slow samples out of nine to move it — and the warm-up keeps first-call
 * JIT out of the numbers.
 *
 * ## The twin in `task-filter.spec.ts` failed for a DIFFERENT reason
 *
 * Worth stating, because the two were briefly explained as one. That file used
 * `Date.now()`, whose ~15.6 ms Windows tick made a ~0.34 ms operation measure
 * 0 or 15.6 with nothing between — quantization against a budget of 16, not
 * contention. It needed `performance.now()` as well as the median; this file
 * only ever needed the median. Same remedy, two distinct causes; neither
 * file's evidence explains the other's defect.
 */
function medianMs(run: () => void, samples = 9): number {
  run();
  const timings: number[] = [];
  for (let i = 0; i < samples; i++) {
    const started = performance.now();
    run();
    timings.push(performance.now() - started);
  }
  timings.sort((a, b) => a - b);
  return timings[(samples - 1) >> 1];
}

/**
 * Median ceiling for one full-facet recompute over 1 000 tasks.
 *
 * Kept at the original one-frame budget: the number was never the problem, the
 * single sample was. The measured warm median here is **0.38 ms**, so this sits
 * at roughly 42x headroom, and the regression this test exists to catch — the
 * graph being rebuilt inside the filter path, or a predicate going quadratic —
 * costs tens to hundreds of milliseconds at this size and trips it immediately.
 */
const FILTER_CEILING_MS = 16;

const ok = <T>(data: T) => ({
  success: true,
  isSuccess: () => true,
  data,
});
const err = (error: string) => ({
  success: false,
  isSuccess: () => false,
  error,
});

describe('TasksStore', () => {
  let store: TasksStore;
  let rpcCall: jest.Mock;

  beforeEach(() => {
    rpcCall = jest.fn();
    TestBed.configureTestingModule({
      providers: [
        TasksStore,
        {
          provide: ClaudeRpcService,
          useValue: { call: rpcCall as unknown as ClaudeRpcService['call'] },
        },
        { provide: FILE_LINK_OPENER, useValue: fileLinkOpener },
      ],
    });
    store = TestBed.inject(TasksStore);
    // Stand in for `TasksViewComponent`'s mount — see `configure()` in the
    // workspace-awareness suite and the "surface gate" block below.
    store.attachSurface();
  });

  it('loadBoard() populates columns, excluded count, and specsDirExists', async () => {
    rpcCall.mockResolvedValue(
      ok(
        makeBoard(
          { backlog: [makeTask('TASK_2026_200', 'backlog')] },
          { excludedCount: 85, specsDirExists: true },
        ),
      ),
    );

    await store.loadBoard();

    expect(rpcCall).toHaveBeenCalledWith('tasks:board', {});
    expect(store.columns().backlog).toHaveLength(1);
    expect(store.excludedCount()).toBe(85);
    expect(store.specsDirExists()).toBe(true);
    expect(store.totalCount()).toBe(1);
    expect(store.isEmpty()).toBe(false);
  });

  it('board() computed exposes all six columns in canonical order', async () => {
    rpcCall.mockResolvedValue(ok(makeBoard({})));

    await store.loadBoard();

    expect(store.board().map((c) => c.status)).toEqual([...TASK_STATUSES]);
  });

  it('isEmpty() is true after a load when the specs dir is absent', async () => {
    rpcCall.mockResolvedValue(ok(makeBoard({}, { specsDirExists: false })));

    await store.loadBoard();

    expect(store.isEmpty()).toBe(true);
  });

  it('records an error when the board load fails', async () => {
    rpcCall.mockResolvedValue(err('scan-failed'));

    await store.loadBoard();

    expect(store.error()).toBe('scan-failed');
  });

  it("clears task A's detail error once task B's detail loads", async () => {
    rpcCall.mockResolvedValueOnce(err('detail read failed'));
    await store.openTask('TASK_2026_200');
    expect(store.error()).toBe('detail read failed');

    rpcCall.mockResolvedValueOnce(
      ok({
        task: {
          ...makeTask('TASK_2026_201', 'backlog'),
          body: '',
          artifacts: [],
        },
      }),
    );
    await store.openTask('TASK_2026_201');

    expect(store.error()).toBeNull();
  });

  it('keeps a board error raised after a detail error when a detail loads', async () => {
    rpcCall.mockResolvedValueOnce(err('detail read failed'));
    await store.openTask('TASK_2026_200');
    rpcCall.mockResolvedValueOnce(err('scan-failed'));
    await store.loadBoard();

    rpcCall.mockResolvedValueOnce(
      ok({
        task: {
          ...makeTask('TASK_2026_201', 'backlog'),
          body: '',
          artifacts: [],
        },
      }),
    );
    await store.openTask('TASK_2026_201');

    expect(store.error()).toBe('scan-failed');
  });

  it('handleMessage refreshes the board on a tasks:changed push', async () => {
    rpcCall.mockResolvedValue(ok(makeBoard({})));

    store.handleMessage({ type: TASKS_CHANGED_MESSAGE_TYPE });
    await Promise.resolve();
    await Promise.resolve();

    expect(rpcCall).toHaveBeenCalledWith('tasks:board', {});
  });

  it('handleMessage ignores unrelated message types', () => {
    store.handleMessage({ type: 'something:else' });
    expect(rpcCall).not.toHaveBeenCalled();
  });

  // The store is lazy (board chunk) and NOT a `MESSAGE_HANDLERS` entry; the
  // eager `TasksChangedFeed` relays every raw push to it instead.
  it('refreshes on a push relayed by the eager TasksChangedFeed, root or not', async () => {
    rpcCall.mockResolvedValue(ok(makeBoard({})));
    const feed = TestBed.inject(TasksChangedFeed);

    feed.handleMessage({ type: TASKS_CHANGED_MESSAGE_TYPE, payload: {} });
    await Promise.resolve();
    await Promise.resolve();

    expect(rpcCall).toHaveBeenCalledWith('tasks:board', {});
  });

  it('is not itself a message handler', () => {
    expect('handledMessageTypes' in store).toBe(false);
  });

  // `updateStatus` is a call onto `applyMetadata` — one client mutation funnel,
  // one RPC method. `tasks:updateStatus` still exists on the wire for the CLI
  // and MCP paths; the board does not use it.
  it('updateStatus does NOT optimistically move the card before re-fetch', async () => {
    rpcCall.mockResolvedValueOnce(
      ok(makeBoard({ backlog: [makeTask('TASK_2026_200', 'backlog')] })),
    );
    await store.loadBoard();
    expect(store.columns().backlog).toHaveLength(1);

    // updateStatus success, then an authoritative re-fetch that moves the card.
    rpcCall.mockResolvedValueOnce(
      ok({ success: true, task: makeTask('TASK_2026_200', 'in_progress') }),
    );
    rpcCall.mockResolvedValueOnce(
      ok(
        makeBoard({ in_progress: [makeTask('TASK_2026_200', 'in_progress')] }),
      ),
    );

    await store.updateStatus('TASK_2026_200', 'in_progress');

    expect(rpcCall).toHaveBeenCalledWith('tasks:updateMetadata', {
      taskId: 'TASK_2026_200',
      patch: { status: 'in_progress' },
    });
    // The board reflects the server-authoritative re-fetch, not a local guess.
    expect(store.columns().backlog).toHaveLength(0);
    expect(store.columns().in_progress).toHaveLength(1);
  });

  it('updateStatus surfaces the structured backend error', async () => {
    rpcCall.mockResolvedValueOnce(
      ok({
        success: false,
        error: { code: 'TASK_EXCLUDED', message: 'excluded' },
      }),
    );

    await store.updateStatus('TASK_2026_200', 'done');

    expect(store.error()).toBe('excluded');
  });

  it('createTask reloads the board on success', async () => {
    rpcCall.mockResolvedValueOnce(
      ok({ success: true, task: makeTask('TASK_2026_201', 'backlog') }),
    );
    rpcCall.mockResolvedValueOnce(
      ok(makeBoard({ backlog: [makeTask('TASK_2026_201', 'backlog')] })),
    );

    const result = await store.createTask({ title: 'New', type: 'FEATURE' });

    expect(rpcCall).toHaveBeenCalledWith('tasks:create', {
      title: 'New',
      type: 'FEATURE',
    });
    expect(result?.success).toBe(true);
    expect(store.columns().backlog).toHaveLength(1);
  });

  it('reindex uses the batch timeout and explicitly reloads the board', async () => {
    rpcCall.mockResolvedValueOnce(
      ok({ success: true, indexedCount: 3, excludedCount: 85, durationMs: 12 }),
    );
    rpcCall.mockResolvedValueOnce(ok(makeBoard({})));

    await store.reindex();

    expect(rpcCall).toHaveBeenNthCalledWith(
      1,
      'tasks:reindex',
      {},
      { timeout: 120_000 },
    );
    expect(rpcCall).toHaveBeenNthCalledWith(2, 'tasks:board', {});
    expect(rpcCall).toHaveBeenCalledTimes(2);
    expect(store.actionMessage()).toContain('3');
  });

  describe('visibility/focus staleness reconcile', () => {
    it('re-fetches the board on window focus after an initial load', async () => {
      rpcCall.mockResolvedValue(ok(makeBoard({})));
      await store.loadBoard();
      expect(rpcCall).toHaveBeenCalledTimes(1);

      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
      await Promise.resolve();

      expect(rpcCall).toHaveBeenCalledTimes(2);
      expect(rpcCall).toHaveBeenLastCalledWith('tasks:board', {});
    });

    it('re-fetches on visibilitychange when the document becomes visible', async () => {
      rpcCall.mockResolvedValue(ok(makeBoard({})));
      await store.loadBoard();
      expect(rpcCall).toHaveBeenCalledTimes(1);

      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();

      // jsdom default visibilityState is 'visible' → reconcile fires.
      expect(rpcCall).toHaveBeenCalledTimes(2);
    });

    it('does NOT reconcile on focus before the first load has completed', async () => {
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();

      expect(rpcCall).not.toHaveBeenCalled();
    });

    it('stops reconciling once the injector is destroyed', async () => {
      rpcCall.mockResolvedValue(ok(makeBoard({})));
      await store.loadBoard();
      expect(rpcCall).toHaveBeenCalledTimes(1);

      TestBed.resetTestingModule();

      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();

      // Listener was torn down with the root injector — no extra fetch.
      expect(rpcCall).toHaveBeenCalledTimes(1);
    });
  });

  // -------------------------------------------------------------------------
  // The surface gate: this store is eagerly constructed for MESSAGE_HANDLERS
  // and outlives every TasksViewComponent, so the background refresh paths ask
  // whether anything is mounted before paying for a `.ptah/specs` scan.
  // -------------------------------------------------------------------------
  describe('surface gate', () => {
    it('drops a tasks:changed push while no surface is mounted', async () => {
      rpcCall.mockResolvedValue(ok(makeBoard({})));
      store.detachSurface();

      store.handleMessage({ type: TASKS_CHANGED_MESSAGE_TYPE });
      await Promise.resolve();
      await Promise.resolve();

      expect(rpcCall).not.toHaveBeenCalled();
    });

    it('does NOT reconcile on focus once the surface is destroyed', async () => {
      rpcCall.mockResolvedValue(ok(makeBoard({})));
      await store.loadBoard();
      expect(rpcCall).toHaveBeenCalledTimes(1);

      // `_loaded` is latched true for the rest of the session; the surface
      // going away is what must stop the focus refetch, not the load flag.
      store.detachSurface();
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
      await Promise.resolve();

      expect(rpcCall).toHaveBeenCalledTimes(1);
    });

    /**
     * The control for the two assertions above, and the reason the gate is a
     * COUNTER: the app shell destroys and re-creates this surface on every view
     * switch, and the new instance's constructor can run before the outgoing
     * instance's `onDestroy`. A boolean would be left false by that ordering
     * and the board would go permanently deaf to pushes after one switch.
     */
    it('stays armed while an overlapping remount is in progress', async () => {
      rpcCall.mockResolvedValue(ok(makeBoard({})));
      await store.loadBoard();

      store.attachSurface(); // incoming instance constructs…
      store.detachSurface(); // …then the outgoing one is destroyed.

      store.handleMessage({ type: TASKS_CHANGED_MESSAGE_TYPE });
      await Promise.resolve();
      await Promise.resolve();

      expect(rpcCall).toHaveBeenCalledTimes(2);
    });
  });

  // -------------------------------------------------------------------------
  // Refresh coalescing. `boardReqSeq` already stops an older response from
  // painting over a newer one — but only after both scans have been paid for.
  // -------------------------------------------------------------------------
  describe('board refresh coalescing', () => {
    it('collapses a burst of refresh triggers into ONE tasks:board call', async () => {
      let resolve: ((v: unknown) => void) | undefined;
      rpcCall.mockReturnValue(
        new Promise((r) => {
          resolve = r;
        }),
      );

      // One tick, five triggers — the exact shape observed in the host log:
      // a push per watcher debounce window, plus focus, plus visibilitychange.
      // Deliberately not awaited: the first fetch is still on the wire, which
      // is the whole condition under test.
      void store.loadBoard();
      store.handleMessage({ type: TASKS_CHANGED_MESSAGE_TYPE });
      store.handleMessage({ type: TASKS_CHANGED_MESSAGE_TYPE });
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();

      expect(rpcCall).toHaveBeenCalledTimes(1);

      resolve?.(ok(makeBoard({})));
      await Promise.resolve();
      await Promise.resolve();
    });

    it('issues a fresh fetch once the coalesced one has settled', async () => {
      rpcCall.mockResolvedValue(ok(makeBoard({})));
      await store.loadBoard();
      expect(rpcCall).toHaveBeenCalledTimes(1);

      store.handleMessage({ type: TASKS_CHANGED_MESSAGE_TYPE });
      await Promise.resolve();
      await Promise.resolve();

      // Coalescing is per in-flight request, NOT a time window: a push that
      // arrives after the previous fetch resolved must still be answered.
      expect(rpcCall).toHaveBeenCalledTimes(2);
    });

    /**
     * The asymmetry that makes coalescing safe. A post-write reload must never
     * be answered by a response that was already on the wire when the write
     * happened — that response predates the change and no request stamping can
     * repair it, because it would be the newest one to resolve.
     */
    it('never joins an in-flight refresh onto a post-write reload', async () => {
      const boardResolvers: Array<(v: unknown) => void> = [];
      rpcCall.mockImplementation((method: string) => {
        if (method === 'tasks:board') {
          return new Promise((r) => boardResolvers.push(r));
        }
        return Promise.resolve(
          ok({ success: true, task: makeTask('TASK_2026_200', 'in_progress') }),
        );
      });

      // A push-triggered refresh is on the wire…
      store.handleMessage({ type: TASKS_CHANGED_MESSAGE_TYPE });
      await Promise.resolve();
      expect(boardResolvers).toHaveLength(1);

      // …and a write lands while it is still outstanding.
      const write = store.updateStatus('TASK_2026_200', 'in_progress');
      for (let i = 0; i < 12; i++) await Promise.resolve();

      expect(boardResolvers).toHaveLength(2);

      boardResolvers.forEach((r) => r(ok(makeBoard({}))));
      await write;
    });
  });

  it('openTask fetches and stores the detail', async () => {
    const detail = {
      ...makeTask('TASK_2026_200', 'backlog'),
      body: '# body',
      artifacts: ['task.md'],
    };
    rpcCall.mockResolvedValueOnce(ok({ task: detail }));

    await store.openTask('TASK_2026_200');

    expect(rpcCall).toHaveBeenCalledWith('tasks:get', {
      taskId: 'TASK_2026_200',
    });
    expect(store.selectedTaskId()).toBe('TASK_2026_200');
    expect(store.taskDetail()?.body).toBe('# body');
  });

  // -------------------------------------------------------------------------
  // The derived graph (Task 3.2)
  // -------------------------------------------------------------------------
  describe('graph()', () => {
    it('derives children, rollups and inverses from the loaded payload alone', async () => {
      rpcCall.mockResolvedValue(
        ok(
          makeBoard({
            backlog: [
              makeTask('TASK_2026_200', 'backlog', {
                labels: ['licensing'],
              }),
              makeTask('TASK_2026_202', 'backlog', {
                dependsOn: ['TASK_2026_200'],
                relatesTo: ['TASK_2026_200'],
              }),
            ],
            done: [
              makeTask('TASK_2026_201', 'done', { parent: 'TASK_2026_200' }),
            ],
          }),
        ),
      );

      await store.loadBoard();
      const graph = store.graph();

      expect(graph.children.get('TASK_2026_200')).toEqual(['TASK_2026_201']);
      expect(graph.rollup.get('TASK_2026_200')).toEqual({
        total: 1,
        done: 1,
        cancelled: 0,
        open: 0,
      });
      expect(graph.blocks.get('TASK_2026_200')).toEqual(['TASK_2026_202']);
      expect(graph.related.get('TASK_2026_200')).toEqual(['TASK_2026_202']);
      expect(store.knownLabels()).toEqual(['licensing']);
    });

    it('is memoized — repeated reads rebuild nothing until the payload changes', async () => {
      rpcCall.mockResolvedValue(
        ok(makeBoard({ backlog: [makeTask('TASK_2026_200', 'backlog')] })),
      );
      await store.loadBoard();

      const first = store.graph();
      expect(store.graph()).toBe(first);
      expect(store.knownLabels()).toBe(store.knownLabels());

      rpcCall.mockResolvedValue(
        ok(makeBoard({ backlog: [makeTask('TASK_2026_203', 'backlog')] })),
      );
      await store.loadBoard();
      expect(store.graph()).not.toBe(first);
    });

    it('issues no RPC at all while the graph is being read (FR-B3.2)', async () => {
      rpcCall.mockResolvedValue(
        ok(
          makeBoard({
            backlog: [
              makeTask('TASK_2026_200', 'backlog'),
              makeTask('TASK_2026_201', 'backlog', {
                parent: 'TASK_2026_200',
              }),
            ],
          }),
        ),
      );
      await store.loadBoard();
      rpcCall.mockClear();

      // Everything the board and the detail panel read off the graph.
      store.graph();
      store.knownLabels();
      store.allTasks();
      store.graph().rollup.get('TASK_2026_200');
      store.graph().effectiveParent.get('TASK_2026_201');

      // Not "no write" — NO CALL. A parent's carrier is never touched when a
      // child appears, because children are read out of the CHILD's frontmatter.
      expect(rpcCall).not.toHaveBeenCalled();
    });

    it('survives a host payload that predates the metadata contract', async () => {
      // No labels / duplicates / relatesTo on the wire at all.
      const wire: Partial<TaskSpecSummary> = {
        ...makeTask('TASK_2026_200', 'backlog'),
      };
      delete wire.labels;
      delete wire.duplicates;
      delete wire.relatesTo;

      rpcCall.mockResolvedValue(
        ok(makeBoard({ backlog: [wire as TaskSpecSummary] })),
      );
      await store.loadBoard();

      expect(() => store.graph()).not.toThrow();
      expect(store.knownLabels()).toEqual([]);
      expect(store.columns().backlog[0].labels).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // The filter path (Phase 4 / Task 7.1)
  //
  // The claims under test are the two the phase gate names — a filter change
  // costs ZERO RPC calls, and a recompute over a full-sized board fits inside a
  // frame — plus the counter asymmetry that makes "23 of 181" sayable.
  // -------------------------------------------------------------------------
  describe('filter and sort', () => {
    /** Four tasks that every facet in this block can tell apart. */
    async function loadFixture(): Promise<void> {
      rpcCall.mockResolvedValue(
        ok(
          makeBoard({
            backlog: [
              makeTask('TASK_2026_200', 'backlog', {
                labels: ['licensing'],
                estimate: 'M',
                executor: 'backend-developer',
                updated: '2026-08-01T00:00:00.000Z',
              }),
              makeTask('TASK_2026_201', 'backlog', {
                parent: 'TASK_2026_200',
                updated: '2026-08-03T00:00:00.000Z',
              }),
              makeTask('TASK_2026_202', 'backlog', {
                parent: 'TASK_2026_200',
                labels: ['ui'],
                updated: '2026-08-02T00:00:00.000Z',
              }),
            ],
            done: [
              makeTask('TASK_2026_203', 'done', {
                labels: ['licensing'],
                estimate: 'XS',
              }),
            ],
          }),
        ),
      );
      await store.loadBoard();
    }

    it('opens neutral: every task shown, nothing marked as filtered', async () => {
      await loadFixture();

      expect(store.filterActive()).toBe(false);
      expect(store.matchedCount()).toBe(4);
      expect(store.totalIndexed()).toBe(4);
      expect(store.filteredEmpty()).toBe(false);
    });

    it('narrows the columns while the header counters stay INDEXED', async () => {
      await loadFixture();

      store.setFilter({ ...EMPTY_TASK_FILTER, labels: ['LICENSING'] });

      // Columns report the filtered set...
      expect(store.matchedCount()).toBe(2);
      const backlog = store.board().find((c) => c.status === 'backlog');
      expect(backlog?.tasks.map((t) => t.id)).toEqual(['TASK_2026_200']);
      // ...and each column still states what it is hiding.
      expect(backlog?.total).toBe(3);

      // ...while the header counters keep reading `_columns` directly. This
      // asymmetry IS the `23 of 181` contract — do not "fix" it into agreement.
      expect(store.totalCount()).toBe(4);
      expect(store.totalIndexed()).toBe(4);
      expect(store.statusCounts().backlog).toBe(3);
      expect(store.doneCount()).toBe(1);
    });

    /**
     * THE PHASE 4 GATE, half one. Not "no reload" — no CALL of any kind.
     *
     * Every facet is exercised, every derived signal is read, and the
     * microtask queue is drained afterwards so a deferred call could not
     * escape the assertion.
     */
    it('issues ZERO RPC calls for a filter or sort change (FR-C1.4)', async () => {
      await loadFixture();
      rpcCall.mockClear();

      store.setFilter({
        ...EMPTY_TASK_FILTER,
        text: 'title',
        statuses: ['backlog'],
        types: ['FEATURE'],
        labels: ['licensing'],
        labelsMode: 'any',
        estimates: ['M'],
        unestimated: true,
        executors: ['backend-developer'],
        parentage: ['parent', 'child'],
        relations: ['duplicate'],
        hasValidationIssues: false,
      });
      store.setSort({ field: 'title', direction: 'asc' });
      store.showChildrenOf('TASK_2026_200');
      store.clearFilter();

      // Read everything the board, the bar and the columns read.
      store.filtered();
      store.filteredIds();
      store.board();
      store.matchedCount();
      store.totalIndexed();
      store.filterActive();
      store.filteredEmpty();
      store.estimateBuckets();
      store.knownLabels();
      store.knownExecutors();

      await Promise.resolve();
      await Promise.resolve();

      expect(rpcCall).not.toHaveBeenCalled();
    });

    /**
     * THE PHASE 4 GATE, half two.
     *
     * The budget is a frame, and it is a budget on what a KEYSTROKE costs — so
     * the graph is warmed first, exactly as it is on a board the user has been
     * looking at. The identity assertion afterwards is the structural half of
     * the same claim: if a filter signal were ever read inside the graph
     * computed, the graph would be a different object here and the 16 ms would
     * be a rebuild over every task rather than a filter pass.
     */
    it('recomputes 1 000 tasks in under 16 ms without rebuilding the graph', async () => {
      const many = Array.from({ length: 1000 }, (_, i) =>
        makeTask(
          `TASK_2026_${String(i).padStart(4, '0')}`,
          i % 2 === 0 ? 'backlog' : 'in_progress',
          {
            labels: i % 3 === 0 ? ['Licensing'] : ['ui'],
            estimate: i % 5 === 0 ? 'M' : undefined,
            executor: 'backend-developer',
            ...(i > 0 && i % 7 === 0 ? { parent: 'TASK_2026_0000' } : {}),
          },
        ),
      );
      rpcCall.mockResolvedValue(
        ok(
          makeBoard({
            backlog: many.filter((t) => t.status === 'backlog'),
            in_progress: many.filter((t) => t.status === 'in_progress'),
          }),
        ),
      );
      await store.loadBoard();

      // Warm the memoized graph, as a rendered board already has.
      const warmGraph = store.graph();
      expect(store.board()).toHaveLength(TASK_STATUSES.length);

      // A FRESH spec object per run, so the `filtered` / `board` computeds
      // genuinely re-run each time. Reusing one object would leave every
      // iteration after the first reading a memoized value and timing nothing.
      let columns: ReturnType<typeof store.board> = [];
      let matched = 0;
      const elapsed = medianMs(() => {
        store.setFilter({
          ...EMPTY_TASK_FILTER,
          text: 'TASK_2026',
          statuses: ['backlog'],
          types: ['FEATURE'],
          labels: ['licensing'],
          labelsMode: 'any',
          estimates: ['M'],
          unestimated: true,
          executors: ['backend-developer'],
          parentage: ['child', 'standalone'],
        });
        columns = store.board();
        matched = store.matchedCount();
      });

      expect(matched).toBeGreaterThan(0);
      expect(columns.some((column) => column.tasks.length > 0)).toBe(true);
      expect(elapsed).toBeLessThan(FILTER_CEILING_MS);
      // The payload did not move, so neither did the graph. This is the
      // structural half of the check and it is NOT timing-dependent: object
      // identity is what proves the graph computed did not re-run.
      expect(store.graph()).toBe(warmGraph);
    });

    it('sorts every column stably, tie-broken by id', async () => {
      rpcCall.mockResolvedValue(
        ok(
          makeBoard({
            // Three tasks sharing one `updated` stamp, handed over in an order
            // that is neither ascending nor descending by id.
            backlog: [
              makeTask('TASK_2026_202', 'backlog'),
              makeTask('TASK_2026_200', 'backlog'),
              makeTask('TASK_2026_201', 'backlog'),
            ],
          }),
        ),
      );
      await store.loadBoard();

      const idsOf = (): string[] =>
        store
          .board()
          .find((c) => c.status === 'backlog')
          ?.tasks.map((t) => t.id) ?? [];

      // Default sort is `updated desc`; the stamps are equal, so only the
      // tie-break can decide — and it is ASCENDING by id in both directions.
      expect(idsOf()).toEqual([
        'TASK_2026_200',
        'TASK_2026_201',
        'TASK_2026_202',
      ]);
      store.setSort({ field: 'updated', direction: 'asc' });
      expect(idsOf()).toEqual([
        'TASK_2026_200',
        'TASK_2026_201',
        'TASK_2026_202',
      ]);
    });

    it('survives a reload, because loadBoard only replaces the columns', async () => {
      await loadFixture();
      store.setFilter({ ...EMPTY_TASK_FILTER, statuses: ['done'] });
      expect(store.matchedCount()).toBe(1);

      await store.loadBoard();

      expect(store.filter().statuses).toEqual(['done']);
      expect(store.matchedCount()).toBe(1);
    });

    it('reports filteredEmpty only when tasks exist but none match', async () => {
      await loadFixture();
      expect(store.filteredEmpty()).toBe(false);

      store.setFilter({ ...EMPTY_TASK_FILTER, text: 'nothing-matches-this' });

      expect(store.matchedCount()).toBe(0);
      expect(store.filteredEmpty()).toBe(true);
      // Distinct from "there are no tasks" — the workspace is still full.
      expect(store.isEmpty()).toBe(false);
      expect(store.totalIndexed()).toBe(4);
    });

    it('never reports filteredEmpty on an empty workspace', async () => {
      rpcCall.mockResolvedValue(ok(makeBoard({})));
      await store.loadBoard();

      expect(store.isEmpty()).toBe(true);
      expect(store.filteredEmpty()).toBe(false);
    });

    it('showChildrenOf narrows to exactly that parent’s sub-tasks (FR-B3.3)', async () => {
      await loadFixture();

      store.showChildrenOf('TASK_2026_200');

      expect(store.filtered().map((task) => task.id)).toEqual([
        'TASK_2026_201',
        'TASK_2026_202',
      ]);
      // The count on the badge and the number of cards left are the same
      // number, because both are read off the same derived parentage.
      expect(store.graph().rollup.get('TASK_2026_200')?.total).toBe(2);
    });

    it('showChildrenOf keeps the rest of the filter rather than resetting it', async () => {
      await loadFixture();
      store.setFilter({ ...EMPTY_TASK_FILTER, labels: ['ui'] });

      store.showChildrenOf('TASK_2026_200');

      expect(store.filter().labels).toEqual(['ui']);
      expect(store.filtered().map((task) => task.id)).toEqual([
        'TASK_2026_202',
      ]);
    });

    it('counts estimate buckets over the INDEXED set, not the filtered one', async () => {
      await loadFixture();
      store.setFilter({ ...EMPTY_TASK_FILTER, statuses: ['done'] });

      const buckets = store.estimateBuckets();

      expect(buckets.sized.M).toBe(1);
      expect(buckets.sized.XS).toBe(1);
      expect(buckets.sized.L).toBe(0);
      expect(buckets.unestimated).toBe(2);
    });

    it('clearFilter restores the neutral spec', async () => {
      await loadFixture();
      store.setFilter({ ...EMPTY_TASK_FILTER, statuses: ['done'] });
      expect(store.filterActive()).toBe(true);

      store.clearFilter();

      expect(store.filter()).toEqual(EMPTY_TASK_FILTER);
      expect(store.filterActive()).toBe(false);
      expect(store.matchedCount()).toBe(4);
    });
  });

  // -------------------------------------------------------------------------
  // applyMetadata — the single client mutation funnel (Task 5.1)
  // -------------------------------------------------------------------------
  describe('applyMetadata', () => {
    const TASK = 'TASK_2026_200';

    /**
     * The SHARED schema's own message for a patch it refuses.
     *
     * Read out of the schema rather than typed out here on purpose. A literal
     * expectation would be a second copy of the wording, and the whole point of
     * surfacing the issue verbatim is that there is exactly one copy.
     */
    function schemaMessage(patch: TaskMetadataPatch): string {
      const parsed = TaskMetadataPatchSchema.safeParse(patch);
      if (parsed.success) {
        throw new Error('expected the shared schema to refuse this patch');
      }
      return parsed.error.issues[0].message;
    }

    it('writes through tasks:updateMetadata and re-reads the board', async () => {
      const written = makeTask(TASK, 'backlog', { labels: ['licensing'] });
      rpcCall.mockResolvedValueOnce(ok({ success: true, task: written }));
      rpcCall.mockResolvedValueOnce(ok(makeBoard({ backlog: [written] })));

      const result = await store.applyMetadata(TASK, { labels: ['licensing'] });

      expect(result.success).toBe(true);
      expect(rpcCall).toHaveBeenNthCalledWith(1, 'tasks:updateMetadata', {
        taskId: TASK,
        patch: { labels: ['licensing'] },
      });
      expect(rpcCall).toHaveBeenNthCalledWith(2, 'tasks:board', {});
      expect(store.columns().backlog[0].labels).toEqual(['licensing']);
    });

    it('issues one write and no board fetch under { reload: false }', async () => {
      rpcCall.mockResolvedValue(
        ok({ success: true, task: makeTask(TASK, 'backlog') }),
      );

      await store.applyMetadata(TASK, { estimate: 'M' }, { reload: false });

      expect(rpcCall).toHaveBeenCalledTimes(1);
      expect(rpcCall).toHaveBeenCalledWith('tasks:updateMetadata', {
        taskId: TASK,
        patch: { estimate: 'M' },
      });
    });

    it('sends an emptied array verbatim — key removal is the writer’s decision', async () => {
      rpcCall.mockResolvedValue(
        ok({ success: true, task: makeTask(TASK, 'backlog') }),
      );

      await store.applyMetadata(
        TASK,
        { labels: [], duplicates: [], dependsOn: [] },
        { reload: false },
      );

      // `[]` reaches the wire unchanged for all three. The writer removes the
      // key for `labels` / `duplicates` and still writes `dependsOn: []` — the
      // client does not encode that asymmetry a second time.
      expect(rpcCall).toHaveBeenCalledWith('tasks:updateMetadata', {
        taskId: TASK,
        patch: { labels: [], duplicates: [], dependsOn: [] },
      });
    });

    it('surfaces the structured backend error and reloads nothing', async () => {
      rpcCall.mockResolvedValueOnce(
        ok({
          success: false,
          error: {
            code: 'TASK_CONFLICT',
            message: 'the carrier moved on disk',
          },
        }),
      );

      const result = await store.applyMetadata(TASK, { estimate: 'L' });

      expect(result.success).toBe(false);
      expect(store.error()).toBe('the carrier moved on disk');
      expect(rpcCall).toHaveBeenCalledTimes(1);
    });

    // -----------------------------------------------------------------------
    // The three label limits and the path-segment rule are enforced by the
    // SHARED schema. These assert the behaviour AND that the sentence shown is
    // the schema's own — the RPC boundary collapses every Zod failure to a
    // generic "Invalid task request parameters.", so a caller that only saw
    // that would have nothing to act on.
    // -----------------------------------------------------------------------
    it.each([
      [
        'more labels than the cap allows',
        { labels: Array.from({ length: 13 }, (_, i) => `label-${i}`) },
      ],
      ['a label longer than the cap', { labels: ['x'.repeat(33)] }],
      ['a label carrying a newline', { labels: ['two\nlines'] }],
      ['a blank label', { labels: ['   '] }],
      ['a parent that is not a single path segment', { parent: '../escape' }],
      ['a relation entry with a drive prefix', { relatesTo: ['C:elsewhere'] }],
      ['a patch that asks for nothing', {}],
      ['a patch whose only key is undefined', { labels: undefined }],
    ] as ReadonlyArray<readonly [string, TaskMetadataPatch]>)(
      'refuses %s without issuing a write, quoting the schema verbatim',
      async (_name, patch) => {
        const result = await store.applyMetadata(TASK, patch);

        expect(rpcCall).not.toHaveBeenCalled();
        expect(result.success).toBe(false);
        expect(result.error?.code).toBe('INVALID_PARAMS');
        expect(result.error?.message).toBe(schemaMessage(patch));
        expect(store.error()).toBe(schemaMessage(patch));
        // Not the RPC boundary's generic text, which is the whole reason the
        // client validates before the round trip.
        expect(store.error()).not.toBe('Invalid task request parameters.');
      },
    );

    // -----------------------------------------------------------------------
    // expectLabels — closing the bulk -> single-edit lost update.
    //
    // `patch.labels` is a FULL REPLACEMENT, so every label writer sends
    // `[...whatItSaw, added]`. The bulk path has carried an `expectLabels`
    // precondition since it shipped, and it closed bulk -> bulk. It did not
    // close bulk -> detail panel, because those two are not serialized against
    // each other: `runBulk` deliberately bypasses `enqueueWrite` (one call
    // spans up to BULK_CHUNK_SIZE carriers and has no single id to queue on).
    //
    // The lost update: the panel is open on a task showing ['a']. A bulk "add
    // b" over a selection containing it lands, so disk is ['a','b'] — but board
    // pushes are suppressed for the whole run and no reload happens until
    // `reconcileAfterBulk`, so the panel still holds ['a']. The user removes
    // 'a' mid-run. The writer re-reads the carrier, its own snapshot agrees
    // with itself, no precondition is stated, and it writes []. `b` is gone,
    // and the run's summary has already reported success.
    // -----------------------------------------------------------------------
    describe('expectLabels', () => {
      it('states what this webview last saw, on a labels write', async () => {
        rpcCall.mockResolvedValueOnce(
          ok(
            makeBoard({
              backlog: [makeTask(TASK, 'backlog', { labels: ['a'] })],
            }),
          ),
        );
        await store.loadBoard();
        rpcCall.mockReset();
        rpcCall.mockResolvedValue(
          ok({ success: true, task: makeTask(TASK, 'backlog') }),
        );

        // What "remove a" looks like from a panel that believes it holds ['a'].
        await store.applyMetadata(TASK, { labels: [] }, { reload: false });

        expect(rpcCall).toHaveBeenCalledWith('tasks:updateMetadata', {
          taskId: TASK,
          patch: { labels: [] },
          expectLabels: ['a'],
        });
      });

      it('prefers the OPEN DETAIL over the board row when they disagree', async () => {
        rpcCall.mockResolvedValueOnce(
          ok(
            makeBoard({
              backlog: [makeTask(TASK, 'backlog', { labels: ['a'] })],
            }),
          ),
        );
        await store.loadBoard();
        // `openTask` re-reads one carrier, so the detail can be newer than the
        // board payload it was opened from — and the detail is what the panel
        // renders and therefore what the user acted on.
        rpcCall.mockResolvedValueOnce(
          ok({
            task: {
              ...makeTask(TASK, 'backlog', { labels: ['a', 'b'] }),
              body: '',
              artifacts: [],
            },
          }),
        );
        await store.openTask(TASK);
        rpcCall.mockReset();
        rpcCall.mockResolvedValue(
          ok({ success: true, task: makeTask(TASK, 'backlog') }),
        );

        await store.applyMetadata(TASK, { labels: ['b'] }, { reload: false });

        expect(rpcCall).toHaveBeenCalledWith('tasks:updateMetadata', {
          taskId: TASK,
          patch: { labels: ['b'] },
          expectLabels: ['a', 'b'],
        });
      });

      it('is ABSENT on a patch that does not replace labels', async () => {
        rpcCall.mockResolvedValueOnce(
          ok(
            makeBoard({
              backlog: [makeTask(TASK, 'backlog', { labels: ['a'] })],
            }),
          ),
        );
        await store.loadBoard();
        rpcCall.mockReset();
        rpcCall.mockResolvedValue(
          ok({ success: true, task: makeTask(TASK, 'backlog') }),
        );

        // A label precondition here would refuse a status move the user asked
        // for because somebody else labelled the task.
        await store.applyMetadata(
          TASK,
          { status: 'in_progress' },
          { reload: false },
        );

        expect(rpcCall).toHaveBeenCalledWith('tasks:updateMetadata', {
          taskId: TASK,
          patch: { status: 'in_progress' },
        });
      });

      it('is ABSENT for a task this store has never seen', async () => {
        rpcCall.mockResolvedValue(
          ok({ success: true, task: makeTask(TASK, 'backlog') }),
        );

        // `[]` here would ASSERT the carrier carries no labels, which is a much
        // stronger claim than "this webview does not know" — and it would
        // refuse every write to a labelled task the board has not loaded.
        await store.applyMetadata(TASK, { labels: ['x'] }, { reload: false });

        expect(rpcCall).toHaveBeenCalledWith('tasks:updateMetadata', {
          taskId: TASK,
          patch: { labels: ['x'] },
        });
      });
    });

    // -----------------------------------------------------------------------
    // A write that landed, followed by a re-read that did not.
    //
    // The failure mode being closed: `applyMetadata` rejects, the template
    // handler has no catch, and it becomes an unhandled rejection with NO error
    // set — the user is left looking at stale state with no signal at all, in
    // the batch that first lets them mutate a carrier.
    // -----------------------------------------------------------------------
    describe('when the post-write reload fails', () => {
      /** No write-failure message says this; the refresh message leads with it. */
      const SAVED = 'The change was saved';

      it('resolves as a SUCCESS and never rejects', async () => {
        rpcCall.mockResolvedValueOnce(
          ok({ success: true, task: makeTask(TASK, 'backlog') }),
        );
        rpcCall.mockRejectedValueOnce(new Error('board transport down'));

        // `.resolves` IS the assertion about the unhandled rejection: the
        // rejection was the only way one could arise, and a rejecting promise
        // here fails this line rather than escaping into the event handler.
        await expect(
          store.applyMetadata(TASK, { estimate: 'L' }),
        ).resolves.toEqual(expect.objectContaining({ success: true }));
      });

      it('says the change was saved and the VIEW is stale, not that the write failed', async () => {
        rpcCall.mockResolvedValueOnce(
          ok({ success: true, task: makeTask(TASK, 'backlog') }),
        );
        rpcCall.mockRejectedValueOnce(new Error('board transport down'));

        await store.applyMetadata(TASK, { estimate: 'L' });

        const message = store.error() ?? '';
        // Distinguishable from every write-failure message, and it has to be:
        // telling a user their edit failed when it is already on disk invites
        // them to make it a second time.
        expect(message).toContain(SAVED);
        expect(message).toContain('out of date');
        expect(message).toContain('board transport down');
        expect(message).not.toBe('Failed to update task metadata');
      });

      it('catches a failing DETAIL refresh too, not just the board', async () => {
        rpcCall.mockImplementation((method: string) => {
          if (method === 'tasks:get') {
            return Promise.resolve(
              ok({
                task: {
                  ...makeTask(TASK, 'backlog'),
                  body: '',
                  artifacts: [],
                },
              }),
            );
          }
          return Promise.resolve(ok(makeBoard({})));
        });
        await store.openTask(TASK);
        expect(store.selectedTaskId()).toBe(TASK);

        rpcCall.mockReset();
        rpcCall.mockImplementation((method: string) => {
          if (method === 'tasks:updateMetadata') {
            return Promise.resolve(
              ok({ success: true, task: makeTask(TASK, 'backlog') }),
            );
          }
          if (method === 'tasks:board') {
            return Promise.resolve(ok(makeBoard({})));
          }
          return Promise.reject(new Error('detail transport down'));
        });

        const result = await store.applyMetadata(TASK, { estimate: 'S' });

        expect(result.success).toBe(true);
        expect(store.error()).toContain(SAVED);
        expect(store.error()).toContain('detail transport down');
      });

      it("stays silent when task A's detail refresh fails after task B was opened", async () => {
        const OTHER = 'TASK_2026_299';
        const detailOf = (id: string) =>
          ok({ task: { ...makeTask(id, 'backlog'), body: '', artifacts: [] } });
        rpcCall.mockImplementation((method: string) =>
          Promise.resolve(
            method === 'tasks:get' ? detailOf(TASK) : ok(makeBoard({})),
          ),
        );
        await store.openTask(TASK);

        let rejectA: (error: Error) => void = () => undefined;
        let markARequested: () => void = () => undefined;
        const aRequested = new Promise<void>((r) => (markARequested = r));
        rpcCall.mockReset();
        rpcCall.mockImplementation(
          (method: string, params: { taskId?: string }) => {
            if (method === 'tasks:updateMetadata') {
              return Promise.resolve(
                ok({ success: true, task: makeTask(TASK, 'backlog') }),
              );
            }
            if (method === 'tasks:get' && params.taskId === TASK) {
              markARequested();
              return new Promise((_, reject) => (rejectA = reject));
            }
            if (method === 'tasks:get') return Promise.resolve(detailOf(OTHER));
            return Promise.resolve(ok(makeBoard({})));
          },
        );

        const write = store.applyMetadata(TASK, { estimate: 'S' });
        await aRequested;
        await store.openTask(OTHER);
        rejectA(new Error('detail transport down'));
        await write;

        expect(store.selectedTaskId()).toBe(OTHER);
        expect(store.error()).toBeNull();
      });

      it('leaves a genuine WRITE failure reading as a write failure', async () => {
        // The complement: the two messages must not converge.
        rpcCall.mockResolvedValueOnce(
          ok({
            success: false,
            error: { code: 'TASK_CONFLICT', message: 'the carrier moved' },
          }),
        );

        await store.applyMetadata(TASK, { estimate: 'L' });

        expect(store.error()).toBe('the carrier moved');
        expect(store.error()).not.toContain(SAVED);
      });
    });

    it('accepts a patch that sits exactly on the label cap', async () => {
      rpcCall.mockResolvedValue(
        ok({ success: true, task: makeTask(TASK, 'backlog') }),
      );

      const result = await store.applyMetadata(
        TASK,
        { labels: Array.from({ length: 12 }, (_, i) => `label-${i}`) },
        { reload: false },
      );

      expect(result.success).toBe(true);
      expect(rpcCall).toHaveBeenCalledTimes(1);
    });
  });

  // -------------------------------------------------------------------------
  // Per-task write serialization (Task 5.1, FR-B5.8) — the Phase 3 gate item
  // "two rapid same-task edits produce ZERO spurious conflicts".
  //
  // The mock below models the ONE thing that actually makes concurrent writes
  // safe: the writer's pre-write re-read. A second write that starts while
  // another is mid-flight sees a file that moved and is refused with
  // TASK_CONFLICT. Serialization does not make the write correct — it removes
  // this UI's ability to trigger that refusal against itself.
  // -------------------------------------------------------------------------
  describe('per-task write serialization', () => {
    const TASK = 'TASK_2026_200';
    const OTHER = 'TASK_2026_201';

    interface WriteHarness {
      /** Writes refused because another write on the SAME task was in flight. */
      conflicts(): number;
      /** Writes currently in flight, across all tasks. */
      pending(): number;
      /** Resolve the oldest in-flight write. */
      settleNext(): void;
    }

    function installWriteMock(): WriteHarness {
      const queue: Array<() => void> = [];
      const active = new Set<string>();
      let conflicts = 0;

      rpcCall.mockImplementation(
        (method: string, params: { taskId?: string }) => {
          if (method !== 'tasks:updateMetadata') {
            return Promise.resolve(ok(makeBoard({})));
          }
          const taskId = params.taskId ?? '';
          if (active.has(taskId)) {
            conflicts++;
            return Promise.resolve(
              ok({
                success: false,
                error: { code: 'TASK_CONFLICT', message: 'the carrier moved' },
              }),
            );
          }
          active.add(taskId);
          return new Promise((resolve) => {
            queue.push(() => {
              active.delete(taskId);
              resolve(ok({ success: true, task: makeTask(taskId, 'backlog') }));
            });
          });
        },
      );

      return {
        conflicts: () => conflicts,
        pending: () => queue.length,
        settleNext: () => {
          const next = queue.shift();
          if (!next) throw new Error('no write is in flight');
          next();
        },
      };
    }

    /** Drain every microtask and timer callback the store may have queued. */
    const settle = (): Promise<void> =>
      new Promise((resolve) => setTimeout(resolve, 0));

    async function drain(harness: WriteHarness): Promise<void> {
      for (let guard = 0; guard < 20 && harness.pending() > 0; guard++) {
        harness.settleNext();
        await settle();
      }
    }

    it('produces ZERO spurious conflicts for two rapid edits to one task', async () => {
      const harness = installWriteMock();

      const first = store.applyMetadata(
        TASK,
        { labels: ['a'] },
        { reload: false },
      );
      const second = store.applyMetadata(
        TASK,
        { labels: ['a', 'b'] },
        { reload: false },
      );
      await settle();

      // The second write has NOT been issued — that is the whole mechanism.
      expect(harness.pending()).toBe(1);

      harness.settleNext();
      await settle();
      expect(harness.pending()).toBe(1);
      harness.settleNext();

      expect((await first).success).toBe(true);
      expect((await second).success).toBe(true);
      expect(harness.conflicts()).toBe(0);
      expect(store.error()).toBeNull();
    });

    it('produces ZERO conflicts across a burst of six edits to one task', async () => {
      const harness = installWriteMock();

      const writes = Array.from({ length: 6 }, (_, i) =>
        store.applyMetadata(
          TASK,
          { labels: [`label-${i}`] },
          { reload: false },
        ),
      );
      await settle();
      await drain(harness);

      const results = await Promise.all(writes);
      expect(results.every((r) => r.success)).toBe(true);
      expect(harness.conflicts()).toBe(0);
    });

    // The identity check before `delete`. Write 1 settles while 2 is in flight
    // and 3 is queued; a fourth edit arrives at that moment. Deleting the map
    // entry unconditionally would drop write 3's tail, so write 4 would find no
    // tail and start immediately — overlapping write 2.
    it('keeps the queue intact when an early write settles under later ones', async () => {
      const harness = installWriteMock();

      const one = store.applyMetadata(
        TASK,
        { labels: ['a'] },
        { reload: false },
      );
      const two = store.applyMetadata(
        TASK,
        { labels: ['b'] },
        { reload: false },
      );
      const three = store.applyMetadata(
        TASK,
        { labels: ['c'] },
        { reload: false },
      );
      await settle();

      harness.settleNext();
      await settle();

      const four = store.applyMetadata(
        TASK,
        { labels: ['d'] },
        { reload: false },
      );
      await settle();

      await drain(harness);
      const results = await Promise.all([one, two, three, four]);

      expect(results.every((r) => r.success)).toBe(true);
      expect(harness.conflicts()).toBe(0);
    });

    // A predecessor that REJECTS must not leave every later write on that task
    // waiting on a promise that never fulfils.
    //
    // Exercised against the queue primitive directly, because no production op
    // can reach this path any more: `writeMetadata` guards both its RPC call
    // and its post-write reload, so it resolves with a typed failure instead of
    // throwing. The primitive's contract still has to hold for the ops Batches
    // 7, 9, 12 and 14 will add, and going through the private member is the
    // only honest way left to state it — the alternative is deleting a
    // guarantee because today's only caller happens not to need it.
    it('does not wedge the queue when a predecessor rejects', async () => {
      const queue = store as unknown as {
        enqueueWrite<T>(taskId: string, op: () => Promise<T>): Promise<T>;
      };
      const order: string[] = [];

      const first = queue.enqueueWrite(TASK, async () => {
        order.push('first');
        throw new Error('op failed');
      });
      const second = queue.enqueueWrite(TASK, async () => {
        order.push('second');
        return 'ok';
      });

      await expect(first).rejects.toThrow('op failed');
      await expect(second).resolves.toBe('ok');
      // Still serialized, not merely still running.
      expect(order).toEqual(['first', 'second']);
    });

    // The queue is per CARRIER, not global. Two tasks are two conflict domains,
    // and serializing them against each other would make a bulk run N times
    // slower for no correctness gain.
    it('does not serialize writes to different tasks against each other', async () => {
      const harness = installWriteMock();

      const here = store.applyMetadata(
        TASK,
        { labels: ['a'] },
        { reload: false },
      );
      const there = store.applyMetadata(
        OTHER,
        { labels: ['b'] },
        { reload: false },
      );
      await settle();

      expect(harness.pending()).toBe(2);

      await drain(harness);
      expect((await here).success).toBe(true);
      expect((await there).success).toBe(true);
      expect(harness.conflicts()).toBe(0);
    });
  });
});

// ---------------------------------------------------------------------------
// TasksStore — workspace awareness
//
// The Electron shell keeps this page mounted across workspace switches. These
// tests cover: explicit `workspaceRoot` on every scoped RPC, board reload on
// switch, instant cached repaint on switch-back, the switched-away race guard,
// and `tasks:changed` push routing by workspace root.
// ---------------------------------------------------------------------------

type Ws = { path: string; name: string; type: string };

describe('TasksStore — workspace awareness', () => {
  let store: TasksStore;
  let rpcCall: jest.Mock;
  let workspaceInfo: ReturnType<typeof signal<Ws | null>>;

  const wsA: Ws = { path: 'D:/ws-a', name: 'a', type: 'workspace' };
  const wsB: Ws = { path: 'D:/ws-b', name: 'b', type: 'workspace' };

  function configure(): void {
    TestBed.configureTestingModule({
      providers: [
        TasksStore,
        {
          provide: ClaudeRpcService,
          useValue: { call: rpcCall as unknown as ClaudeRpcService['call'] },
        },
        { provide: FILE_LINK_OPENER, useValue: fileLinkOpener },
        { provide: AppStateManager, useValue: { workspaceInfo } },
      ],
    });
    store = TestBed.inject(TasksStore);
    // Stand in for `TasksViewComponent`'s mount. Every background refresh path
    // is gated on a mounted surface, so a store nobody attached to answers no
    // push and no focus event — see the "surface gate" block.
    store.attachSurface();
  }

  beforeEach(() => {
    TestBed.resetTestingModule();
    rpcCall = jest.fn().mockResolvedValue(ok(makeBoard({})));
    workspaceInfo = signal<Ws | null>(wsA);
  });

  const flush = async (): Promise<void> => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  };

  it('sends the active workspaceRoot on every tasks RPC that supports it', async () => {
    configure();

    await store.loadBoard();
    expect(rpcCall).toHaveBeenLastCalledWith('tasks:board', {
      workspaceRoot: 'D:/ws-a',
    });

    rpcCall.mockClear();
    rpcCall.mockResolvedValueOnce(ok({ task: null }));
    await store.openTask('TASK_2026_200');
    expect(rpcCall).toHaveBeenCalledWith('tasks:get', {
      taskId: 'TASK_2026_200',
      workspaceRoot: 'D:/ws-a',
    });

    rpcCall.mockClear();
    rpcCall.mockResolvedValueOnce(ok({ success: true }));
    rpcCall.mockResolvedValueOnce(ok(makeBoard({})));
    await store.updateStatus('TASK_2026_200', 'done');
    expect(rpcCall).toHaveBeenNthCalledWith(1, 'tasks:updateMetadata', {
      taskId: 'TASK_2026_200',
      patch: { status: 'done' },
      workspaceRoot: 'D:/ws-a',
    });

    rpcCall.mockClear();
    rpcCall.mockResolvedValueOnce(
      ok({ success: true, task: makeTask('TASK_2026_201', 'backlog') }),
    );
    rpcCall.mockResolvedValueOnce(ok(makeBoard({})));
    await store.createTask({ title: 'New', type: 'FEATURE' });
    expect(rpcCall).toHaveBeenNthCalledWith(1, 'tasks:create', {
      title: 'New',
      type: 'FEATURE',
      workspaceRoot: 'D:/ws-a',
    });

    rpcCall.mockClear();
    rpcCall.mockResolvedValueOnce(
      ok({ success: true, indexedCount: 1, excludedCount: 0, durationMs: 5 }),
    );
    rpcCall.mockResolvedValueOnce(ok(makeBoard({})));
    await store.reindex();
    expect(rpcCall).toHaveBeenNthCalledWith(
      1,
      'tasks:reindex',
      { workspaceRoot: 'D:/ws-a' },
      { timeout: 120_000 },
    );
  });

  it('reloads the board with the new workspaceRoot when the workspace switches', async () => {
    configure();
    TestBed.tick(); // first effect run only records the current key
    await store.loadBoard();
    expect(rpcCall).toHaveBeenLastCalledWith('tasks:board', {
      workspaceRoot: 'D:/ws-a',
    });

    rpcCall.mockClear();
    rpcCall.mockResolvedValue(ok(makeBoard({ done: [makeTask('B', 'done')] })));
    workspaceInfo.set(wsB);
    TestBed.tick();
    await flush();

    expect(rpcCall).toHaveBeenCalledWith('tasks:board', {
      workspaceRoot: 'D:/ws-b',
    });
    expect(store.columns().done).toHaveLength(1);
  });

  it('reconciles suppressed pushes once per workspace after a bulk run and switch', async () => {
    configure();
    TestBed.tick();
    const taskId = 'TASK_2026_200';
    rpcCall.mockResolvedValue(
      ok(makeBoard({ backlog: [makeTask(taskId, 'backlog')] })),
    );
    await store.loadBoard();
    store.toggleSelection(taskId);

    let finishBulk!: () => void;
    const bulkPending = new Promise<void>((resolve) => {
      finishBulk = resolve;
    });
    rpcCall.mockImplementationOnce(async () => {
      await bulkPending;
      return ok({ results: [{ taskId, ok: true }] });
    });
    const run = store.runBulk({ kind: 'status', status: 'done' });
    expect(rpcCall).toHaveBeenLastCalledWith('tasks:bulkUpdateStatus', {
      workspaceRoot: wsA.path,
      taskIds: [taskId],
      status: 'done',
    });

    workspaceInfo.set(wsB);
    TestBed.tick();
    await flush();
    const detailB = {
      id: 'B',
      folderName: 'B',
      artifacts: ['context.md'],
      entries: [
        { name: 'context.md', kind: 'file' },
        { name: 'prototype', kind: 'directory' },
      ],
    };
    const folderB = {
      taskId: 'B',
      directory: 'prototype',
      state: 'ready',
      entries: [],
    };
    rpcCall
      .mockResolvedValueOnce(ok({ task: detailB }))
      .mockResolvedValueOnce(ok(folderB))
      .mockResolvedValueOnce(ok({ file: 'context.md', content: '# Before' }));
    await store.openTask('B');
    await store.openFolderDirectory('prototype');
    await store.readDocument('context.md');
    expect(store.openFile()).toBe('context.md');
    rpcCall.mockClear();
    for (const workspaceRoot of [wsA.path, wsB.path]) {
      store.handleMessage({
        type: TASKS_CHANGED_MESSAGE_TYPE,
        payload: { workspaceRoot },
      });
    }
    store.handleMessage({ type: TASKS_CHANGED_MESSAGE_TYPE });
    expect(rpcCall).not.toHaveBeenCalled();

    rpcCall.mockImplementation(
      async (method: string, params: { workspaceRoot: string }) => {
        if (method === 'tasks:get') return ok({ task: detailB });
        if (method === 'tasks:listFolderEntries') return ok(folderB);
        if (method === 'tasks:getArtifact')
          return ok({ file: 'context.md', content: '# After' });
        const id = params.workspaceRoot === wsB.path ? 'B' : taskId;
        return ok(makeBoard({ done: [makeTask(id, 'done')] }));
      },
    );
    finishBulk();
    await run;

    expect(store.openFile()).toBe('context.md');
    expect(store.folderDirectory()).toBe('prototype');
    expect(store.documentContent()).toBe('# After');
    expect(
      rpcCall.mock.calls.filter(([method]) => method === 'tasks:board'),
    ).toHaveLength(2);
    expect(rpcCall).toHaveBeenCalledWith('tasks:board', {
      workspaceRoot: wsA.path,
    });
    expect(rpcCall).toHaveBeenCalledWith('tasks:board', {
      workspaceRoot: wsB.path,
    });
    expect(store.columns().done.map((task) => task.id)).toEqual(['B']);
  });

  it('re-asks for the PR scan status on switch while it is watched', async () => {
    configure();
    TestBed.tick();
    const statusB = { lastScanAt: 2_000, skipped: null };
    rpcCall.mockImplementation((method: string, params: unknown) =>
      Promise.resolve(
        method === 'tasks:prScanStatus'
          ? ok(
              (params as { workspaceRoot?: string }).workspaceRoot === 'D:/ws-b'
                ? statusB
                : { lastScanAt: 1_000, skipped: null },
            )
          : ok(makeBoard({})),
      ),
    );
    await store.loadPrScanStatus();
    expect(store.prScanStatus()?.lastScanAt).toBe(1_000);

    rpcCall.mockClear();
    workspaceInfo.set(wsB);
    TestBed.tick();
    expect(store.prScanPending()).toBe(true);
    await flush();

    expect(rpcCall).toHaveBeenCalledWith('tasks:prScanStatus', {
      workspaceRoot: 'D:/ws-b',
    });
    expect(store.prScanStatus()).toEqual(statusB);
    expect(store.prScanPending()).toBe(false);
  });

  it('does not re-ask for the PR scan status on switch once released', async () => {
    configure();
    TestBed.tick();
    rpcCall.mockImplementation((method: string) =>
      Promise.resolve(
        method === 'tasks:prScanStatus'
          ? ok({ lastScanAt: 1_000, skipped: null })
          : ok(makeBoard({})),
      ),
    );
    await store.loadPrScanStatus();
    store.releasePrScanStatus();

    rpcCall.mockClear();
    workspaceInfo.set(wsB);
    TestBed.tick();
    await flush();

    expect(
      rpcCall.mock.calls.filter((call) => call[0] === 'tasks:prScanStatus'),
    ).toHaveLength(0);
    expect(store.prScanStatus()).toBeNull();
    expect(store.prScanPending()).toBe(false);
  });

  it('paints the cached board instantly on switch-back, before the refetch resolves', async () => {
    configure();
    TestBed.tick();

    rpcCall.mockResolvedValue(
      ok(makeBoard({ backlog: [makeTask('A', 'backlog')] })),
    );
    await store.loadBoard(); // ws-a → backlog A (cached)
    expect(store.columns().backlog).toHaveLength(1);

    rpcCall.mockResolvedValue(ok(makeBoard({ done: [makeTask('B', 'done')] })));
    workspaceInfo.set(wsB);
    TestBed.tick();
    await flush();
    expect(store.columns().done).toHaveLength(1);
    expect(store.columns().backlog).toHaveLength(0);

    // Switch back to ws-a: the refetch is deferred so we can assert the cached
    // slice is painted synchronously by the effect tick.
    let resolveA: (v: unknown) => void = () => undefined;
    rpcCall.mockImplementation(
      () =>
        new Promise((r) => {
          resolveA = r;
        }),
    );
    workspaceInfo.set(wsA);
    TestBed.tick();
    expect(store.columns().backlog).toHaveLength(1);
    expect(store.columns().done).toHaveLength(0);

    resolveA(ok(makeBoard({ backlog: [makeTask('A', 'backlog')] })));
    await flush();
  });

  it('does not let a slow response for a switched-away workspace overwrite the active board', async () => {
    configure();
    TestBed.tick();

    let resolveB: (v: unknown) => void = () => undefined;
    rpcCall.mockImplementation(
      (_method: string, params: { workspaceRoot?: string }) => {
        if (params.workspaceRoot === 'D:/ws-b') {
          return new Promise((r) => {
            resolveB = r;
          });
        }
        return Promise.resolve(
          ok(makeBoard({ backlog: [makeTask('A', 'backlog')] })),
        );
      },
    );

    await store.loadBoard(); // ws-a → backlog A
    expect(store.columns().backlog).toHaveLength(1);

    workspaceInfo.set(wsB); // ws-b response is deferred
    TestBed.tick();
    await flush();

    workspaceInfo.set(wsA); // switch back before ws-b resolves
    TestBed.tick();
    await flush();
    expect(store.columns().backlog).toHaveLength(1);

    // The late ws-b response applies to ws-b's cache slice only — not the view.
    resolveB(ok(makeBoard({ done: [makeTask('B', 'done')] })));
    await flush();
    expect(store.columns().done).toHaveLength(0);
    expect(store.columns().backlog).toHaveLength(1);
  });

  it('routes a tasks:changed push to the correct workspace slice', async () => {
    configure();
    TestBed.tick();

    rpcCall.mockResolvedValue(
      ok(makeBoard({ backlog: [makeTask('A', 'backlog')] })),
    );
    await store.loadBoard(); // ws-a (cached)
    workspaceInfo.set(wsB);
    TestBed.tick();
    await flush(); // ws-b (cached)
    workspaceInfo.set(wsA);
    TestBed.tick();
    await flush(); // back on ws-a

    // A background (ws-b) change refreshes only ws-b's slice.
    rpcCall.mockClear();
    store.handleMessage({
      type: TASKS_CHANGED_MESSAGE_TYPE,
      payload: { workspaceRoot: 'D:/ws-b', reason: 'watcher' },
    });
    await flush();
    expect(rpcCall).toHaveBeenCalledWith('tasks:board', {
      workspaceRoot: 'D:/ws-b',
    });
    expect(rpcCall).not.toHaveBeenCalledWith('tasks:board', {
      workspaceRoot: 'D:/ws-a',
    });

    // A change for the active workspace refreshes the visible board.
    rpcCall.mockClear();
    store.handleMessage({
      type: TASKS_CHANGED_MESSAGE_TYPE,
      payload: { workspaceRoot: 'D:/ws-a', reason: 'write' },
    });
    await flush();
    expect(rpcCall).toHaveBeenCalledWith('tasks:board', {
      workspaceRoot: 'D:/ws-a',
    });
  });

  // Issue 4 — same-workspace out-of-order board responses: the older one loses.
  it('drops an older same-workspace board response so it cannot overwrite a newer one', async () => {
    configure();
    TestBed.tick(); // first effect flush only records the baseline

    // Two concurrent fetches for the SAME workspace (ws-a) — capture both
    // resolvers so we can settle the newer one first, then the older late.
    const resolvers: ((v: unknown) => void)[] = [];
    rpcCall.mockImplementation(
      () =>
        new Promise((r) => {
          resolvers.push(r);
        }),
    );

    const first = store.loadBoard(); // ws-a seq 1
    const second = store.loadBoard(); // ws-a seq 2
    expect(resolvers).toHaveLength(2);

    // The NEWER (second) request resolves first with board B.
    resolvers[1](ok(makeBoard({ done: [makeTask('B', 'done')] })));
    await second;
    expect(store.columns().done).toHaveLength(1);

    // The OLDER (first) request resolves late with board A — must be ignored.
    resolvers[0](ok(makeBoard({ backlog: [makeTask('A', 'backlog')] })));
    await first;
    expect(store.columns().done).toHaveLength(1);
    expect(store.columns().backlog).toHaveLength(0);
  });

  // Issue 2 — double-click openTask: the slower (earlier) response is dropped.
  it('drops a slower detail response when a newer task was opened (double-click)', async () => {
    configure();
    const resolvers: Record<string, (v: unknown) => void> = {};
    rpcCall.mockImplementation(
      (method: string, params: { taskId?: string }) => {
        if (method === 'tasks:get' && params.taskId) {
          return new Promise((r) => {
            resolvers[params.taskId as string] = r;
          });
        }
        return Promise.resolve(ok(makeBoard({})));
      },
    );

    const p1 = store.openTask('T1');
    const p2 = store.openTask('T2');
    expect(store.selectedTaskId()).toBe('T2');

    // Resolve the newer request (T2) first — its detail must land.
    resolvers['T2'](
      ok({ task: { ...makeTask('T2', 'backlog'), body: 'B2', artifacts: [] } }),
    );
    await p2;
    expect(store.taskDetail()?.body).toBe('B2');

    // The older request (T1) resolves late — it must NOT clobber T2's detail.
    resolvers['T1'](
      ok({ task: { ...makeTask('T1', 'backlog'), body: 'B1', artifacts: [] } }),
    );
    await p1;
    expect(store.selectedTaskId()).toBe('T2');
    expect(store.taskDetail()?.body).toBe('B2');
  });

  // Issue 2 — a detail response that lands after closeTask() must be dropped
  // (covers the workspace-switch-mid-fetch case: onWorkspaceSwitch → closeTask).
  it('drops a detail response that resolves after closeTask()', async () => {
    configure();
    let resolveGet: (v: unknown) => void = () => undefined;
    rpcCall.mockImplementation((method: string) => {
      if (method === 'tasks:get') {
        return new Promise((r) => {
          resolveGet = r;
        });
      }
      return Promise.resolve(ok(makeBoard({})));
    });

    const p = store.openTask('T1');
    store.closeTask();
    expect(store.selectedTaskId()).toBeNull();

    resolveGet(
      ok({ task: { ...makeTask('T1', 'backlog'), body: 'B1', artifacts: [] } }),
    );
    await p;
    expect(store.taskDetail()).toBeNull();
    expect(store.selectedTaskId()).toBeNull();
  });

  // Review finding 3 — a rejected `tasks:get` for B must not leave A's detail
  // rendered under B's selection.
  it('clears the previous detail and shows an error when the next open rejects', async () => {
    configure();
    rpcCall.mockImplementation(
      (method: string, params: { taskId?: string }) => {
        if (method === 'tasks:get' && params.taskId === 'A') {
          return Promise.resolve(
            ok({
              task: { ...makeTask('A', 'backlog'), body: 'BA', artifacts: [] },
            }),
          );
        }
        if (method === 'tasks:get' && params.taskId === 'B') {
          return Promise.reject(new Error('transport down'));
        }
        return Promise.resolve(ok(makeBoard({})));
      },
    );

    await store.openTask('A');
    expect(store.taskDetail()?.body).toBe('BA');

    await expect(store.openTask('B')).resolves.toBeUndefined();
    expect(store.selectedTaskId()).toBe('B');
    expect(store.taskDetail()).toBeNull();
    expect(store.detailLoading()).toBe(false);
    expect(store.error()).toContain('transport down');
  });

  it('ignores a late A response after B was selected and B rejected', async () => {
    configure();
    let resolveA: (v: unknown) => void = () => undefined;
    rpcCall.mockImplementation(
      (method: string, params: { taskId?: string }) => {
        if (method === 'tasks:get' && params.taskId === 'A') {
          return new Promise((r) => {
            resolveA = r;
          });
        }
        if (method === 'tasks:get' && params.taskId === 'B') {
          return Promise.reject(new Error('transport down'));
        }
        return Promise.resolve(ok(makeBoard({})));
      },
    );

    const pA = store.openTask('A');
    await store.openTask('B');
    expect(store.taskDetail()).toBeNull();

    resolveA(
      ok({ task: { ...makeTask('A', 'backlog'), body: 'BA', artifacts: [] } }),
    );
    await pA;
    expect(store.selectedTaskId()).toBe('B');
    expect(store.taskDetail()).toBeNull();
    expect(store.detailLoading()).toBe(false);
    expect(store.error()).toContain('transport down');
  });

  // Issue 7 — baseline-mismatch-at-first-flush: a switch that lands between
  // construction and the effect's first flush is a real switch, not a silent
  // baseline recording.
  it('fetches for the post-switch workspace when a switch races the first flush', async () => {
    configure(); // constructs the store, seeding the baseline key from ws-a

    // Switch BEFORE the effect's first flush. The pre-fix code recorded the new
    // key on first emission and returned (no fetch); the fix seeds the baseline
    // at construction so the mismatch is treated as a switch.
    workspaceInfo.set(wsB);
    rpcCall.mockClear();
    rpcCall.mockResolvedValue(ok(makeBoard({ done: [makeTask('B', 'done')] })));

    TestBed.tick();
    await flush();

    expect(rpcCall).toHaveBeenCalledWith('tasks:board', {
      workspaceRoot: 'D:/ws-b',
    });
    expect(store.columns().done).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Selection + bulk status (FR-C4) — Batch 12
// ---------------------------------------------------------------------------
describe('TasksStore — selection and bulk status', () => {
  let store: TasksStore;
  let rpcCall: jest.Mock;

  /** Every `tasks:board` call the spy has seen — the R5 counter. */
  const boardCalls = (): unknown[][] =>
    rpcCall.mock.calls.filter((call) => call[0] === 'tasks:board');

  const bulkCalls = (): unknown[][] =>
    rpcCall.mock.calls.filter((call) => call[0] === 'tasks:bulkUpdateStatus');

  /** `n` backlog tasks, ids in ascending order. */
  function tasks(count: number, prefix = 'TASK_2026_'): TaskSpecSummary[] {
    return Array.from({ length: count }, (_, index) =>
      makeTask(`${prefix}${String(index).padStart(3, '0')}`, 'backlog'),
    );
  }

  /**
   * Answer `tasks:bulkUpdateStatus` per id, and `tasks:board` with `payload`.
   *
   * `outcome` decides each id's entry, so a test states its failure shape
   * rather than assembling result lists by hand.
   */
  function installBulkMock(
    payload: TasksBoardResult,
    outcome: (taskId: string) => TasksBulkResultItem = (taskId) => ({
      taskId,
      ok: true,
    }),
  ): void {
    rpcCall.mockImplementation(
      (method: string, params: { taskIds?: string[] }) => {
        if (method === 'tasks:bulkUpdateStatus') {
          return Promise.resolve(
            ok({ results: (params.taskIds ?? []).map(outcome) }),
          );
        }
        return Promise.resolve(ok(payload));
      },
    );
  }

  beforeEach(() => {
    rpcCall = jest.fn();
    TestBed.configureTestingModule({
      providers: [
        TasksStore,
        {
          provide: ClaudeRpcService,
          useValue: { call: rpcCall as unknown as ClaudeRpcService['call'] },
        },
        { provide: FILE_LINK_OPENER, useValue: fileLinkOpener },
      ],
    });
    store = TestBed.inject(TasksStore);
    // Stand in for `TasksViewComponent`'s mount — the push and focus paths
    // exercised below are gated on a mounted surface.
    store.attachSurface();
  });

  // -------------------------------------------------------------------------
  // The selection model (FR-C4.1–4.2) — Task 12.1
  // -------------------------------------------------------------------------
  describe('selection', () => {
    beforeEach(async () => {
      rpcCall.mockResolvedValue(ok(makeBoard({ backlog: tasks(5) })));
      await store.loadBoard();
    });

    it('toggles one task on and off', () => {
      store.toggleSelection('TASK_2026_001');
      expect([...store.selection()]).toEqual(['TASK_2026_001']);
      store.toggleSelection('TASK_2026_001');
      expect([...store.selection()]).toEqual([]);
    });

    /**
     * The independence contract, in the one direction that is easy to break by
     * accident: a selection gesture must not open the detail panel.
     */
    it('opens no detail panel and closes none', async () => {
      await store.openTask('TASK_2026_000');
      store.toggleSelection('TASK_2026_001');
      expect(store.selectedTaskId()).toBe('TASK_2026_000');

      store.clearSelection();
      expect(store.selectedTaskId()).toBe('TASK_2026_000');
      expect(store.selectionCount()).toBe(0);
    });

    it('extends a range across the visible, sorted order from the anchor', () => {
      store.toggleSelection('TASK_2026_001');
      store.selectRangeTo('TASK_2026_003');

      expect([...store.selection()].sort()).toEqual([
        'TASK_2026_001',
        'TASK_2026_002',
        'TASK_2026_003',
      ]);
    });

    /**
     * The range means what the user SEES — resolved against the SORT.
     *
     * ## Reversing the sort would NOT have tested anything
     *
     * The first version of this asserted a `desc` id sort, and it could not
     * fail: the set of ids lying between two endpoints is identical in a list
     * and in its reverse, so the assertion held against `allTasks()` just as
     * well as against `visibleOrder()`. It was green and worthless.
     *
     * A sort that REORDERS rather than reverses is what discriminates. The
     * `updated` stamps below are deliberately shuffled, so the rendered order
     * is `004, 001, 003, 000, 002` — and the range from 004 to 003 is
     * `{001, 003, 004}` on screen against `{003, 004}` in payload order, where
     * the two ids sit adjacent.
     *
     * The two answers differ by ONE task — `TASK_2026_001` — and that one is
     * the whole test. An earlier version of this comment claimed two, which
     * overstated it: the payload-order answer is a SUBSET here, not a different
     * span. One wrongly-written carrier is still a wrongly-written carrier, and
     * the mutation below confirms the assertion moves on exactly that id.
     */
    it('resolves a range against the SORTED order, not the payload order', async () => {
      const stamps = [
        '2026-08-01T00:00:02.000Z',
        '2026-08-01T00:00:04.000Z',
        '2026-08-01T00:00:01.000Z',
        '2026-08-01T00:00:03.000Z',
        '2026-08-01T00:00:05.000Z',
      ];
      rpcCall.mockResolvedValue(
        ok(
          makeBoard({
            backlog: stamps.map((updated, index) =>
              makeTask(`TASK_2026_00${index}`, 'backlog', { updated }),
            ),
          }),
        ),
      );
      await store.loadBoard();
      store.setSort({ field: 'updated', direction: 'desc' });

      expect(store.visibleOrder()).toEqual([
        'TASK_2026_004',
        'TASK_2026_001',
        'TASK_2026_003',
        'TASK_2026_000',
        'TASK_2026_002',
      ]);

      store.toggleSelection('TASK_2026_004');
      store.selectRangeTo('TASK_2026_003');

      expect([...store.selection()].sort()).toEqual([
        'TASK_2026_001',
        'TASK_2026_003',
        'TASK_2026_004',
      ]);
    });

    /**
     * …and against the FILTER. A hidden task is not "between" two visible ones
     * as far as the user can tell, so a range must step over it rather than
     * write a carrier that is not on screen.
     */
    it('steps over a filtered-away task inside a range', async () => {
      // 002 is hidden by a LABEL facet, so it stays in the middle of the
      // payload order while leaving the middle of the rendered one. Hiding it
      // by status would not discriminate: the status columns flatten in
      // TASK_STATUSES order, which would move it past both endpoints and make
      // the two answers agree by accident.
      rpcCall.mockResolvedValue(
        ok(
          makeBoard({
            backlog: [0, 1, 2, 3].map((index) =>
              makeTask(`TASK_2026_00${index}`, 'backlog', {
                labels: index === 2 ? [] : ['keep'],
              }),
            ),
          }),
        ),
      );
      await store.loadBoard();
      store.setFilter({ ...EMPTY_TASK_FILTER, labels: ['keep'] });
      expect(store.visibleOrder()).toEqual([
        'TASK_2026_000',
        'TASK_2026_001',
        'TASK_2026_003',
      ]);

      store.toggleSelection('TASK_2026_001');
      store.selectRangeTo('TASK_2026_003');

      expect([...store.selection()].sort()).toEqual([
        'TASK_2026_001',
        'TASK_2026_003',
      ]);
    });

    it('honours the filter in select-all-matching', () => {
      store.selectAllMatching();
      expect(store.selectionCount()).toBe(5);

      store.clearSelection();
      store.setFilter({ ...EMPTY_TASK_FILTER, text: 'TASK_2026_003' });
      store.selectAllMatching();
      expect([...store.selection()]).toEqual(['TASK_2026_003']);
    });

    it('degrades a range with no anchor to a plain toggle', () => {
      store.selectRangeTo('TASK_2026_002');
      expect([...store.selection()]).toEqual(['TASK_2026_002']);
    });

    /**
     * A selection the filter hides is REPORTED, never silently pruned — see
     * `hiddenSelectionCount`. Pruning here would discard the user's work with
     * no undo; saying nothing would write carriers they cannot see.
     */
    it('keeps a filtered-away selection and counts it as hidden', () => {
      store.selectAllMatching();
      expect(store.selectionCount()).toBe(5);

      store.setFilter({ ...EMPTY_TASK_FILTER, text: 'TASK_2026_003' });

      expect(store.selectionCount()).toBe(5);
      expect(store.hiddenSelectionCount()).toBe(4);
    });

    /**
     * A task that has LEFT the index is a different case, and it is pruned: it
     * is not hidden, it is gone, and a count that can never be acted on is a
     * count nobody can correct.
     */
    it('prunes ids the reloaded board no longer holds', async () => {
      store.selectAllMatching();
      expect(store.selectionCount()).toBe(5);

      rpcCall.mockResolvedValue(
        ok(makeBoard({ backlog: tasks(5).slice(0, 2) })),
      );
      await store.loadBoard();

      expect([...store.selection()].sort()).toEqual([
        'TASK_2026_000',
        'TASK_2026_001',
      ]);
    });
  });

  // -------------------------------------------------------------------------
  // The chunked loop, and the ≤ 1 reload it is held to (Task 12.3 / R5)
  // -------------------------------------------------------------------------
  describe('runBulk — status', () => {
    /**
     * THE assertion of this batch (R5 / FR-C4.10).
     *
     * Fifty ids is three chunks at BULK_CHUNK_SIZE = 20, and the mock fires a
     * `tasks:changed` push after EVERY chunk — which is what the backend
     * actually does, once per call, from `rebuildAfterBulk`. Both fronts are
     * under test at once: the loop must not reload, and the push handler must
     * not reload on its behalf.
     *
     * `toBeLessThanOrEqual(1)`, not "about one". The number this replaces is
     * four.
     */
    it('issues at most ONE tasks:board call for a 50-task bulk with a push after every chunk', async () => {
      const fifty = tasks(50);
      rpcCall.mockResolvedValue(ok(makeBoard({ backlog: fifty })));
      await store.loadBoard();
      store.selectAllMatching();
      expect(store.selectionCount()).toBe(50);

      installBulkMock(makeBoard({ backlog: fifty }));
      // Every chunk's response is followed by the push the backend sends.
      const withPush = rpcCall.getMockImplementation();
      rpcCall.mockImplementation(async (method: string, params: unknown) => {
        const result = await (
          withPush as (m: string, p: unknown) => Promise<unknown>
        )(method, params);
        if (method === 'tasks:bulkUpdateStatus') {
          store.handleMessage({ type: TASKS_CHANGED_MESSAGE_TYPE });
        }
        return result;
      });
      rpcCall.mockClear();

      await store.runBulk({ kind: 'status', status: 'done' });

      expect(bulkCalls()).toHaveLength(3);
      expect(boardCalls().length).toBeLessThanOrEqual(1);
    });

    it('chunks the selection at BULK_CHUNK_SIZE and never sends more', async () => {
      const fifty = tasks(50);
      rpcCall.mockResolvedValue(ok(makeBoard({ backlog: fifty })));
      await store.loadBoard();
      store.selectAllMatching();
      installBulkMock(makeBoard({ backlog: fifty }));

      await store.runBulk({ kind: 'status', status: 'in_review' });

      const sizes = bulkCalls().map(
        (call) => (call[1] as { taskIds: string[] }).taskIds.length,
      );
      expect(sizes).toEqual([BULK_CHUNK_SIZE, BULK_CHUNK_SIZE, 10]);
      for (const size of sizes) {
        expect(size).toBeLessThanOrEqual(BULK_CHUNK_SIZE);
      }
    });

    /**
     * FR-C4.6 — the split that makes a partial outcome usable.
     *
     * Two of five refuse. The three that landed leave the selection so the user
     * is not offered them again; the two that did not stay in it so Retry has
     * something to aim at.
     */
    it('deselects successes and keeps failures selected', async () => {
      const five = tasks(5);
      rpcCall.mockResolvedValue(ok(makeBoard({ backlog: five })));
      await store.loadBoard();
      store.selectAllMatching();

      installBulkMock(makeBoard({ backlog: five }), (taskId) =>
        taskId === 'TASK_2026_001' || taskId === 'TASK_2026_003'
          ? {
              taskId,
              ok: false,
              error: { code: 'TASK_CONFLICT', message: 'the carrier moved' },
              currentStatus: 'in_review',
            }
          : { taskId, ok: true },
      );

      await store.runBulk({ kind: 'status', status: 'done' });

      expect([...store.selection()].sort()).toEqual([
        'TASK_2026_001',
        'TASK_2026_003',
      ]);
      const summary = store.bulkSummary();
      expect(summary?.succeeded).toBe(3);
      expect(summary?.failures.map((failure) => failure.taskId)).toEqual([
        'TASK_2026_001',
        'TASK_2026_003',
      ]);
    });

    /** FR-C4.7 — the conflict's on-disk status survives into the summary. */
    it('carries currentStatus through to the failure summary', async () => {
      rpcCall.mockResolvedValue(ok(makeBoard({ backlog: tasks(1) })));
      await store.loadBoard();
      store.selectAllMatching();
      installBulkMock(makeBoard({ backlog: tasks(1) }), (taskId) => ({
        taskId,
        ok: false,
        error: { code: 'TASK_CONFLICT', message: 'the carrier moved' },
        currentStatus: 'blocked',
      }));

      await store.runBulk({ kind: 'status', status: 'done' });

      const failure = store.bulkSummary()?.failures[0];
      expect(failure?.currentStatus).toBe('blocked');
      expect(failure?.message).toBe('the carrier moved');
      expect(failure?.title).toBe('Title TASK_2026_000');
    });

    /** FR-C4.8 — nothing re-issues a failed write. */
    it('never re-issues a failed write on its own', async () => {
      rpcCall.mockResolvedValue(ok(makeBoard({ backlog: tasks(3) })));
      await store.loadBoard();
      store.selectAllMatching();
      installBulkMock(makeBoard({ backlog: tasks(3) }), (taskId) => ({
        taskId,
        ok: false,
        error: { code: 'WRITE_FAILED', message: 'the write was refused' },
      }));
      rpcCall.mockClear();

      await store.runBulk({ kind: 'status', status: 'done' });

      expect(bulkCalls()).toHaveLength(1);
    });

    /**
     * FR-C4.9 — cancellation is chunk-granular, and the three groups it
     * produces are kept apart.
     *
     * Cancel fires from inside the first chunk's response, so the second chunk
     * is never issued. The twenty that were written are gone from the
     * selection; the twenty that were not stay in it and are counted as
     * NEITHER succeeded nor failed — reporting them as failures would tell the
     * user twenty tasks broke when they pressed Cancel.
     */
    it('stops between chunks, leaving un-attempted tasks selected and uncounted', async () => {
      const forty = tasks(40);
      rpcCall.mockResolvedValue(ok(makeBoard({ backlog: forty })));
      await store.loadBoard();
      store.selectAllMatching();

      installBulkMock(makeBoard({ backlog: forty }));
      const inner = rpcCall.getMockImplementation();
      rpcCall.mockImplementation(async (method: string, params: unknown) => {
        const result = await (
          inner as (m: string, p: unknown) => Promise<unknown>
        )(method, params);
        if (method === 'tasks:bulkUpdateStatus') store.cancelBulk();
        return result;
      });
      rpcCall.mockClear();

      await store.runBulk({ kind: 'status', status: 'done' });

      expect(bulkCalls()).toHaveLength(1);
      const summary = store.bulkSummary();
      expect(summary?.cancelled).toBe(true);
      expect(summary?.attempted).toBe(BULK_CHUNK_SIZE);
      expect(summary?.requested).toBe(40);
      expect(summary?.succeeded).toBe(BULK_CHUNK_SIZE);
      expect(summary?.failures).toEqual([]);
      expect(store.selectionCount()).toBe(20);

      // The third group is recorded as its OWN list, not merged into failures.
      expect(summary?.untouched).toHaveLength(20);
      expect(summary?.untouched[0].taskId).toBe('TASK_2026_020');
      // Every requested task lands in exactly one group — the invariant that
      // makes the report complete.
      expect(
        (summary?.succeeded ?? 0) +
          (summary?.failures.length ?? 0) +
          (summary?.untouched.length ?? 0),
      ).toBe(summary?.requested);
    });

    /**
     * The board's half of the three-group split.
     *
     * After a cancelled run both groups leave a card CHECKED, so without this
     * map they are one visual state carrying two meanings. A run that mixes a
     * refusal and a cancellation is the only fixture that can tell them apart.
     */
    it('reports failed and untouched as distinct per-card outcomes', async () => {
      const forty = tasks(40);
      rpcCall.mockResolvedValue(ok(makeBoard({ backlog: forty })));
      await store.loadBoard();
      store.selectAllMatching();

      installBulkMock(makeBoard({ backlog: forty }), (taskId) =>
        taskId === 'TASK_2026_005'
          ? {
              taskId,
              ok: false,
              error: { code: 'TASK_CONFLICT', message: 'the carrier moved' },
              currentStatus: 'in_review',
            }
          : { taskId, ok: true },
      );
      const inner = rpcCall.getMockImplementation();
      rpcCall.mockImplementation(async (method: string, params: unknown) => {
        const result = await (
          inner as (m: string, p: unknown) => Promise<unknown>
        )(method, params);
        if (method === 'tasks:bulkUpdateStatus') store.cancelBulk();
        return result;
      });

      await store.runBulk({ kind: 'status', status: 'done' });

      const outcomes = store.lastRunOutcomes();
      expect(outcomes.get('TASK_2026_005')).toBe('failed');
      expect(outcomes.get('TASK_2026_020')).toBe('untouched');
      // A task that SUCCEEDED is not in the map at all — it is no longer
      // selected, so there is nothing about it left to explain.
      expect(outcomes.has('TASK_2026_000')).toBe(false);
    });

    it('empties the per-card outcomes when the summary is dismissed', async () => {
      rpcCall.mockResolvedValue(ok(makeBoard({ backlog: tasks(2) })));
      await store.loadBoard();
      store.selectAllMatching();
      installBulkMock(makeBoard({ backlog: tasks(2) }), (taskId) => ({
        taskId,
        ok: false,
        error: { code: 'WRITE_FAILED', message: 'the write was refused' },
      }));

      await store.runBulk({ kind: 'status', status: 'done' });
      expect(store.lastRunOutcomes().size).toBe(2);

      store.clearBulkSummary();
      expect(store.lastRunOutcomes().size).toBe(0);
    });

    /**
     * A transport failure is not an answer about any one task, but every task
     * still needs one — otherwise ids silently vanish out of the run.
     */
    it('turns a failed chunk call into one failure entry per requested id', async () => {
      rpcCall.mockResolvedValue(ok(makeBoard({ backlog: tasks(3) })));
      await store.loadBoard();
      store.selectAllMatching();

      rpcCall.mockImplementation((method: string) =>
        method === 'tasks:bulkUpdateStatus'
          ? Promise.resolve(err('the host is unreachable'))
          : Promise.resolve(ok(makeBoard({ backlog: tasks(3) }))),
      );

      await store.runBulk({ kind: 'status', status: 'done' });

      const summary = store.bulkSummary();
      expect(summary?.failures).toHaveLength(3);
      expect(summary?.succeeded).toBe(0);
      expect(summary?.failures[0].message).toBe('the host is unreachable');
      expect(store.selectionCount()).toBe(3);
    });

    it('refuses to start a second run while one is in flight', async () => {
      const twenty = tasks(20);
      rpcCall.mockResolvedValue(ok(makeBoard({ backlog: twenty })));
      await store.loadBoard();
      store.selectAllMatching();
      installBulkMock(makeBoard({ backlog: twenty }));
      rpcCall.mockClear();

      const first = store.runBulk({ kind: 'status', status: 'done' });
      await store.runBulk({ kind: 'status', status: 'blocked' });
      await first;

      expect(bulkCalls()).toHaveLength(1);
      expect((bulkCalls()[0][1] as { status: string }).status).toBe('done');
    });
  });

  // -------------------------------------------------------------------------
  // Push suppression (front b) — the one most likely to pass for the wrong
  // reason, so it is pinned from both sides.
  // -------------------------------------------------------------------------
  describe('tasks:changed suppression during a run', () => {
    it('reloads the board when a push arrives OUTSIDE a run', async () => {
      rpcCall.mockResolvedValue(ok(makeBoard({ backlog: tasks(1) })));
      await store.loadBoard();
      rpcCall.mockClear();

      store.handleMessage({ type: TASKS_CHANGED_MESSAGE_TYPE });
      await Promise.resolve();
      await Promise.resolve();

      expect(boardCalls()).toHaveLength(1);
    });

    /**
     * The control for the assertion above: the SAME push, delivered while a run
     * is in flight, must not reload. Without both halves, "the push handler is
     * suppressed" is satisfied by a handler that never worked at all.
     */
    it('drops the same push while a run is in flight', async () => {
      const twenty = tasks(20);
      rpcCall.mockResolvedValue(ok(makeBoard({ backlog: twenty })));
      await store.loadBoard();
      store.selectAllMatching();

      installBulkMock(makeBoard({ backlog: twenty }));
      const inner = rpcCall.getMockImplementation();
      let boardCallsDuringRun = -1;
      rpcCall.mockImplementation(async (method: string, params: unknown) => {
        const result = await (
          inner as (m: string, p: unknown) => Promise<unknown>
        )(method, params);
        if (method === 'tasks:bulkUpdateStatus') {
          store.handleMessage({ type: TASKS_CHANGED_MESSAGE_TYPE });
          await Promise.resolve();
          await Promise.resolve();
          boardCallsDuringRun = boardCalls().length;
        }
        return result;
      });
      rpcCall.mockClear();

      await store.runBulk({ kind: 'status', status: 'done' });

      // Measured INSIDE the run, before the finally's own reload — so a
      // reload that merely arrives late cannot be mistaken for suppression.
      expect(boardCallsDuringRun).toBe(0);
      expect(boardCalls()).toHaveLength(1);
    });

    /**
     * The THIRD front, which I wrongly reported as untestable.
     *
     * I claimed jsdom would not deliver these events here and chose to disclose
     * the gap rather than imply the guard was pinned. The disclosure was
     * factually wrong: this same file already dispatches `focus` and
     * `visibilitychange` successfully, twice, in the reconcile block above. The
     * coverage was available the whole time.
     *
     * The guard itself is real. `reconcile()` short-circuits on `_loading` and
     * `_loaded`, and NEITHER is set during a bulk run — the run does not touch
     * `_loading` — so a window regaining focus mid-run walks straight into
     * `loadBoard()` unless `_bulk()` stops it. That is a second board fetch
     * during a run that is only allowed one, from an input no push suppression
     * covers.
     */
    it('ignores a focus event that arrives mid-run', async () => {
      const twenty = tasks(20);
      rpcCall.mockResolvedValue(ok(makeBoard({ backlog: twenty })));
      await store.loadBoard();
      store.selectAllMatching();

      installBulkMock(makeBoard({ backlog: twenty }));
      const inner = rpcCall.getMockImplementation();
      let boardCallsDuringRun = -1;
      rpcCall.mockImplementation(async (method: string, params: unknown) => {
        const result = await (
          inner as (m: string, p: unknown) => Promise<unknown>
        )(method, params);
        if (method === 'tasks:bulkUpdateStatus') {
          window.dispatchEvent(new Event('focus'));
          await Promise.resolve();
          await Promise.resolve();
          boardCallsDuringRun = boardCalls().length;
        }
        return result;
      });
      rpcCall.mockClear();

      await store.runBulk({ kind: 'status', status: 'done' });

      expect(boardCallsDuringRun).toBe(0);
      expect(boardCalls().length).toBeLessThanOrEqual(1);
    });

    /**
     * The control for it: the same event, outside a run, still reconciles. Two
     * halves again — without this, "focus is ignored during a run" is satisfied
     * by a reconcile that never worked.
     */
    it('still reconciles on focus outside a run', async () => {
      rpcCall.mockResolvedValue(ok(makeBoard({ backlog: tasks(1) })));
      await store.loadBoard();
      rpcCall.mockClear();

      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
      await Promise.resolve();

      expect(boardCalls()).toHaveLength(1);
    });

    /**
     * What the suppression OWES, and the only consumer of the missed-push flag.
     *
     * The open task here is NOT in the run, so the board reload is the only
     * thing the run itself would refresh — and `loadBoard` does not touch the
     * detail panel. A push dropped during the run therefore has exactly one
     * path back: the flag. Drop the flag and this detail sits stale forever,
     * with no later push to correct it.
     */
    it('refreshes the open detail after the run when a push was dropped', async () => {
      const five = tasks(5);
      rpcCall.mockResolvedValue(ok(makeBoard({ backlog: five })));
      await store.loadBoard();
      await store.openTask('TASK_2026_004');
      store.toggleSelection('TASK_2026_000');

      installBulkMock(makeBoard({ backlog: five }));
      const inner = rpcCall.getMockImplementation();
      rpcCall.mockImplementation(async (method: string, params: unknown) => {
        if (method === 'tasks:get') {
          return Promise.resolve(
            ok({ task: { id: 'TASK_2026_004' } as unknown }),
          );
        }
        const result = await (
          inner as (m: string, p: unknown) => Promise<unknown>
        )(method, params);
        if (method === 'tasks:bulkUpdateStatus') {
          store.handleMessage({ type: TASKS_CHANGED_MESSAGE_TYPE });
        }
        return result;
      });
      rpcCall.mockClear();

      await store.runBulk({ kind: 'status', status: 'done' });

      expect(
        rpcCall.mock.calls.filter((call) => call[0] === 'tasks:get'),
      ).toHaveLength(1);
      expect(boardCalls().length).toBeLessThanOrEqual(1);
    });

    it('leaves an unrelated open detail alone when no push was dropped', async () => {
      const five = tasks(5);
      rpcCall.mockResolvedValue(ok(makeBoard({ backlog: five })));
      await store.loadBoard();
      await store.openTask('TASK_2026_004');
      store.toggleSelection('TASK_2026_000');
      installBulkMock(makeBoard({ backlog: five }));
      rpcCall.mockClear();

      await store.runBulk({ kind: 'status', status: 'done' });

      expect(
        rpcCall.mock.calls.filter((call) => call[0] === 'tasks:get'),
      ).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // The confirmation gate (FR-C4.12) — Task 12.4's rule, enforced in the store
  // so the palette cannot route around it (FR-C6.7).
  // -------------------------------------------------------------------------
  describe('requestBulkStatus', () => {
    async function selectN(count: number): Promise<void> {
      const board = makeBoard({ backlog: tasks(count) });
      rpcCall.mockResolvedValue(ok(board));
      await store.loadBoard();
      store.selectAllMatching();
      installBulkMock(board);
      rpcCall.mockClear();
    }

    it(`runs immediately at exactly ${BULK_CONFIRM_THRESHOLD}`, async () => {
      await selectN(BULK_CONFIRM_THRESHOLD);

      store.requestBulkStatus('done');
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      expect(store.bulkRequest()).toBeNull();
      expect(bulkCalls().length).toBeGreaterThan(0);
    });

    it(`asks first at ${BULK_CONFIRM_THRESHOLD + 1}, and writes nothing until confirmed`, async () => {
      await selectN(BULK_CONFIRM_THRESHOLD + 1);

      store.requestBulkStatus('done');
      await Promise.resolve();

      expect(store.bulkRequest()).toEqual({ kind: 'status', status: 'done' });
      expect(bulkCalls()).toEqual([]);

      store.confirmBulkRequest();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      expect(store.bulkRequest()).toBeNull();
      expect(bulkCalls().length).toBeGreaterThan(0);
    });

    it('discards the pending request without touching the selection', async () => {
      await selectN(BULK_CONFIRM_THRESHOLD + 1);
      store.requestBulkStatus('done');

      store.cancelBulkRequest();
      await Promise.resolve();

      expect(store.bulkRequest()).toBeNull();
      expect(bulkCalls()).toEqual([]);
      expect(store.selectionCount()).toBe(BULK_CONFIRM_THRESHOLD + 1);
    });
  });

  // -------------------------------------------------------------------------
  // Bulk LABELS (FR-C5) — the same machinery, a different operation
  //
  // Every test here has a second half naming the RPC that must NOT have been
  // issued. A label run that quietly went through `tasks:bulkUpdateStatus`
  // would satisfy "one call per chunk" and would write the wrong thing to every
  // carrier in the selection.
  // -------------------------------------------------------------------------
  describe('runBulk — labels (FR-C5)', () => {
    const labelCalls = (): unknown[][] =>
      rpcCall.mock.calls.filter((call) => call[0] === 'tasks:bulkUpdateLabel');

    /** The params of every `tasks:bulkUpdateLabel` call, in order. */
    const labelParams = (): Array<{
      taskIds: string[];
      label: string;
      mode: string;
    }> =>
      labelCalls().map(
        (call) => call[1] as { taskIds: string[]; label: string; mode: string },
      );

    const add = (label: string) =>
      ({ kind: 'label', label, mode: 'add' }) as const;
    const remove = (label: string) =>
      ({ kind: 'label', label, mode: 'remove' }) as const;

    /** As `installBulkMock`, but answering the LABEL method. */
    function installLabelMock(
      payload: TasksBoardResult,
      outcome: (taskId: string) => TasksBulkResultItem = (taskId) => ({
        taskId,
        ok: true,
      }),
    ): void {
      rpcCall.mockImplementation(
        (method: string, params: { taskIds?: string[] }) => {
          if (method === 'tasks:bulkUpdateLabel') {
            return Promise.resolve(
              ok({ results: (params.taskIds ?? []).map(outcome) }),
            );
          }
          return Promise.resolve(ok(payload));
        },
      );
    }

    /** Load `count` tasks, select them all, and arm the label mock. */
    async function selectAll(
      count: number,
      outcome?: (taskId: string) => TasksBulkResultItem,
    ): Promise<void> {
      const board = makeBoard({ backlog: tasks(count) });
      rpcCall.mockResolvedValue(ok(board));
      await store.loadBoard();
      store.selectAllMatching();
      expect(store.selectionCount()).toBe(count);
      installLabelMock(board, outcome);
      rpcCall.mockClear();
    }

    /** `succeeded + failures + untouched === requested`, stated directly. */
    function expectThreeGroupsComplete(): void {
      const summary = store.bulkSummary();
      expect(summary).not.toBeNull();
      expect(
        (summary?.succeeded ?? 0) +
          (summary?.failures.length ?? 0) +
          (summary?.untouched.length ?? 0),
      ).toBe(summary?.requested);
    }

    /**
     * The chunking, on the method this task added.
     *
     * Fifty ids is three chunks at BULK_CHUNK_SIZE = 20 — deliberately more
     * than one, because a single-chunk fixture cannot tell a loop that chunks
     * from one that sends the whole selection in one call.
     */
    it('chunks a label add at BULK_CHUNK_SIZE and sends label and mode on every chunk', async () => {
      await selectAll(50);

      await store.runBulk(add('licensing'));

      expect(labelParams().map((params) => params.taskIds.length)).toEqual([
        BULK_CHUNK_SIZE,
        BULK_CHUNK_SIZE,
        10,
      ]);
      for (const params of labelParams()) {
        expect(params.label).toBe('licensing');
        expect(params.mode).toBe('add');
      }
      // Every requested id reached the wire exactly once, in selection order.
      expect(labelParams().flatMap((params) => params.taskIds)).toEqual([
        ...store.allTasks().map((task) => task.id),
      ]);
      // …and the STATUS method was never touched. Without this half, a run
      // that wrote statuses instead would pass every assertion above.
      expect(bulkCalls()).toEqual([]);
    });

    it('sends mode remove for a removal, and nothing else', async () => {
      await selectAll(3);

      await store.runBulk(remove('licensing'));

      expect(labelParams()).toHaveLength(1);
      expect(labelParams()[0].mode).toBe('remove');
      expect(labelParams()[0].label).toBe('licensing');
      expect(bulkCalls()).toEqual([]);
    });

    /**
     * FR-C5.2 — a no-op is a SUCCESS that wrote nothing.
     *
     * The task already carried the label, so it ends in the state the user
     * asked for: it counts in `succeeded`, it leaves the selection like any
     * other success, and it is NOT in `untouched` — that group means the run
     * never reached the task, which is the opposite of what happened here.
     *
     * The fixture mixes both kinds on purpose. An all-noop or all-write run
     * cannot tell `noop` counting from `succeeded` counting.
     */
    it('counts a no-op inside succeeded, records it separately, and deselects the task', async () => {
      await selectAll(4, (taskId) =>
        taskId === 'TASK_2026_000' || taskId === 'TASK_2026_001'
          ? { taskId, ok: true, noop: true }
          : { taskId, ok: true },
      );

      await store.runBulk(add('licensing'));

      const summary = store.bulkSummary();
      expect(summary?.succeeded).toBe(4);
      expect(summary?.noop).toBe(2);
      // The two discriminating negatives: not a failure, and not the third
      // group. Either would satisfy "4 tasks were accounted for".
      expect(summary?.failures).toEqual([]);
      expect(summary?.untouched).toEqual([]);
      // A success deselects, whether or not it wrote.
      expect(store.selectionCount()).toBe(0);
      expect(store.lastRunOutcomes().has('TASK_2026_000')).toBe(false);
      expectThreeGroupsComplete();
    });

    /** A status run has no producer for `noop`, so it always reports zero. */
    it('reports noop as zero for a status run', async () => {
      const board = makeBoard({ backlog: tasks(3) });
      rpcCall.mockResolvedValue(ok(board));
      await store.loadBoard();
      store.selectAllMatching();
      installBulkMock(board);

      await store.runBulk({ kind: 'status', status: 'done' });

      expect(store.bulkSummary()?.succeeded).toBe(3);
      expect(store.bulkSummary()?.noop).toBe(0);
      expectThreeGroupsComplete();
    });

    // -----------------------------------------------------------------------
    // The three-group invariant, at the three fixtures that can break it
    // differently. A no-op misfiled into `untouched` breaks the third; a
    // cancel that reported un-attempted ids as failures breaks the second.
    // -----------------------------------------------------------------------
    it('accounts for every requested task exactly once — clean run', async () => {
      await selectAll(25, (taskId) =>
        taskId === 'TASK_2026_007'
          ? {
              taskId,
              ok: false,
              error: { code: 'WRITE_FAILED', message: 'the write was refused' },
            }
          : { taskId, ok: true },
      );

      await store.runBulk(add('licensing'));

      const summary = store.bulkSummary();
      expect(summary?.requested).toBe(25);
      expect(summary?.succeeded).toBe(24);
      expect(summary?.failures).toHaveLength(1);
      expect(summary?.untouched).toEqual([]);
      expectThreeGroupsComplete();
    });

    it('accounts for every requested task exactly once — cancelled run', async () => {
      await selectAll(40, (taskId) =>
        taskId === 'TASK_2026_003'
          ? {
              taskId,
              ok: false,
              error: { code: 'WRITE_FAILED', message: 'the write was refused' },
            }
          : { taskId, ok: true, noop: taskId === 'TASK_2026_004' },
      );
      const inner = rpcCall.getMockImplementation();
      rpcCall.mockImplementation(async (method: string, params: unknown) => {
        const result = await (
          inner as (m: string, p: unknown) => Promise<unknown>
        )(method, params);
        if (method === 'tasks:bulkUpdateLabel') store.cancelBulk();
        return result;
      });

      await store.runBulk(add('licensing'));

      const summary = store.bulkSummary();
      expect(summary?.cancelled).toBe(true);
      expect(summary?.requested).toBe(40);
      expect(summary?.attempted).toBe(BULK_CHUNK_SIZE);
      expect(summary?.succeeded).toBe(BULK_CHUNK_SIZE - 1);
      expect(summary?.noop).toBe(1);
      expect(summary?.failures).toHaveLength(1);
      expect(summary?.untouched).toHaveLength(20);
      // The no-op is inside `succeeded`, so it must NOT also be in the sum.
      expectThreeGroupsComplete();
    });

    it('accounts for every requested task exactly once — all-noop run', async () => {
      await selectAll(30, (taskId) => ({ taskId, ok: true, noop: true }));

      await store.runBulk(add('licensing'));

      const summary = store.bulkSummary();
      expect(summary?.requested).toBe(30);
      expect(summary?.succeeded).toBe(30);
      expect(summary?.noop).toBe(30);
      expect(summary?.failures).toEqual([]);
      expect(summary?.untouched).toEqual([]);
      expect(store.selectionCount()).toBe(0);
      expectThreeGroupsComplete();
    });

    /**
     * FR-C4.9 on the label path — un-attempted is neither succeeded nor failed.
     *
     * Cancel fires from inside the first chunk's response, so the second chunk
     * is never issued. The twenty that were written leave the selection; the
     * twenty that were never asked stay in it, and the ids are checked so a
     * run that stopped somewhere else cannot pass.
     */
    it('stops between chunks, leaving un-attempted label tasks selected and uncounted', async () => {
      await selectAll(40);
      const inner = rpcCall.getMockImplementation();
      rpcCall.mockImplementation(async (method: string, params: unknown) => {
        const result = await (
          inner as (m: string, p: unknown) => Promise<unknown>
        )(method, params);
        if (method === 'tasks:bulkUpdateLabel') store.cancelBulk();
        return result;
      });

      await store.runBulk(add('licensing'));

      expect(labelCalls()).toHaveLength(1);
      const summary = store.bulkSummary();
      expect(summary?.succeeded).toBe(BULK_CHUNK_SIZE);
      expect(summary?.failures).toEqual([]);
      expect(summary?.untouched.map((entry) => entry.taskId)).toEqual(
        tasks(40)
          .slice(BULK_CHUNK_SIZE)
          .map((task) => task.id),
      );
      expect([...store.selection()].sort()).toEqual(
        tasks(40)
          .slice(BULK_CHUNK_SIZE)
          .map((task) => task.id),
      );
      expect(store.lastRunOutcomes().get('TASK_2026_020')).toBe('untouched');
      expectThreeGroupsComplete();
    });

    /**
     * FR-C6.7 — the label controls do not get their own consent path.
     *
     * Both halves of the threshold are asserted, because "labels ask first" is
     * also satisfied by a store that asks about everything.
     */
    it(`runs a label add immediately at exactly ${BULK_CONFIRM_THRESHOLD}`, async () => {
      await selectAll(BULK_CONFIRM_THRESHOLD);

      store.requestBulkLabel('licensing', 'add');
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      expect(store.bulkRequest()).toBeNull();
      expect(labelCalls().length).toBeGreaterThan(0);
    });

    it(`asks first for a label add at ${BULK_CONFIRM_THRESHOLD + 1}, and writes nothing until confirmed`, async () => {
      await selectAll(BULK_CONFIRM_THRESHOLD + 1);

      store.requestBulkLabel('licensing', 'remove');
      await Promise.resolve();

      expect(store.bulkRequest()).toEqual({
        kind: 'label',
        label: 'licensing',
        mode: 'remove',
      });
      // NOTHING was written — on either method.
      expect(labelCalls()).toEqual([]);
      expect(bulkCalls()).toEqual([]);

      store.confirmBulkRequest();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      expect(store.bulkRequest()).toBeNull();
      expect(labelParams()).toHaveLength(1);
      expect(labelParams()[0].mode).toBe('remove');
      expect(labelParams()[0].label).toBe('licensing');
      expect(bulkCalls()).toEqual([]);
    });

    /**
     * R5 on the label path, both fronts at once: the loop issues no reload, and
     * the `tasks:changed` the backend broadcasts after every chunk is dropped
     * while the run is in flight.
     *
     * The during-run count is measured INSIDE the run, so a reload that merely
     * arrives late cannot be mistaken for suppression, and the final count is
     * asserted as EXACTLY one rather than "at most" — the run owes one.
     */
    it('issues exactly ONE tasks:board call for a 50-task label run that is pushed after every chunk', async () => {
      await selectAll(50);
      const inner = rpcCall.getMockImplementation();
      let boardCallsDuringRun = -1;
      rpcCall.mockImplementation(async (method: string, params: unknown) => {
        const result = await (
          inner as (m: string, p: unknown) => Promise<unknown>
        )(method, params);
        if (method === 'tasks:bulkUpdateLabel') {
          store.handleMessage({ type: TASKS_CHANGED_MESSAGE_TYPE });
          await Promise.resolve();
          await Promise.resolve();
          boardCallsDuringRun = boardCalls().length;
        }
        return result;
      });

      await store.runBulk(add('licensing'));

      expect(labelCalls()).toHaveLength(3);
      expect(boardCallsDuringRun).toBe(0);
      expect(boardCalls()).toHaveLength(1);
    });

    /**
     * The label limits live in `TaskMetadataPatchSchema`, on the backend. This
     * side states none of them and renders whatever the boundary said.
     *
     * The assertion is on the EXACT sentence, so a client that substituted its
     * own wording — however similar — fails here.
     */
    it('carries an INVALID_PARAMS refusal through with the backend sentence verbatim', async () => {
      const sentence = 'A task may carry at most 12 labels.';
      await selectAll(2, (taskId) => ({
        taskId,
        ok: false,
        error: { code: 'INVALID_PARAMS', message: sentence },
      }));

      await store.runBulk(add('a-thirteenth-label'));

      const summary = store.bulkSummary();
      expect(summary?.failures).toHaveLength(2);
      expect(summary?.failures[0].code).toBe('INVALID_PARAMS');
      expect(summary?.failures[0].message).toBe(sentence);
      expect(summary?.succeeded).toBe(0);
      // Refusals stay selected so Retry has something to aim at (FR-C4.6).
      expect(store.selectionCount()).toBe(2);
      expectThreeGroupsComplete();
    });

    /**
     * A transport failure is not an answer about any one task, and its sentence
     * must describe the run that failed — "Failed to update task statuses."
     * under a label run is a false description of the write that did not
     * happen.
     */
    it('expands a transport failure into one label-shaped failure per requested id', async () => {
      const board = makeBoard({ backlog: tasks(3) });
      rpcCall.mockResolvedValue(ok(board));
      await store.loadBoard();
      store.selectAllMatching();
      rpcCall.mockImplementation((method: string) =>
        method === 'tasks:bulkUpdateLabel'
          ? Promise.resolve({
              success: false,
              isSuccess: () => false,
              error: undefined,
            })
          : Promise.resolve(ok(board)),
      );

      await store.runBulk(add('licensing'));

      const summary = store.bulkSummary();
      expect(summary?.failures).toHaveLength(3);
      expect(summary?.failures[0].code).toBe('WRITE_FAILED');
      expect(summary?.failures[0].message).toBe(
        'Failed to update task labels.',
      );
      expect(store.selectionCount()).toBe(3);
      expectThreeGroupsComplete();
    });
  });
});

// ---------------------------------------------------------------------------
// normalizeRootKey — backend parity (Issue 6)
//
// The frontend key mirrors the *equivalence classes* of the backend
// `normalizeWorkspaceRoot`
// (libs/backend/task-specs/src/lib/normalize-workspace-root.ts): the same
// workspace, however its path string arrives, must collapse to one key. It is
// NOT a byte-identical string — the backend keeps the OS-native separator via
// `path.resolve`, while the frontend cannot import node `path`, so it unifies
// separators to `/`. Only the grouping must stay in parity; if the backend
// normalization changes, update these expectations to match.
// ---------------------------------------------------------------------------
describe('normalizeRootKey — backend parity', () => {
  const CANONICAL = 'd:/projects/ws';

  it.each([
    ['D:\\projects\\ws', 'back-slashed, upper drive'],
    ['D:\\projects\\ws\\', 'trailing separator'],
    ['D:/projects/ws', 'forward slashes'],
    ['d:\\projects\\ws', 'lower drive'],
    ['d:/projects/ws/', 'lower drive + trailing'],
    ['D:\\projects/ws', 'mixed separators'],
  ])('collapses "%s" (%s) to the shared workspace key', (input) => {
    expect(normalizeRootKey(input)).toBe(CANONICAL);
  });

  it('is idempotent on an already-canonical key', () => {
    expect(normalizeRootKey(CANONICAL)).toBe(CANONICAL);
  });
});

// ---------------------------------------------------------------------------
// TasksStore — no workspace open (A2)
//
// The host is correct and unchanged: `tasks:*` is scoped to an open folder, and
// `TasksRpcHandlers.resolveRoot` refuses the whole namespace with a typed
// `WORKSPACE_NOT_OPEN` when there is none. The defect was entirely here — the
// store read that refusal as a failure, and `setupVisibilityReconcile` then
// bought one more rejected round trip on every `focus` and `visibilitychange`
// (nine in the captured session), because `fetchBoard`'s `finally` latches
// `_loaded` on the non-success path too.
//
// These tests pin the three outcomes apart: loaded, refused, failed.
// ---------------------------------------------------------------------------

/** A `tasks:board` REFUSAL — the host's typed "no folder is open" answer. */
const refused = () => ({
  success: false,
  isSuccess: () => false,
  error: 'No workspace folder open.',
  errorCode: 'WORKSPACE_NOT_OPEN' as const,
});

describe('TasksStore — no workspace open', () => {
  let store: TasksStore;
  let rpcCall: jest.Mock;
  let workspaceInfo: ReturnType<typeof signal<Ws | null>>;

  const wsA: Ws = { path: 'D:/ws-a', name: 'a', type: 'workspace' };

  function configure(): void {
    TestBed.configureTestingModule({
      providers: [
        TasksStore,
        {
          provide: ClaudeRpcService,
          useValue: { call: rpcCall as unknown as ClaudeRpcService['call'] },
        },
        { provide: FILE_LINK_OPENER, useValue: fileLinkOpener },
        { provide: AppStateManager, useValue: { workspaceInfo } },
      ],
    });
    store = TestBed.inject(TasksStore);
    // Stand in for `TasksViewComponent`'s mount — the focus reconcile asserted
    // in this block is gated on a mounted surface.
    store.attachSurface();
    // First effect run only records the current workspace key.
    TestBed.tick();
  }

  const flush = async (): Promise<void> => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  };

  beforeEach(() => {
    TestBed.resetTestingModule();
    rpcCall = jest.fn().mockResolvedValue(refused());
    // No folder open — exactly the state `workspace:removeFolder` leaves behind.
    workspaceInfo = signal<Ws | null>(null);
  });

  it('records a WORKSPACE_NOT_OPEN refusal as the no-workspace state, not an error', async () => {
    configure();

    await store.loadBoard();

    expect(store.noWorkspace()).toBe(true);
    // The banner is the wrong shape for this: nothing is broken and there is
    // nothing to retry. It is also what the user actually saw before the fix.
    expect(store.error()).toBeNull();
    // And it is NOT the create-CTA empty state either — there is nowhere to
    // create a task without a folder, so the two are mutually exclusive.
    expect(store.isEmpty()).toBe(false);
  });

  /**
   * THE REGRESSION TEST. Fails on the pre-fix store with 11 calls where the
   * fix allows 1.
   */
  it('calls tasks:board once with no workspace, and N focus events buy no more', async () => {
    configure();

    await store.loadBoard();
    expect(rpcCall).toHaveBeenCalledTimes(1);
    expect(rpcCall).toHaveBeenCalledWith('tasks:board', {});

    // The OLD guard is wide open here — `_loaded` is latched by `fetchBoard`'s
    // `finally` even though the fetch did not load anything, and `_loading` is
    // back to false. Asserted so this test cannot silently start passing for
    // the wrong reason (a spinner stuck on, say) if `_loaded` semantics move.
    expect(store.loaded()).toBe(true);
    expect(store.loading()).toBe(false);

    for (let i = 0; i < 5; i++) {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
      await flush();
    }

    expect(rpcCall).toHaveBeenCalledTimes(1);
  });

  it('still surfaces a GENERIC failure as an error, and still retries it on focus', async () => {
    rpcCall.mockResolvedValue(err('scan-failed'));
    configure();

    await store.loadBoard();
    expect(store.error()).toBe('scan-failed');
    expect(store.noWorkspace()).toBe(false);

    window.dispatchEvent(new Event('focus'));
    await flush();

    // A timeout or a crashed scan can succeed on the next attempt, so the
    // reconcile stays armed. Only the refusal is permanent until a folder opens.
    expect(rpcCall).toHaveBeenCalledTimes(2);
  });

  it('loads the board with no manual refresh once a folder is opened', async () => {
    configure();
    await store.loadBoard();
    expect(store.noWorkspace()).toBe(true);

    rpcCall.mockClear();
    rpcCall.mockResolvedValue(
      ok(makeBoard({ backlog: [makeTask('TASK_2026_315', 'backlog')] })),
    );
    // The ONE source of truth for "is a folder open" moving — the same signal
    // that scopes every RPC. No parallel workspace state exists in this store.
    workspaceInfo.set(wsA);
    TestBed.tick();
    await flush();

    expect(rpcCall).toHaveBeenCalledWith('tasks:board', {
      workspaceRoot: 'D:/ws-a',
    });
    expect(store.noWorkspace()).toBe(false);
    expect(store.columns().backlog).toHaveLength(1);
  });

  it('re-arms the focus reconcile once a board load succeeds again', async () => {
    configure();
    await store.loadBoard();
    window.dispatchEvent(new Event('focus'));
    await flush();
    expect(rpcCall).toHaveBeenCalledTimes(1);

    // "Check again" in the no-workspace panel — one explicit request, and this
    // time the host answers with a board.
    rpcCall.mockResolvedValue(ok(makeBoard({})));
    await store.loadBoard();
    expect(rpcCall).toHaveBeenCalledTimes(2);
    expect(store.noWorkspace()).toBe(false);

    window.dispatchEvent(new Event('focus'));
    await flush();

    expect(rpcCall).toHaveBeenCalledTimes(3);
  });

  it('re-latches when a folder is closed again', async () => {
    workspaceInfo = signal<Ws | null>(wsA);
    rpcCall = jest.fn().mockResolvedValue(ok(makeBoard({})));
    configure();
    await store.loadBoard();
    expect(store.noWorkspace()).toBe(false);

    rpcCall.mockClear();
    rpcCall.mockResolvedValue(refused());
    workspaceInfo.set(null);
    TestBed.tick();
    await flush();

    expect(store.noWorkspace()).toBe(true);
    expect(rpcCall).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();

    expect(rpcCall).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// TasksStore — artifact opening (TASK_2026_413 Batch 8c-2)
//
// `openArtifact` routes through the `FILE_LINK_OPENER` port rather than a raw
// `file:open` RPC, so the same click lands in Ptah's read-only viewer on
// desktop and the native editor in VS Code. The error signal is set ONLY when
// the opener rejects.
// ---------------------------------------------------------------------------
describe('TasksStore — openArtifact', () => {
  let store: TasksStore;
  let rpcCall: jest.Mock;
  let open: jest.Mock;

  const detail = {
    folderName: 'TASK_2026_413',
    artifacts: ['implementation-plan.md'],
  };

  beforeEach(async () => {
    TestBed.resetTestingModule();
    rpcCall = jest.fn().mockResolvedValue(ok({ task: detail }));
    open = jest.fn(async () => undefined);
    TestBed.configureTestingModule({
      providers: [
        TasksStore,
        {
          provide: ClaudeRpcService,
          useValue: { call: rpcCall as unknown as ClaudeRpcService['call'] },
        },
        { provide: FILE_LINK_OPENER, useValue: { open } },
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
    store = TestBed.inject(TasksStore);
    await store.openTask('TASK_2026_413');
  });

  it('opens a listed artifact through FILE_LINK_OPENER', async () => {
    await store.openArtifact('implementation-plan.md');

    expect(open).toHaveBeenCalledWith({
      path: 'D:/ws/.ptah/specs/TASK_2026_413/implementation-plan.md',
    });
    expect(store.error()).toBeNull();
  });

  it('ignores a file that is not in the detail artifact list', async () => {
    await store.openArtifact('../../../etc/passwd');

    expect(open).not.toHaveBeenCalled();
  });

  it('surfaces the error only when the opener rejects', async () => {
    open.mockRejectedValue(new Error('outside the workspace'));

    await store.openArtifact('implementation-plan.md');

    expect(store.error()).toBe('outside the workspace');
  });
});

// ---------------------------------------------------------------------------
// Folder reader facade (TASK_2026_871 B3). The state lives in `TaskFolderStore`;
// these pin what components see through `TasksStore`.
// ---------------------------------------------------------------------------
describe('TasksStore — folder reader facade', () => {
  let store: TasksStore;
  let rpcCall: jest.Mock;
  let open: jest.Mock;

  const TASK = 'TASK_2026_871';
  const detail = {
    id: TASK,
    folderName: TASK,
    artifacts: ['context.md', 'decisions.md'],
    entries: [
      { name: 'context.md', kind: 'file' },
      { name: 'decisions.md', kind: 'file' },
      { name: 'prototype', kind: 'directory' },
    ],
  };

  interface Pending {
    promise: Promise<unknown>;
    resolve: (value: unknown) => void;
  }
  const pending = (): Pending => {
    let resolve: (value: unknown) => void = () => undefined;
    const promise = new Promise<unknown>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  };
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };

  beforeEach(async () => {
    TestBed.resetTestingModule();
    rpcCall = jest.fn(async (method: string) => {
      if (method === 'tasks:get') return ok({ task: detail });
      if (method === 'tasks:board') return ok(makeBoard({}));
      return err(`unexpected ${method}`);
    });
    open = jest.fn(async () => undefined);
    TestBed.configureTestingModule({
      providers: [
        TasksStore,
        { provide: ClaudeRpcService, useValue: { call: rpcCall } },
        { provide: FILE_LINK_OPENER, useValue: { open } },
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
    store = TestBed.inject(TasksStore);
    store.attachSurface();
    await store.openTask(TASK);
  });

  it('exposes root entries with missing workflow documents', () => {
    expect(store.folderListing().status).toBe('ready');
    const rows = store.folderEntries();
    expect(rows.find((row) => row.name === 'context.md')?.presence).toBe(
      'present',
    );
    expect(
      rows.find((row) => row.name === 'implementation-plan.md')?.presence,
    ).toBe('missing');
    expect(store.folderBreadcrumbs()).toEqual([{ label: TASK, path: '' }]);
  });

  it('readDocument keeps the last clicked document (ordering guard)', async () => {
    const slow = pending();
    const fast = pending();
    rpcCall
      .mockImplementationOnce(() => slow.promise)
      .mockImplementationOnce(() => fast.promise);

    const a = store.readDocument('context.md');
    const b = store.readDocument('task-description.md');
    fast.resolve(ok({ file: 'task-description.md', content: '# TD' }));
    slow.resolve(ok({ file: 'context.md', content: '# Ctx' }));
    await Promise.all([a, b]);

    expect(store.openDocument()).toBe('task-description.md');
    expect(store.documentContent()).toBe('# TD');
    expect(store.documentLoading()).toBe(false);
  });

  it('reads extra markdown and reports a rejected state without throwing', async () => {
    rpcCall.mockImplementationOnce(async () =>
      ok({
        taskId: TASK,
        file: 'decisions.md',
        state: 'rejected',
        content: null,
      }),
    );

    await expect(store.readFolderFile('decisions.md')).resolves.toBeUndefined();

    expect(store.openFile()).toBe('decisions.md');
    expect(store.openDocument()).toBeNull();
    expect(store.documentState()).toEqual({
      status: 'rejected',
      file: 'decisions.md',
    });
    expect(store.error()).toBeNull();
  });

  it('puts a failed document read on the error signal as well as the state', async () => {
    rpcCall.mockImplementationOnce(async () => err('disk gone'));

    await store.readDocument('context.md');

    expect(store.documentState()).toEqual({
      status: 'error',
      file: 'context.md',
      message: 'disk gone',
    });
    expect(store.error()).toBe('disk gone');
  });

  it('browses a nested directory through the facade', async () => {
    rpcCall.mockImplementationOnce(async () =>
      ok({
        taskId: TASK,
        directory: 'prototype',
        state: 'too_many',
        entries: [],
      }),
    );

    await store.openFolderDirectory('prototype');

    expect(store.folderDirectory()).toBe('prototype');
    expect(store.folderListing().status).toBe('too_many');
  });

  it('closeTask resets the reader and the browser', async () => {
    rpcCall.mockImplementationOnce(async () =>
      ok({ file: 'context.md', content: '# Ctx' }),
    );
    await store.readDocument('context.md');

    store.closeTask();

    expect(store.openFile()).toBeNull();
    expect(store.documentState()).toEqual({ status: 'idle' });
    expect(store.folderListing().status).toBe('idle');
  });

  it('re-reads the open document on a tasks:changed push', async () => {
    let content = '# v1';
    rpcCall.mockImplementation(async (method: string) => {
      if (method === 'tasks:get') return ok({ task: detail });
      if (method === 'tasks:board') return ok(makeBoard({}));
      if (method === 'tasks:getArtifact') {
        return ok({ file: 'context.md', content });
      }
      return err(`unexpected ${method}`);
    });
    await store.readDocument('context.md');
    expect(store.documentContent()).toBe('# v1');

    content = '# v2';
    store.handleMessage({
      type: TASKS_CHANGED_MESSAGE_TYPE,
      payload: { workspaceRoot: 'D:/ws', reason: 'watcher' },
    });
    await flush();

    expect(store.openDocument()).toBe('context.md');
    expect(store.documentContent()).toBe('# v2');
  });

  it('restores the open file and directory across overlapping pushes', async () => {
    let board: Pending | null = null;
    rpcCall.mockImplementation(async (method: string) => {
      if (method === 'tasks:get') return ok({ task: detail });
      if (method === 'tasks:board') {
        return board === null ? ok(makeBoard({})) : board.promise;
      }
      if (method === 'tasks:getArtifact') {
        return ok({ file: 'context.md', content: '# Ctx' });
      }
      if (method === 'tasks:listFolderEntries') {
        return ok({
          taskId: TASK,
          directory: 'prototype',
          state: 'too_many',
          entries: [],
        });
      }
      return err(`unexpected ${method}`);
    });
    await store.openFolderDirectory('prototype');
    await store.readDocument('context.md');

    // Two pushes join ONE board fetch, so both resume in the same tick: the
    // first one's re-read empties the reader before the second one runs.
    board = pending();
    const push = {
      type: TASKS_CHANGED_MESSAGE_TYPE,
      payload: { workspaceRoot: 'D:/ws', reason: 'watcher' },
    };
    store.handleMessage(push);
    store.handleMessage(push);
    board.resolve(ok(makeBoard({})));
    await flush();

    expect(store.openFile()).toBe('context.md');
    expect(store.documentContent()).toBe('# Ctx');
    expect(store.folderDirectory()).toBe('prototype');
  });

  it('keeps a document the user opened during the board fetch of a push', async () => {
    let board: Pending | null = null;
    rpcCall.mockImplementation(
      async (method: string, params?: { file?: string }) => {
        if (method === 'tasks:get') return ok({ task: detail });
        if (method === 'tasks:board') {
          return board === null ? ok(makeBoard({})) : board.promise;
        }
        if (method === 'tasks:getArtifact') {
          return ok({ file: params?.file, content: `# ${params?.file}` });
        }
        return err(`unexpected ${method}`);
      },
    );
    await store.readDocument('context.md');

    board = pending();
    store.handleMessage({
      type: TASKS_CHANGED_MESSAGE_TYPE,
      payload: { workspaceRoot: 'D:/ws', reason: 'watcher' },
    });
    await store.readDocument('task-description.md');
    board.resolve(ok(makeBoard({})));
    await flush();

    expect(store.openFile()).toBe('task-description.md');
    expect(store.documentContent()).toBe('# task-description.md');
  });

  it('surfaces a rejected push refresh and drops its restore target', async () => {
    rpcCall.mockImplementation(async (method: string) => {
      if (method === 'tasks:get') return ok({ task: detail });
      if (method === 'tasks:board') throw new Error('scan crashed');
      if (method === 'tasks:getArtifact') {
        return ok({ file: 'context.md', content: '# Ctx' });
      }
      return err(`unexpected ${method}`);
    });
    await store.readDocument('context.md');

    store.handleMessage({
      type: TASKS_CHANGED_MESSAGE_TYPE,
      payload: { workspaceRoot: 'D:/ws', reason: 'watcher' },
    });
    await flush();

    // Caught, not an unhandled rejection: the failure lands on the error slot.
    expect(store.error()).toBe('Failed to refresh tasks (scan crashed)');
    expect(store['pendingRestore']).toBeNull();
    // The reader the push never reached is left as the user had it.
    expect(store.openFile()).toBe('context.md');
  });

  it('openArtifact refuses a directory entry and opens a typed file entry', async () => {
    await store.openArtifact('prototype');
    expect(open).not.toHaveBeenCalled();

    await store.openArtifact('decisions.md');
    expect(open).toHaveBeenCalledWith({
      path: `D:/ws/.ptah/specs/${TASK}/decisions.md`,
    });
  });
});

describe('TasksStore — delta row refresh (0a.1-0a.4)', () => {
  let store: TasksStore;
  let rpcCall: jest.Mock;

  const callsOf = (method: string): unknown[][] =>
    rpcCall.mock.calls.filter((call) => call[0] === method);

  async function flush(): Promise<void> {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  }

  function push(folderNames?: string[]): void {
    store.handleMessage({
      type: TASKS_CHANGED_MESSAGE_TYPE,
      payload: { workspaceRoot: '', reason: 'watcher', folderNames },
    });
  }

  /** Answer `tasks:board` with `board` and `tasks:rows` with `rows`. */
  function install(
    board: TasksBoardResult,
    rows: (names: string[]) => unknown = () => ok({ rows: [], missing: [] }),
  ): void {
    rpcCall.mockImplementation(
      (method: string, params: { folderNames?: string[] }) =>
        Promise.resolve(
          method === 'tasks:rows' ? rows(params.folderNames ?? []) : ok(board),
        ),
    );
  }

  beforeEach(async () => {
    rpcCall = jest.fn();
    TestBed.configureTestingModule({
      providers: [
        TasksStore,
        {
          provide: ClaudeRpcService,
          useValue: { call: rpcCall as unknown as ClaudeRpcService['call'] },
        },
        { provide: FILE_LINK_OPENER, useValue: fileLinkOpener },
      ],
    });
    store = TestBed.inject(TasksStore);
    store.attachSurface();
    install(
      makeBoard({
        backlog: [makeTask('TASK_A', 'backlog'), makeTask('TASK_B', 'backlog')],
        in_progress: [makeTask('TASK_C', 'in_progress')],
      }),
    );
    await store.loadBoard();
    rpcCall.mockClear();
  });

  it('answers a named push with tasks:rows only and upserts the row', async () => {
    install(makeBoard({}), () =>
      ok({
        rows: [makeTask('TASK_A', 'in_review', { title: 'Moved' })],
        missing: [],
      }),
    );

    push(['TASK_A']);
    await flush();

    expect(callsOf('tasks:board')).toHaveLength(0);
    expect(callsOf('tasks:rows')).toEqual([
      ['tasks:rows', { folderNames: ['TASK_A'] }],
    ]);
    expect(store.columns().backlog.map((t) => t.id)).toEqual(['TASK_B']);
    expect(store.columns().in_review.map((t) => t.title)).toEqual(['Moved']);
    expect(store.columns().in_progress.map((t) => t.id)).toEqual(['TASK_C']);
  });

  it('keeps an updated row at its position in the same column', async () => {
    install(makeBoard({}), () =>
      ok({
        rows: [makeTask('TASK_A', 'backlog', { title: 'Renamed' })],
        missing: [],
      }),
    );

    push(['TASK_A']);
    await flush();

    expect(store.columns().backlog.map((t) => t.title)).toEqual([
      'Renamed',
      'Title TASK_B',
    ]);
  });

  it('removes rows named in missing and adds new folders', async () => {
    install(makeBoard({}), () =>
      ok({ rows: [makeTask('TASK_NEW', 'backlog')], missing: ['TASK_C'] }),
    );

    push(['TASK_C', 'TASK_NEW']);
    await flush();

    expect(callsOf('tasks:board')).toHaveLength(0);
    expect(store.columns().in_progress).toEqual([]);
    expect(store.columns().backlog.map((t) => t.id)).toEqual([
      'TASK_A',
      'TASK_B',
      'TASK_NEW',
    ]);
  });

  it('drops a removed row from the selection', async () => {
    store.toggleSelection('TASK_C');
    install(makeBoard({}), () => ok({ rows: [], missing: ['TASK_C'] }));

    push(['TASK_C']);
    await flush();

    expect(store.selection().has('TASK_C')).toBe(false);
  });

  it(`falls back to tasks:board above ${DELTA_REFRESH_MAX} names`, async () => {
    install(makeBoard({}));
    const names = Array.from(
      { length: DELTA_REFRESH_MAX + 1 },
      (_, i) => `TASK_${i}`,
    );

    push(names);
    await flush();

    expect(callsOf('tasks:rows')).toHaveLength(0);
    expect(callsOf('tasks:board')).toHaveLength(1);
  });

  it(`uses the delta at exactly ${DELTA_REFRESH_MAX} names`, async () => {
    install(makeBoard({}));
    const names = Array.from(
      { length: DELTA_REFRESH_MAX },
      (_, i) => `TASK_${i}`,
    );

    push(names);
    await flush();

    expect(callsOf('tasks:rows')).toHaveLength(1);
    expect(callsOf('tasks:board')).toHaveLength(0);
  });

  it('falls back to tasks:board without names or with an empty list', async () => {
    install(makeBoard({}));

    push();
    await flush();
    push([]);
    await flush();

    expect(callsOf('tasks:rows')).toHaveLength(0);
    expect(callsOf('tasks:board')).toHaveLength(2);
  });

  it('falls back to one tasks:board when tasks:rows fails', async () => {
    install(makeBoard({ done: [makeTask('TASK_A', 'done')] }), () =>
      err('boom'),
    );

    push(['TASK_A']);
    await flush();

    expect(callsOf('tasks:rows')).toHaveLength(1);
    expect(callsOf('tasks:board')).toHaveLength(1);
    expect(store.columns().done.map((t) => t.id)).toEqual(['TASK_A']);
  });

  it('falls back to one tasks:board when tasks:rows throws', async () => {
    rpcCall.mockImplementation((method: string) =>
      method === 'tasks:rows'
        ? Promise.reject(new Error('transport'))
        : Promise.resolve(ok(makeBoard({}))),
    );

    push(['TASK_A']);
    await flush();

    expect(callsOf('tasks:board')).toHaveLength(1);
    expect(store.error()).toBeNull();
  });

  it('drops a delta answer when a full board fetch was issued after it', async () => {
    let answerRows: (value: unknown) => void = () => undefined;
    rpcCall.mockImplementation((method: string) =>
      method === 'tasks:rows'
        ? new Promise((resolve) => (answerRows = resolve))
        : Promise.resolve(
            ok(makeBoard({ done: [makeTask('TASK_A', 'done')] })),
          ),
    );

    push(['TASK_A']);
    await flush();
    await store.loadBoard();
    answerRows(ok({ rows: [makeTask('TASK_A', 'blocked')], missing: [] }));
    await flush();

    expect(store.columns().done.map((t) => t.id)).toEqual(['TASK_A']);
    expect(store.columns().blocked).toEqual([]);
  });

  it('lets the newer of two overlapping deltas win for the same folder', async () => {
    const answers: ((value: unknown) => void)[] = [];
    rpcCall.mockImplementation(
      () => new Promise((resolve) => answers.push(resolve)),
    );

    push(['TASK_A']);
    await flush();
    push(['TASK_A']);
    await flush();
    expect(answers).toHaveLength(2);

    answers[1](ok({ rows: [makeTask('TASK_A', 'done')], missing: [] }));
    await flush();
    answers[0](ok({ rows: [makeTask('TASK_A', 'blocked')], missing: [] }));
    await flush();

    expect(store.columns().done.map((t) => t.id)).toEqual(['TASK_A']);
    expect(store.columns().blocked).toEqual([]);
  });

  it('does not fall back to tasks:board when a failed delta owns no folder', async () => {
    const answers: ((value: unknown) => void)[] = [];
    rpcCall.mockImplementation((method: string) =>
      method === 'tasks:rows'
        ? new Promise((resolve) => answers.push(resolve))
        : Promise.resolve(ok(makeBoard({}))),
    );

    push(['TASK_A']);
    await flush();
    push(['TASK_A']);
    await flush();
    expect(answers).toHaveLength(2);

    answers[1](ok({ rows: [makeTask('TASK_A', 'done')], missing: [] }));
    await flush();
    answers[0](err('boom'));
    await flush();

    expect(callsOf('tasks:board')).toHaveLength(0);
    expect(store.columns().done.map((t) => t.id)).toEqual(['TASK_A']);
  });

  it('re-reads the open task after a delta, as after a full refresh', async () => {
    const detail = {
      task: { ...makeTask('TASK_A', 'backlog'), body: '', artifacts: [] },
    };
    rpcCall.mockImplementation((method: string) =>
      Promise.resolve(
        method === 'tasks:rows'
          ? ok({ rows: [makeTask('TASK_A', 'backlog')], missing: [] })
          : ok(detail),
      ),
    );
    await store.openTask('TASK_A');
    rpcCall.mockClear();

    push(['TASK_B']);
    await flush();

    expect(callsOf('tasks:board')).toHaveLength(0);
    expect(callsOf('tasks:get')).toHaveLength(1);
  });

  it('fetches nothing for a named push during a bulk run (0a.4 guard)', async () => {
    const board = makeBoard({
      backlog: [makeTask('TASK_A', 'backlog'), makeTask('TASK_B', 'backlog')],
    });
    let callsDuringRun = -1;
    rpcCall.mockImplementation(
      async (method: string, params: { taskIds?: string[] }) => {
        if (method === 'tasks:bulkUpdateStatus') {
          push(['TASK_A']);
          await flush();
          callsDuringRun =
            callsOf('tasks:rows').length + callsOf('tasks:board').length;
          return ok({
            results: (params.taskIds ?? []).map((taskId) => ({
              taskId,
              ok: true,
            })),
          });
        }
        return ok(board);
      },
    );
    await store.loadBoard();
    store.selectAllMatching();
    rpcCall.mockClear();

    await store.runBulk({ kind: 'status', status: 'done' });

    expect(callsDuringRun).toBe(0);
    expect(callsOf('tasks:rows')).toHaveLength(0);
    expect(callsOf('tasks:board')).toHaveLength(1);
  });
});

describe('TasksStore — PR scan status (0a.7)', () => {
  let store: TasksStore;
  let rpcCall: jest.Mock;

  beforeEach(() => {
    rpcCall = jest.fn();
    TestBed.configureTestingModule({
      providers: [
        TasksStore,
        {
          provide: ClaudeRpcService,
          useValue: { call: rpcCall as unknown as ClaudeRpcService['call'] },
        },
        { provide: FILE_LINK_OPENER, useValue: fileLinkOpener },
      ],
    });
    store = TestBed.inject(TasksStore);
  });

  it('stores the scan status answer', async () => {
    const answer = {
      lastScanAt: 1_000,
      skipped: {
        'no-session-link': 2,
        'no-branch': 0,
        'invalid-frontmatter': 1,
        'ineligible-status': 0,
        'open-phases': 0,
        'phases-unreadable': 0,
      },
    };
    rpcCall.mockResolvedValue(ok(answer));

    await store.loadPrScanStatus();

    expect(rpcCall).toHaveBeenCalledWith('tasks:prScanStatus', {});
    expect(store.prScanStatus()).toEqual(answer);
    expect(store.prScanError()).toBeNull();
  });

  it('keeps a failure apart from "never scanned"', async () => {
    rpcCall.mockResolvedValue(err('host gone'));

    await store.loadPrScanStatus();

    expect(store.prScanStatus()).toBeNull();
    expect(store.prScanError()).toBe('host gone');
  });

  it('applies only the newest answer', async () => {
    const answers: ((value: unknown) => void)[] = [];
    rpcCall.mockImplementation(
      () => new Promise((resolve) => answers.push(resolve)),
    );

    const first = store.loadPrScanStatus();
    const second = store.loadPrScanStatus();
    answers[1](ok({ lastScanAt: null, skipped: null }));
    answers[0](err('late'));
    await Promise.all([first, second]);

    expect(store.prScanStatus()).toEqual({ lastScanAt: null, skipped: null });
    expect(store.prScanError()).toBeNull();
  });

  it('is pending until the newest call answers', async () => {
    const answers: ((value: unknown) => void)[] = [];
    rpcCall.mockImplementation(
      () => new Promise((resolve) => answers.push(resolve)),
    );
    expect(store.prScanPending()).toBe(false);

    const first = store.loadPrScanStatus();
    const second = store.loadPrScanStatus();
    expect(store.prScanPending()).toBe(true);
    answers[0](ok({ lastScanAt: 1, skipped: null }));
    await first;
    expect(store.prScanPending()).toBe(true);
    answers[1](ok({ lastScanAt: 2, skipped: null }));
    await second;

    expect(store.prScanPending()).toBe(false);
  });

  it('clears pending on a failed answer', async () => {
    rpcCall.mockRejectedValue(new Error('transport'));

    await store.loadPrScanStatus();

    expect(store.prScanPending()).toBe(false);
    expect(store.prScanError()).toBe('transport');
  });

  it('clears pending and drops the late answer when released', async () => {
    let answer: (value: unknown) => void = () => undefined;
    rpcCall.mockImplementation(
      () => new Promise((resolve) => (answer = resolve)),
    );

    const call = store.loadPrScanStatus();
    store.releasePrScanStatus();
    expect(store.prScanPending()).toBe(false);
    answer(ok({ lastScanAt: 5, skipped: null }));
    await call;

    expect(store.prScanStatus()).toBeNull();
  });
});

describe('TasksStore doctor batch (hygiene)', () => {
  let store: TasksStore;
  let rpcCall: jest.Mock;
  let feed: TasksChangedFeed;

  const plan: DoctorBatchPlan = {
    planId: 'plan-1',
    base: 'main',
    baseSha: 'abcdef1234567',
    commitsRead: 0,
    openTasksChecked: 4,
    rows: [],
    targetRoot: '/wt/.ptah/specs',
    targetBranch: 'chore/task-hygiene-20261207-101010',
    targetWorktree: '/wt',
    plannedCloseOutRuns: 0,
    queueCap: 2,
    closeOutHookEnabled: false,
  };
  const result: DoctorBatchResult = {
    batchId: '20261207-101010',
    applied: [{ rowId: 'repair:TASK_A', taskId: 'TASK_A', kind: 'repair' }],
    skipped: [],
    failed: [],
    deliveredAs: 'commit',
    commitSha: '1234567abcdef',
    prNumber: null,
    prUrl: null,
    targetBranch: plan.targetBranch,
    targetWorktree: '/wt',
    closeOutRunsStarted: 0,
  };

  beforeEach(() => {
    rpcCall = jest.fn();
    TestBed.configureTestingModule({
      providers: [
        TasksStore,
        {
          provide: ClaudeRpcService,
          useValue: { call: rpcCall as unknown as ClaudeRpcService['call'] },
        },
        { provide: FILE_LINK_OPENER, useValue: fileLinkOpener },
      ],
    });
    store = TestBed.inject(TasksStore);
    feed = TestBed.inject(TasksChangedFeed);
  });

  it('scans, then holds the plan for the dialog', async () => {
    let resolve!: (value: unknown) => void;
    rpcCall.mockReturnValueOnce(new Promise((r) => (resolve = r)));

    const scan = store.planHygiene();
    expect(store.hygiene()?.phase).toBe('scanning');
    resolve(ok({ ok: true, plan }));
    await scan;

    expect(rpcCall).toHaveBeenCalledWith(
      'tasks:hygienePlan',
      {},
      expect.objectContaining({ timeout: expect.any(Number) }),
    );
    expect(store.hygiene()).toMatchObject({ phase: 'ready', plan });
  });

  it('shows a typed refusal and a transport failure as the error phase', async () => {
    rpcCall.mockResolvedValueOnce(
      ok({
        ok: false,
        error: { code: 'GIT_HISTORY_UNREADABLE', message: 'no git' },
      }),
    );
    await store.planHygiene();
    expect(store.hygiene()).toMatchObject({
      phase: 'error',
      error: { code: 'GIT_HISTORY_UNREADABLE' },
    });

    rpcCall.mockResolvedValueOnce(err('transport down'));
    await store.planHygiene();
    expect(store.hygiene()).toMatchObject({
      phase: 'error',
      error: { code: 'SCAN_FAILED', message: 'transport down' },
    });

    rpcCall.mockRejectedValueOnce(new Error('boom'));
    await store.planHygiene();
    expect(store.hygiene()?.error?.message).toBe('boom');
  });

  it('applies the chosen rows, tracks progress pushes and keeps the plan reference', async () => {
    rpcCall.mockResolvedValueOnce(ok({ ok: true, plan }));
    await store.planHygiene();
    let resolve!: (value: unknown) => void;
    rpcCall.mockReturnValueOnce(new Promise((r) => (resolve = r)));

    const run = store.applyHygiene(['repair:TASK_A', 'adopt:TASK_B']);
    expect(store.hygiene()).toMatchObject({
      phase: 'applying',
      progress: { done: 0, total: 2 },
    });
    feed.handleMessage({
      type: 'tasks:hygieneProgress',
      payload: { batchId: result.batchId, done: 1, total: 2 },
    });
    feed.handleMessage({ type: 'tasks:hygieneProgress', payload: 'junk' });
    expect(store.hygiene()?.progress).toEqual({ done: 1, total: 2 });
    expect(store.hygiene()?.plan).toBe(plan);

    resolve(ok({ ok: true, result }));
    await run;

    expect(rpcCall).toHaveBeenLastCalledWith(
      'tasks:hygieneApply',
      { planId: 'plan-1', rowIds: ['repair:TASK_A', 'adopt:TASK_B'] },
      expect.objectContaining({ timeout: expect.any(Number) }),
    );
    expect(store.hygiene()).toMatchObject({
      phase: 'applied',
      result,
      progress: null,
    });
  });

  it('ignores progress of another batch: other total, then other batch id', async () => {
    rpcCall.mockResolvedValueOnce(ok({ ok: true, plan }));
    await store.planHygiene();
    let resolve!: (value: unknown) => void;
    rpcCall.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const run = store.applyHygiene(['repair:TASK_A', 'adopt:TASK_B']);
    const push = (payload: unknown) =>
      feed.handleMessage({ type: 'tasks:hygieneProgress', payload });

    push({ batchId: '20261207-090909', done: 4, total: 5 });
    expect(store.hygiene()?.progress).toEqual({ done: 0, total: 2 });

    push({ batchId: result.batchId, done: 1, total: 2 });
    push({ batchId: '20261207-090909', done: 2, total: 2 });
    expect(store.hygiene()?.progress).toEqual({ done: 1, total: 2 });

    resolve(ok({ ok: true, result }));
    await run;
    push({ batchId: result.batchId, done: 2, total: 2 });
    expect(store.hygiene()).toMatchObject({ phase: 'applied', progress: null });
  });

  it('expects the capped total when close-out caps finishing rows', async () => {
    const terminal = (id: string) =>
      ({ id, becomesTerminal: true }) as DoctorBatchPlan['rows'][number];
    const capped: DoctorBatchPlan = {
      ...plan,
      closeOutHookEnabled: true,
      queueCap: 1,
      rows: [terminal('repair:T1'), terminal('repair:T2')],
    };
    rpcCall.mockResolvedValueOnce(ok({ ok: true, plan: capped }));
    await store.planHygiene();
    rpcCall.mockReturnValueOnce(new Promise(() => undefined));
    void store.applyHygiene(['repair:T1', 'repair:T2']);

    expect(store.hygiene()?.progress).toEqual({ done: 0, total: 1 });
  });

  it('an apply with no reply is unconfirmed and names the branch, not a rollback', async () => {
    rpcCall.mockResolvedValueOnce(ok({ ok: true, plan }));
    await store.planHygiene();
    rpcCall.mockResolvedValueOnce(err('Request timed out'));
    await store.applyHygiene(['repair:TASK_A']);
    expect(store.hygiene()).toMatchObject({
      phase: 'error',
      error: {
        code: 'APPLY_UNCONFIRMED',
        message: 'Request timed out',
        targetBranch: plan.targetBranch,
      },
    });

    rpcCall.mockResolvedValueOnce(ok({ ok: true, plan }));
    await store.planHygiene();
    rpcCall.mockRejectedValueOnce(new Error('socket closed'));
    await store.applyHygiene(['repair:TASK_A']);
    expect(store.hygiene()?.error).toMatchObject({
      code: 'APPLY_UNCONFIRMED',
      targetBranch: plan.targetBranch,
    });

    rpcCall.mockResolvedValueOnce(ok({ ok: true, plan }));
    await store.planHygiene();
    rpcCall.mockResolvedValueOnce(
      ok({ ok: false, error: { code: 'COMMIT_FAILED', message: 'hook' } }),
    );
    await store.applyHygiene(['repair:TASK_A']);
    expect(store.hygiene()?.error).toEqual({
      code: 'COMMIT_FAILED',
      message: 'hook',
    });
  });

  it('ignores progress when no batch is applying', () => {
    feed.handleMessage({
      type: 'tasks:hygieneProgress',
      payload: { batchId: 'x', done: 1, total: 2 },
    });
    expect(store.hygiene()).toBeNull();
  });

  it('ignores rescan and close while applying', async () => {
    rpcCall
      .mockResolvedValueOnce(ok({ ok: true, plan }))
      .mockReturnValueOnce(new Promise(() => undefined));
    await store.planHygiene();
    void store.applyHygiene(['repair:TASK_A']);
    expect(store.hygiene()?.phase).toBe('applying');
    await store.planHygiene();
    store.closeHygiene();
    expect(store.hygiene()?.phase).toBe('applying');
  });

  it('drops a reply that lands after the dialog closed', async () => {
    let resolve!: (value: unknown) => void;
    rpcCall.mockReturnValueOnce(new Promise((r) => (resolve = r)));

    const scan = store.planHygiene();
    store.closeHygiene();
    resolve(ok({ ok: true, plan }));
    await scan;

    expect(store.hygiene()).toBeNull();
  });

  it('undoes and diffs an applied batch', async () => {
    rpcCall
      .mockResolvedValueOnce(ok({ ok: true, plan }))
      .mockResolvedValueOnce(ok({ ok: true, result }))
      .mockResolvedValueOnce(
        ok({
          ok: true,
          files: [{ path: 'a/task.md', patch: '+x' }],
          truncated: false,
        }),
      )
      .mockResolvedValueOnce(
        ok({ ok: false, error: { code: 'DIFF_FAILED', message: 'x' } }),
      )
      .mockResolvedValueOnce(
        ok({ ok: true, batchId: result.batchId, commitSha: '1234567abcdef' }),
      );
    await store.planHygiene();
    await store.applyHygiene(['repair:TASK_A']);

    await store.hygieneDiff(result.batchId);
    expect(rpcCall).toHaveBeenLastCalledWith('tasks:hygieneDiff', {
      batchId: result.batchId,
    });
    expect(store.hygiene()?.diff?.files).toHaveLength(1);
    await store.hygieneDiff(result.batchId);
    expect(store.hygiene()?.diffError?.code).toBe('DIFF_FAILED');

    await store.undoHygiene(result.batchId);
    expect(rpcCall).toHaveBeenLastCalledWith('tasks:hygieneUndo', {
      batchId: result.batchId,
    });
    expect(store.hygiene()).toMatchObject({
      undoneCommitSha: '1234567abcdef',
      undoing: false,
      diff: null,
      diffError: null,
    });
  });

  it('keeps the result and reports a refused undo', async () => {
    rpcCall
      .mockResolvedValueOnce(ok({ ok: true, plan }))
      .mockResolvedValueOnce(ok({ ok: true, result }))
      .mockResolvedValueOnce(
        ok({
          ok: false,
          error: {
            code: 'DISCARD_REFUSED',
            message: 'pushed',
            guard: 'pushed',
          },
        }),
      );
    await store.planHygiene();
    await store.applyHygiene(['repair:TASK_A']);
    await store.undoHygiene(result.batchId);

    expect(store.hygiene()).toMatchObject({
      phase: 'applied',
      undoneCommitSha: null,
      undoError: { code: 'DISCARD_REFUSED' },
    });
  });
});

// ---------------------------------------------------------------------------
// TasksStore — sibling-worktree rows (TASK_2026_2412 0f.1-0f.3, P5b.B4)
//
// `tasks:board` carries `siblings` (rows that live only in another worktree,
// each with `worktree`) and open rows may carry `siblingCopies`. The store
// merges siblings into their columns, routes a sibling row's per-task calls to
// its worktree, keeps the sibling facts through a `tasks:rows` delta, and bulk
// runs skip sibling rows as "not attempted".
// ---------------------------------------------------------------------------
describe('TasksStore — sibling worktree rows', () => {
  let store: TasksStore;
  let rpcCall: jest.Mock;
  let open: jest.Mock;
  let workspaceInfo: ReturnType<
    typeof signal<{ path: string; name: string; type: string }>
  >;

  const OPEN_ROOT = 'D:/repo';
  const OTHER_ROOT = 'D:/other-repo';
  const WORKTREE = { path: 'D:/repo-wt/feature-x', branch: 'feature/x' };
  const WORKTREE_B = { path: 'D:/repo-wt/feature-y', branch: 'feature/y' };

  const openRow = makeTask('TASK_2026_001', 'backlog');
  const siblingRow = makeTask('TASK_2026_900', 'in_progress', {
    worktree: WORKTREE,
  });

  function boardWithSiblings(
    siblings: unknown,
    partial: Partial<Record<TaskStatus, TaskSpecSummary[]>> = {
      backlog: [openRow],
    },
  ): TasksBoardResult {
    return { ...makeBoard(partial), siblings } as TasksBoardResult;
  }

  const board = boardWithSiblings([siblingRow]);

  beforeEach(async () => {
    TestBed.resetTestingModule();
    rpcCall = jest.fn().mockResolvedValue(ok(board));
    open = jest.fn(async () => undefined);
    workspaceInfo = signal({
      path: OPEN_ROOT,
      name: 'repo',
      type: 'workspace',
    });
    TestBed.configureTestingModule({
      providers: [
        TasksStore,
        {
          provide: ClaudeRpcService,
          useValue: { call: rpcCall as unknown as ClaudeRpcService['call'] },
        },
        { provide: FILE_LINK_OPENER, useValue: { open } },
        {
          provide: AppStateManager,
          useValue: { workspaceInfo },
        },
      ],
    });
    store = TestBed.inject(TasksStore);
    store.attachSurface();
    await store.loadBoard();
  });

  describe('0f.1 / 0f.2 board merge', () => {
    it('refreshes once after a pre-expiry focus request settles across the deadline', async () => {
      store.detachSurface();
      jest.useFakeTimers();
      store.attachSurface();
      try {
        rpcCall.mockClear();
        rpcCall.mockImplementationOnce(async () => {
          await new Promise((resolve) => setTimeout(resolve, 2));
          return ok(board);
        });
        rpcCall.mockResolvedValue(ok(boardWithSiblings([])));

        await jest.advanceTimersByTimeAsync(59_999);
        window.dispatchEvent(new Event('focus'));
        await jest.advanceTimersByTimeAsync(1);
        expect(rpcCall).toHaveBeenCalledTimes(1);
        expect(store.siblingTaskIds().has(siblingRow.id)).toBe(true);
        await jest.advanceTimersByTimeAsync(1);
        expect(rpcCall).toHaveBeenCalledTimes(2);
        expect(store.siblingTaskIds().size).toBe(0);
        await jest.advanceTimersByTimeAsync(59_999);
        expect(rpcCall).toHaveBeenCalledTimes(2);
        await jest.advanceTimersByTimeAsync(1);
        expect(rpcCall).toHaveBeenCalledTimes(3);
      } finally {
        store.detachSurface();
        jest.useRealTimers();
      }
    });

    it('reconciles sibling rows and copy metadata while the board stays visible', async () => {
      store.detachSurface();
      jest.useFakeTimers();
      const visibility = jest
        .spyOn(document, 'visibilityState', 'get')
        .mockReturnValue('visible');
      store.attachSurface();
      try {
        const withCopies = makeTask(openRow.id, 'backlog', {
          siblingCopies: [WORKTREE],
        });
        // The host starts its TTL when the initial scan finishes. A change
        // immediately afterwards stays invisible to cached requests for 60s.
        const initial = boardWithSiblings([siblingRow], {
          backlog: [withCopies],
        });
        const changed = boardWithSiblings([
          makeTask(siblingRow.id, 'done', { worktree: WORKTREE }),
        ]);
        let cacheExpires = 0;
        rpcCall.mockImplementationOnce(async () => {
          await new Promise((resolve) => setTimeout(resolve, 5_000));
          cacheExpires = Date.now() + 60_000;
          return ok(initial);
        });
        const loading = store.loadBoard();
        await jest.advanceTimersByTimeAsync(5_000);
        await loading;
        expect(store.columns().backlog[0].siblingCopies).toEqual([WORKTREE]);
        rpcCall.mockClear();
        rpcCall.mockImplementation(async () =>
          ok(Date.now() < cacheExpires ? initial : changed),
        );

        await jest.advanceTimersByTimeAsync(59_999);
        expect(rpcCall).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);
        expect(rpcCall).toHaveBeenCalledTimes(1);
        expect(store.columns().done.map((task) => task.id)).toEqual([
          siblingRow.id,
        ]);
        expect(store.columns().backlog[0].siblingCopies).toBeUndefined();

        rpcCall.mockResolvedValue(ok(boardWithSiblings([])));
        visibility.mockReturnValue('hidden');
        await jest.advanceTimersByTimeAsync(60_000);
        expect(rpcCall).toHaveBeenCalledTimes(1);
        visibility.mockReturnValue('visible');
        await jest.advanceTimersByTimeAsync(60_000);
        expect(rpcCall).toHaveBeenCalledTimes(2);
        expect(store.siblingTaskIds().size).toBe(0);

        store.detachSurface();
        await jest.advanceTimersByTimeAsync(60_000);
        expect(rpcCall).toHaveBeenCalledTimes(2);
      } finally {
        store.detachSurface();
        visibility.mockRestore();
        jest.useRealTimers();
      }
    });

    it('preserves a failed write banner across successful and failed scheduled scans', async () => {
      store.detachSurface();
      jest.useFakeTimers();
      store.attachSurface();
      try {
        rpcCall.mockResolvedValueOnce(err('Task title conflict'));
        await store.createTask({ title: 'Conflicting task', type: 'FEATURE' });
        rpcCall.mockClear();
        rpcCall
          .mockResolvedValueOnce(ok(board))
          .mockResolvedValueOnce(err('scan failed'))
          .mockRejectedValueOnce(new Error('transport failed'));
        for (let tick = 1; tick <= 3; tick++) {
          await jest.advanceTimersByTimeAsync(60_000);
          expect(rpcCall).toHaveBeenCalledTimes(tick);
          expect(store.error()).toBe('Task title conflict');
        }
      } finally {
        store.detachSurface();
        jest.useRealTimers();
      }
    });

    it('0f.1: puts a sibling row in its status column with its worktree', () => {
      const row = store
        .columns()
        .in_progress.find((task) => task.id === 'TASK_2026_900');
      expect(row?.worktree).toEqual(WORKTREE);
      expect(store.columns().backlog.map((task) => task.id)).toEqual([
        'TASK_2026_001',
      ]);
      expect([...store.siblingTaskIds()]).toEqual(['TASK_2026_900']);
    });

    it('0f.2: keeps the open row when a sibling repeats its id, with its siblingCopies', async () => {
      const withCopies = makeTask('TASK_2026_001', 'backlog', {
        siblingCopies: [WORKTREE],
      });
      rpcCall.mockResolvedValue(
        ok(
          boardWithSiblings(
            [makeTask('TASK_2026_001', 'done', { worktree: WORKTREE })],
            { backlog: [withCopies] },
          ),
        ),
      );
      await store.loadBoard();

      expect(store.allTasks()).toHaveLength(1);
      expect(store.allTasks()[0].worktree).toBeUndefined();
      expect(store.allTasks()[0].siblingCopies).toEqual([WORKTREE]);
    });

    it('reads a payload without siblings (older host) as no siblings', async () => {
      rpcCall.mockResolvedValue(ok(makeBoard({ backlog: [openRow] })));
      await store.loadBoard();

      expect(store.allTasks().map((task) => task.id)).toEqual([
        'TASK_2026_001',
      ]);
      expect(store.siblingTaskIds().size).toBe(0);
    });

    it('drops a sibling row that has no usable worktree path', async () => {
      rpcCall.mockResolvedValue(
        ok(
          boardWithSiblings([
            makeTask('TASK_2026_901', 'backlog', {
              worktree: { path: '', branch: 'x' },
            }),
            makeTask('TASK_2026_902', 'backlog'),
            null,
          ]),
        ),
      );
      await store.loadBoard();

      expect(store.allTasks().map((task) => task.id)).toEqual([
        'TASK_2026_001',
      ]);
    });
  });

  describe('0f.3 per-task routing', () => {
    it('0f.3: opens a sibling row from its worktree', async () => {
      rpcCall.mockClear();
      rpcCall.mockResolvedValueOnce(ok({ task: siblingRow }));
      await store.openTask('TASK_2026_900');

      expect(rpcCall).toHaveBeenCalledWith('tasks:get', {
        taskId: 'TASK_2026_900',
        workspaceRoot: WORKTREE.path,
      });
    });

    it('0f.3: a sibling row status change sends the worktree root', async () => {
      rpcCall.mockClear();
      rpcCall.mockResolvedValueOnce(
        ok({ success: true, task: { ...siblingRow, status: 'done' } }),
      );
      rpcCall.mockResolvedValue(ok(board));
      await store.updateStatus('TASK_2026_900', 'done');

      expect(rpcCall).toHaveBeenNthCalledWith(1, 'tasks:updateMetadata', {
        taskId: 'TASK_2026_900',
        patch: { status: 'done' },
        workspaceRoot: WORKTREE.path,
      });
    });

    it('0f.3: an open row status change still sends the open root', async () => {
      rpcCall.mockClear();
      rpcCall.mockResolvedValueOnce(ok({ success: true }));
      rpcCall.mockResolvedValue(ok(board));
      await store.updateStatus('TASK_2026_001', 'done');

      expect(rpcCall).toHaveBeenNthCalledWith(1, 'tasks:updateMetadata', {
        taskId: 'TASK_2026_001',
        patch: { status: 'done' },
        workspaceRoot: OPEN_ROOT,
      });
    });

    it('0f.3: the open sibling task re-reads from its worktree after a write even when the refetched board lost its row', async () => {
      rpcCall.mockResolvedValueOnce(ok({ task: siblingRow }));
      await store.openTask('TASK_2026_900');

      rpcCall.mockClear();
      rpcCall.mockImplementation((method: string) => {
        if (method === 'tasks:updateMetadata') {
          return Promise.resolve(
            ok({ success: true, task: { ...siblingRow, status: 'done' } }),
          );
        }
        if (method === 'tasks:get') {
          return Promise.resolve(ok({ task: siblingRow }));
        }
        // The board answers without the sibling (e.g. a failed worktree list).
        return Promise.resolve(ok(makeBoard({ backlog: [openRow] })));
      });
      await store.updateStatus('TASK_2026_900', 'done');

      expect(rpcCall).toHaveBeenCalledWith('tasks:get', {
        taskId: 'TASK_2026_900',
        workspaceRoot: WORKTREE.path,
      });
    });

    it('0f.3: opens a sibling artifact under the worktree path', async () => {
      rpcCall.mockResolvedValueOnce(
        ok({
          task: {
            ...siblingRow,
            body: '',
            artifacts: ['implementation-plan.md'],
          },
        }),
      );
      await store.openTask('TASK_2026_900');
      await store.openArtifact('implementation-plan.md');

      expect(open).toHaveBeenCalledWith({
        path: `${WORKTREE.path}/.ptah/specs/TASK_2026_900/implementation-plan.md`,
      });
    });
  });

  describe('sibling identity until refetch', () => {
    const flush = async (): Promise<void> => {
      for (let i = 0; i < 6; i++) await Promise.resolve();
    };

    it('keeps a sibling row that an open-root delta reports missing', async () => {
      rpcCall.mockClear();
      rpcCall.mockImplementation((method: string) =>
        Promise.resolve(
          method === 'tasks:rows'
            ? ok({ rows: [], missing: ['TASK_2026_900'] })
            : ok(board),
        ),
      );
      store.handleMessage({
        type: TASKS_CHANGED_MESSAGE_TYPE,
        payload: { workspaceRoot: OPEN_ROOT, folderNames: ['TASK_2026_900'] },
      });
      await flush();

      expect(rpcCall.mock.calls.map((call) => call[0])).toEqual(['tasks:rows']);
      expect(
        store.allTasks().find((task) => task.id === 'TASK_2026_900')?.worktree,
      ).toEqual(WORKTREE);
    });

    it('keeps siblingCopies on an open row a delta re-reads without them', async () => {
      rpcCall.mockResolvedValue(
        ok(
          boardWithSiblings([], {
            backlog: [
              makeTask('TASK_2026_001', 'backlog', {
                siblingCopies: [WORKTREE],
              }),
            ],
          }),
        ),
      );
      await store.loadBoard();
      rpcCall.mockClear();
      rpcCall.mockImplementation((method: string) =>
        Promise.resolve(
          method === 'tasks:rows'
            ? ok({
                rows: [makeTask('TASK_2026_001', 'in_review')],
                missing: [],
              })
            : ok(board),
        ),
      );
      store.handleMessage({
        type: TASKS_CHANGED_MESSAGE_TYPE,
        payload: { workspaceRoot: OPEN_ROOT, folderNames: ['TASK_2026_001'] },
      });
      await flush();

      const row = store.columns().in_review[0];
      expect(row?.id).toBe('TASK_2026_001');
      expect(row?.siblingCopies).toEqual([WORKTREE]);
    });

    it('keeps a single-copy sibling worktree in siblingCopies when a delta promotes the row to the open root', async () => {
      rpcCall.mockClear();
      rpcCall.mockImplementation((method: string) =>
        Promise.resolve(
          method === 'tasks:rows'
            ? ok({
                rows: [makeTask('TASK_2026_900', 'in_review')],
                missing: [],
              })
            : ok(board),
        ),
      );
      store.handleMessage({
        type: TASKS_CHANGED_MESSAGE_TYPE,
        payload: { workspaceRoot: OPEN_ROOT, folderNames: ['TASK_2026_900'] },
      });
      await flush();

      const row = store.columns().in_review[0];
      expect(row?.id).toBe('TASK_2026_900');
      expect(row?.worktree).toBeUndefined();
      expect(row?.siblingCopies).toEqual([WORKTREE]);
    });

    it('preserves previous.worktree and deduplicated previous.siblingCopies when a multi-copy sibling row becomes an open-root row', async () => {
      const worktreeC = { path: 'D:/repo-wt/feature-z', branch: 'feature/z' };
      const duplicateOfPrimary = {
        path: 'd:\\repo-wt\\feature-x\\',
        branch: 'feature/x',
      };
      const duplicateOfB = {
        path: 'd:/repo-wt/feature-y/',
        branch: 'feature/y',
      };
      const multiCopySibling = makeTask('TASK_2026_900', 'in_progress', {
        worktree: WORKTREE,
        siblingCopies: [
          duplicateOfPrimary,
          WORKTREE_B,
          duplicateOfB,
          worktreeC,
        ],
      });
      rpcCall.mockResolvedValue(ok(boardWithSiblings([multiCopySibling])));
      await store.loadBoard();
      rpcCall.mockClear();
      rpcCall.mockImplementation((method: string) =>
        Promise.resolve(
          method === 'tasks:rows'
            ? ok({
                rows: [makeTask('TASK_2026_900', 'in_review')],
                missing: [],
              })
            : ok(board),
        ),
      );
      store.handleMessage({
        type: TASKS_CHANGED_MESSAGE_TYPE,
        payload: { workspaceRoot: OPEN_ROOT, folderNames: ['TASK_2026_900'] },
      });
      await flush();

      const row = store.columns().in_review[0];
      expect(row?.id).toBe('TASK_2026_900');
      expect(row?.worktree).toBeUndefined();
      expect(row?.siblingCopies).toEqual([WORKTREE, WORKTREE_B, worktreeC]);
    });

    it('a full refetch replaces the sibling facts', async () => {
      rpcCall.mockResolvedValue(ok(makeBoard({ backlog: [openRow] })));
      await store.loadBoard();
      expect(store.siblingTaskIds().size).toBe(0);
    });
  });

  describe('bulk actions skip sibling rows', () => {
    function installBulk(): void {
      rpcCall.mockImplementation(
        (method: string, params: { taskIds?: string[] }) => {
          if (method === 'tasks:bulkUpdateStatus') {
            return Promise.resolve(
              ok({
                results: (params.taskIds ?? []).map((taskId) => ({
                  taskId,
                  ok: true,
                })),
              }),
            );
          }
          return Promise.resolve(ok(board));
        },
      );
    }

    it('writes only open rows and reports sibling rows as not attempted', async () => {
      store.selectAllMatching();
      expect(store.selectionCount()).toBe(2);
      installBulk();
      rpcCall.mockClear();

      await store.runBulk({ kind: 'status', status: 'done' });

      const bulk = rpcCall.mock.calls.filter(
        (call) => call[0] === 'tasks:bulkUpdateStatus',
      );
      expect(bulk).toHaveLength(1);
      expect((bulk[0][1] as { taskIds: string[] }).taskIds).toEqual([
        'TASK_2026_001',
      ]);
      const summary = store.bulkSummary();
      expect(summary).toEqual(
        expect.objectContaining({
          requested: 2,
          attempted: 1,
          succeeded: 1,
          failures: [],
          cancelled: false,
          untouched: [
            { taskId: 'TASK_2026_900', title: 'Title TASK_2026_900' },
          ],
        }),
      );
      expect(store.lastRunOutcomes().get('TASK_2026_900')).toBe('untouched');
      expect([...store.selection()]).toEqual(['TASK_2026_900']);
    });

    it('issues no bulk write when only sibling rows are selected', async () => {
      store.toggleSelection('TASK_2026_900');
      installBulk();
      rpcCall.mockClear();

      await store.runBulk({ kind: 'label', label: 'x', mode: 'add' });

      expect(
        rpcCall.mock.calls.filter((call) =>
          String(call[0]).startsWith('tasks:bulk'),
        ),
      ).toHaveLength(0);
      expect(store.bulkSummary()?.attempted).toBe(0);
      expect(store.bulkSummary()?.untouched.map((u) => u.taskId)).toEqual([
        'TASK_2026_900',
      ]);
    });
  });

  describe('Finding 3 — checkout identity pinned at issue time', () => {
    const flush = async (): Promise<void> => {
      for (let i = 0; i < 8; i++) await Promise.resolve();
    };

    function deferred<T>(): {
      promise: Promise<T>;
      resolve: (value: T) => void;
    } {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((res) => {
        resolve = res;
      });
      return { promise, resolve };
    }

    it('keeps a queued sibling edit on its captured worktree when an open-root copy appears before it runs', async () => {
      const firstWrite = deferred<ReturnType<typeof ok>>();
      const metadataCalls: Array<Record<string, unknown>> = [];
      const openCopy = makeTask('TASK_2026_900', 'in_progress');
      const promotedBoard = makeBoard({
        backlog: [openRow],
        in_progress: [openCopy],
      });

      rpcCall.mockClear();
      rpcCall.mockImplementation(
        (method: string, params: Record<string, unknown>) => {
          if (method === 'tasks:updateMetadata') {
            metadataCalls.push(params);
            if (metadataCalls.length === 1) return firstWrite.promise;
            return Promise.resolve(
              ok({ success: true, task: { ...siblingRow, status: 'done' } }),
            );
          }
          if (method === 'tasks:rows') {
            return Promise.resolve(ok({ rows: [openCopy], missing: [] }));
          }
          return Promise.resolve(ok(promotedBoard));
        },
      );

      // Issue two edits while TASK_2026_900 is a sibling row in WORKTREE.
      const edit1 = store.applyMetadata(
        'TASK_2026_900',
        { estimate: 'S' },
        { reload: false },
      );
      const edit2 = store.updateStatus('TASK_2026_900', 'done');
      await flush();
      expect(metadataCalls).toHaveLength(1);

      // While edit1 is in flight and edit2 is queued, an open-root copy appears
      // and promotes the board row away from WORKTREE.
      store.handleMessage({
        type: TASKS_CHANGED_MESSAGE_TYPE,
        payload: { workspaceRoot: OPEN_ROOT, folderNames: ['TASK_2026_900'] },
      });
      await flush();
      expect(
        store.allTasks().find((task) => task.id === 'TASK_2026_900')?.worktree,
      ).toBeUndefined();

      firstWrite.resolve(
        ok({ success: true, task: { ...siblingRow, estimate: 'S' } }),
      );
      await Promise.all([edit1, edit2]);

      expect(metadataCalls).toHaveLength(2);
      expect(metadataCalls[0]).toMatchObject({
        taskId: 'TASK_2026_900',
        patch: { estimate: 'S' },
        workspaceRoot: WORKTREE.path,
      });
      expect(metadataCalls[1]).toMatchObject({
        taskId: 'TASK_2026_900',
        patch: { status: 'done' },
        workspaceRoot: WORKTREE.path,
      });
    });

    it('keeps a queued sibling edit on its captured worktree and fails visibly when the sibling disappears', async () => {
      const firstWrite = deferred<ReturnType<typeof ok>>();
      const metadataCalls: Array<Record<string, unknown>> = [];
      const boardWithoutSibling = makeBoard({ backlog: [openRow] });

      rpcCall.mockClear();
      rpcCall.mockImplementation(
        (method: string, params: Record<string, unknown>) => {
          if (method === 'tasks:updateMetadata') {
            metadataCalls.push(params);
            if (metadataCalls.length === 1) return firstWrite.promise;
            return Promise.resolve(
              ok({
                success: false,
                error: {
                  code: 'UNAUTHORIZED_WORKSPACE',
                  message: 'Worktree is no longer registered.',
                },
              }),
            );
          }
          return Promise.resolve(ok(boardWithoutSibling));
        },
      );

      const edit1 = store.applyMetadata(
        'TASK_2026_900',
        { estimate: 'S' },
        { reload: false },
      );
      const edit2 = store.applyMetadata('TASK_2026_900', { status: 'done' });
      await flush();
      expect(metadataCalls).toHaveLength(1);

      // Sibling disappears from the board before edit2 runs.
      await store.loadBoard();
      expect(
        store.allTasks().find((task) => task.id === 'TASK_2026_900'),
      ).toBeUndefined();

      firstWrite.resolve(
        ok({ success: true, task: { ...siblingRow, estimate: 'S' } }),
      );
      const [, secondResult] = await Promise.all([edit1, edit2]);

      expect(metadataCalls).toHaveLength(2);
      expect(metadataCalls[1]).toMatchObject({
        taskId: 'TASK_2026_900',
        patch: { status: 'done' },
        workspaceRoot: WORKTREE.path,
      });
      expect(secondResult).toEqual({
        success: false,
        error: {
          code: 'UNAUTHORIZED_WORKSPACE',
          message: 'Worktree is no longer registered.',
        },
      });
      expect(store.error()).toBe('Worktree is no longer registered.');
    });

    it('never retargets a queued sibling edit when another worktree takes over the board row', async () => {
      const firstWrite = deferred<ReturnType<typeof ok>>();
      const metadataCalls: Array<Record<string, unknown>> = [];
      const reassignedBoard = boardWithSiblings([
        makeTask('TASK_2026_900', 'in_progress', { worktree: WORKTREE_B }),
      ]);

      rpcCall.mockClear();
      rpcCall.mockImplementation(
        (method: string, params: Record<string, unknown>) => {
          if (method === 'tasks:updateMetadata') {
            metadataCalls.push(params);
            if (metadataCalls.length === 1) return firstWrite.promise;
            return Promise.resolve(
              ok({ success: true, task: { ...siblingRow, status: 'done' } }),
            );
          }
          return Promise.resolve(ok(reassignedBoard));
        },
      );

      const edit1 = store.applyMetadata(
        'TASK_2026_900',
        { estimate: 'S' },
        { reload: false },
      );
      const edit2 = store.updateStatus('TASK_2026_900', 'done');
      await flush();

      await store.loadBoard();
      expect(
        store.allTasks().find((task) => task.id === 'TASK_2026_900')?.worktree,
      ).toEqual(WORKTREE_B);

      firstWrite.resolve(
        ok({ success: true, task: { ...siblingRow, estimate: 'S' } }),
      );
      await Promise.all([edit1, edit2]);

      expect(metadataCalls).toHaveLength(2);
      expect(metadataCalls[1]).toMatchObject({
        taskId: 'TASK_2026_900',
        workspaceRoot: WORKTREE.path,
      });
    });

    it('binds open detail-panel edits, artifact opens and post-write refreshes to the displayed sibling checkout even after an open-root copy appears', async () => {
      rpcCall.mockResolvedValueOnce(
        ok({
          task: {
            ...siblingRow,
            body: '',
            artifacts: ['implementation-plan.md'],
          },
        }),
      );
      await store.openTask('TASK_2026_900');

      // An open-root copy appears on the board underneath the open detail panel.
      const promotedBoard = makeBoard({
        backlog: [openRow],
        in_progress: [makeTask('TASK_2026_900', 'in_progress')],
      });
      rpcCall.mockResolvedValueOnce(ok(promotedBoard));
      await store.loadBoard();
      expect(
        store.allTasks().find((task) => task.id === 'TASK_2026_900')?.worktree,
      ).toBeUndefined();

      rpcCall.mockClear();
      open.mockClear();
      rpcCall.mockImplementation((method: string) => {
        if (method === 'tasks:updateMetadata') {
          return Promise.resolve(
            ok({ success: true, task: { ...siblingRow, status: 'done' } }),
          );
        }
        if (method === 'tasks:get') {
          return Promise.resolve(
            ok({
              task: {
                ...siblingRow,
                status: 'done',
                body: '',
                artifacts: ['implementation-plan.md'],
              },
            }),
          );
        }
        return Promise.resolve(ok(promotedBoard));
      });

      await store.openArtifact('implementation-plan.md');
      expect(open).toHaveBeenCalledWith({
        path: `${WORKTREE.path}/.ptah/specs/TASK_2026_900/implementation-plan.md`,
      });

      await store.updateStatus('TASK_2026_900', 'done');
      expect(rpcCall).toHaveBeenCalledWith('tasks:updateMetadata', {
        taskId: 'TASK_2026_900',
        patch: { status: 'done' },
        workspaceRoot: WORKTREE.path,
      });
      expect(rpcCall).toHaveBeenCalledWith('tasks:get', {
        taskId: 'TASK_2026_900',
        workspaceRoot: WORKTREE.path,
      });
    });

    it('binds open detail-panel actions to the displayed open-root checkout even if the board later shows a sibling row for the same id', async () => {
      rpcCall.mockResolvedValueOnce(
        ok({
          task: {
            ...openRow,
            body: '',
            artifacts: ['implementation-plan.md'],
          },
        }),
      );
      await store.openTask('TASK_2026_001');

      // Board reloads with TASK_2026_001 only in WORKTREE (sibling row).
      const siblingOnlyBoard = boardWithSiblings(
        [makeTask('TASK_2026_001', 'backlog', { worktree: WORKTREE })],
        {},
      );
      rpcCall.mockResolvedValueOnce(ok(siblingOnlyBoard));
      await store.loadBoard();
      expect(
        store.allTasks().find((task) => task.id === 'TASK_2026_001')?.worktree,
      ).toEqual(WORKTREE);

      rpcCall.mockClear();
      open.mockClear();
      rpcCall.mockImplementation((method: string) => {
        if (method === 'tasks:updateMetadata') {
          return Promise.resolve(
            ok({ success: true, task: { ...openRow, status: 'done' } }),
          );
        }
        if (method === 'tasks:get') {
          return Promise.resolve(
            ok({
              task: {
                ...openRow,
                status: 'done',
                body: '',
                artifacts: ['implementation-plan.md'],
              },
            }),
          );
        }
        return Promise.resolve(ok(siblingOnlyBoard));
      });

      await store.openArtifact('implementation-plan.md');
      expect(open).toHaveBeenCalledWith({
        path: `${OPEN_ROOT}/.ptah/specs/TASK_2026_001/implementation-plan.md`,
      });

      await store.updateStatus('TASK_2026_001', 'done');
      expect(rpcCall).toHaveBeenCalledWith('tasks:updateMetadata', {
        taskId: 'TASK_2026_001',
        patch: { status: 'done' },
        workspaceRoot: OPEN_ROOT,
      });
      expect(rpcCall).toHaveBeenCalledWith('tasks:get', {
        taskId: 'TASK_2026_001',
        workspaceRoot: OPEN_ROOT,
      });
    });

    it('keeps a queued edit and its board refresh on the captured workspace when the active workspace switches', async () => {
      const firstWrite = deferred<ReturnType<typeof ok>>();
      const metadataCalls: Array<Record<string, unknown>> = [];
      const boardCalls: Array<Record<string, unknown>> = [];

      rpcCall.mockClear();
      rpcCall.mockImplementation(
        (method: string, params: Record<string, unknown>) => {
          if (method === 'tasks:updateMetadata') {
            metadataCalls.push(params);
            if (metadataCalls.length === 1) return firstWrite.promise;
            return Promise.resolve(
              ok({ success: true, task: { ...openRow, status: 'done' } }),
            );
          }
          if (method === 'tasks:board') {
            boardCalls.push(params);
          }
          return Promise.resolve(ok(board));
        },
      );

      const edit1 = store.applyMetadata(
        'TASK_2026_001',
        { estimate: 'M' },
        { reload: false },
      );
      const edit2 = store.updateStatus('TASK_2026_001', 'done');
      await flush();

      // Switch the active workspace while edit2 is waiting in the queue.
      workspaceInfo.set({
        path: OTHER_ROOT,
        name: 'other-repo',
        type: 'workspace',
      });
      TestBed.flushEffects();
      await flush();

      boardCalls.length = 0;
      firstWrite.resolve(
        ok({ success: true, task: { ...openRow, estimate: 'M' } }),
      );
      await Promise.all([edit1, edit2]);

      expect(metadataCalls).toHaveLength(2);
      expect(metadataCalls[1]).toMatchObject({
        taskId: 'TASK_2026_001',
        patch: { status: 'done' },
        workspaceRoot: OPEN_ROOT,
      });
      expect(boardCalls).toEqual([{ workspaceRoot: OPEN_ROOT }]);
    });

    it('exposes selectedTaskIsSibling from the captured detail target across board updates and closeTask', async () => {
      expect(store.selectedTaskIsSibling()).toBe(false);

      // Opening a sibling row sets selectedTaskIsSibling = true.
      rpcCall.mockResolvedValueOnce(
        ok({ task: { ...siblingRow, body: '', artifacts: [] } }),
      );
      await store.openTask('TASK_2026_900');
      expect(store.selectedTaskIsSibling()).toBe(true);

      // Even if a background board delta promotes the row to an open-root copy,
      // the detail panel is still displaying the sibling checkout.
      rpcCall.mockImplementation((method: string) =>
        Promise.resolve(
          method === 'tasks:rows'
            ? ok({ rows: [makeTask('TASK_2026_900', 'backlog')], missing: [] })
            : ok(board),
        ),
      );
      store.handleMessage({
        type: TASKS_CHANGED_MESSAGE_TYPE,
        payload: { workspaceRoot: OPEN_ROOT, folderNames: ['TASK_2026_900'] },
      });
      await flush();
      expect(store.selectedTaskIsSibling()).toBe(true);

      // Closing the detail panel resets selectedTaskIsSibling to false.
      store.closeTask();
      expect(store.selectedTaskIsSibling()).toBe(false);

      // Opening an open-root row keeps selectedTaskIsSibling = false even if
      // the board later replaces the row with a sibling copy.
      rpcCall.mockResolvedValueOnce(
        ok({ task: { ...openRow, body: '', artifacts: [] } }),
      );
      await store.openTask('TASK_2026_001');
      expect(store.selectedTaskIsSibling()).toBe(false);

      rpcCall.mockResolvedValueOnce(
        ok(
          boardWithSiblings([WORKTREE], {
            backlog: [
              makeTask('TASK_2026_001', 'backlog', { worktree: WORKTREE }),
            ],
          }),
        ),
      );
      await store.loadBoard();
      expect(store.selectedTaskIsSibling()).toBe(false);
    });

    it('keeps selectedTaskSnapshot bound to the displayed sibling detail across board-delta promotion and never leaks the promoted row while refetching', async () => {
      const sibDetail = {
        ...makeTask('TASK_2026_900', 'in_progress', {
          labels: ['sib-only'],
          worktree: WORKTREE,
        }),
        body: '',
        artifacts: [],
      };
      rpcCall.mockResolvedValueOnce(ok({ task: sibDetail }));
      await store.openTask('TASK_2026_900');

      expect(store.selectedTaskSnapshot()).toEqual({
        task: sibDetail,
        target: { workspaceRoot: OPEN_ROOT, worktree: WORKTREE },
      });

      // A board delta promotes an open-root copy with DIFFERENT labels and
      // status, while the sibling detail re-fetch is still in flight.
      const detailRefetch = deferred<ReturnType<typeof ok>>();
      const promotedOpenRow = makeTask('TASK_2026_900', 'backlog', {
        labels: ['open-only'],
      });
      rpcCall.mockImplementation((method: string) => {
        if (method === 'tasks:rows') {
          return Promise.resolve(ok({ rows: [promotedOpenRow], missing: [] }));
        }
        if (method === 'tasks:get') {
          return detailRefetch.promise;
        }
        return Promise.resolve(ok(board));
      });

      store.handleMessage({
        type: TASKS_CHANGED_MESSAGE_TYPE,
        payload: { workspaceRoot: OPEN_ROOT, folderNames: ['TASK_2026_900'] },
      });
      await flush();

      // The board row is now the open-root winner, and the sibling detail
      // refetch is still pending: selectedTaskSnapshot must NOT fall back to
      // the mismatched open-root board row.
      expect(
        store.allTasks().find((t) => t.id === 'TASK_2026_900')?.labels,
      ).toEqual(['open-only']);
      expect(store.selectedTaskSnapshot()).toBeNull();

      // Once the sibling detail refetch resolves, selectedTaskSnapshot exposes
      // the sibling detail and captured sibling target — never the board row.
      detailRefetch.resolve(ok({ task: sibDetail }));
      await flush();
      expect(store.selectedTaskSnapshot()).toEqual({
        task: sibDetail,
        target: { workspaceRoot: OPEN_ROOT, worktree: WORKTREE },
      });
    });

    it('dispatches explicit target and expectLabels together for a board-row action when no detail is open', async () => {
      // No detail is open, and a board delta promotes an open-root copy with
      // different labels before the already-constructed sibling board-row
      // action is dispatched.
      const promotedBoard = makeBoard({
        backlog: [openRow],
        in_progress: [
          makeTask('TASK_2026_900', 'in_progress', { labels: ['open-only'] }),
        ],
      });
      rpcCall.mockResolvedValueOnce(ok(promotedBoard));
      await store.loadBoard();
      expect(store.selectedTaskId()).toBeNull();

      rpcCall.mockClear();
      rpcCall.mockImplementation((method: string) => {
        if (method === 'tasks:updateMetadata') {
          return Promise.resolve(
            ok({
              success: true,
              task: { ...siblingRow, labels: ['sib-a', 'urgent'] },
            }),
          );
        }
        return Promise.resolve(ok(promotedBoard));
      });

      await store.applyMetadata(
        'TASK_2026_900',
        { labels: ['sib-a', 'urgent'] },
        {
          target: { workspaceRoot: OPEN_ROOT, worktree: WORKTREE },
          expectLabels: ['sib-a'],
        },
      );

      expect(rpcCall).toHaveBeenCalledWith('tasks:updateMetadata', {
        taskId: 'TASK_2026_900',
        patch: { labels: ['sib-a', 'urgent'] },
        expectLabels: ['sib-a'],
        workspaceRoot: WORKTREE.path,
      });
    });
  });
});

// ---------------------------------------------------------------------------
// TasksStore — archived rows and restore (TASK_2026_2412 0e.7, 0e.8, 0e.9, F10)
// ---------------------------------------------------------------------------
describe('TasksStore — archived rows and restore', () => {
  let store: TasksStore;
  let rpcCall: jest.Mock;
  let workspaceInfo: ReturnType<
    typeof signal<{ path: string; name: string; type: string }>
  >;

  const OPEN_ROOT = 'D:/repo';
  const activeTask = makeTask('TASK_2026_100', 'backlog', {
    title: 'Active work',
    estimate: 'M',
  });
  const archivedTask = makeTask('TASK_2026_200', 'cancelled', {
    title: 'Retired needle',
    labels: ['archived'],
    archived: true,
    supersededBy: 'TASK_2026_100',
    estimate: 'S',
  });

  beforeEach(() => {
    rpcCall = jest.fn();
    workspaceInfo = signal({ path: OPEN_ROOT, name: 'repo', type: 'git' });
    TestBed.configureTestingModule({
      providers: [
        TasksStore,
        {
          provide: ClaudeRpcService,
          useValue: { call: rpcCall as unknown as ClaudeRpcService['call'] },
        },
        { provide: FILE_LINK_OPENER, useValue: fileLinkOpener },
        { provide: AppStateManager, useValue: { workspaceInfo } },
      ],
    });
    store = TestBed.inject(TasksStore);
  });

  it('excludes archived rows from counts and board totals while showArchived is off (F10)', async () => {
    rpcCall.mockResolvedValueOnce(
      ok(makeBoard({ backlog: [activeTask], cancelled: [archivedTask] })),
    );
    await store.loadBoard();

    expect(store.archivedCount()).toBe(1);
    expect(store.totalIndexed()).toBe(1);
    expect(store.totalCount()).toBe(1);
    expect(store.matchedCount()).toBe(1);
    expect(store.filteredEmpty()).toBe(false);
    expect(store.statusCounts().cancelled).toBe(0);
    expect(store.estimateBuckets().sized.S).toBe(0);
    expect(store.estimateBuckets().sized.M).toBe(1);
    const cancelledCol = store.board().find((c) => c.status === 'cancelled');
    expect(cancelledCol?.total).toBe(0);
    expect(cancelledCol?.tasks).toEqual([]);

    // Text facet matching an archived task stays hidden until showArchived is on.
    store.setFilter({ ...EMPTY_TASK_FILTER, text: 'needle' });
    expect(store.matchedCount()).toBe(0);
    expect(store.filteredEmpty()).toBe(true);

    // Turning showArchived on reveals archived rows, marks filter active, and includes them in counts.
    store.setFilter({ ...EMPTY_TASK_FILTER, showArchived: true });
    expect(store.filterActive()).toBe(true);
    expect(store.archivedCount()).toBe(1);
    expect(store.totalIndexed()).toBe(2);
    expect(store.totalCount()).toBe(2);
    expect(store.matchedCount()).toBe(2);
    expect(store.statusCounts().cancelled).toBe(1);
    expect(store.estimateBuckets().sized.S).toBe(1);
    const shownCancelled = store.board().find((c) => c.status === 'cancelled');
    expect(shownCancelled?.total).toBe(1);
    expect(shownCancelled?.tasks.map((t) => t.id)).toEqual(['TASK_2026_200']);
  });

  it('treats an all-archived workspace as empty rather than filteredEmpty while showArchived is off', async () => {
    rpcCall.mockResolvedValueOnce(ok(makeBoard({ cancelled: [archivedTask] })));
    await store.loadBoard();

    expect(store.archivedCount()).toBe(1);
    expect(store.totalIndexed()).toBe(0);
    expect(store.totalCount()).toBe(0);
    expect(store.matchedCount()).toBe(0);
    expect(store.filteredEmpty()).toBe(false);
    expect(store.isEmpty()).toBe(true);

    // Turning showArchived on reveals the archived task and exits isEmpty.
    store.setFilter({ ...EMPTY_TASK_FILTER, showArchived: true });
    expect(store.totalIndexed()).toBe(1);
    expect(store.totalCount()).toBe(1);
    expect(store.matchedCount()).toBe(1);
    expect(store.isEmpty()).toBe(false);
    expect(store.filteredEmpty()).toBe(false);
  });

  it('keeps archived tasks in the derived graph so relations pointing at them resolve (0e.8)', async () => {
    const pointing = makeTask('TASK_2026_300', 'backlog', {
      relatesTo: ['TASK_2026_200'],
    });
    rpcCall.mockResolvedValueOnce(
      ok(makeBoard({ backlog: [pointing], cancelled: [archivedTask] })),
    );
    await store.loadBoard();

    expect(store.graph().byId.has('TASK_2026_200')).toBe(true);
    expect(store.graph().related.get('TASK_2026_300')).toContain(
      'TASK_2026_200',
    );
  });

  it('restoreTask returns a pending-merge receipt on the hygiene branch and does not claim "Restored" (0e.9, Finding 2)', async () => {
    const restoreReply = {
      ok: true as const,
      taskId: 'TASK_2026_200',
      status: 'backlog' as const,
      statusInferred: false,
      targetBranch: 'chore/task-hygiene-20261209-120000',
      targetWorktree: `${OPEN_ROOT}/.claude-worktrees/task-hygiene-20261209-120000`,
      commitSha: '1234567abcdef0123456789abcdef01234567890',
    };
    rpcCall
      .mockResolvedValueOnce(ok(makeBoard({ cancelled: [archivedTask] })))
      .mockResolvedValueOnce(ok(restoreReply))
      // Open checkout remains archived until the hygiene branch is merged.
      .mockResolvedValueOnce(ok(makeBoard({ cancelled: [archivedTask] })));

    await store.loadBoard();
    const outcome = await store.restoreTask('TASK_2026_200');

    expect(outcome).toEqual(restoreReply);
    expect(rpcCall).toHaveBeenCalledWith(
      'tasks:hygieneRestore',
      {
        taskId: 'TASK_2026_200',
        workspaceRoot: OPEN_ROOT,
        requestId: expect.any(String),
      },
      expect.objectContaining({ timeout: expect.any(Number) }),
    );
    expect(store.archivedCount()).toBe(1);
    expect(store.actionMessage()).toContain(
      'chore/task-hygiene-20261209-120000',
    );
    expect(store.actionMessage()).toContain('pending merge');
    expect(store.actionMessage()).not.toContain('Restored');
    expect(store.error()).toBeNull();
    expect(store.restoreReceipt('TASK_2026_200')).toEqual({
      taskId: 'TASK_2026_200',
      workspaceRoot: OPEN_ROOT,
      status: 'backlog',
      statusInferred: false,
      targetBranch: restoreReply.targetBranch,
      targetWorktree: restoreReply.targetWorktree,
      commitSha: restoreReply.commitSha,
      refresh: { state: 'ok' },
    });
  });

  it('restoreTask deduplicates concurrent pending calls and re-verifies with host rather than blocking on a stale receipt (Finding 2, r3 B)', async () => {
    const restoreReply = {
      ok: true as const,
      taskId: 'TASK_2026_200',
      status: 'backlog' as const,
      statusInferred: false,
      targetBranch: 'chore/task-hygiene-20261209-120001',
      targetWorktree: `${OPEN_ROOT}/.claude-worktrees/task-hygiene-20261209-120001`,
      commitSha: 'abcdef1234567890abcdef1234567890abcdef12',
    };
    const replacementReply = {
      ok: true as const,
      taskId: 'TASK_2026_200',
      status: 'backlog' as const,
      statusInferred: false,
      targetBranch: 'chore/task-hygiene-20261209-120500',
      targetWorktree: `${OPEN_ROOT}/.claude-worktrees/task-hygiene-20261209-120500`,
      commitSha: 'fedcba0987654321fedcba0987654321fedcba09',
    };
    rpcCall.mockResolvedValueOnce(ok(makeBoard({ cancelled: [archivedTask] })));
    await store.loadBoard();
    rpcCall.mockClear();

    let resolveRestore!: (value: unknown) => void;
    rpcCall
      .mockReturnValueOnce(new Promise((r) => (resolveRestore = r)))
      .mockResolvedValueOnce(ok(makeBoard({ cancelled: [archivedTask] })));

    // Two concurrent calls while pending share a single RPC.
    const first = store.restoreTask('TASK_2026_200');
    const second = store.restoreTask('TASK_2026_200');
    expect(rpcCall).toHaveBeenCalledTimes(1);

    resolveRestore(ok(restoreReply));
    const [r1, r2] = await Promise.all([first, second]);
    expect(r1).toEqual(restoreReply);
    expect(r2).toEqual(restoreReply);
    expect(rpcCall).toHaveBeenCalledTimes(2); // 1 restore + 1 board refresh

    // A later click re-verifies with the host: when the branch still exists, host returns the same receipt.
    store.clearActionMessage();
    rpcCall
      .mockResolvedValueOnce(ok(restoreReply))
      .mockResolvedValueOnce(ok(makeBoard({ cancelled: [archivedTask] })));
    const third = await store.restoreTask('TASK_2026_200');
    expect(third).toEqual(restoreReply);
    expect(store.restoreReceipt('TASK_2026_200')?.targetBranch).toBe(
      restoreReply.targetBranch,
    );
    expect(store.actionMessage()).toContain(restoreReply.targetBranch);
    expect(store.actionMessage()).toContain('pending merge');

    // If the user abandoned and deleted the unmerged hygiene branch, calling restoreTaskAgain
    // clears the cached receipt and records the replacement branch returned by the host.
    let receiptClearedDuringHostCall = false;
    rpcCall
      .mockImplementationOnce(async () => {
        receiptClearedDuringHostCall =
          store.restoreReceipt('TASK_2026_200') === null;
        return ok(replacementReply);
      })
      .mockResolvedValueOnce(ok(makeBoard({ cancelled: [archivedTask] })));
    const fourth = await store.restoreTaskAgain('TASK_2026_200');
    expect(receiptClearedDuringHostCall).toBe(true);
    expect(fourth).toEqual(replacementReply);
    expect(store.restoreReceipt('TASK_2026_200')?.targetBranch).toBe(
      replacementReply.targetBranch,
    );

    // Once the branch merges and the board paints the task unarchived, the receipt clears.
    const mergedTask = makeTask('TASK_2026_200', 'backlog', {
      title: 'Retired needle',
      labels: [],
      archived: false,
      supersededBy: null,
    });
    rpcCall.mockResolvedValueOnce(ok(makeBoard({ backlog: [mergedTask] })));
    await store.loadBoard();
    expect(store.restoreReceipt('TASK_2026_200')).toBeNull();
  });

  it('restoreTask attaches non-throwing board refresh failure to the receipt with restore context (Finding 8)', async () => {
    const restoreReply = {
      ok: true as const,
      taskId: 'TASK_2026_200',
      status: 'in_progress' as const,
      statusInferred: false,
      targetBranch: 'chore/task-hygiene-20261209-120002',
      targetWorktree: `${OPEN_ROOT}/.claude-worktrees/task-hygiene-20261209-120002`,
      commitSha: '9876543abcdef0123456789abcdef01234567890',
    };
    rpcCall
      .mockResolvedValueOnce(ok(makeBoard({ cancelled: [archivedTask] })))
      .mockResolvedValueOnce(ok(restoreReply))
      // Non-throwing board fetch failure (`err(...)` resolves rather than rejects).
      .mockResolvedValueOnce(err('Index scan failed'));

    await store.loadBoard();
    const outcome = await store.restoreTask('TASK_2026_200');

    expect(outcome).toEqual(restoreReply);
    expect(store.restoreReceipt('TASK_2026_200')).toEqual({
      taskId: 'TASK_2026_200',
      workspaceRoot: OPEN_ROOT,
      status: 'in_progress',
      statusInferred: false,
      targetBranch: restoreReply.targetBranch,
      targetWorktree: restoreReply.targetWorktree,
      commitSha: restoreReply.commitSha,
      refresh: { state: 'failed', message: 'Index scan failed' },
    });
    expect(store.actionMessage()).toContain(restoreReply.targetBranch);
    expect(store.actionMessage()).toContain('pending merge');
    expect(store.actionMessage()).toContain(
      'Board refresh failed: Index scan failed',
    );
    expect(store.error()).toContain(restoreReply.targetBranch);
    expect(store.error()).toContain('Index scan failed');
  });

  it('restoreTask surfaces uncertainty on transport timeout and reuses requestId on retry so host produces one branch (Finding 2, r3 C)', async () => {
    const restoreReply = {
      ok: true as const,
      taskId: 'TASK_2026_200',
      status: 'in_review' as const,
      statusInferred: false,
      targetBranch: 'chore/task-hygiene-20261209-120999',
      targetWorktree: `${OPEN_ROOT}/.claude-worktrees/task-hygiene-20261209-120999`,
      commitSha: '1111111222222233333334444444555555566666',
    };
    rpcCall.mockResolvedValueOnce(ok(makeBoard({ cancelled: [archivedTask] })));
    await store.loadBoard();
    rpcCall.mockClear();

    // First attempt times out on transport.
    rpcCall.mockResolvedValueOnce(err('Request timed out'));
    const first = await store.restoreTask('TASK_2026_200');

    expect(first.ok).toBe(false);
    expect(store.error()).toContain('did not report back');
    expect(store.error()).toContain('chore/task-hygiene-*');
    expect(store.restoreReceipt('TASK_2026_200')).toBeNull();

    const firstParams = rpcCall.mock.calls[0]?.[1] as { requestId?: string };
    expect(typeof firstParams?.requestId).toBe('string');
    expect((firstParams.requestId ?? '').length).toBeGreaterThan(0);

    // Retry reuses the exact same requestId so host deduplicates to the single branch.
    rpcCall
      .mockResolvedValueOnce(ok(restoreReply))
      .mockResolvedValueOnce(ok(makeBoard({ cancelled: [archivedTask] })));
    const retried = await store.restoreTask('TASK_2026_200');

    expect(retried).toEqual(restoreReply);
    const retryParams = rpcCall.mock.calls[1]?.[1] as { requestId?: string };
    expect(retryParams?.requestId).toBe(firstParams.requestId);
    expect(store.restoreReceipt('TASK_2026_200')?.targetBranch).toBe(
      restoreReply.targetBranch,
    );

    // Once confirmed, a later restoreAgain uses a fresh requestId.
    rpcCall
      .mockResolvedValueOnce(ok(restoreReply))
      .mockResolvedValueOnce(ok(makeBoard({ cancelled: [archivedTask] })));
    await store.restoreTaskAgain('TASK_2026_200');
    const laterParams = rpcCall.mock.calls[3]?.[1] as { requestId?: string };
    expect(laterParams?.requestId).not.toBe(firstParams.requestId);
  });

  it('restoreTask surfaces typed host failures without reloading the board', async () => {
    rpcCall.mockResolvedValueOnce(ok(makeBoard({ cancelled: [archivedTask] })));

    await store.loadBoard();
    rpcCall.mockClear();
    rpcCall.mockResolvedValueOnce(
      ok({
        ok: false,
        error: { code: 'COMMIT_FAILED', message: 'Worktree dirty.' },
      }),
    );

    const outcome = await store.restoreTask('TASK_2026_200');

    expect(outcome).toEqual({
      ok: false,
      error: { code: 'COMMIT_FAILED', message: 'Worktree dirty.' },
    });
    expect(rpcCall).toHaveBeenCalledTimes(1);
    expect(store.error()).toBe('Worktree dirty.');
  });
});
