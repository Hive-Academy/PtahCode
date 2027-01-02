import {
  DestroyRef,
  EnvironmentInjector,
  createEnvironmentInjector,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  MESSAGE_TYPES,
  type PlanLimitOwnerSnapshot,
  type PlanLimitsSnapshot,
} from '@ptah-extension/shared';

import { ClaudeRpcService, type RpcResult } from './claude-rpc.service';
import {
  PLAN_LIMITS_CLOCK_TICK_MS,
  PlanLimitsStore,
  type PlanLimitsScopeHandle,
} from './plan-limits.store';
import {
  createMockRpcService,
  rpcError,
  rpcSuccess,
  type MockRpcService,
} from '../../testing';

const T0 = Date.parse('2026-10-05T12:00:00Z');

function owner(key: string, used?: number): PlanLimitOwnerSnapshot {
  return {
    owner: {
      key,
      providerId: 'anthropic',
      identityKind: 'account',
      label: 'Claude account',
    },
    status: 'available',
    windowSetEstablished: true,
    windows: [
      {
        key: 'five_hour',
        kind: 'five_hour',
        label: '5-hour',
        observedAt: T0,
        ...(used === undefined
          ? {}
          : { used: { kind: 'percent' as const, percent: used } }),
      },
    ],
    ownerEvidence: [],
  };
}

function account(
  providerId: string,
  key: string,
  asOf?: number,
): PlanLimitOwnerSnapshot {
  const base = owner(key);
  return {
    ...base,
    owner: { ...base.owner, providerId },
    windows: [],
    ...(asOf === undefined
      ? {}
      : {
          apiKeyUsage: {
            kind: 'api-spend',
            availability: 'available',
            revision: 1,
            asOf,
            periods: null,
            cumulative: null,
            coverage: 'none',
            budget: null,
            creditEvidence: [],
          },
        }),
  };
}

