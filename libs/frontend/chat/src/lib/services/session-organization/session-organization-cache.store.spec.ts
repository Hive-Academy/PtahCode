/**
 * SessionOrganizationCache (TASK_2026_854): the organization of any session
 * id for views that do not own the session list. Loaded row first, then one
 * `session:getOrganization` read; refresh on `session:organizationChanged`;
 * 64 ids at most; no RPC call when organization is unavailable (VS Code).
 */
import { signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  ClaudeRpcService,
  LoggingService,
  RpcResult,
  UnavailableGitRootsStore,
} from '@ptah-extension/core';
import {
  SessionId,
  type ChatSessionSummary,
  type SessionGetOrganizationResult,
  type SessionOrganizationSummary,
} from '@ptah-extension/shared';
import { ChatStore } from '../chat.store';
import {
  SESSION_ORGANIZATION_CACHE_MAX,
  SessionOrganizationCache,
} from './session-organization-cache.store';

function organization(
  overrides: Partial<SessionOrganizationSummary> = {},
): SessionOrganizationSummary {
  return {
    priority: 'normal',
    status: 'active',
    pinned: false,
    worktreePath: null,
    branch: null,
    parentSessionId: null,
    forkOfSessionId: null,
    startedBy: 'user',
    origin: 'chat',
    tasks: [],
    prLinks: [],
    childCount: 0,
    updatedAt: null,
    todos: null,
    ...overrides,
  };
}

function row(
  id: SessionId,
  org: SessionOrganizationSummary | undefined,
): ChatSessionSummary {
  return {
    id,
    name: 'Session',
    createdAt: 1,
    lastActivityAt: 2,
    messageCount: 3,
    isActive: false,
    organization: org,
  };
}

type Read = RpcResult<SessionGetOrganizationResult>;

function okRead(summary: SessionOrganizationSummary): Read {
  return new RpcResult<SessionGetOrganizationResult>(true, {
    ok: true,
    organization: summary,
  });
}

function notFound(): Read {
  return new RpcResult<SessionGetOrganizationResult>(true, {
    ok: false,
    reason: 'session-not-found',
    message: 'not found',
  });
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Let the scheduled read, awaited RPC results and the code after them run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
}

