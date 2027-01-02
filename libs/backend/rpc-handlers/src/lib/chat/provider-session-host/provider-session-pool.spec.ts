import 'reflect-metadata';
import {
  createFlatStreamProjector,
  type ProviderSession,
  type ProviderSessionEvent,
  type ProviderSessionOpenRequest,
} from '@ptah-extension/provider-session-contracts';
import type { FlatStreamEventUnion } from '@ptah-extension/shared';

import type { CustomAcpOpen } from './custom-acp-agents-port';
import { ProviderLiveHistory } from './provider-live-history';
import {
  PROVIDER_SESSION_CLOSE_TIMEOUT_MS,
  PROVIDER_SESSION_HISTORY_TIMEOUT_MS,
  PROVIDER_SESSION_IDLE_CLOSE_MS,
  PROVIDER_SESSION_SWEEP_INTERVAL_MS,
  ProviderSessionHistoryError,
  ProviderSessionPool,
  type ProviderSessionPoolDeps,
  type ProviderSessionPoolOpenContext,
  type ProviderSessionPoolRequest,
} from './provider-session-pool';

const PROFILE = 'antigravity';

interface FakeSession extends ProviderSession {
  running: boolean;
  pid: number | undefined;
  close: jest.Mock<Promise<void>, []>;
}

function fakeSession(
  id: string,
  replay: ProviderSessionEvent[] = [],
): FakeSession {
  const session = {
    nativeSessionId: id,
    processGeneration: 1,
    restoredContext: replay.length > 0,
    replay,
    running: false,
    pid: undefined as number | undefined,
    capabilities: () => ({
      steer: false,
      interrupt: true,
      setModel: true,
      setMode: true,
      images: false,
      resume: true,
      load: true,
      modes: [],
    }),
    listModels: async () => [],
    events: async function* () {
      yield* [];
    },
    prompt: async () => ({ turnId: 't' }),
    interrupt: async () => true,
    setModel: async () => ({}) as never,
    setEffort: async () => ({}) as never,
    setPermission: async () => ({}) as never,
    isTurnRunning: () => session.running,
    getPid: () => session.pid,
    close: jest.fn(async () => undefined),
  };
  return session as FakeSession;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let nextPid = 100;

/** The pool's per-open credential subject of a session id (`<id>#<n>`). */
const subjectOf = (sessionId: string) =>
  expect.stringMatching(new RegExp(`^${sessionId}#[0-9]+$`));

function harness(
  options: {
    load?: boolean;
    profile?: 'copilot' | 'grok' | 'kimi' | 'opencode';
  } = {},
) {
  const opened: {
    request: ProviderSessionOpenRequest;
    signal?: AbortSignal;
  }[] = [];
  const sessions: FakeSession[] = [];
  /** Set to hold the next open until the spec settles it. */
  const pending: Deferred<FakeSession>[] = [];
  const open = jest.fn(
    async (request: ProviderSessionOpenRequest, signal?: AbortSignal) => {
      opened.push({ request, signal });
      const gate = pending.shift();
      if (gate) return gate.promise;
      const session = fakeSession(
        request.attach?.nativeSessionId ?? `native-${opened.length}`,
      );
      session.pid = nextPid++;
      sessions.push(session);
      return session;
    },
  );
  const credentials = {
    issue: jest.fn((_binding: unknown, subject: string) => `token-${subject}`),
    revokeSubject: jest.fn(),
  };
  const pidLedger = { record: jest.fn(), remove: jest.fn() };
  const logger = { debug: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const invalidateCommands = jest.fn();
  const antigravityTemplates = jest.fn(() => ({
    scanForDispatch: jest.fn(),
    read: jest.fn(),
  }));
  const pool = new ProviderSessionPool({
    invalidateCommands,
    antigravityTemplates,
    runtimeFor: (profile) =>
      profile === (options.profile ?? PROFILE)
        ? { runtime: { open }, load: options.load ?? true }
        : undefined,
    credentials,
    pidLedger,
    logger: logger as never,
  });
  const contexts: ProviderSessionPoolOpenContext[] = [];
  const request = (
    nativeSessionId?: string,
  ): Exclude<ProviderSessionPoolRequest, { profile: 'pi' }> => ({
    profile: options.profile ?? PROFILE,
    workspaceRoot: 'D:/work',
    ...(nativeSessionId ? { nativeSessionId } : {}),
    build: (context) => {
      contexts.push(context);
      return {
        profile: options.profile ?? PROFILE,
        binaryPath: 'fake-provider',
        policy: { permission: 'ask', cwd: 'D:/work' },
        mcp: [],
        ...(context.attach ? { attach: context.attach } : {}),
        approvals: { request: async () => 'decline' },
        baseEnv: {},
        consumer: 'chat',
        runId: 'test-chat',
      };
    },
  });
  return {
    invalidateCommands,
    antigravityTemplates,
    pool,
    open,
    opened,
    sessions,
    pending,
    credentials,
    pidLedger,
    logger,
    request,
    contexts,
  };
}

const replayEvents = (sessionId: string): ProviderSessionEvent[] => [
  {
    contextId: 'c',
    processGeneration: 1,
    sessionId,
    turnId: `${sessionId}:replay:1`,
    sequence: 1,
    replayed: true,
    type: 'userText',
    itemId: 'u1',
    text: 'hello',
  },
  {
    contextId: 'c',
    processGeneration: 1,
    sessionId,
    turnId: `${sessionId}:replay:1`,
    sequence: 2,
    replayed: true,
    type: 'textDelta',
    itemId: 'a1',
    delta: 'OK',
  },
];

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('ProviderSessionPool acquire', () => {
  it('retires stale keys, revokes their credentials and resumes the same native session', async () => {
    const h = harness();
    const api = { ...h.request(), providerId: 'gemini-api', keyRevision: 0 };
    const old = await h.pool.acquire('old', api);
    const current = await h.pool.acquire('current', { ...api, keyRevision: 1 });
    await h.pool.retireStaleKeys('gemini-api', 1);
    expect(old.close).toHaveBeenCalledTimes(1);
    expect(h.credentials.revokeSubject).toHaveBeenCalledWith(subjectOf('old'));
    expect(h.logger.debug).toHaveBeenCalledWith('Closing provider session.', {
      profile: PROFILE,
      reason: 'key-changed',
    });
    expect(current.close).not.toHaveBeenCalled();
    await h.pool.acquire('old', {
      ...h.request(old.nativeSessionId),
      providerId: 'gemini-api',
      keyRevision: 1,
    });
    expect(h.contexts[2].attach).toMatchObject({
      method: 'load',
      nativeSessionId: old.nativeSessionId,
    });
    await h.pool.dispose();
    await h.pool.retireStaleKeys('gemini-api', undefined);
    expect(h.credentials.revokeSubject).toHaveBeenCalledTimes(3);
  });

  it('leaves other providers and unversioned entries alone', async () => {
    const h = harness();
    const api = { ...h.request(), providerId: 'gemini-api' };
    const cli = await h.pool.acquire('cli', {
      ...api,
      providerId: 'antigravity-cli',
    });
    const other = await h.pool.acquire('other', {
      ...api,
      providerId: 'other',
      keyRevision: 0,
    });
    const unversioned = await h.pool.acquire('legacy', api);
    await h.pool.retireStaleKeys('gemini-api', 1);
    for (const session of [cli, other, unversioned])
      expect(session.close).not.toHaveBeenCalled();
    await h.pool.dispose();
  });

  it('waits for a running turn and retires it on the first free sweep', async () => {
    const h = harness();
    await h.pool.acquire('busy', {
      ...h.request(),
      providerId: 'gemini-api',
      keyRevision: 0,
    });
    const session = h.sessions[0];
    session.running = true;
    await h.pool.retireStaleKeys('gemini-api', undefined);
    await jest.advanceTimersByTimeAsync(PROVIDER_SESSION_SWEEP_INTERVAL_MS);
    expect(session.close).not.toHaveBeenCalled();
    session.running = false;
    await jest.advanceTimersByTimeAsync(PROVIDER_SESSION_SWEEP_INTERVAL_MS);
    expect(session.close).toHaveBeenCalledTimes(1);
    expect(h.logger.debug).toHaveBeenCalledWith('Closing provider session.', {
      profile: PROFILE,
      reason: 'key-changed',
    });
    await h.pool.dispose();
  });

  it('isolates warm opens by connection and launch revision without a native id', async () => {
    const h = harness();
    const cli = { ...h.request(), providerId: 'antigravity-cli' };
    const api = { ...cli, providerId: 'gemini-api', keyRevision: 0 };
    const first = await h.pool.acquire('s1', cli);
    const second = await h.pool.acquire('s1', api);
    expect(first.close).toHaveBeenCalled();
    expect(await h.pool.acquire('s1', api)).toBe(second);
    h.sessions[1].running = true;
    await expect(h.pool.acquire('s1', cli)).rejects.toMatchObject({
      code: 'unavailable',
    });
    h.sessions[1].running = false;
    expect(await h.pool.acquire('s1', { ...api, keyRevision: 1 })).not.toBe(
      second,
    );
    expect(second.close).toHaveBeenCalled();
    await h.pool.dispose();
  });

  it('keeps a live Antigravity entry when only the workspace root case differs on Windows', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      const h = harness();
      const first = await h.pool.acquire('s1', {
        ...h.request(),
        workspaceRoot: '/Work/Repo',
      });
      h.sessions[0].running = true;
      await expect(
        h.pool.acquire('s1', { ...h.request(), workspaceRoot: '/work/repo/' }),
      ).resolves.toBe(first);
      h.sessions[0].running = false;
      expect(first.close).not.toHaveBeenCalled();
      expect(h.open).toHaveBeenCalledTimes(1);
      await h.pool.dispose();
    } finally {
      if (platform) Object.defineProperty(process, 'platform', platform);
    }
  });

  it('invalidates loaded history and resumed sessions after a revision change', async () => {
    const h = harness();
    const api = {
      ...h.request('native-old'),
      providerId: 'gemini-api',
      keyRevision: 0,
    };
    await h.pool.acquireForHistory('s1', api);
    const replaced = { ...api, keyRevision: 1 };
    await h.pool.acquireForHistory('s1', replaced);
    expect(h.sessions[0].close).toHaveBeenCalled();
    expect(await h.pool.acquire('s1', replaced)).toBe(h.sessions[1]);
    await h.pool.acquire('s1', { ...api, keyRevision: 2 });
    expect(h.sessions[1].close).toHaveBeenCalled();
    expect(h.contexts.map((c) => c.attach?.method)).toEqual([
      'load',
      'load',
      'load',
    ]);
    await h.pool.dispose();
  });

  it('opens once, reuses the live entry, mints the Codex-shaped credential and records the pid', async () => {
    const h = harness();
    const first = await h.pool.acquire('s1', h.request());
    const again = await h.pool.acquire('s1', h.request());

    expect(again).toBe(first);
    expect(h.open).toHaveBeenCalledTimes(1);
    expect(h.contexts[0]).toEqual({
      mcpToken: 'token-s1#1',
      attach: undefined,
    });
    expect(h.credentials.issue).toHaveBeenCalledWith(
      {
        kind: 'session',
        sessionId: 's1',
        workspaceRoot: 'D:/work',
        capability: 'privileged',
      },
      subjectOf('s1'),
      7 * 24 * 60 * 60 * 1000,
    );
    expect(h.pidLedger.record).toHaveBeenCalledTimes(1);
    expect(h.pidLedger.record).toHaveBeenCalledWith({
      pid: h.sessions[0].pid,
      profile: PROFILE,
      startedAt: expect.any(Number),
    });
    await h.pool.dispose();
  });

  it('holds a session only while it is the live entry of its id', async () => {
    const h = harness();
    const session = await h.pool.acquire('s1', h.request());
    expect(h.pool.holds('s1', session)).toBe(true);
    expect(h.pool.holds('other', session)).toBe(false);
    await h.pool.release('s1', 'tab-closed');
    expect(h.pool.holds('s1', session)).toBe(false);
    await h.pool.dispose();
  });

  it('uses resume with onFailure error when load is unavailable', async () => {
    const h = harness({ load: false });
    await h.pool.acquire('s1', h.request('native-old'));
    expect(h.contexts[0].attach).toEqual({
      nativeSessionId: 'native-old',
      method: 'resume',
      onFailure: 'error',
    });
    await h.pool.dispose();
  });

  it('serialises concurrent acquires of one id into one open', async () => {
    const h = harness();
    const gate = deferred<FakeSession>();
    h.pending.push(gate);
    const a = h.pool.acquire('s1', h.request());
    const b = h.pool.acquire('s1', h.request());
    await jest.advanceTimersByTimeAsync(0);
    expect(h.open).toHaveBeenCalledTimes(1);
    const session = fakeSession('n');
    gate.resolve(session);
    await expect(a).resolves.toBe(session);
    await expect(b).resolves.toBe(session);
    expect(h.open).toHaveBeenCalledTimes(1);
    await h.pool.dispose();
  });

  it('refuses an unbound profile as unavailable', async () => {
    const h = harness();
    await expect(
      h.pool.acquire('s1', { ...h.request(), profile: 'kimi' }),
    ).rejects.toMatchObject({ code: 'unavailable' });
    expect(h.open).not.toHaveBeenCalled();
  });

  it('releases the mutex and leaves no entry when the open fails, and revokes the credential', async () => {
    const h = harness();
    const gate = deferred<FakeSession>();
    h.pending.push(gate);
    const failed = h.pool.acquire('s1', h.request());
    await jest.advanceTimersByTimeAsync(0);
    gate.reject(new Error('spawn failed'));
    await expect(failed).rejects.toThrow('spawn failed');
    expect(h.credentials.revokeSubject).toHaveBeenCalledWith(subjectOf('s1'));
    expect(h.pidLedger.record).not.toHaveBeenCalled();

    const session = await h.pool.acquire('s1', h.request());
    expect(session).toBe(h.sessions[0]);
    expect(h.open).toHaveBeenCalledTimes(2);
    await h.pool.dispose();
  });
});