function snapshot(
  generatedAt: number,
  owners: PlanLimitOwnerSnapshot[],
  sessionOwners: PlanLimitsSnapshot['sessionOwners'] = {},
): PlanLimitsSnapshot {
  return { generatedAt, owners, sessionOwners };
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe('PlanLimitsStore', () => {
  let rpc: MockRpcService;
  let store: PlanLimitsStore;
  let consoleWarn: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(T0);
    rpc = createMockRpcService();
    consoleWarn = jest.spyOn(console, 'warn').mockImplementation();
    TestBed.configureTestingModule({
      providers: [{ provide: ClaudeRpcService, useValue: rpc }],
    });
    store = TestBed.inject(PlanLimitsStore);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    consoleWarn.mockRestore();
    jest.useRealTimers();
  });

  /** A surface with its own injector, so destroying it runs its DestroyRef. */
  function surfaceWithInjector(): {
    handle: PlanLimitsScopeHandle;
    injector: EnvironmentInjector;
  } {
    const injector = createEnvironmentInjector(
      [],
      TestBed.inject(EnvironmentInjector),
    );
    return {
      handle: store.registerScope(injector.get(DestroyRef)),
      injector,
    };
  }

  function surface(): PlanLimitsScopeHandle {
    return surfaceWithInjector().handle;
  }

  function sentScopes(): unknown[] {
    return rpc.call.mock.calls.map((call) => call[1]);
  }

  it('selects one current Gemini owner and keeps the inactive CLI and stale key', async () => {
    const cli = account('antigravity', 'shared');
    const first = account('gemini-api', 'shared', T0);
    const newer = account('gemini-api', 'shared', T0 + 1);
    const stale = { ...account('gemini-api', 'old', T0 + 3), staleSince: T0 };
    const tied = account('gemini-api', 'other', T0 + 1);
    const rows = [cli, first, stale, tied, newer, { ...newer, staleSince: T0 }];
    rpc.call.mockResolvedValueOnce(
      rpcSuccess(snapshot(T0, rows)) as RpcResult<never>,
    );
    await store.load({ providerId: 'antigravity-cli' });

    expect(store.accountsFor(null).some((row) => row.selected)).toBe(false);
    expect(store.accountsFor('gemini-api')).toEqual([
      { providerId: 'antigravity-cli', owner: cli, selected: false },
      { providerId: 'gemini-api', owner: newer, selected: true },
      { providerId: 'gemini-api', owner: stale, selected: false },
      { providerId: 'gemini-api', owner: tied, selected: false },
    ]);
    expect(
      store.accountsFor('antigravity-cli').filter((row) => row.selected),
    ).toEqual([{ providerId: 'antigravity-cli', owner: cli, selected: true }]);
    expect(store.ownerByKey('old', 'antigravity-cli')).toBeNull();
  });

  it('distinguishes initial, failed and confirmed reads', async () => {
    expect(store.snapshot()).toBeNull();
    expect(store.loadError()).toBe(false);
    rpc.call.mockRejectedValueOnce(new Error('SENTINEL'));
    await store.load();
    expect(store.loadError()).toBe(true);
    rpc.call.mockResolvedValueOnce(
      rpcSuccess(snapshot(T0, [])) as RpcResult<never>,
    );
    await store.load();
    expect(store.loadError()).toBe(false);
    expect(store.snapshot()).not.toBeNull();
  });

  it('keeps same-home ChatGPT windows separate from Codex API spend on push', () => {
    const chat = account('openai-codex', 'home');
    const spend = account('openai-codex', 'home', T0);
    const expired = { ...owner('home').windows[0], resetsAt: T0 + 1 };
    store.handleMessage({
      type: MESSAGE_TYPES.PLAN_LIMITS_CHANGED,
      payload: snapshot(T0, [{ ...chat, windows: [expired] }, spend]),
    });
    store.handleMessage({
      type: MESSAGE_TYPES.PLAN_LIMITS_CHANGED,
      payload: snapshot(T0 + 2, [
        spend,
        chat,
        account('codex-api', 'home', T0 - 1),
      ]),
    });

    expect(store.ownerByKey('home')).toBeNull();
    expect(store.ownerByKey('home', 'codex-api')).toBe(spend);
    expect(store.ownerByKey('home', 'openai-codex')?.windows).toEqual([
      expired,
    ]);
    expect(store.accountsFor('codex-api').map((row) => row.selected)).toEqual([
      true,
      false,
    ]);
    expect(
      store.accountsFor('openai-codex').map((row) => row.selected),
    ).toEqual([false, true]);
  });

  it('does not carry a reset window between distinct plans with the same opaque key', () => {
    const chat = account('openai-codex', 'shared');
    const cli = account('antigravity', 'shared');
    const expired = { ...owner('shared').windows[0], resetsAt: T0 + 1 };
    store.handleMessage({
      type: MESSAGE_TYPES.PLAN_LIMITS_CHANGED,
      payload: snapshot(T0, [cli, { ...chat, windows: [expired] }]),
    });
    store.handleMessage({
      type: MESSAGE_TYPES.PLAN_LIMITS_CHANGED,
      payload: snapshot(T0 + 2, [cli, chat]),
    });
    expect(store.ownerByKey('shared', 'antigravity-cli')).toBe(cli);
    expect(store.ownerByKey('shared', 'openai-codex')?.windows).toEqual([
      expired,
    ]);
  });

  it('never substitutes API usage for missing sign-in accounts or exposes a failed read', async () => {
    const sentinel = 'SENTINEL_ONLY';
    store.handleMessage({
      type: MESSAGE_TYPES.PLAN_LIMITS_CHANGED,
      payload: snapshot(T0, [
        account('gemini-api', 'a', T0),
        account('openai-codex', 'b', T0),
      ]),
    });
    rpc.call.mockRejectedValueOnce(
      Object.assign(new Error(sentinel), { name: sentinel }),
    );
    await store.load();
    expect(store.loadError()).toBe(true);
    for (const id of ['antigravity-cli', 'openai-codex']) {
      const rows = store.accountsFor(id);
      expect(rows.some((row) => row.selected)).toBe(false);
      expect(
        JSON.stringify([
          rows,
          store.loadError(),
          consoleWarn.mock.calls,
          rpc.call.mock.calls,
        ]),
      ).not.toContain(sentinel);
    }
  });

  it('handles only planLimits:changed', () => {
    expect(store.handledMessageTypes).toEqual([
      MESSAGE_TYPES.PLAN_LIMITS_CHANGED,
    ]);
    expect(MESSAGE_TYPES.PLAN_LIMITS_CHANGED).toBe('planLimits:changed');
  });

  it('starts with no snapshot and no owners', () => {
    expect(store.snapshot()).toBeNull();
    expect(store.ownerByKey('a')).toBeNull();
    expect(store.sessionOwner('s1')).toBeNull();
    expect(store.loading()).toBe(false);
  });

  describe('backoff reload', () => {
    function backedOff(
      key: string,
      statusReason: NonNullable<PlanLimitOwnerSnapshot['statusReason']>,
      retryAfter?: number,
    ): PlanLimitOwnerSnapshot {
      return {
        ...owner(key),
        status: 'service-unavailable',
        windowSetEstablished: false,
        windows: [],
        statusReason,
        ...(retryAfter !== undefined && { retryAfter }),
      };
    }
    const answer = (value: PlanLimitsSnapshot) =>
      rpcSuccess(value) as RpcResult<never>;

    let random: jest.SpyInstance;
    beforeEach(() => {
      random = jest.spyOn(Math, 'random').mockReturnValue(0);
    });
    afterEach(() => random.mockRestore());

    it('reloads once for a Claude timeout and replaces only the expired allowance', async () => {
      const a = owner('a', 37);
      const retryAfter = T0 + 20_000;
      const b = {
        ...backedOff('b', 'cli-timeout', retryAfter),
        windows: [
          {
            ...owner('b', 82).windows[0],
            observedAt: T0 - 60_000,
            resetsAt: T0 - 1,
          },
        ],
      };
      const fresh = {
        ...owner('b'),
        windows: [
          {
            ...owner('b', 4).windows[0],
            observedAt: retryAfter,
            resetsAt: retryAfter + 60_000,
          },
        ],
      };
      rpc.call
        .mockResolvedValueOnce(answer(snapshot(T0, [a, b])))
        .mockResolvedValue(answer(snapshot(retryAfter, [a, fresh])));

      await store.load();
      await jest.advanceTimersByTimeAsync(19_999);
      expect(rpc.call).toHaveBeenCalledTimes(1);
      expect(store.ownerByKey('b')).toEqual(b);
      await jest.advanceTimersByTimeAsync(1);
      expect(store.ownerByKey('a')).toEqual(a);
      expect(store.ownerByKey('b')).toEqual(fresh);
      await jest.advanceTimersByTimeAsync(10 * 60_000);
      expect(rpc.call).toHaveBeenCalledTimes(2);
    });

    it('reloads once when the earliest backoff ends', async () => {
      rpc.call
        .mockResolvedValueOnce(
          answer(
            snapshot(T0, [
              backedOff('kimi', 'cli-backoff', T0 + 40_000),
              backedOff('agy', 'cli-timeout', T0 + 20_000),
            ]),
          ),
        )
        .mockResolvedValue(answer(snapshot(T0 + 1, [owner('kimi')])));

      await store.load();
      await jest.advanceTimersByTimeAsync(19_999);
      expect(rpc.call).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      expect(rpc.call).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(10 * 60_000);
      expect(rpc.call).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['a far retry instant to the maximum', T0 + 60 * 60_000, 5 * 60_000],
      ['a past retry instant to the minimum', T0 - 1_000, 5_000],
      ['a missing retry instant to the fallback', undefined, 30_000],
    ])('clamps %s', async (_name, retryAfter, delay) => {
      rpc.call
        .mockResolvedValueOnce(
          answer(snapshot(T0, [backedOff('kimi', 'cli-backoff', retryAfter)])),
        )
        .mockResolvedValue(answer(snapshot(T0 + 1, [owner('kimi')])));
      await store.load();
      await jest.advanceTimersByTimeAsync(delay - 1);
      expect(rpc.call).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      expect(rpc.call).toHaveBeenCalledTimes(2);
    });

    it('adds jitter after the retry instant', async () => {
      random.mockReturnValue(0.5);
      rpc.call
        .mockResolvedValueOnce(
          answer(snapshot(T0, [backedOff('kimi', 'cli-timeout', T0 + 30_000)])),
        )
        .mockResolvedValue(answer(snapshot(T0 + 1, [owner('kimi')])));
      await store.load();
      await jest.advanceTimersByTimeAsync(30_000);
      expect(rpc.call).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1_000);
      expect(rpc.call).toHaveBeenCalledTimes(2);
    });

    it('keeps one timer: a newer snapshot replaces the pending reload', async () => {
      rpc.call
        .mockResolvedValueOnce(
          answer(snapshot(T0, [backedOff('kimi', 'cli-backoff', T0 + 10_000)])),
        )
        .mockResolvedValue(answer(snapshot(T0 + 2, [owner('kimi')])));
      await store.load();
      store.handleMessage({
        type: MESSAGE_TYPES.PLAN_LIMITS_CHANGED,
        payload: snapshot(T0 + 1, [
          backedOff('kimi', 'cli-backoff', T0 + 60_000),
        ]),
      });
      await jest.advanceTimersByTimeAsync(59_999);
      expect(rpc.call).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      expect(rpc.call).toHaveBeenCalledTimes(2);
    });

    it('stops after three reloads in a row for an owner that stays backed off', async () => {
      rpc.call.mockImplementation(async () =>
        answer(
          snapshot(Date.now(), [
            backedOff('kimi', 'cli-backoff', Date.now() - 1),
          ]),
        ),
      );
      await store.load();
      for (let i = 0; i < 5; i++) await jest.advanceTimersByTimeAsync(5_000);
      expect(rpc.call).toHaveBeenCalledTimes(4);
    });

    it('starts a new series after the owner leaves the backoff state', async () => {
      let healthy = false;
      rpc.call.mockImplementation(async () =>
        answer(
          snapshot(Date.now(), [
            healthy
              ? owner('kimi')
              : backedOff('kimi', 'cli-backoff', Date.now() - 1),
          ]),
        ),
      );
      await store.load();
      for (let i = 0; i < 4; i++) await jest.advanceTimersByTimeAsync(5_000);
      expect(rpc.call).toHaveBeenCalledTimes(4);
      healthy = true;
      await store.load();
      healthy = false;
      await store.load();
      await jest.advanceTimersByTimeAsync(5_000);
      expect(rpc.call).toHaveBeenCalledTimes(7);
    });

    it('does not reload for a failure without a retry instant', async () => {
      rpc.call.mockResolvedValue(
        answer(snapshot(T0, [backedOff('agy', 'cli-unavailable')])),
      );
      await store.load();
      await jest.advanceTimersByTimeAsync(10 * 60_000);
      expect(rpc.call).toHaveBeenCalledTimes(1);
    });

    it('clears the pending reload on destroy', async () => {
      rpc.call.mockResolvedValue(
        answer(snapshot(T0, [backedOff('kimi', 'cli-backoff', T0 + 10_000)])),
      );
      await store.load();
      TestBed.resetTestingModule();
      await jest.advanceTimersByTimeAsync(60_000);
      expect(rpc.call).toHaveBeenCalledTimes(1);
    });
  });

  describe('load', () => {
    it('automatically retries a cold roster after detection missed its deadline', async () => {
      const partial = {
        ...snapshot(T0, [owner('claude')]),
        discoveryIncomplete: true,
      };
      const complete = snapshot(T0 + 1, [owner('claude'), owner('codex')]);
      rpc.call
        .mockResolvedValueOnce(rpcSuccess(partial) as RpcResult<never>)
        .mockResolvedValueOnce(rpcSuccess(complete) as RpcResult<never>);

      await store.load();
      expect(store.ownerByKey('codex')).toBeNull();
      await jest.advanceTimersByTimeAsync(1_000);
      expect(store.ownerByKey('codex')).not.toBeNull();
      expect(rpc.call).toHaveBeenCalledTimes(2);
    });

    it('calls provider:getPlanLimits with a surface scope and exposes the result', async () => {
      const result = snapshot(T0, [owner('anthropic#account:a', 42)], {
        s1: { ownerKey: 'anthropic#account:a', modelScope: 'opus' },
      });
      rpc.call.mockResolvedValue(rpcSuccess(result) as RpcResult<never>);

      await surface().update({ sessionIds: ['s1'], ownerKeys: ['run-owner'] });

      expect(rpc.call).toHaveBeenCalledWith('provider:getPlanLimits', {
        sessionIds: ['s1'],
        ownerKeys: ['run-owner'],
      });
      expect(store.snapshot()).toBe(result);
      expect(store.ownerByKey('anthropic#account:a')?.windows[0].used).toEqual({
        kind: 'percent',
        percent: 42,
      });
      expect(store.sessionOwner('s1')).toEqual({
        ownerKey: 'anthropic#account:a',
        modelScope: 'opus',
      });
      expect(store.sessionOwner('missing')).toBeNull();
      expect(store.loading()).toBe(false);
    });

    it('names only the provider while no surface is registered (dashboard alone)', async () => {
      rpc.call.mockResolvedValue(
        rpcSuccess(snapshot(T0, [])) as RpcResult<never>,
      );

      await store.load({ providerId: 'openai-codex' });

      expect(rpc.call).toHaveBeenCalledWith('provider:getPlanLimits', {
        providerId: 'openai-codex',
      });
    });

    it('keeps the latest provider and sends refresh only when asked', async () => {
      rpc.call.mockResolvedValue(
        rpcSuccess(snapshot(T0, [])) as RpcResult<never>,
      );
      const pane = surface();

      await pane.update({ sessionIds: ['s1'], ownerKeys: ['k1'] });
      await store.load({ providerId: 'openai-codex', refresh: true });
      await pane.update({ sessionIds: ['s2'], ownerKeys: [] });

      expect(sentScopes()).toEqual([
        { sessionIds: ['s1'], ownerKeys: ['k1'] },
        {
          sessionIds: ['s1'],
          ownerKeys: ['k1'],
          providerId: 'openai-codex',
          refresh: true,
        },
        { sessionIds: ['s2'], ownerKeys: [], providerId: 'openai-codex' },
      ]);
    });

    it('coalesces overlapping scope updates into one trailing load', async () => {
      const first = deferred<RpcResult<never>>();
      const second = deferred<RpcResult<never>>();
      rpc.call
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise);
      const pane = surface();

      const older = pane.update({ sessionIds: ['old'], ownerKeys: [] });
      const newer = pane.update({ sessionIds: ['new'], ownerKeys: [] });

      first.resolve();
      await older;
      expect(rpc.call).toHaveBeenCalledTimes(2);
      second.resolve(
        rpcSuccess(snapshot(T0 + 20, [owner('new-owner')])) as RpcResult<never>,
      );
      await newer;
      expect(store.ownerByKey('old-owner')).toBeNull();
      expect(store.ownerByKey('new-owner')).not.toBeNull();
      expect(store.loading()).toBe(false);
    });

    it('stays loading until the newest load settles', async () => {
      const first = deferred<RpcResult<never>>();
      const second = deferred<RpcResult<never>>();
      rpc.call
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise);

      const older = store.load();
      const newer = store.load();
      expect(rpc.call).toHaveBeenCalledTimes(1);
      first.resolve(rpcSuccess(snapshot(T0, [])) as RpcResult<never>);
      await older;
      expect(store.loading()).toBe(true);
      expect(rpc.call).toHaveBeenCalledTimes(2);

      second.resolve(rpcSuccess(snapshot(T0, [])) as RpcResult<never>);
      await newer;
      expect(store.loading()).toBe(false);
    });

    it('sets an empty placeholder on a first-read RPC error — unavailable, never zero, never browser-clocked', async () => {
      rpc.call.mockResolvedValue(rpcError('boom') as RpcResult<never>);

      await store.load();

      expect(store.snapshot()).toEqual({
        generatedAt: 0,
        owners: [],
        sessionOwners: {},
      });
      expect(store.loadError()).toBe(true);
    });

    it('keeps the last valid snapshot on a later RPC error and flags loadError', async () => {
      const good = snapshot(T0, [owner('a', 10)]);
      rpc.call.mockResolvedValue(rpcSuccess(good) as RpcResult<never>);
      await store.load();
      expect(store.loadError()).toBe(false);
      rpc.call.mockResolvedValue(rpcError('boom') as RpcResult<never>);

      await store.load();

      expect(store.snapshot()).toBe(good);
      expect(store.loadError()).toBe(true);

      rpc.call.mockResolvedValue(rpcSuccess(good) as RpcResult<never>);
      await store.load();
      expect(store.loadError()).toBe(false);
    });

    it('keeps the failure when an older pushed snapshot is ignored', async () => {
      const held = snapshot(T0 + 20, [owner('a', 10)]);
      rpc.call.mockResolvedValue(rpcSuccess(held) as RpcResult<never>);
      await store.load();
      rpc.call.mockResolvedValue(rpcError('boom') as RpcResult<never>);
      await store.load();
      expect(store.loadError()).toBe(true);

      const older = snapshot(T0 + 10, [owner('a', 99)]);
      store.handleMessage({
        type: MESSAGE_TYPES.PLAN_LIMITS_CHANGED,
        payload: older,
      });
      expect(store.snapshot()).toBe(held);
      expect(store.loadError()).toBe(true);

      const newer = snapshot(T0 + 30, [owner('a', 20)]);
      store.handleMessage({
        type: MESSAGE_TYPES.PLAN_LIMITS_CHANGED,
        payload: newer,
      });
      expect(store.snapshot()?.generatedAt).toBe(T0 + 30);
      expect(store.loadError()).toBe(false);
    });

    it('lets any host snapshot replace the failure placeholder', async () => {
      jest.setSystemTime(T0 + 60_000); // browser clock ahead of the host
      rpc.call.mockResolvedValue(rpcError('boom') as RpcResult<never>);
      await store.load();

      const pushed = snapshot(T0, [owner('host')]);
      store.handleMessage({
        type: MESSAGE_TYPES.PLAN_LIMITS_CHANGED,
        payload: pushed,
      });

      expect(store.snapshot()).toBe(pushed);
      expect(store.loadError()).toBe(false);
    });

    it('sets an empty snapshot when the call throws, logging only the error name', async () => {
      rpc.call.mockRejectedValue(new TypeError('secret-ish detail'));

      await store.load();

      expect(store.snapshot()?.owners).toEqual([]);
      expect(store.loadError()).toBe(true);
      expect(store.loading()).toBe(false);
      expect(consoleWarn).toHaveBeenCalledWith(
        expect.stringContaining('provider:getPlanLimits failed'),
        'TypeError',
      );
    });

    it('sets an empty snapshot when the RPC result is malformed', async () => {
      rpc.call.mockResolvedValue(
        rpcSuccess({ generatedAt: 'later', owners: [] }) as RpcResult<never>,
      );

      await store.load();

      expect(store.snapshot()?.owners).toEqual([]);
      expect(consoleWarn).toHaveBeenCalled();
    });
  });

  describe('surface scopes (grid panes)', () => {
    beforeEach(() => {
      rpc.call.mockImplementation(async (_method, params) => {
        // The host answers exactly what it was asked: one owner per session.
        const sessionIds = (params as { sessionIds?: string[] }).sessionIds;
        const sessionOwners: PlanLimitsSnapshot['sessionOwners'] = {};
        for (const id of sessionIds ?? []) {
          sessionOwners[id] = { ownerKey: `owner-${id}`, modelScope: null };
        }
        return rpcSuccess(
          snapshot(Date.now(), [], sessionOwners),
        ) as RpcResult<never>;
      });
    });

    it('keeps both panes` sessions and owners after interleaved loads', async () => {
      const paneA = surface();
      const paneB = surface();

      await paneA.update({ sessionIds: ['sA'], ownerKeys: ['kA'] });
      await paneB.update({ sessionIds: ['sB'], ownerKeys: ['kB'] });
      await paneA.update({ sessionIds: ['sA'], ownerKeys: ['kA', 'kA2'] });

      expect(sentScopes().at(-1)).toEqual({
        sessionIds: ['sA', 'sB'],
        ownerKeys: ['kA', 'kA2', 'kB'],
      });
      expect(store.sessionOwner('sA')?.ownerKey).toBe('owner-sA');
      expect(store.sessionOwner('sB')?.ownerKey).toBe('owner-sB');
    });

    it('sends each id once when two panes show the same session', async () => {
      await surface().update({ sessionIds: ['s1'], ownerKeys: ['k'] });
      await surface().update({ sessionIds: ['s1'], ownerKeys: ['k'] });

      expect(sentScopes().at(-1)).toEqual({
        sessionIds: ['s1'],
        ownerKeys: ['k'],
      });
    });

    it('a pane with no session does not erase another pane`s scope', async () => {
      await surface().update({ sessionIds: ['sA'], ownerKeys: ['kA'] });
      await surface().update({ sessionIds: [], ownerKeys: [] });

      expect(sentScopes().at(-1)).toEqual({
        sessionIds: ['sA'],
        ownerKeys: ['kA'],
      });
      expect(store.sessionOwner('sA')?.ownerKey).toBe('owner-sA');
    });

    it('a dashboard provider load keeps every chat scope', async () => {
      await surface().update({ sessionIds: ['sA'], ownerKeys: ['kA'] });
      await surface().update({ sessionIds: ['sB'], ownerKeys: [] });

      await store.load({ providerId: 'openai-codex' });

      expect(sentScopes().at(-1)).toEqual({
        providerId: 'openai-codex',
        sessionIds: ['sA', 'sB'],
        ownerKeys: ['kA'],
      });
      expect(store.sessionOwner('sA')).not.toBeNull();
      expect(store.sessionOwner('sB')).not.toBeNull();
    });

    it('drops a released pane`s ids from the next load, without reloading', async () => {
      const paneA = surface();
      const paneB = surface();
      await paneA.update({ sessionIds: ['sA'], ownerKeys: ['kA'] });
      await paneB.update({ sessionIds: ['sB'], ownerKeys: ['kB'] });
      const calls = rpc.call.mock.calls.length;

      paneB.release();
      expect(rpc.call.mock.calls.length).toBe(calls);
      await store.load();

      expect(sentScopes().at(-1)).toEqual({
        sessionIds: ['sA'],
        ownerKeys: ['kA'],
      });
    });

    it('releases a pane`s scope when its DestroyRef is destroyed', async () => {
      const paneA = surface();
      const paneB = surfaceWithInjector();
      await paneA.update({ sessionIds: ['sA'], ownerKeys: [] });
      await paneB.handle.update({ sessionIds: ['sB'], ownerKeys: [] });

      paneB.injector.destroy();
      await store.load();

      expect(sentScopes().at(-1)).toEqual({
        sessionIds: ['sA'],
        ownerKeys: [],
      });
    });

    it('ignores an update after release (no load, no re-registration)', async () => {
      const pane = surface();
      pane.release();

      await pane.update({ sessionIds: ['late'], ownerKeys: [] });

      expect(rpc.call).not.toHaveBeenCalled();
      await store.load();
      expect(sentScopes().at(-1)).toEqual({});
    });

    it('gives each pane a distinct, stable id', () => {
      const paneA = surface();
      const paneB = surface();

      expect(paneA.id).not.toBe(paneB.id);
      expect(paneA.id).toBe(paneA.id);
    });
  });

  describe('planLimits:changed push', () => {
    it('replaces the snapshot with the pushed one', async () => {
      rpc.call.mockResolvedValue(
        rpcSuccess(snapshot(T0, [owner('a', 10)])) as RpcResult<never>,
      );
      await store.load();

      const pushed = snapshot(T0 + 1000, [owner('b', 95)], {
        s1: { ownerKey: 'b', modelScope: null },
      });
      store.handleMessage({
        type: MESSAGE_TYPES.PLAN_LIMITS_CHANGED,
        payload: pushed,
      });

      expect(store.snapshot()).toBe(pushed);
      expect(store.ownerByKey('a')).toBeNull();
      expect(store.ownerByKey('b')?.windows[0].used).toEqual({
        kind: 'percent',
        percent: 95,
      });
      expect(store.sessionOwner('s1')).toEqual({
        ownerKey: 'b',
        modelScope: null,
      });
    });

    it('keeps newer pushed allowances and owner/window data when a slower pull returns an older snapshot', async () => {
      const pending = deferred<RpcResult<never>>();
      rpc.call.mockReturnValueOnce(pending.promise);
      const loading = store.load();

      const pushedOwner: PlanLimitOwnerSnapshot = {
        ...owner('pushed', 40),
        allowances: [
          {
            bucketId: 'active',
            label: 'Plan',
            credits: { balance: '12.50', hasCredits: true, unlimited: false },
            individual: { limit: '100', used: '25', remainingPercent: 75 },
          },
        ],
      };
      const pushed = snapshot(T0 + 2000, [pushedOwner], {
        s1: { ownerKey: 'pushed', modelScope: null },
      });
      store.handleMessage({
        type: MESSAGE_TYPES.PLAN_LIMITS_CHANGED,
        payload: pushed,
      });
      pending.resolve(
        rpcSuccess(
          snapshot(T0 + 1000, [owner('pulled', 5)], {
            s1: { ownerKey: 'pulled', modelScope: null },
          }),
        ) as RpcResult<never>,
      );
      await loading;

      expect(store.snapshot()).toBe(pushed);
      expect(store.ownerByKey('pushed')?.allowances).toEqual(
        pushedOwner.allowances,
      );
      expect(store.ownerByKey('pushed')?.windows[0].used).toEqual({
        kind: 'percent',
        percent: 40,
      });
      expect(store.ownerByKey('pulled')).toBeNull();
      expect(store.sessionOwner('s1')?.ownerKey).toBe('pushed');
    });

    it.each([
      ['an RPC error', () => rpcError('boom') as RpcResult<never>],
      [
        'a malformed result',
        () => rpcSuccess({ generatedAt: 'x' }) as RpcResult<never>,
      ],
    ])(
      'keeps a pushed snapshot when the earlier in-flight pull fails (%s)',
      async (_label, failure) => {
        const pending = deferred<RpcResult<never>>();
        rpc.call.mockReturnValueOnce(pending.promise);
        const loading = store.load();

        const pushed = snapshot(T0 + 2000, [owner('pushed', 30)]);
        store.handleMessage({
          type: MESSAGE_TYPES.PLAN_LIMITS_CHANGED,
          payload: pushed,
        });
        pending.resolve(failure());
        await loading;

        expect(store.snapshot()).toBe(pushed);
        expect(store.ownerByKey('pushed')).not.toBeNull();
        expect(store.loadError()).toBe(true);
      },
    );

    it('keeps a pushed snapshot when the earlier in-flight pull throws', async () => {
      let reject!: (error: unknown) => void;
      rpc.call.mockReturnValueOnce(
        new Promise<RpcResult<never>>((_resolve, r) => (reject = r)),
      );
      const loading = store.load();

      const pushed = snapshot(T0 + 2000, [owner('pushed')]);
      store.handleMessage({
        type: MESSAGE_TYPES.PLAN_LIMITS_CHANGED,
        payload: pushed,
      });
      reject(new Error('transport'));
      await loading;

      expect(store.snapshot()).toBe(pushed);
    });

    it.each([
      ['null', null],
      ['missing owners', { generatedAt: T0, sessionOwners: {} }],
      [
        'owner without a key',
        {
          generatedAt: T0,
          owners: [{ ...owner('a'), owner: { providerId: 'x' } }],
          sessionOwners: {},
        },
      ],
      [
        'window without observedAt',
        {
          generatedAt: T0,
          owners: [{ ...owner('a'), windows: [{ key: 'weekly' }] }],
          sessionOwners: {},
        },
      ],
      [
        'session owner with a numeric key',
        {
          generatedAt: T0,
          owners: [],
          sessionOwners: { s1: { ownerKey: 7, modelScope: null } },
        },
      ],
    ])('ignores and logs a malformed payload (%s)', (_label, payload) => {
      const good = snapshot(T0, [owner('a', 10)]);
      store.handleMessage({
        type: MESSAGE_TYPES.PLAN_LIMITS_CHANGED,
        payload: good,
      });
      consoleWarn.mockClear();

      store.handleMessage({ type: MESSAGE_TYPES.PLAN_LIMITS_CHANGED, payload });

      expect(store.snapshot()).toBe(good);
      expect(consoleWarn).toHaveBeenCalledWith(
        expect.stringContaining('malformed planLimits:changed'),
      );
    });

    it('keeps a resolved session owner when a newer snapshot reports it unresolved or omits it', () => {
      const push = (payload: PlanLimitsSnapshot) =>
        store.handleMessage({
          type: MESSAGE_TYPES.PLAN_LIMITS_CHANGED,
          payload,
        });
      push(
        snapshot(T0, [owner('a', 10)], {
          s1: { ownerKey: 'a', modelScope: 'opus' },
        }),
      );
      // Switching to s2: the host lists s2 unresolved and no longer s1.
      push(
        snapshot(T0 + 1000, [owner('a', 12)], {
          s2: { ownerKey: null, modelScope: null },
        }),
      );
      expect(store.sessionOwner('s1')).toEqual({
        ownerKey: 'a',
        modelScope: 'opus',
      });
      push(
        snapshot(T0 + 2000, [owner('a', 12)], {
          s1: { ownerKey: null, modelScope: null },
        }),
      );
      expect(store.sessionOwner('s1')?.ownerKey).toBe('a');

      // A different resolved owner from the host still wins.
      push(
        snapshot(T0 + 3000, [owner('b', 1)], {
          s1: { ownerKey: 'b', modelScope: null },
        }),
      );
      expect(store.sessionOwner('s1')?.ownerKey).toBe('b');
    });

    it('keeps an owner window whose reset passed when a newer snapshot drops it', () => {
      const withWeekly = (base: PlanLimitOwnerSnapshot, fiveHour: boolean) => ({
        ...base,
        windows: [
          ...(fiveHour ? [{ ...base.windows[0], resetsAt: T0 + 500 }] : []),
          {
            key: 'weekly' as const,
            kind: 'weekly' as const,
            label: 'Weekly',
            observedAt: T0,
            resetsAt: T0 + 86_400_000,
          },
        ],
      });
      store.handleMessage({
        type: MESSAGE_TYPES.PLAN_LIMITS_CHANGED,
        payload: snapshot(T0, [withWeekly(owner('a', 40), true)]),
      });
      // The host ledger forgot the 5-hour window at its reset.
      store.handleMessage({
        type: MESSAGE_TYPES.PLAN_LIMITS_CHANGED,
        payload: snapshot(T0 + 1000, [withWeekly(owner('a'), false)]),
      });

      const keys = store.ownerByKey('a')?.windows.map((w) => w.key);
      expect(keys).toEqual(['weekly', 'five_hour']);
      expect(
        store.ownerByKey('a')?.windows.find((w) => w.key === 'five_hour')
          ?.resetsAt,
      ).toBe(T0 + 500);
    });

    it('does not carry a window that has not reset, or into a non-readable owner', () => {
      const live = {
        ...owner('a', 40),
        windows: [{ ...owner('a', 40).windows[0], resetsAt: T0 + 60_000 }],
      };
      store.handleMessage({
        type: MESSAGE_TYPES.PLAN_LIMITS_CHANGED,
        payload: snapshot(T0, [live]),
      });
      store.handleMessage({
        type: MESSAGE_TYPES.PLAN_LIMITS_CHANGED,
        payload: snapshot(T0 + 1000, [{ ...owner('a'), windows: [] }]),
      });
      expect(store.ownerByKey('a')?.windows).toEqual([]);

      const expired = {
        ...owner('a', 40),
        windows: [{ ...owner('a', 40).windows[0], resetsAt: T0 + 1500 }],
      };
      store.handleMessage({
        type: MESSAGE_TYPES.PLAN_LIMITS_CHANGED,
        payload: snapshot(T0 + 1200, [expired]),
      });
      store.handleMessage({
        type: MESSAGE_TYPES.PLAN_LIMITS_CHANGED,
        payload: snapshot(T0 + 2000, [
          { ...owner('a'), status: 'unsupported-auth', windows: [] },
        ]),
      });
      expect(store.ownerByKey('a')?.windows).toEqual([]);
    });

    it('preserves an unknown used value as absent, never 0', () => {
      store.handleMessage({
        type: MESSAGE_TYPES.PLAN_LIMITS_CHANGED,
        payload: snapshot(T0, [owner('a')]),
      });

      expect(store.ownerByKey('a')?.windows[0].used).toBeUndefined();
    });
  });

  describe('shared clock', () => {
    it('keeps the coarse clock for scope-less readers after the last surface closes', async () => {
      rpc.call.mockResolvedValue(
        rpcSuccess(snapshot(T0, [])) as RpcResult<never>,
      );
      const first = surfaceWithInjector();
      const second = surfaceWithInjector();
      await first.handle.update({ sessionIds: [], ownerKeys: [] });
      expect(jest.getTimerCount()).toBe(1);
      first.handle.release();
      expect(jest.getTimerCount()).toBe(1);
      second.handle.release();
      expect(jest.getTimerCount()).toBe(1);
      jest.advanceTimersByTime(PLAN_LIMITS_CLOCK_TICK_MS);
      expect(store.now()).toBe(T0 + PLAN_LIMITS_CLOCK_TICK_MS);
      first.injector.destroy();
      second.injector.destroy();
      expect(jest.getTimerCount()).toBe(1);
    });
    it('does not tick before the first load', () => {
      jest.advanceTimersByTime(PLAN_LIMITS_CLOCK_TICK_MS * 3);
      expect(store.now()).toBe(T0);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('starts ONE 30 s interval on the first load and advances now()', async () => {
      rpc.call.mockResolvedValue(
        rpcSuccess(snapshot(T0, [])) as RpcResult<never>,
      );
      await store.load();
      await store.load();
      await store.load();

      expect(jest.getTimerCount()).toBe(1);
      jest.advanceTimersByTime(PLAN_LIMITS_CLOCK_TICK_MS);
      expect(store.now()).toBe(T0 + PLAN_LIMITS_CLOCK_TICK_MS);
    });

    it('clears the interval when the injector is destroyed', async () => {
      rpc.call.mockResolvedValue(
        rpcSuccess(snapshot(T0, [])) as RpcResult<never>,
      );
      await store.load();
      expect(jest.getTimerCount()).toBe(1);

      TestBed.resetTestingModule();

      expect(jest.getTimerCount()).toBe(0);
    });
  });
});