describe('SessionOrganizationCache', () => {
  const A = SessionId.create();
  const B = SessionId.create();

  let sessions: WritableSignal<readonly ChatSessionSummary[]>;
  let organizationAvailable: WritableSignal<boolean>;
  let call: jest.Mock<Promise<Read>, [string, { sessionId: string }]>;
  let logger: { warn: jest.Mock; error: jest.Mock };
  let cache: SessionOrganizationCache;

  beforeEach(() => {
    sessions = signal<readonly ChatSessionSummary[]>([]);
    organizationAvailable = signal(true);
    call = jest.fn();
    logger = { warn: jest.fn(), error: jest.fn() };
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ChatStore,
          useValue: {
            sessions, organizationAvailable,
            invalidateTaskLinkRows: (stale: ReadonlySet<SessionOrganizationSummary>) =>
              sessions.update(rows => rows.map(r => r.organization && stale.has(r.organization)
                ? { ...r, organization: undefined } : r)),
          },
        },
        { provide: ClaudeRpcService, useValue: { call } },
        { provide: LoggingService, useValue: logger },
      ],
    });
    cache = TestBed.inject(SessionOrganizationCache);
  });

  afterEach(() => TestBed.resetTestingModule());

  it('makes no RPC call when organization is unavailable', async () => {
    organizationAvailable.set(false);
    sessions.set([row(A, undefined)]);

    const view = cache.organizationFor(B);
    TestBed.tick();
    await settle();
    cache.onOrganizationChanged([B]);
    TestBed.tick();
    await settle();

    expect(view()).toBeNull();
    expect(cache.organizationFor(A)()).toBeNull();
    expect(call).not.toHaveBeenCalled();
  });

  it('drops a removed worktree row before the replacement read settles', async () => {
    const stale = organization({ tasks: [{
      taskId: 'TASK_A', role: 'primary', source: 'user', createdAt: 1, missing: false,
      resolution: { resolvedFrom: 'worktree', root: '/wt/a', branch: null, searchedWorktrees: 1 },
    }] });
    sessions.set([row(A, stale)]);
    const view = cache.organizationFor(A);
    expect(view()).toBe(stale);
    const fresh = organization();
    call.mockResolvedValue(okRead(fresh));
    cache.onWorktreeRemoved();
    expect(view()).toBeNull();
    TestBed.tick();
    await settle();
    expect(view()).toBe(fresh);
  });

  it('clears a retained fetched view after its session is evicted', async () => {
    const stale = organization({ tasks: [{
      taskId: 'TASK_A', role: 'primary', source: 'user', createdAt: 1, missing: false,
      resolution: { resolvedFrom: 'worktree', root: '/wt/a', branch: null, searchedWorktrees: 1 },
    }] });
    call.mockResolvedValue(okRead(stale));
    const retained = cache.organizationFor(A);
    await settle();
    expect(retained()).toBe(stale);
    for (let i = 0; i < SESSION_ORGANIZATION_CACHE_MAX; i++) {
      cache.organizationFor(SessionId.create());
    }
    cache.onWorktreeRemoved('/wt/a');
    expect(retained()).toBeNull();
    await settle();
  });

  it('invalidates main and unresolved task links when a removal path could be an alias', async () => {
    const task = {
      taskId: 'TASK_A', role: 'primary', source: 'user', createdAt: 1, missing: false,
    } as const;
    const main = organization({ tasks: [{
      ...task,
      resolution: { resolvedFrom: 'main', root: 'C:/real-worktree', branch: null, searchedWorktrees: 1 },
    }] });
    const legacy = organization({ tasks: [task] });
    sessions.set([row(A, main)]);
    call.mockResolvedValue(okRead(legacy));
    const loaded = cache.organizationFor(A);
    const fetched = cache.organizationFor(B);
    await settle();
    expect(loaded()).toBe(main);
    expect(fetched()).toBe(legacy);

    cache.onWorktreeRemoved('C:/worktree-junction');

    expect(loaded()).toBeNull();
    expect(fetched()).toBeNull();
  });

  it('fences a queued read from an evicted slot even when its session id is reused', async () => {
    call.mockResolvedValue(okRead(organization()));
    cache.organizationFor(A);
    let readBeforeReplacement = false;
    queueMicrotask(() => {
      readBeforeReplacement = call.mock.calls.some(([, params]) => params.sessionId === A);
    });
    for (let i = 0; i < SESSION_ORGANIZATION_CACHE_MAX; i++) {
      cache.organizationFor(SessionId.create());
    }
    cache.organizationFor(A);
    await settle();

    expect(readBeforeReplacement).toBe(false);
    expect(call.mock.calls.filter(([, params]) => params.sessionId === A)).toHaveLength(1);
  });

  it('lazily revalidates observed views with one generation per name-only notice', async () => {
    const stale = organization({ tasks: [{
      taskId: 'TASK_A', role: 'primary', source: 'user', createdAt: 1, missing: false,
      resolution: { resolvedFrom: 'worktree', root: '/wt/a', branch: null, searchedWorktrees: 1 },
    }] });
    call.mockResolvedValue(okRead(stale));
    const views = [A, B, SessionId.create()].map(id => cache.organizationFor(id));
    await settle();
    call.mockClear();
    cache.onWorktreeRemoved();
    TestBed.tick();
    await settle();
    expect(call).not.toHaveBeenCalled();
    expect(views[0]()).toBeNull();
    expect(views[1]()).toBeNull();
    await settle();
    expect(call).toHaveBeenCalledTimes(2);
    const generation = expect.any(String);
    expect(call.mock.calls[0][1]).toMatchObject({ taskLinkRefreshGeneration: generation });
    expect(call.mock.calls[1][1]).toEqual({ ...call.mock.calls[0][1], sessionId: B });
  });

  it('reads the loaded session:list row first, without an RPC call', async () => {
    const loaded = organization({ worktreePath: '/wt/a', branch: 'feat/a' });
    sessions.set([row(A, loaded)]);

    const view = cache.organizationFor(A);
    TestBed.tick();
    await settle();

    expect(view()).toBe(loaded);
    expect(call).not.toHaveBeenCalled();

    // The row follows the list reload.
    const reloaded = organization({ worktreePath: '/wt/a2' });
    sessions.set([row(A, reloaded)]);
    expect(view()).toBe(reloaded);
  });

  it('falls back to one session:getOrganization read for a session outside the list', async () => {
    const fetched = organization({ branch: 'feat/b' });
    call.mockResolvedValue(okRead(fetched));

    const view = cache.organizationFor(B);
    expect(view()).toBeNull();
    // Asking again while the read is in flight starts no second read.
    expect(cache.organizationFor(B)).toBe(view);
    await settle();
    TestBed.tick();
    await settle();

    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith('session:getOrganization', {
      sessionId: B,
    });
    expect(view()).toBe(fetched);

    // A list reload that does not carry B does not read it again.
    sessions.set([row(A, organization())]);
    TestBed.tick();
    await settle();
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('reads a requested id once organization becomes available', async () => {
    organizationAvailable.set(false);
    call.mockResolvedValue(okRead(organization({ branch: 'late' })));
    const view = cache.organizationFor(B);
    await settle();
    expect(call).not.toHaveBeenCalled();

    organizationAvailable.set(true);
    TestBed.tick();
    await settle();

    expect(call).toHaveBeenCalledTimes(1);
    expect(view()?.branch).toBe('late');
  });

  it('reads a not-yet-persisted session as unknown and logs nothing', async () => {
    call.mockResolvedValue(notFound());
    const view = cache.organizationFor(B);
    await settle();

    expect(view()).toBeNull();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('reads a failed RPC as unknown and logs it', async () => {
    call.mockRejectedValue(new Error('boom'));
    const view = cache.organizationFor(B);
    await settle();

    expect(view()).toBeNull();
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('keeps the last good value when a re-read fails, and retries on the next push', async () => {
    const good = organization({ worktreePath: '/wt/good' });
    const newer = organization({ worktreePath: '/wt/newer' });
    call
      .mockResolvedValueOnce(okRead(good))
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(okRead(newer));
    const view = cache.organizationFor(B);
    await settle();
    expect(view()).toBe(good);

    cache.onOrganizationChanged([B]);
    await settle();
    expect(call).toHaveBeenCalledTimes(2);
    expect(view()).toBe(good);
    expect(logger.warn).toHaveBeenCalledTimes(1);

    cache.onOrganizationChanged([B]);
    await settle();
    expect(call).toHaveBeenCalledTimes(3);
    expect(view()).toBe(newer);
  });

  it('retries a first read that failed on the next push', async () => {
    call
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(okRead(organization({ branch: 'retry' })));
    const view = cache.organizationFor(B);
    await settle();
    expect(view()).toBeNull();

    cache.onOrganizationChanged([B]);
    await settle();
    expect(call).toHaveBeenCalledTimes(2);
    expect(view()?.branch).toBe('retry');
  });

  it('re-reads a cached id on session:organizationChanged', async () => {
    call
      .mockResolvedValueOnce(notFound())
      .mockResolvedValueOnce(okRead(organization({ worktreePath: '/wt/b' })));
    const view = cache.organizationFor(B);
    await settle();
    expect(view()).toBeNull();

    cache.onOrganizationChanged([A, B]);
    await settle();

    expect(call).toHaveBeenCalledTimes(2);
    expect(view()?.worktreePath).toBe('/wt/b');
  });

  it('keeps a missing cached worktree excluded on a change push', async () => {
    jest.useFakeTimers();
    try {
      sessions.set([row(B, organization({ worktreePath: '/wt/b' }))]);
      cache.organizationFor(B);
      TestBed.tick();
      await settle();
      const roots = TestBed.inject(UnavailableGitRootsStore);
      roots.mark('/wt/b');
      const until = roots.roots()[0]?.until;
      cache.onOrganizationChanged([B]);
      expect(roots.roots()).toEqual([{ path: '/wt/b', until }]);
      expect(until).toBe(Date.now() + 60_000);
    } finally {
      jest.useRealTimers();
    }
  });

  it('ignores a change push for an id it does not cache', async () => {
    cache.onOrganizationChanged([A]);
    await settle();
    expect(call).not.toHaveBeenCalled();
  });

  it('reads again when a change push arrives while the read is in flight', async () => {
    const first = deferred<Read>();
    call
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(okRead(organization({ branch: 'fresh' })));
    const view = cache.organizationFor(B);
    await settle();
    expect(call).toHaveBeenCalledTimes(1);

    cache.onOrganizationChanged([B]);
    expect(call).toHaveBeenCalledTimes(1);
    first.resolve(okRead(organization({ branch: 'stale' })));
    await settle();

    expect(call).toHaveBeenCalledTimes(2);
    expect(view()?.branch).toBe('fresh');
  });

  it(`keeps at most ${SESSION_ORGANIZATION_CACHE_MAX} ids and drops the least recently asked`, async () => {
    call.mockImplementation(async (_method, params) =>
      okRead(organization({ branch: params.sessionId })),
    );
    const ids = Array.from(
      { length: SESSION_ORGANIZATION_CACHE_MAX },
      () => SessionId.create(),
    );
    const views = ids.map((id) => cache.organizationFor(id));
    await settle();
    expect(call).toHaveBeenCalledTimes(SESSION_ORGANIZATION_CACHE_MAX);

    // Touch the oldest so the second oldest becomes least recent.
    expect(cache.organizationFor(ids[0])).toBe(views[0]);
    cache.organizationFor(SessionId.create());
    await settle();
    expect(call).toHaveBeenCalledTimes(SESSION_ORGANIZATION_CACHE_MAX + 1);

    // The evicted id is no longer refreshed by a push ...
    cache.onOrganizationChanged([ids[1]]);
    await settle();
    expect(call).toHaveBeenCalledTimes(SESSION_ORGANIZATION_CACHE_MAX + 1);
    // ... and asking for it again starts a new entry with a new read.
    expect(cache.organizationFor(ids[1])).not.toBe(views[1]);
    // The touched oldest id is still cached.
    expect(cache.organizationFor(ids[0])).toBe(views[0]);
    await settle();
    expect(call).toHaveBeenCalledTimes(SESSION_ORGANIZATION_CACHE_MAX + 2);
  });

  it('returns null for an empty id without caching it', async () => {
    expect(cache.organizationFor('')()).toBeNull();
    await settle();
    expect(call).not.toHaveBeenCalled();
  });

  describe('refreshOrganization (TASK_2026_2435 Bug A, R2-1)', () => {
    it('sends refreshTaskLinks: true and supersedes a stale loaded session:list row', async () => {
      const stale = organization({ worktreePath: '/wt/stale', branch: 'old' });
      const fresh = organization({ worktreePath: '/wt/fresh', branch: 'new' });
      sessions.set([row(A, stale)]);
      const view = cache.organizationFor(A);
      TestBed.tick();
      await settle();
      expect(view()).toBe(stale);

      call.mockResolvedValueOnce(okRead(fresh));
      const outcome = await cache.refreshOrganization(A);

      expect(call).toHaveBeenCalledWith('session:getOrganization', {
        sessionId: A,
        refreshTaskLinks: true,
      });
      expect(outcome).toEqual({ kind: 'applied', summary: fresh });
      expect(view()).toBe(fresh);
    });

    it('treats a null summary as applied and supersedes a stale loaded row with null', async () => {
      const stale = organization({ worktreePath: '/wt/stale' });
      sessions.set([row(A, stale)]);
      const view = cache.organizationFor(A);
      expect(view()).toBe(stale);

      call.mockResolvedValueOnce(notFound());
      const outcome = await cache.refreshOrganization(A);

      expect(outcome).toEqual({ kind: 'applied', summary: null });
      expect(view()).toBeNull();
    });

    it('invalidates the override when a subsequent session:list reload arrives', async () => {
      const stale = organization({ branch: 'stale' });
      const refreshed = organization({ branch: 'refreshed' });
      const fromList = organization({ branch: 'from-list' });
      sessions.set([row(A, stale)]);
      const view = cache.organizationFor(A);

      call.mockResolvedValueOnce(okRead(refreshed));
      await cache.refreshOrganization(A);
      expect(view()).toBe(refreshed);

      sessions.set([row(A, fromList)]);
      expect(view()).toBe(fromList);
    });

    it('invalidates the override when a session:organizationChanged push arrives', async () => {
      const stale = organization({ branch: 'stale' });
      const refreshed = organization({ branch: 'refreshed' });
      sessions.set([row(A, stale)]);
      const view = cache.organizationFor(A);

      call.mockResolvedValueOnce(okRead(refreshed));
      await cache.refreshOrganization(A);
      expect(view()).toBe(refreshed);

      cache.onOrganizationChanged([A]);
      expect(view()).toBe(stale);
    });

    it('returns superseded and drops the write if a session:list reload arrives while in flight', async () => {
      const initial = organization({ branch: 'initial' });
      const newerList = organization({ branch: 'newer-list' });
      const staleRefresh = organization({ branch: 'stale-refresh' });
      sessions.set([row(A, initial)]);
      const view = cache.organizationFor(A);

      const pending = deferred<Read>();
      call.mockReturnValueOnce(pending.promise);
      const refreshing = cache.refreshOrganization(A);

      sessions.set([row(A, newerList)]);
      pending.resolve(okRead(staleRefresh));
      const outcome = await refreshing;

      expect(outcome).toEqual({ kind: 'superseded' });
      expect(view()).toBe(newerList);
    });

    it('returns superseded and drops the write if a push arrives while in flight', async () => {
      const initial = organization({ branch: 'initial' });
      const pushed = organization({ branch: 'pushed' });
      const staleRefresh = organization({ branch: 'stale-refresh' });
      call.mockResolvedValueOnce(okRead(initial));
      const view = cache.organizationFor(B);
      await settle();
      expect(view()).toBe(initial);

      const pendingRefresh = deferred<Read>();
      call
        .mockReturnValueOnce(pendingRefresh.promise)
        .mockResolvedValueOnce(okRead(pushed));
      const refreshing = cache.refreshOrganization(B);

      cache.onOrganizationChanged([B]);
      await settle();
      expect(view()).toBe(pushed);

      pendingRefresh.resolve(okRead(staleRefresh));
      const outcome = await refreshing;

      expect(outcome).toEqual({ kind: 'superseded' });
      expect(view()).toBe(pushed);
    });

    it('returns superseded for an older in-flight refresh when a newer refresh starts', async () => {
      const initial = organization({ branch: 'initial' });
      const older = organization({ branch: 'older' });
      const newer = organization({ branch: 'newer' });
      sessions.set([row(A, initial)]);
      const view = cache.organizationFor(A);

      const first = deferred<Read>();
      const second = deferred<Read>();
      call.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

      const firstPromise = cache.refreshOrganization(A);
      const secondPromise = cache.refreshOrganization(A);

      second.resolve(okRead(newer));
      expect(await secondPromise).toEqual({ kind: 'applied', summary: newer });
      expect(view()).toBe(newer);

      first.resolve(okRead(older));
      expect(await firstPromise).toEqual({ kind: 'superseded' });
      expect(view()).toBe(newer);
    });

    it('returns failed and preserves last usable data on RPC failure or transport error', async () => {
      const good = organization({ branch: 'good' });
      sessions.set([row(A, good)]);
      const view = cache.organizationFor(A);

      call.mockResolvedValueOnce(
        new RpcResult<SessionGetOrganizationResult>(false, undefined, 'host boom'),
      );
      const rpcFailed = await cache.refreshOrganization(A);
      expect(rpcFailed).toEqual({ kind: 'failed', error: 'host boom' });
      expect(view()).toBe(good);

      call.mockRejectedValueOnce(new Error('transport down'));
      const transportFailed = await cache.refreshOrganization(A);
      expect(transportFailed).toEqual({ kind: 'failed', error: 'transport down' });
      expect(view()).toBe(good);
      expect(logger.warn).toHaveBeenCalledTimes(2);
    });

    it('fails without calling RPC when organization is unavailable', async () => {
      organizationAvailable.set(false);
      const outcome = await cache.refreshOrganization(A);
      expect(outcome.kind).toBe('failed');
      expect(call).not.toHaveBeenCalled();
    });

    it('preserves an in-flight ordinary success on an off-list session when a concurrent forced refresh fails', async () => {
      const ordinary = deferred<Read>();
      const forced = deferred<Read>();
      const ordinarySummary = organization({ branch: 'ordinary-ok' });
      call
        .mockReturnValueOnce(ordinary.promise)
        .mockReturnValueOnce(forced.promise);

      const view = cache.organizationFor(B);
      await settle();
      expect(call).toHaveBeenCalledTimes(1);
      expect(call).toHaveBeenNthCalledWith(1, 'session:getOrganization', {
        sessionId: B,
      });

      const refreshing = cache.refreshOrganization(B);
      expect(call).toHaveBeenCalledTimes(2);
      expect(call).toHaveBeenNthCalledWith(2, 'session:getOrganization', {
        sessionId: B,
        refreshTaskLinks: true,
      });

      forced.reject(new Error('force boom'));
      const outcome = await refreshing;
      expect(outcome).toEqual({ kind: 'failed', error: 'force boom' });
      expect(view()).toBeNull();

      ordinary.resolve(okRead(ordinarySummary));
      await settle();

      expect(view()).toBe(ordinarySummary);

      // Entry is marked read because an accepted result exists; a subsequent
      // list update omitting B does not re-fetch unnecessarily.
      sessions.set([row(A, organization({ branch: 'other' }))]);
      TestBed.tick();
      await settle();
      expect(call).toHaveBeenCalledTimes(2);
      expect(view()).toBe(ordinarySummary);
    });

    it('keeps an off-list entry retryable when both a forced refresh and an ordinary read fail', async () => {
      const ordinary = deferred<Read>();
      const forced = deferred<Read>();
      const retried = organization({ branch: 'recovered' });
      call
        .mockReturnValueOnce(ordinary.promise)
        .mockReturnValueOnce(forced.promise)
        .mockResolvedValueOnce(okRead(retried));

      const view = cache.organizationFor(B);
      await settle();

      const refreshing = cache.refreshOrganization(B);
      forced.reject(new Error('force boom'));
      expect((await refreshing).kind).toBe('failed');

      ordinary.reject(new Error('ordinary boom'));
      await settle();
      expect(view()).toBeNull();

      // Entry remained idle (not read), so the next list update retries it.
      sessions.set([row(A, organization({ branch: 'other' }))]);
      TestBed.tick();
      await settle();
      expect(call).toHaveBeenCalledTimes(3);
      expect(view()).toBe(retried);
    });

    it('suppresses an ordinary read started while a forced refresh is pending so an override expiry keeps the forced summary', async () => {
      const forced = deferred<Read>();
      const ordinary = deferred<Read>();
      const forcedSummary = organization({ branch: 'forced-fresh' });
      const olderOrdinary = organization({ branch: 'ordinary-stale' });
      call
        .mockReturnValueOnce(forced.promise)
        .mockReturnValueOnce(ordinary.promise);

      // Ask for off-list B (queues microtask for ordinary read), then start
      // forced refresh before that microtask fires.
      const view = cache.organizationFor(B);
      const refreshing = cache.refreshOrganization(B);
      await settle();

      expect(call).toHaveBeenCalledTimes(2);
      expect(call).toHaveBeenNthCalledWith(1, 'session:getOrganization', {
        sessionId: B,
        refreshTaskLinks: true,
      });
      expect(call).toHaveBeenNthCalledWith(2, 'session:getOrganization', {
        sessionId: B,
      });

      // Forced refresh succeeds first, then the ordinary read resolves later.
      forced.resolve(okRead(forcedSummary));
      expect(await refreshing).toEqual({ kind: 'applied', summary: forcedSummary });
      expect(view()).toBe(forcedSummary);

      ordinary.resolve(okRead(olderOrdinary));
      await settle();
      expect(view()).toBe(forcedSummary);

      // A list reload that still omits B expires the override; `fetched` must
      // still hold the forced summary, never the older ordinary result.
      sessions.set([row(A, organization({ branch: 'unrelated' }))]);
      TestBed.tick();
      await settle();
      expect(view()).toBe(forcedSummary);
      expect(call).toHaveBeenCalledTimes(2);
    });

    it('keeps a Re-check override and in-flight refresh valid when an unrelated session row changes, and drops it only when this session row changes', async () => {
      const staleA = organization({ branch: 'stale-a' });
      const freshA = organization({ branch: 'fresh-a' });
      const reloadedA = organization({ branch: 'reloaded-a' });
      const rowBInitial = organization({ branch: 'b-initial' });
      const rowBRenamed = organization({ branch: 'b-renamed' });
      sessions.set([row(A, staleA), row(B, rowBInitial)]);
      const viewA = cache.organizationFor(A);
      expect(viewA()).toBe(staleA);

      // Start an in-flight Re-check for A, then rename/update unrelated session B
      // while keeping A's organization object identity unchanged.
      const pending = deferred<Read>();
      call.mockReturnValueOnce(pending.promise);
      const refreshing = cache.refreshOrganization(A);

      sessions.set([row(A, staleA), row(B, rowBRenamed)]);
      pending.resolve(okRead(freshA));
      expect(await refreshing).toEqual({ kind: 'applied', summary: freshA });
      expect(viewA()).toBe(freshA);

      // Another unrelated session change must keep A's override intact (not revert to staleA).
      sessions.set([row(A, staleA), row(B, organization({ branch: 'b-again' }))]);
      expect(viewA()).toBe(freshA);

      // Replacing A's own organization object drops the override and exposes the new list row.
      sessions.set([row(A, reloadedA), row(B, rowBRenamed)]);
      expect(viewA()).toBe(reloadedA);
    });
  });
});