describe('send-first native attach', () => {
  it.each(['copilot', 'grok', 'kimi', 'opencode'] as const)(
    'loads native history for an idle fresh %s entry instead of substituting a journal',
    async (profile) => {
      const h = harness({ profile });
      const first = await h.pool.acquire('s', h.request());
      await first.prompt({ text: 'sent' });
      const replay = fakeSession('native-1', replayEvents('native-1'));
      h.open.mockResolvedValueOnce(replay);
      const { events } = await h.pool.acquireForHistory(
        's',
        h.request('native-1'),
      );
      expect(h.contexts[1]?.attach?.method).toBe('load');
      expect(
        events.some(
          (row) => row.eventType === 'text_delta' && row.delta === 'hello',
        ),
      ).toBe(true);
      await h.pool.dispose();
    },
  );

  it.each(['rejection', 'late success'])(
    'refuses fallback without a confirmed exit after %s',
    async (mode) => {
      const h = harness();
      const exit = deferred<void>();
      h.open.mockImplementationOnce(async (request) => {
        request.onSpawn?.({ pid: 201, exited: exit.promise });
        if (mode === 'rejection') throw new Error('termination failed');
        await new Promise((resolve) => setTimeout(resolve, 20_001));
        return fakeSession('native');
      });
      const rejected = jest.fn();
      const send = h.pool.acquire('s', h.request('native')).catch(rejected);
      await jest.advanceTimersByTimeAsync(
        (mode === 'rejection' ? 0 : 20_001) + PROVIDER_SESSION_CLOSE_TIMEOUT_MS,
      );
      expect(rejected).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'unavailable' }),
      );
      await send;
      expect(h.open).toHaveBeenCalledTimes(1);
      expect(h.pidLedger.remove).not.toHaveBeenCalled();
      expect(h.credentials.revokeSubject).toHaveBeenCalledTimes(1);
      exit.resolve();
      await h.pool.acquire('s', h.request());
      expect(h.pidLedger.remove).toHaveBeenCalledWith(201);
      await h.pool.dispose();
    },
  );

  it.each(['copilot', 'grok', 'kimi', 'opencode'] as const)(
    'keeps resume for %s even with load support',
    async (profile) => {
      const h = harness({ profile });
      await h.pool.acquire('s', h.request('native'));
      expect(h.contexts[0].attach?.method).toBe('resume');
      await h.pool.acquireForHistory('s', h.request('native'));
      expect(h.contexts[1]?.attach?.method).toBe('load');
      await h.pool.dispose();
    },
  );

  it('waits for exit, uses fresh resources and sends once on resume', async () => {
    const h = harness();
    const exit = deferred<void>();
    const resumed = fakeSession('native');
    resumed.pid = 202;
    const prompt = jest.spyOn(resumed, 'prompt');
    h.open
      .mockImplementationOnce(async (request) => {
        request.onSpawn?.({ pid: 201, exited: exit.promise });
        throw new Error('private error');
      })
      .mockResolvedValueOnce(resumed);
    const request = {
      ...h.request('native'),
      providerId: 'gemini-api',
      keyRevision: 1,
    };
    const send = h.pool
      .acquire('s', request)
      .then((session) => session.prompt({ text: 'only once' }));
    const result = expect(send).resolves.toEqual({ turnId: 't' });
    await jest.advanceTimersByTimeAsync(0);
    expect(h.open).toHaveBeenCalledTimes(1);
    expect(prompt).not.toHaveBeenCalled();
    exit.resolve();
    await result;
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(h.open.mock.calls[0][0]).toMatchObject({ waitForProcessExit: true });
    expect(h.contexts.map((c) => c.attach)).toEqual(
      ['load', 'resume'].map((method) => ({
        method,
        nativeSessionId: 'native',
        onFailure: 'error',
      })),
    );
    expect(h.contexts.map((c) => c.mcpToken)).toEqual([
      'token-s#1',
      'token-s#2',
    ]);
    expect(h.credentials.revokeSubject.mock.calls).toEqual([['s#1']]);
    expect(h.pidLedger.record.mock.calls.map(([row]) => row.pid)).toEqual([
      201, 202,
    ]);
    expect(h.pidLedger.remove.mock.calls).toEqual([[201]]);
    expect(h.logger.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(h.logger.warn.mock.calls)).not.toMatch(
      /private error|only once|D:\/work/,
    );
    await h.pool.acquire('b', h.request());
    await h.pool.acquire('c', h.request());
    expect(h.pool.holds('s', resumed)).toBe(true);
    await h.pool.dispose();
    expect(h.credentials.revokeSubject).toHaveBeenCalledWith('s#2');
    expect(h.pidLedger.remove).toHaveBeenCalledWith(202);
  });

  it('aborts load at 20 seconds and closes a late session before resume', async () => {
    const h = harness();
    const pending = deferred<FakeSession>();
    h.pending.push(pending);
    const late = fakeSession('native');
    const closed = deferred<void>();
    late.close.mockReturnValueOnce(closed.promise);
    const send = h.pool.acquire('s', h.request('native'));
    await jest.advanceTimersByTimeAsync(19999);
    expect(h.opened[0].signal?.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(h.opened[0].signal?.aborted).toBe(true);
    pending.resolve(late);
    await jest.advanceTimersByTimeAsync(0);
    expect(late.close).toHaveBeenCalledTimes(1);
    expect(h.open).toHaveBeenCalledTimes(1);
    closed.resolve();
    expect(await send).toBe(h.sessions[0]);
    expect(h.contexts[1].attach?.method).toBe('resume');
    await h.pool.dispose();
  });

  it.each(['auth-required', 'cancelled'])(
    'handles a runtime %s rejection during timeout cleanup',
    async (code) => {
      const h = harness();
      const pending = deferred<FakeSession>();
      h.pending.push(pending);
      const send = h.pool.acquire('s', h.request('native'));
      await jest.advanceTimersByTimeAsync(20_000);
      const failure = Object.assign(new Error('setup stopped'), { code });
      pending.reject(failure);
      if (code === 'auth-required') {
        await expect(send).rejects.toBe(failure);
        expect(h.open).toHaveBeenCalledTimes(1);
      } else {
        await send;
        expect(h.contexts[1].attach?.method).toBe('resume');
      }
      await h.pool.dispose();
    },
  );

  it('adopts the draft menu only on new chats', async () => {
    const h = harness();
    await h.pool.acquire('new', h.request());
    await h.pool.acquire('attached', h.request('native'));
    expect(h.antigravityTemplates.mock.calls).toEqual([
      [
        { workspaceRoot: 'D:/work', providerId: undefined, sessionId: 'new' },
        true,
      ],
      [
        {
          workspaceRoot: 'D:/work',
          providerId: undefined,
          sessionId: 'attached',
        },
        false,
      ],
    ]);
    await h.pool.dispose();
  });

  it.each(['gemini-api', 'antigravity-cli'])(
    'scopes installed commands and detaches on release for %s',
    async (providerId) => {
      const h = harness();
      const off = jest.fn();
      let notify: () => void = () => {
        throw new Error('missing subscription');
      };
      const live = Object.assign(fakeSession('native'), {
        getAvailableCommands: () => [],
        onCommandsUpdated: (listener: () => void) => {
          notify = listener;
          return off;
        },
      });
      if (providerId === 'gemini-api')
        h.open.mockRejectedValueOnce(new Error('load failed'));
      h.open.mockResolvedValueOnce(live);
      const scope = {
        sessionId: 'chat',
        providerId,
        profile: PROFILE,
        workspaceRoot: 'D:/work',
      } as const;
      await h.pool.acquire('chat', { ...h.request('native'), providerId });
      expect(h.antigravityTemplates).toHaveBeenCalledTimes(
        providerId === 'gemini-api' ? 2 : 1,
      );
      expect(h.pool.peekAvailableCommands(scope)).toEqual([]);
      expect(
        h.pool.peekAvailableCommands({ ...scope, workspaceRoot: 'other' }),
      ).toBeUndefined();
      expect(
        h.pool.peekAvailableCommands({ ...scope, sessionId: 'other' }),
      ).toBeUndefined();
      expect(h.invalidateCommands.mock.calls).toEqual([
        [{ sessionId: 'chat', providerId }],
      ]);
      notify();
      await h.pool.release('chat', 'tab-closed');
      notify();
      expect(h.invalidateCommands).toHaveBeenCalledTimes(3);
      expect(off).toHaveBeenCalledTimes(1);
    },
  );
  it('marks the missing prefix while running and loads it when idle', async () => {
    const h = harness();
    h.open.mockRejectedValueOnce(new Error('load failed'));
    const request = h.request('native');
    const session = await h.pool.acquire('s', request);
    h.sessions[0].running = true;
    await session.prompt({ text: 'new' });
    const snapshot = await h.pool.acquireForHistory('s', request);
    expect(snapshot.events[0].messageId).toBe('provider-history-gap:s');
    expect(
      snapshot.events
        .filter((e) => e.eventType === 'text_delta')
        .map((e) => e.delta),
    ).toEqual(['… [Provider history truncated]', 'new']);
    expect(session.close).not.toHaveBeenCalled();
    h.sessions[0].running = false;
    h.open.mockResolvedValueOnce(fakeSession('native', replayEvents('native')));
    const loaded = await h.pool.acquireForHistory('s', request);
    expect(session.close).toHaveBeenCalledTimes(1);
    expect(h.contexts.map((c) => c.attach?.method)).toEqual([
      'load',
      'resume',
      'load',
    ]);
    expect(
      loaded.events
        .filter((e) => e.eventType === 'text_delta')
        .map((e) => e.delta),
    ).toEqual(['hello', 'OK']);
    await h.pool.dispose();
  });

  it('stops after a failed resume', async () => {
    const h = harness();
    h.open
      .mockRejectedValueOnce(new Error('load failed'))
      .mockRejectedValueOnce(new Error('resume failed'));
    await expect(h.pool.acquire('s', h.request('native'))).rejects.toThrow(
      'resume failed',
    );
    expect(h.open).toHaveBeenCalledTimes(2);
    expect(h.credentials.revokeSubject).toHaveBeenCalledTimes(2);
  });

  it.each(['caller', 'dispose', 'revision', 'connection'])(
    'does not retry after %s changes',
    async (cause) => {
      const h = harness();
      const gate = deferred<FakeSession>();
      h.pending.push(gate);
      const controller = new AbortController();
      let current = true;
      const request = {
        ...h.request('native'),
        providerId: 'gemini-api',
        keyRevision: 1,
        assertCurrent: () => {
          if (!current) throw new Error('stale');
        },
      };
      const send = h.pool.acquire('s', request, controller.signal);
      const rejected = expect(send).rejects.toThrow();
      await jest.advanceTimersByTimeAsync(0);
      if (cause === 'caller') controller.abort();
      if (cause === 'dispose') await h.pool.dispose();
      if (cause === 'revision') current = false;
      if (cause === 'connection') request.providerId = 'antigravity-cli';
      gate.reject(new Error('load failed'));
      await rejected;
      expect(h.open).toHaveBeenCalledTimes(1);
      expect(h.credentials.revokeSubject).toHaveBeenCalledTimes(1);
      await h.pool.dispose();
    },
  );

  it.each([
    ['auth-required', 'rejected'],
    ['request-failed', 'Gemini API authentication unavailable. Retry.'],
    [
      'protocol-unsupported',
      'This agent does not advertise gemini-api-key authentication.',
    ],
    ['binary-missing', 'missing'],
    [
      'resume-failed',
      'could not resume native: Antigravity is not signed in: login',
    ],
  ])('does not retry %s', async (code, message) => {
    const h = harness();
    const failure = Object.assign(new Error(message), { code });
    h.open.mockRejectedValueOnce(failure);
    await expect(h.pool.acquire('s', h.request('native'))).rejects.toBe(
      failure,
    );
    expect(h.open).toHaveBeenCalledTimes(1);
  });

  it('does not retry a missing CLI at build time', async () => {
    const h = harness();
    const build = jest.fn(() => {
      throw new Error('missing CLI');
    });
    await expect(
      h.pool.acquire('s', { ...h.request('native'), build }),
    ).rejects.toThrow('missing CLI');
    expect(build).toHaveBeenCalledTimes(1);
    expect(h.open).not.toHaveBeenCalled();
  });
});

describe('ProviderSessionPool cap', () => {
  it('evicts the least recently used idle entry on overflow', async () => {
    const h = harness();
    await h.pool.acquire('a', h.request());
    await h.pool.acquire('b', h.request());
    await h.pool.acquire('c', h.request());
    await h.pool.acquire('a', h.request()); // touch: b is now the LRU

    await h.pool.acquire('d', h.request());
    const [a, b, c] = h.sessions;
    expect(b.close).toHaveBeenCalledTimes(1);
    expect(a.close).not.toHaveBeenCalled();
    expect(c.close).not.toHaveBeenCalled();
    expect(h.credentials.revokeSubject).toHaveBeenCalledWith(subjectOf('b'));
    expect(h.pidLedger.remove).toHaveBeenCalledWith(b.pid);
    await h.pool.dispose();
  });

  it('skips a busy LRU entry and refuses with limit when every entry is busy', async () => {
    const h = harness();
    await h.pool.acquire('a', h.request());
    await h.pool.acquire('b', h.request());
    await h.pool.acquire('c', h.request());
    h.sessions[0].running = true;
    await h.pool.acquire('d', h.request());
    expect(h.sessions[0].close).not.toHaveBeenCalled();
    expect(h.sessions[1].close).toHaveBeenCalledTimes(1);

    for (const session of h.sessions) session.running = true;
    await expect(h.pool.acquire('e', h.request())).rejects.toMatchObject({
      name: 'ProviderSessionChatAdapterError',
      code: 'limit',
    });
    expect(h.open).toHaveBeenCalledTimes(4);
    for (const session of h.sessions) session.running = false;
    await h.pool.dispose();
  });
});

describe('ProviderSessionPool idle close', () => {
  it('closes an entry idle for 10 minutes on the 60 s sweep and keeps a running one', async () => {
    const h = harness();
    await h.pool.acquire('idle', h.request());
    await h.pool.acquire('busy', h.request());
    h.sessions[1].running = true;

    await jest.advanceTimersByTimeAsync(
      PROVIDER_SESSION_IDLE_CLOSE_MS - PROVIDER_SESSION_SWEEP_INTERVAL_MS,
    );
    expect(h.sessions[0].close).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(PROVIDER_SESSION_SWEEP_INTERVAL_MS);
    expect(h.sessions[0].close).toHaveBeenCalledTimes(1);
    expect(h.sessions[1].close).not.toHaveBeenCalled();
    expect(h.credentials.revokeSubject).toHaveBeenCalledWith(subjectOf('idle'));
    expect(jest.getTimerCount()).toBe(1);

    // The next send re-opens by native id.
    await h.pool.acquire('idle', h.request('native-1'));
    expect(h.open).toHaveBeenCalledTimes(3);
    h.sessions[1].running = false;
    await h.pool.dispose();
  });

  it('each turn acquire resets the idle clock (S-2)', async () => {
    const h = harness();
    await h.pool.acquire('chat', h.request());
    await jest.advanceTimersByTimeAsync(
      PROVIDER_SESSION_IDLE_CLOSE_MS - PROVIDER_SESSION_SWEEP_INTERVAL_MS,
    );
    // The adapter acquires through the pool before every turn.
    await h.pool.acquire('chat', h.request());
    await jest.advanceTimersByTimeAsync(2 * PROVIDER_SESSION_SWEEP_INTERVAL_MS);
    expect(h.sessions[0].close).not.toHaveBeenCalled();
    expect(h.open).toHaveBeenCalledTimes(1);
    await h.pool.dispose();
  });

  it('a slow idle close revokes only its own credential, never the reopened one (S-3)', async () => {
    const h = harness();
    await h.pool.acquire('idle', h.request());
    const closing = deferred<void>();
    h.sessions[0].close.mockReturnValue(closing.promise);
    await jest.advanceTimersByTimeAsync(PROVIDER_SESSION_IDLE_CLOSE_MS);
    expect(h.sessions[0].close).toHaveBeenCalledTimes(1);

    // A send arrives while the old process is still closing.
    await h.pool.acquire('idle', h.request('native-1'));
    const [oldSubject, newSubject] = h.credentials.issue.mock.calls.map(
      ([, subject]) => subject,
    );
    expect(newSubject).not.toBe(oldSubject);
    closing.resolve();
    await jest.advanceTimersByTimeAsync(0);
    expect(h.credentials.revokeSubject).toHaveBeenCalledWith(oldSubject);
    expect(h.credentials.revokeSubject).not.toHaveBeenCalledWith(newSubject);
    await h.pool.dispose();
    expect(h.credentials.revokeSubject).toHaveBeenCalledWith(newSubject);
  });

  it('runs one sweep timer per pool and releases it when the pool empties or disposes', async () => {
    const h = harness();
    await h.pool.acquire('a', h.request());
    await h.pool.acquire('b', h.request());
    expect(jest.getTimerCount()).toBe(1);
    await h.pool.release('a', 'tab-closed');
    expect(jest.getTimerCount()).toBe(1);
    await h.pool.dispose();
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('ProviderSessionPool history', () => {
  it('opens with load, projects the replay and adopts the session for the next send', async () => {
    const h = harness();
    const replayed = fakeSession('native-old', replayEvents('native-old'));
    const gate = deferred<FakeSession>();
    h.pending.push(gate);
    gate.resolve(replayed);

    const history = await h.pool.acquireForHistory(
      's1',
      h.request('native-old'),
    );
    expect(h.contexts[0].attach).toEqual({
      nativeSessionId: 'native-old',
      method: 'load',
      onFailure: 'error',
    });
    expect(history.events.length).toBeGreaterThan(0);
    expect(history.events.every((event) => event.source === 'history')).toBe(
      true,
    );
    expect(history.events.map((event) => event.eventType)).toContain(
      'text_delta',
    );

    await expect(h.pool.acquire('s1', h.request('native-old'))).resolves.toBe(
      replayed,
    );
    // A second read of a load-opened entry returns the stored replay without a spawn.
    const again = await h.pool.acquireForHistory('s1', h.request('native-old'));
    expect(again.events.length).toBe(history.events.length);
    expect(h.open).toHaveBeenCalledTimes(1);
    await h.pool.dispose();
  });

  it('reopens an adopted history entry whose open options differ, revoking only the old credential', async () => {
    const h = harness();
    const keyed = (key: string): ProviderSessionPoolRequest => ({
      ...h.request('native-old'),
      openOptionsKey: key,
    });
    await h.pool.acquireForHistory('s1', keyed('ptah-only'));
    const loaded = h.sessions[0];
    const oldSubject = h.credentials.issue.mock.calls[0]?.[1];

    const sent = await h.pool.acquire('s1', keyed('ptah+user-servers'));

    expect(sent).not.toBe(loaded);
    expect(loaded.close).toHaveBeenCalledTimes(1);
    expect(h.contexts[1].attach).toEqual({
      nativeSessionId: 'native-old',
      method: 'load',
      onFailure: 'error',
    });
    const newSubject = h.credentials.issue.mock.calls[1]?.[1];
    expect(h.credentials.revokeSubject).toHaveBeenCalledWith(oldSubject);
    expect(h.credentials.revokeSubject).not.toHaveBeenCalledWith(newSubject);
    // Same options again: the reopened process is reused.
    await expect(
      h.pool.acquire('s1', keyed('ptah+user-servers')),
    ).resolves.toBe(sent);
    expect(h.open).toHaveBeenCalledTimes(2);
    await h.pool.dispose();
  });

  it('keeps an adopted entry when the options match, a turn runs, or no native id can resume', async () => {
    const h = harness();
    const keyed = (
      key: string,
      native?: string,
    ): ProviderSessionPoolRequest => ({
      ...h.request(native),
      openOptionsKey: key,
    });
    await h.pool.acquireForHistory('s1', keyed('k', 'native-old'));
    const loaded = h.sessions[0];
    await expect(h.pool.acquire('s1', keyed('k', 'native-old'))).resolves.toBe(
      loaded,
    );
    loaded.running = true;
    await expect(
      h.pool.acquire('s1', keyed('other', 'native-old')),
    ).resolves.toBe(loaded);
    loaded.running = false;
    await expect(h.pool.acquire('s1', keyed('other'))).resolves.toBe(loaded);
    expect(h.open).toHaveBeenCalledTimes(1);
    await h.pool.dispose();
  });

  it('returns history-unavailable without load support or a native id, without an open', async () => {
    const h = harness({ load: false });
    await expect(
      h.pool.acquireForHistory('s1', h.request('native-old')),
    ).rejects.toEqual(new ProviderSessionHistoryError('history-unavailable'));
    const g = harness();
    await expect(
      g.pool.acquireForHistory('s1', g.request()),
    ).rejects.toMatchObject({
      reason: 'history-unavailable',
    });
    expect(h.open).not.toHaveBeenCalled();
    expect(g.open).not.toHaveBeenCalled();
  });

  it('reads a running first turn without closing or interrupting the process', async () => {
    const h = harness();
    const session = fakeSession('native');
    session.running = true;
    session.interrupt = jest.fn();
    session.events = async function* () {
      yield {
        contextId: 'c',
        processGeneration: 1,
        turnId: 't',
        sequence: 1,
        type: 'textDelta',
        itemId: 'answer',
        delta: 'partial',
      };
    };
    const gate = deferred<FakeSession>();
    h.pending.push(gate);
    gate.resolve(session);
    const live = await h.pool.acquire('s1', h.request());
    await live.prompt({ text: 'question', clientMessageId: 'client' });
    await jest.advanceTimersByTimeAsync(0);
    const history = await h.pool.acquireForHistory('s1', h.request('native'));
    expect(
      history.events
        .filter((e) => e.eventType === 'text_delta')
        .map((e) => e.delta),
    ).toEqual(['question', 'partial']);
    expect(history.events[0]).toMatchObject({
      id: 'provider-session-user:s1:t',
      messageId: 'client',
    });
    expect(history.events.at(-1)).toMatchObject({
      id: 't:1:1:text',
      sessionId: 's1',
    });
    expect(h.pool.holds('s1', live)).toBe(true);
    expect(session.close).not.toHaveBeenCalled();
    expect(session.interrupt).not.toHaveBeenCalled();
    expect(h.open).toHaveBeenCalledTimes(1);
    await h.pool.dispose();
  });

  it.each(['send', 'history'])(
    'keeps the replay and every subsequent prompt and reply after a %s open',
    async (first) => {
      const h = harness();
      const session = fakeSession('native-old', replayEvents('native-old'));
      const gate = deferred<FakeSession>();
      h.pending.push(gate);
      gate.resolve(session);
      let n = 0;
      session.prompt = async () => ({ turnId: 't' + ++n });
      session.events = async function* () {
        const base = { contextId: 'c', processGeneration: 1, turnId: 't' + n };
        yield {
          ...base,
          sequence: 1,
          type: 'textDelta',
          itemId: 'answer',
          delta: 'answer' + n,
        };
        if (n === 1)
          yield {
            ...base,
            sequence: 2,
            type: 'terminal',
            status: 'completed',
            disposition: 'reusable',
          };
      };
      const request = h.request('native-old');
      if (first === 'history') await h.pool.acquireForHistory('s1', request);
      const live = await h.pool.acquire('s1', request);
      expect(h.contexts[0].attach?.method).toBe('load');
      await live.prompt({ text: 'one' });
      await jest.advanceTimersByTimeAsync(0);
      const before = await h.pool.acquireForHistory('s1', request);
      session.running = true;
      await live.prompt({ text: 'two' });
      await jest.advanceTimersByTimeAsync(0);
      const after = await h.pool.acquireForHistory('s1', request);
      const textOf = (snapshot: typeof after) =>
        snapshot.events
          .filter((e) => e.eventType === 'text_delta')
          .map((e) => e.delta);
      expect(textOf(before)).toEqual(['hello', 'OK', 'one', 'answer1']);
      expect(textOf(after)).toEqual([...textOf(before), 'two', 'answer2']);
      expect(
        after.events.some(
          (event) => event.messageId === 'provider-history-gap:s1',
        ),
      ).toBe(false);
      expect(after.events.every((e) => e.sessionId === 's1')).toBe(true);
      expect(session.close).not.toHaveBeenCalled();
      expect(h.open).toHaveBeenCalledTimes(1);
      await h.pool.dispose();
    },
  );

  it('marks evicted turns once between native replay and the still-open reply on every read', async () => {
    const h = harness();
    const session = fakeSession('native-old', replayEvents('native-old'));
    const gate = deferred<FakeSession>();
    h.pending.push(gate);
    gate.resolve(session);
    let n = 0;
    session.prompt = async () => ({ turnId: 't' + ++n });
    session.events = async function* () {
      const base = { contextId: 'c', processGeneration: 1, turnId: 't' + n };
      yield {
        ...base,
        sequence: 1,
        type: 'textDelta',
        itemId: 'answer',
        delta: 'x'.repeat(n < 3 ? 800_000 : 1_250_000),
      };
      if (n < 3)
        yield {
          ...base,
          sequence: 2,
          type: 'terminal',
          status: 'completed',
          disposition: 'reusable',
        };
    };
    const request = h.request('native-old');
    const prefix = await h.pool.acquireForHistory('s1', request);
    const live = await h.pool.acquire('s1', request);
    for (const text of ['first', 'second', 'third']) {
      await live.prompt({ text });
      await jest.advanceTimersByTimeAsync(10);
    }
    session.running = true;
    const { events } = await h.pool.acquireForHistory('s1', request);
    const messageId = 'provider-history-gap:s1';
    const marker = events.filter((event) => event.messageId === messageId);
    expect(marker).toHaveLength(3);
    expect(events.slice(0, prefix.events.length).map((e) => e.id)).toEqual(
      prefix.events.map((e) => e.id),
    );
    expect(
      events.slice(prefix.events.length, prefix.events.length + 3),
    ).toEqual(marker);
    expect(marker).toMatchObject([
      { eventType: 'message_start', role: 'assistant' },
      {
        eventType: 'text_delta',
        blockIndex: 0,
        delta: '… [Provider history truncated]',
      },
      { eventType: 'message_complete' },
    ]);
    expect(new Set(marker.map((e) => e.id)).size).toBe(3);
    const firstRetained = events[prefix.events.length + 3];
    expect(firstRetained.id).toBe('provider-session-user:s1:t3');
    for (const row of marker) {
      expect(row).toMatchObject({ source: 'history', sessionId: 's1' });
      expect(row.id.startsWith(messageId + ':')).toBe(true);
      expect(row.timestamp).toBeLessThanOrEqual(firstRetained.timestamp);
    }
    expect(events.at(-1)?.id).toBe('t3:1:1:text');
    await jest.advanceTimersByTimeAsync(100);
    const again = await h.pool.acquireForHistory('s1', request);
    expect(
      again.events.filter((event) => event.messageId === messageId),
    ).toEqual(marker);
    expect(again.events.at(-1)?.eventType).toBe('text_delta');
    await h.pool.dispose();
  });

  it.each([
    { text: 'accepted' },
    {
      text: '/compact',
      userTypedSlash: true as const,
      preparedSlash: {
        kind: 'template' as const,
        resolvedSnapshotVersion: 1,
        dispatchText: 'expanded body',
      },
    },
  ])(
    'records only the admitted original $text and releases subscriptions on refusal and terminal',
    async (accepted) => {
      const h = harness();
      const session = fakeSession('native');
      const signals: AbortSignal[] = [];
      session.events = function (signal) {
        signals.push(signal);
        return (async function* (): AsyncGenerator<ProviderSessionEvent> {
          yield {
            contextId: 'c',
            processGeneration: 1,
            turnId: 't',
            sequence: 1,
            type: 'terminal',
            status: 'completed',
            disposition: 'reusable',
          };
        })();
      };
      session.prompt = async ({ text }) => {
        if (text === 'denied') throw new Error('refused');
        return { turnId: 't' };
      };
      const gate = deferred<FakeSession>();
      h.pending.push(gate);
      gate.resolve(session);
      const live = await h.pool.acquire('s1', h.request());
      await expect(
        live.prompt({ ...accepted, text: 'denied' }),
      ).rejects.toThrow('refused');
      expect(signals[0].aborted).toBe(true);
      await live.prompt(accepted);
      await jest.advanceTimersByTimeAsync(0);
      expect(signals[1].aborted).toBe(true);
      const history = await h.pool.acquireForHistory('s1', h.request('native'));
      expect(
        history.events
          .filter((e) => e.eventType === 'text_delta')
          .map((e) => e.delta),
      ).toEqual([accepted.text]);
      await h.pool.dispose();
    },
  );

  it.each(['tail', 'warning', 'idle'])(
    'handles row overflow: %s',
    async (check) => {
      const h = harness();
      const session = fakeSession('native');
      session.running = true;
      session.events = async function* () {
        for (let sequence = 1; sequence <= 5010; sequence++)
          yield {
            contextId: 'c',
            processGeneration: 1,
            turnId: 't',
            sequence,
            type: 'textDelta',
            itemId: 'answer',
            delta: 'private' + sequence,
          };
      };
      h.open.mockResolvedValueOnce(session);
      const live = await h.pool.acquire('s1', h.request());
      await live.prompt({ text: 'secret' });
      await jest.advanceTimersByTimeAsync(0);
      const read = () => h.pool.acquireForHistory('s1', h.request('native'));
      const { events } = await read();
      if (check === 'tail') {
        expect(events[3]).toMatchObject({
          eventType: 'message_start',
          role: 'user',
          id: 'provider-session-user:s1:t',
        });
        expect(events[6]).toMatchObject({
          eventType: 'message_start',
          role: 'assistant',
        });
        expect(events.at(-1)).toMatchObject({
          delta: 'private5010',
          id: 't:1:5010:text',
        });
        expect(
          events.some(
            (row) =>
              row.eventType === 'message_start' && row.role === 'assistant',
          ),
        ).toBe(true);
        expect(
          events.some(
            (row) => row.eventType === 'text_delta' && row.delta === 'private1',
          ),
        ).toBe(false);
        expect(events.length).toBeLessThanOrEqual(5003);
      } else if (check === 'warning') {
        await read();
        expect(h.logger.warn.mock.calls).toEqual([
          ['Provider live history truncated.'],
        ]);
      } else {
        session.running = false;
        await read();
        expect(h.contexts[1]?.attach?.method).toBe('load');
      }
      await h.pool.dispose();
    },
  );

  it('retains both anchors and the newest delta across the character limit', async () => {
    const h = harness();
    const session = fakeSession('native');
    session.running = true;
    session.events = async function* () {
      const base = {
        contextId: 'c',
        processGeneration: 1,
        turnId: 't',
        type: 'textDelta' as const,
        itemId: 'answer',
      };
      yield { ...base, sequence: 1, delta: 'old'.repeat(500_000) };
      yield { ...base, sequence: 2, delta: 'new'.repeat(200_000) };
    };
    h.open.mockResolvedValueOnce(session);
    const live = await h.pool.acquire('s1', h.request());
    await live.prompt({ text: 'go' });
    await jest.advanceTimersByTimeAsync(0);
    const { events } = await h.pool.acquireForHistory(
      's1',
      h.request('native'),
    );
    expect(events.slice(3).map((row) => row.id)).toEqual([
      'provider-session-user:s1:t',
      'provider-session-user:s1:t:text',
      'provider-session-user:s1:t:complete',
      't:1:1:start',
      't:1:2:text',
    ]);
    await h.pool.dispose();
  });

  it('bounds retained tool inputs and oversized output, preserving the terminal', async () => {
    const h = harness();
    const session = fakeSession('native');
    session.events = async function* () {
      const base = { contextId: 'c', processGeneration: 1, turnId: 't' };
      yield {
        ...base,
        sequence: 1,
        type: 'toolStarted',
        toolId: 'task',
        toolName: 'Task',
        isTaskTool: true,
        input: { prompt: 'x'.repeat(20000) },
      };
      yield {
        ...base,
        sequence: 2,
        type: 'textDelta',
        itemId: 'answer',
        delta: 'y'.repeat(2_000_001),
      };
      yield {
        ...base,
        sequence: 3,
        type: 'textDelta',
        itemId: 'answer',
        delta: 'newest',
      };
      yield {
        ...base,
        sequence: 4,
        type: 'textDelta',
        itemId: 'answer',
        delta: 'tail',
      };
      yield {
        ...base,
        sequence: 5,
        type: 'terminal',
        status: 'completed',
        disposition: 'reusable',
      };
    };
    session.running = true;
    const gate = deferred<FakeSession>();
    h.pending.push(gate);
    gate.resolve(session);
    const live = await h.pool.acquire('s1', h.request());
    await live.prompt({ text: 'go' });
    await jest.advanceTimersByTimeAsync(0);
    const { events } = await h.pool.acquireForHistory(
      's1',
      h.request('native'),
    );
    expect(JSON.stringify(events)).toContain('history truncated');
    expect(events.at(-2)).toMatchObject({ delta: 'tail' });
    expect(JSON.stringify(events).length).toBeLessThan(10000);
    expect(events.at(-1)?.eventType).toBe('message_complete');
    await h.pool.dispose();
  });

  it('keeps a shortened tool input out of the visible notice, and reloads it when idle', async () => {
    const h = harness();
    const session = fakeSession('native');
    session.running = true;
    session.events = async function* () {
      const base = { contextId: 'c', processGeneration: 1, turnId: 't' };
      yield {
        ...base,
        sequence: 1,
        type: 'toolStarted',
        toolId: 'write',
        toolName: 'Write',
        isTaskTool: false,
        input: { content: 'x'.repeat(20000) },
      };
      yield {
        ...base,
        sequence: 2,
        type: 'terminal',
        status: 'completed',
        disposition: 'reusable',
      };
    };
    h.open.mockResolvedValueOnce(session);
    const live = await h.pool.acquire('s1', h.request());
    await live.prompt({ text: 'go' });
    await jest.advanceTimersByTimeAsync(0);
    const { events } = await h.pool.acquireForHistory(
      's1',
      h.request('native'),
    );
    expect(JSON.stringify(events)).not.toContain('history truncated');
    expect(h.logger.warn).not.toHaveBeenCalled();
    session.running = false;
    await h.pool.acquireForHistory('s1', h.request('native'));
    expect(h.contexts[1]?.attach?.method).toBe('load');
    await h.pool.dispose();
  });

  it('B4a replaces incomplete local steer groups with native rows without retained identities', async () => {
    const h = harness();
    const session = fakeSession('native');
    session.running = true;
    session.events = async function* () {
      const base = { contextId: 'c', processGeneration: 1, turnId: 't' };
      yield {
        ...base,
        sequence: 1,
        type: 'steerInjected',
        clientMessageId: 's1',
        text: 'same',
        attachments: [{ kind: 'image' }],
      };
      yield {
        ...base,
        sequence: 2,
        type: 'steerInjected',
        clientMessageId: 's2',
        text: 'same',
      };
      yield {
        ...base,
        sequence: 3,
        type: 'toolStarted',
        toolId: 'write',
        toolName: 'Write',
        input: { content: 'x'.repeat(20000) },
      };
      yield {
        ...base,
        sequence: 4,
        type: 'terminal',
        status: 'failed',
        disposition: 'reusable',
      };
    };
    h.open.mockResolvedValueOnce(session);
    const live = await h.pool.acquire('s1', h.request());
    await live.prompt({ text: 'go' });
    await jest.advanceTimersByTimeAsync(0);
    const local = await h.pool.acquireForHistory('s1', h.request('native'));
    expect(
      local.events
        .filter(
          (row) => row.eventType === 'message_start' && row.role === 'user',
        )
        .map((row) => row.messageId),
    ).toEqual(expect.arrayContaining(['s1', 's2']));
    session.running = false;
    const native = fakeSession('native', [
      {
        contextId: 'c',
        processGeneration: 2,
        sequence: 1,
        replayed: true,
        type: 'userText',
        itemId: 'merged',
        text: 'same\nsame',
      },
    ]);
    h.open.mockResolvedValueOnce(native);
    const reloaded = await h.pool.acquireForHistory('s1', h.request('native'));
    expect(h.contexts[1]?.attach?.method).toBe('load');
    expect(
      reloaded.events.some(
        (row) => row.messageId === 's1' || row.messageId === 's2',
      ),
    ).toBe(false);
    expect(
      reloaded.events.filter(
        (row) => row.eventType === 'message_start' && row.role === 'user',
      ),
    ).toHaveLength(1);
    await h.pool.dispose();
  });

  it('times out after 90 s, aborts the open and closes the late process', async () => {
    const h = harness();
    const gate = deferred<FakeSession>();
    h.pending.push(gate);
    const read = h.pool.acquireForHistory('s1', h.request('native-old'));
    const assertion = expect(read).rejects.toMatchObject({ reason: 'timeout' });
    await jest.advanceTimersByTimeAsync(PROVIDER_SESSION_HISTORY_TIMEOUT_MS);
    await assertion;
    expect(h.opened[0].signal?.aborted).toBe(true);
    expect(h.credentials.revokeSubject).toHaveBeenCalledWith(subjectOf('s1'));

    const late = fakeSession('native-old');
    gate.resolve(late);
    await jest.advanceTimersByTimeAsync(0);
    expect(late.close).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('ProviderSessionPool close paths', () => {
  it.each([
    'tab-closed',
    'session-ended',
    'broken',
    'reset',
    'deleted',
    'crashed',
  ] as const)(
    'release(%s) closes, removes the pid and revokes the credential',
    async (reason) => {
      const h = harness();
      await h.pool.acquire('s1', h.request());
      await h.pool.release('s1', reason);
      expect(h.sessions[0].close).toHaveBeenCalledTimes(1);
      expect(h.pidLedger.remove).toHaveBeenCalledWith(h.sessions[0].pid);
      expect(h.credentials.revokeSubject).toHaveBeenCalledWith(subjectOf('s1'));
      await h.pool.release('s1', reason);
      expect(h.sessions[0].close).toHaveBeenCalledTimes(1);
    },
  );

  it('releaseAll closes every entry and keeps the pool usable', async () => {
    const h = harness();
    await h.pool.acquire('a', h.request());
    await h.pool.acquire('b', h.request());
    await h.pool.releaseAll();
    expect(
      h.credentials.revokeSubject.mock.calls
        .map(([id]) => id.split('#')[0])
        .sort(),
    ).toEqual(['a', 'b']);
    await h.pool.acquire('a', h.request());
    expect(h.open).toHaveBeenCalledTimes(3);
    await h.pool.dispose();
  });

  it('dispose bounds a hung close at 5 s, still revokes, and refuses later acquires', async () => {
    const h = harness();
    await h.pool.acquire('hung', h.request());
    await h.pool.acquire('broken', h.request());
    h.sessions[0].close.mockReturnValue(new Promise(() => undefined));
    h.sessions[1].close.mockRejectedValue(new Error('close failed'));

    const disposing = h.pool.dispose();
    await jest.advanceTimersByTimeAsync(PROVIDER_SESSION_CLOSE_TIMEOUT_MS);
    await disposing;
    expect(h.credentials.revokeSubject).toHaveBeenCalledWith(subjectOf('hung'));
    expect(h.credentials.revokeSubject).toHaveBeenCalledWith(
      subjectOf('broken'),
    );
    expect(h.logger.error).toHaveBeenCalledWith(
      'Provider-session close failed.',
      expect.any(Error),
    );
    // Neither exit is confirmed: both rows stay for the next start's sweep (S1).
    expect(h.pidLedger.remove).not.toHaveBeenCalled();
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('stays in the ledger'),
      expect.objectContaining({ reason: 'shutdown' }),
    );
    expect(jest.getTimerCount()).toBe(0);

    await expect(h.pool.acquire('x', h.request())).rejects.toMatchObject({
      code: 'unavailable',
    });
    await expect(
      h.pool.acquireForHistory('x', h.request('n')),
    ).rejects.toMatchObject({
      reason: 'history-unavailable',
    });
  });

  it('opens without a token when the credential port throws', async () => {
    const h = harness();
    h.credentials.issue.mockImplementation(() => {
      throw new Error('registry down');
    });
    await h.pool.acquire('s1', h.request());
    expect(h.contexts[0].mcpToken).toBeUndefined();
    expect(h.logger.warn).toHaveBeenCalled();
    await h.pool.dispose();
  });

  it('refuses a main-chat process when its requested Ptah attachment was omitted', async () => {
    const h = harness();
    h.credentials.issue.mockImplementation(() => {
      throw new Error('registry down');
    });
    await expect(
      h.pool.acquire('s1', {
        ...h.request(),
        requirePtahMcp: true,
      }),
    ).rejects.toMatchObject({
      code: 'unavailable',
      operation: 'mcp-attachment',
    });
    expect(h.open).not.toHaveBeenCalled();
    expect(h.credentials.revokeSubject).toHaveBeenCalledWith(subjectOf('s1'));
    await h.pool.dispose();
  });

  it('reopens a tool-less history process before a strict main-chat send', async () => {
    const h = harness();
    const base = h.request('native-old');
    const request: ProviderSessionPoolRequest = {
      ...base,
      ptahMcp: true,
      openOptionsKey: 'same-options',
      build: async (context) => ({
        ...(await base.build(context)),
        mcp: context.mcpToken
          ? [{ name: 'ptah', url: 'http://localhost/mcp', headers: [] }]
          : [],
      }),
    };
    h.credentials.issue.mockImplementationOnce(() => {
      throw new Error('registry temporarily down');
    });
    await h.pool.acquireForHistory('s1', request);
    const live = await h.pool.acquire('s1', {
      ...request,
      requirePtahMcp: true,
    });
    expect(h.opened).toHaveLength(2);
    expect(h.opened[0].request.mcp).toHaveLength(0);
    expect(h.opened[1].request.mcp).toHaveLength(1);
    expect(h.sessions[0].close).toHaveBeenCalled();
    expect(h.pool.holds('s1', live)).toBe(true);
    await h.pool.dispose();
  });
});

describe('ProviderSessionPool pid ledger', () => {
  it('replaces the recorded pid when the session respawned its process', async () => {
    const h = harness();
    await h.pool.acquire('s1', h.request());
    const first = h.sessions[0].pid;
    h.sessions[0].pid = 999;
    await h.pool.acquire('s1', h.request());
    expect(h.pidLedger.remove).toHaveBeenCalledWith(first);
    expect(h.pidLedger.record).toHaveBeenLastCalledWith(
      expect.objectContaining({ pid: 999 }),
    );
    await h.pool.release('s1', 'tab-closed');
    expect(h.pidLedger.remove).toHaveBeenLastCalledWith(999);
  });
});

describe('ProviderSessionPool pid ledger with spawn reports (S1, S3)', () => {
  /** A runtime that reports its spawn first, then holds the open until the spec settles it. */
  function spawningHarness() {
    const h = harness();
    const exits: Deferred<void>[] = [];
    const gates: Deferred<FakeSession>[] = [];
    h.open.mockImplementation(
      async (request: ProviderSessionOpenRequest, signal?: AbortSignal) => {
        h.opened.push({ request, signal });
        const exit = deferred<void>();
        exits.push(exit);
        const pid = nextPid++;
        request.onSpawn?.({ pid, exited: exit.promise });
        const gate = deferred<FakeSession>();
        gates.push(gate);
        signal?.addEventListener('abort', () => {
          // The runtime stops the process on abort; its exit follows.
          exit.resolve();
          gate.reject(new Error('cancelled'));
        });
        const session = await gate.promise;
        session.pid = pid;
        h.sessions.push(session);
        return session;
      },
    );
    return { ...h, exits, gates };
  }

  it('records the pid at spawn, before the open resolves', async () => {
    const h = spawningHarness();
    const acquiring = h.pool.acquire('s1', h.request());
    await jest.advanceTimersByTimeAsync(0);
    expect(h.pidLedger.record).toHaveBeenCalledTimes(1);
    const pid = h.pidLedger.record.mock.calls[0][0].pid;
    // Spawn-time rows qualify for the orphan sweep's start-time window.
    expect(h.pidLedger.record.mock.calls[0][0].atSpawn).toBe(true);
    h.gates[0].resolve(fakeSession('native-1'));
    await acquiring;
    // The open does not record the same process again.
    expect(h.pidLedger.record).toHaveBeenCalledTimes(1);
    await h.pool.acquire('s1', h.request());
    expect(h.pidLedger.record).toHaveBeenCalledTimes(1);
    expect(h.pidLedger.record).toHaveBeenCalledWith(
      expect.objectContaining({ pid }),
    );
    const releasing = h.pool.release('s1', 'tab-closed');
    h.exits[0].resolve();
    await releasing;
  });

  it('keeps the row through a close that times out and removes it when the exit is observed', async () => {
    const h = spawningHarness();
    const acquiring = h.pool.acquire('s1', h.request());
    await jest.advanceTimersByTimeAsync(0);
    h.gates[0].resolve(fakeSession('native-1'));
    const session = await acquiring;
    const pid = h.pidLedger.record.mock.calls[0][0].pid;
    (session.close as jest.Mock).mockReturnValue(new Promise(() => undefined));
    const releasing = h.pool.release('s1', 'tab-closed');
    await jest.advanceTimersByTimeAsync(PROVIDER_SESSION_CLOSE_TIMEOUT_MS);
    await releasing;
    expect(h.pidLedger.remove).not.toHaveBeenCalled();
    h.exits[0].resolve();
    await jest.advanceTimersByTimeAsync(0);
    expect(h.pidLedger.remove).toHaveBeenCalledWith(pid);
  });

  it('dispose aborts an open in flight; its process stays tracked until it exits', async () => {
    const h = spawningHarness();
    const acquiring = h.pool.acquire('s1', h.request());
    const rejected = expect(acquiring).rejects.toMatchObject({
      code: 'unavailable',
    });
    await jest.advanceTimersByTimeAsync(0);
    const pid = h.pidLedger.record.mock.calls[0][0].pid;
    expect(h.pidLedger.remove).not.toHaveBeenCalled();
    await h.pool.dispose();
    await rejected;
    expect(h.opened[0].signal?.aborted).toBe(true);
    expect(h.pidLedger.remove).toHaveBeenCalledWith(pid);
    expect(h.credentials.revokeSubject).toHaveBeenCalledWith(subjectOf('s1'));
    expect(jest.getTimerCount()).toBe(0);
  });

  it('dispose closes a session that resolves after the abort', async () => {
    const h = harness();
    const gate = deferred<FakeSession>();
    h.pending.push(gate);
    const acquiring = h.pool.acquire('s1', h.request());
    const rejected = expect(acquiring).rejects.toMatchObject({
      code: 'unavailable',
    });
    await jest.advanceTimersByTimeAsync(0);
    const disposing = h.pool.dispose();
    await rejected;
    expect(h.opened[0].signal?.aborted).toBe(true);
    const late = fakeSession('native-late');
    gate.resolve(late);
    await disposing;
    await jest.advanceTimersByTimeAsync(0);
    expect(late.close).toHaveBeenCalledTimes(1);
  });
});

describe('ProviderSessionPool open request build (N-3, MCP profile)', () => {
  it('builds only when it opens: a live entry is reused without a build', async () => {
    const h = harness();
    const fixture = h.request();
    const build = jest.fn(fixture.build);
    const request: ProviderSessionPoolRequest = { ...fixture, build };
    await h.pool.acquire('s1', request);
    await h.pool.acquire('s1', request);
    expect(build).toHaveBeenCalledTimes(1);
  });

  it('a refused build (CLI gone) takes no slot, evicts nobody and revokes its credential', async () => {
    const h = harness();
    await h.pool.acquire('s1', h.request());
    await h.pool.acquire('s2', h.request());
    await h.pool.acquire('s3', h.request());
    const refused: ProviderSessionPoolRequest = {
      profile: PROFILE,
      workspaceRoot: 'D:/work',
      build: async () => {
        throw new Error('unavailable');
      },
    };
    await expect(h.pool.acquire('s4', refused)).rejects.toThrow('unavailable');
    expect(
      h.sessions.every((session) => session.close.mock.calls.length === 0),
    ).toBe(true);
    expect(h.credentials.revokeSubject).toHaveBeenCalledWith(subjectOf('s4'));
    // The cap counts no phantom open: one eviction makes room for s5.
    await h.pool.acquire('s5', h.request());
    expect(h.sessions[0].close).toHaveBeenCalledTimes(1);
  });

  it('mints no credential for a session without Ptah MCP', async () => {
    const h = harness();
    await h.pool.acquire('s1', { ...h.request(), ptahMcp: false });
    expect(h.credentials.issue).not.toHaveBeenCalled();
    expect(h.contexts[0].mcpToken).toBeUndefined();
  });

  it('binds the apps tool profile into the credential', async () => {
    const h = harness();
    await h.pool.acquire('s1', { ...h.request(), toolProfile: 'apps' });
    expect(h.credentials.issue).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'session',
        sessionId: 's1',
        toolProfile: 'apps',
      }),
      subjectOf('s1'),
      expect.any(Number),
    );
  });
});

describe('Pi pool admission', () => {
  const request = (
    assertCurrent: () => void = () => undefined,
  ): Extract<ProviderSessionPoolRequest, { profile: 'pi' }> => ({
    profile: 'pi',
    providerId: 'ptah-pi',
    workspaceRoot: '/work',
    openOptionsKey: 'generation-1',
    assertCurrent,
    build: (context) => {
      expect(context).not.toHaveProperty('mcpToken');
      return {
        profile: 'pi',
        consumer: 'chat',
        runId: 'id',
        attach: context.attach,
        model: 'model',
        toolProfile: 'coding',
        source: {
          sourceId: 'anthropic',
          connectionId: 'anthropic',
          keyRevision: 1,
          consentRevision: 1,
        },
        approvals: { request: async () => 'decline' },
        policy: { cwd: '/work', permission: 'ask' },
      };
    },
  });
  function fixture(profile: 'pi' | 'kimi' = 'pi') {
    const h = harness();
    const pool = new ProviderSessionPool({
      runtimeFor: () => ({
        profile,
        runtime: { open: h.open },
        load: profile !== 'pi',
      }),
      credentials: h.credentials,
      pidLedger: h.pidLedger,
      logger: h.logger as never,
    });
    return { ...h, pool };
  }
  it('refuses Pi history before opening a cold session without load support', async () => {
    const h = fixture();
    await expect(
      h.pool.acquireForHistory('cold', {
        ...request(),
        nativeSessionId: 'saved',
      }),
    ).rejects.toMatchObject({
      reason: 'history-unavailable',
    });
    expect(h.open).not.toHaveBeenCalled();
    await h.pool.dispose();
  });
  it.each([false, true])(
    'retires only Pi on disable, running %s',
    async (running) => {
      const h = harness();
      const pool = new ProviderSessionPool({
        runtimeFor: (profile) => ({
          profile,
          runtime: { open: h.open },
          load: profile !== 'pi',
        }),
        pidLedger: h.pidLedger,
        credentials: h.credentials,
        logger: h.logger as never,
      });
      const first = await pool.acquire('id', request());
      h.sessions[0].running = running;
      const other = await pool.acquire('other', h.request());
      await pool.retirePi();
      expect(pool.holds('id', first)).toBe(false);
      expect(first.close).toHaveBeenCalledWith();
      expect(pool.holds('other', other)).toBe(true);
      expect(other.close).not.toHaveBeenCalled();
      expect(
        await pool.acquire('id', {
          ...request(),
          openOptionsKey: 'generation-2',
        }),
      ).not.toBe(first);
      await expect(
        pool.acquireForHistory('id', {
          ...request(),
          nativeSessionId: 'saved',
        }),
      ).rejects.toThrow();
      await pool.dispose();
    },
  );
  it('retains the Pi owner when reopening the same native chat for a model change', async () => {
    const h = fixture();
    const first = await h.pool.acquire('id', request());
    const next = {
      ...request(),
      nativeSessionId: first.nativeSessionId,
      openOptionsKey: 'new-model',
    };
    h.sessions[0].running = true;
    await expect(h.pool.acquire('id', next)).rejects.toThrow();
    expect(first.close).not.toHaveBeenCalled();
    h.sessions[0].running = false;
    expect(await h.pool.acquire('id', next)).not.toBe(first);
    expect(first.close).toHaveBeenCalledWith({ idle: true });
    await h.pool.dispose();
  });
  it('retains the Pi owner on warm options-changed while keeping non-Pi options-changed behavior unchanged', async () => {
    const h = fixture();
    const first = await h.pool.acquire('id', request());
    const updated = await h.pool.acquire('id', {
      ...request(),
      openOptionsKey: 'updated-options',
    });
    expect(updated).not.toBe(first);
    expect(first.close).toHaveBeenCalledWith({ idle: true });
    await h.pool.dispose();

    const nonPi = harness();
    const nonPiFirst = await nonPi.pool.acquire('k1', {
      ...nonPi.request('native-k1'),
      openOptionsKey: 'initial-options',
    });
    await nonPi.pool.acquire('k1', {
      ...nonPi.request('native-k1'),
      openOptionsKey: 'updated-options',
    });
    expect(nonPiFirst.close).toHaveBeenCalledWith();
    await nonPi.pool.dispose();
  });

  it('does not reuse a warm Pi entry for another native session', async () => {
    const h = fixture();
    const first = await h.pool.acquire('id', request());
    const second = await h.pool.acquire('id', {
      ...request(),
      nativeSessionId: 'saved',
    });
    expect(first.close).toHaveBeenCalledWith();
    expect(second.nativeSessionId).toBe('saved');
    expect(second).not.toBe(first);
    await h.pool.dispose();
  });
  it('rejects a Pi run mismatch and closes a mismatched resume', async () => {
    const h = fixture();
    await expect(h.pool.acquire('other', request())).rejects.toThrow(
      'profile-mismatch',
    );
    expect(h.open).not.toHaveBeenCalled();
    const wrong = fakeSession('different');
    h.open.mockResolvedValueOnce(wrong);
    await expect(
      h.pool.acquire('id', { ...request(), nativeSessionId: 'saved' }),
    ).rejects.toThrow('pi-resume-mismatch');
    expect(wrong.close).toHaveBeenCalled();
    await h.pool.dispose();
  });
  it('distinguishes idle Pi release from closing the tab', async () => {
    const h = fixture();
    await h.pool.acquire('id', request());
    await jest.advanceTimersByTimeAsync(11 * 60_000);
    expect(h.sessions[0].close).toHaveBeenCalledWith({ idle: true });
    await h.pool.acquire('id', request());
    await h.pool.release('id', 'tab-closed');
    expect(h.sessions[1].close).toHaveBeenCalledWith();
    await h.pool.dispose();
  });
  it('shares parallel opens and skips all external process bookkeeping', async () => {
    const h = fixture();
    const [first, second] = await Promise.all([
      h.pool.acquire('id', request()),
      h.pool.acquire('id', request()),
    ]);
    expect(first).toBe(second);
    expect(h.open).toHaveBeenCalledTimes(1);
    expect(h.opened[0].request).not.toHaveProperty('onSpawn');
    await h.pool.dispose();
    expect(h.sessions[0].close).toHaveBeenCalledTimes(1);
    expect(h.credentials.issue).not.toHaveBeenCalled();
    expect(h.credentials.revokeSubject).not.toHaveBeenCalled();
    expect(h.pidLedger.record).not.toHaveBeenCalled();
  });
  it('refuses a mismatched runtime before build', async () => {
    const h = fixture('kimi');
    await expect(h.pool.acquire('id', request())).rejects.toThrow(
      'profile-mismatch',
    );
    expect(h.open).not.toHaveBeenCalled();
    expect(h.credentials.issue).not.toHaveBeenCalled();
    await h.pool.dispose();
  });
  it('closes an open that completes after disable', async () => {
    const h = fixture();
    let enabled = true;
    const gate = deferred<FakeSession>();
    h.pending.push(gate);
    const opening = h.pool.acquire(
      'id',
      request(() => {
        if (!enabled) throw new Error('disabled');
      }),
    );
    await jest.advanceTimersByTimeAsync(0);
    expect(h.open).toHaveBeenCalledTimes(1);
    enabled = false;
    const session = fakeSession('late');
    gate.resolve(session);
    await expect(opening).rejects.toThrow('disabled');
    expect(session.close).toHaveBeenCalledTimes(1);
    expect(h.credentials.revokeSubject).not.toHaveBeenCalled();
    await h.pool.dispose();
  });
});

it('B4a retains a complete steered history group with the live boundary identity', async () => {
  const session = fakeSession('native');
  session.events = async function* () {
    yield {
      contextId: 'c',
      processGeneration: 1,
      turnId: 't',
      sequence: 1,
      type: 'steerInjected',
      clientMessageId: 'client-steer',
      text: 'next',
      attachments: [{ kind: 'image' }, { kind: 'file', name: 'notes.md' }],
    };
    yield {
      contextId: 'c',
      processGeneration: 1,
      turnId: 't',
      sequence: 2,
      type: 'textDelta',
      itemId: 'answer',
      delta: 'after steer',
    };
  };
  const history = new ProviderLiveHistory('s', session, { warn: jest.fn() });
  await session.prompt({ text: 'opener' });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  const rows = history
    .snapshot()
    .filter((row) => row.messageId === 'client-steer');
  expect(rows).toMatchObject([
    {
      id: 't:1:1:steer-start',
      eventType: 'message_start',
      source: 'history',
      clientMessageId: 'client-steer',
      imageCount: 1,
      attachmentNames: ['notes.md'],
    },
    { eventType: 'text_delta', delta: 'next' },
    { eventType: 'message_complete' },
  ]);
  expect(rows[0]).not.toHaveProperty('promptBoundary');
  history.dispose();
});

it('B4a evicts steer groups atomically within the newest-row budget', async () => {
  const session = fakeSession('native');
  let finish: () => void = () => {
    throw new Error('history reader not initialized');
  };
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  session.events = async function* () {
    for (let index = 0; index < 1800; index++) {
      yield {
        contextId: 'c',
        processGeneration: 1,
        turnId: 't',
        sequence: index + 1,
        type: 'steerInjected' as const,
        clientMessageId: `steer-${index}`,
        text: `message ${index}`,
      };
    }
    finish();
  };
  const history = new ProviderLiveHistory('s', session, { warn: jest.fn() });
  await session.prompt({ text: 'opener' });
  await finished;
  const rows = history.snapshot();
  const groups = new Map<string, string[]>();
  for (const row of rows) {
    if (!row.messageId.startsWith('steer-')) continue;
    const group = groups.get(row.messageId) ?? [];
    group.push(row.eventType);
    groups.set(row.messageId, group);
  }
  expect(groups.size).toBeGreaterThan(0);
  expect(groups.size).toBeLessThan(1800);
  expect(groups.has('steer-1799')).toBe(true);
  for (const group of groups.values())
    expect(group).toEqual(['message_start', 'text_delta', 'message_complete']);
  expect(history.incomplete).toBe(true);
  history.dispose();
});

describe('B4a journal eviction across steered roots', () => {
  type Body = Pick<ProviderSessionEvent, 'type'> & Record<string, unknown>;

  async function recorded(bodies: readonly Body[]) {
    const session = fakeSession('native');
    let finish: () => void = () => undefined;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const events = bodies.map(
      (body, index) =>
        ({
          contextId: 'c',
          processGeneration: 1,
          turnId: 't',
          sequence: index + 1,
          ...body,
        }) as ProviderSessionEvent,
    );
    session.events = async function* () {
      yield* events;
      finish();
    };
    const history = new ProviderLiveHistory('s', session, { warn: jest.fn() });
    await session.prompt({ text: 'opener' });
    await finished;
    const rows = history.snapshot();
    history.dispose();
    return { rows, events };
  }

  const text = (count: number, delta = 'x'): Body[] =>
    Array.from({ length: count }, () => ({
      type: 'textDelta',
      itemId: 'answer',
      delta,
    }));
  const steer = (id: string): Body => ({
    type: 'steerInjected',
    clientMessageId: id,
    text: id,
  });
  const starts = (rows: readonly FlatStreamEventUnion[]) =>
    rows.flatMap((row) =>
      row.eventType === 'message_start' && row.role === 'assistant'
        ? [row.messageId]
        : [],
    );
  const expectEveryRowStarted = (rows: readonly FlatStreamEventUnion[]) => {
    const known = new Set(
      rows.flatMap((row) =>
        row.eventType === 'message_start' ? [row.messageId] : [],
      ),
    );
    expect(rows.filter((row) => !known.has(row.messageId))).toEqual([]);
  };

  it.each([
    ['row', 5100, 'x'],
    ['character', 60, 'x'.repeat(100_000)],
  ] as const)(
    'keeps the start of the root after a steer past the %s budget',
    async (_budget, count, delta) => {
      const { rows, events } = await recorded([
        ...text(10),
        steer('s1'),
        ...text(count, delta),
      ]);
      const root = 't:steer-root:11';
      expect(starts(rows)).toEqual([expect.any(String), root]);
      expect(starts(rows)).not.toContain('t:assistant');
      expect(rows.some((row) => row.messageId === 's1')).toBe(false);
      expectEveryRowStarted(rows);
      expect(rows.length).toBeLessThanOrEqual(5010);
      expect(rows.length).toBeGreaterThan(20);
      // The next live chunk brings no start; the snapshot already has it.
      const projector = createFlatStreamProjector({ sessionId: 's' });
      for (const event of events) projector.project(event);
      const chunk = projector.project({
        contextId: 'c',
        processGeneration: 1,
        turnId: 't',
        sequence: events.length + 1,
        type: 'textDelta',
        itemId: 'answer',
        delta: 'live',
      });
      expect(chunk).toEqual([
        expect.objectContaining({ eventType: 'text_delta', messageId: root }),
      ]);
      expect(rows.at(-1)).toMatchObject({
        eventType: 'text_delta',
        messageId: root,
      });
    },
  );

  it('keeps an old root start while its late tool rows remain, then drops both', async () => {
    const tool: Body = {
      type: 'toolStarted',
      toolId: 'shell',
      toolName: 'Bash',
      input: {},
    };
    const done: Body = {
      type: 'toolCompleted',
      toolId: 'shell',
      status: 'completed',
      output: 'ok',
    };
    const kept = await recorded([
      tool,
      steer('s1'),
      ...text(4000),
      done,
      ...text(2000),
    ]);
    expect(starts(kept.rows)).toContain('t:assistant');
    expect(starts(kept.rows)).toContain('t:steer-root:2');
    expectEveryRowStarted(kept.rows);
    const dropped = await recorded([
      tool,
      steer('s1'),
      ...text(5100),
      done,
      ...text(5),
    ]);
    expect(starts(dropped.rows)).not.toContain('t:assistant');
    expectEveryRowStarted(dropped.rows);
  });
});

describe('custom ACP agents', () => {
  const launchOf = (key: string): CustomAcpOpen => ({
    binaryPath: '/opt/mine',
    launch: {
      entry: {
        id: 'mine',
        name: 'Mine',
        command: 'mine',
        args: [],
        env: {},
        secretEnvNames: ['KEY'],
        backgroundUse: 'off',
        ptahTools: 'off',
      },
      secretEnv: { KEY: key },
    },
  });

  function fixture() {
    const h = harness();
    const runtimeFor = jest.fn<
      ReturnType<ProviderSessionPoolDeps['runtimeFor']>,
      Parameters<ProviderSessionPoolDeps['runtimeFor']>
    >(() => ({
      profile: 'custom-acp',
      runtime: { open: h.open },
      load: true,
    }));
    const pool = new ProviderSessionPool({
      runtimeFor,
      credentials: h.credentials,
      pidLedger: h.pidLedger,
      logger: h.logger as never,
    });
    const contexts: ProviderSessionPoolOpenContext[] = [];
    const request = (
      resolveCustomAcp: () => Promise<CustomAcpOpen>,
      overrides: Partial<
        Pick<
          ProviderSessionPoolRequest,
          'openOptionsKey' | 'nativeSessionId' | 'assertCurrent'
        >
      > & { providerId?: string } = {},
    ): Exclude<ProviderSessionPoolRequest, { profile: 'pi' }> => ({
      profile: 'custom-acp',
      providerId: 'acp-mine',
      workspaceRoot: '/work',
      nativeSessionId: 'native-1',
      ptahMcp: false,
      openOptionsKey: 'key-1',
      resolveCustomAcp,
      build: (context) => {
        contexts.push(context);
        return {
          profile: 'custom-acp',
          binaryPath: context.customAcp?.binaryPath ?? '',
          policy: { permission: 'ask', cwd: '/work' },
          mcp: [],
          approvals: { request: async () => 'decline' },
          baseEnv: {},
          consumer: 'chat',
          runId: 'id',
        };
      },
      ...overrides,
    });
    return { ...h, pool, runtimeFor, contexts, request };
  }

  it('asks for a runtime with the provider id and fresh secrets on every open', async () => {
    const h = fixture();
    const first = await h.pool.acquire(
      'id',
      h.request(async () => launchOf('one')),
    );
    expect(h.runtimeFor).toHaveBeenLastCalledWith(
      'custom-acp',
      undefined,
      'acp-mine',
      launchOf('one').launch,
    );
    expect(h.contexts[0].customAcp).toEqual(launchOf('one'));

    // A send to the live process reads no secret and builds nothing.
    const unused = jest.fn(async () => launchOf('unused'));
    expect(await h.pool.acquire('id', h.request(unused))).toBe(first);
    expect(unused).not.toHaveBeenCalled();

    // Another agent never gets this process.
    await h.pool.acquire(
      'id',
      h.request(async () => launchOf('two'), { providerId: 'acp-other' }),
    );
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(h.runtimeFor).toHaveBeenCalledTimes(2);
    expect(h.runtimeFor).toHaveBeenLastCalledWith(
      'custom-acp',
      undefined,
      'acp-other',
      launchOf('two').launch,
    );
    await h.pool.dispose();
  });

  it('passes the launch to a history read too', async () => {
    const h = fixture();
    await h.pool.acquireForHistory(
      'id',
      h.request(async () => launchOf('one')),
    );
    expect(h.runtimeFor).toHaveBeenCalledWith(
      'custom-acp',
      undefined,
      'acp-mine',
      launchOf('one').launch,
    );
    await h.pool.dispose();
  });

  it('keeps the live process and spawns nothing when the launch is refused', async () => {
    const h = fixture();
    const first = await h.pool.acquire(
      'id',
      h.request(async () => launchOf('one')),
    );
    await expect(
      h.pool.acquire(
        'id',
        h.request(
          async () => {
            throw new Error('unavailable');
          },
          { openOptionsKey: 'key-2' },
        ),
      ),
    ).rejects.toThrow('unavailable');
    expect(h.pool.holds('id', first)).toBe(true);
    expect(h.open).toHaveBeenCalledTimes(1);
    await h.pool.dispose();
  });

  it('reopens a changed agent that never reported a native session', async () => {
    const h = fixture();
    const noNative = { nativeSessionId: undefined };
    const first = await h.pool.acquire(
      'id',
      h.request(async () => launchOf('one'), noNative),
    );
    const second = await h.pool.acquire(
      'id',
      h.request(async () => launchOf('two'), {
        ...noNative,
        openOptionsKey: 'key-2',
      }),
    );
    expect(second).not.toBe(first);
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(h.contexts[1].customAcp).toEqual(launchOf('two'));
    await h.pool.dispose();
  });

  it('refuses a send to a running turn of a changed agent', async () => {
    const h = fixture();
    const first = await h.pool.acquire(
      'id',
      h.request(async () => launchOf('one')),
    );
    h.sessions[0].running = true;
    await expect(
      h.pool.acquire(
        'id',
        h.request(async () => launchOf('two'), { openOptionsKey: 'key-2' }),
      ),
    ).rejects.toMatchObject({ code: 'unavailable' });
    expect(h.pool.holds('id', first)).toBe(true);
    await h.pool.dispose();
  });

  it.each(['acquire', 'acquireForHistory'] as const)(
    '%s keeps the live process when the agent changes while the launch is read',
    async (method) => {
      const h = fixture();
      const first = await h.pool.acquire(
        'id',
        h.request(async () => launchOf('one')),
      );
      let changed = false;
      const request = h.request(
        async () => {
          changed = true;
          return launchOf('two');
        },
        {
          openOptionsKey: 'key-2',
          assertCurrent: () => {
            if (changed) throw new Error('changed');
          },
        },
      );
      await expect(h.pool[method]('id', request)).rejects.toThrow('changed');
      expect(h.pool.holds('id', first)).toBe(true);
      expect(first.close).not.toHaveBeenCalled();
      expect(h.open).toHaveBeenCalledTimes(1);
      await h.pool.dispose();
    },
  );

  it('does not close a process whose turn started while the launch was read', async () => {
    const h = fixture();
    const first = await h.pool.acquire(
      'id',
      h.request(async () => launchOf('one')),
    );
    await expect(
      h.pool.acquire(
        'id',
        h.request(
          async () => {
            h.sessions[0].running = true;
            return launchOf('two');
          },
          { openOptionsKey: 'key-2' },
        ),
      ),
    ).rejects.toMatchObject({ code: 'unavailable' });
    expect(h.pool.holds('id', first)).toBe(true);
    await h.pool.dispose();
  });
});
