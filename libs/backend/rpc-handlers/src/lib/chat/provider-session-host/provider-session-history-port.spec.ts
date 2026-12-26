import 'reflect-metadata';
import { piBranchActions, piJournalRemoval } from './pi-branch';
import { SessionId, type FlatStreamEventUnion } from '@ptah-extension/shared';
import { createProviderSessionHistoryPort } from './provider-session-history-port';
import {
  ProviderSessionHistoryError,
  type ProviderSessionPoolRequest,
} from './provider-session-pool';

jest.mock('@ptah-extension/agent-sdk', () => ({
  readProviderSessionStats: jest.requireActual<
    typeof import('../../../../../agent-sdk/src/lib/provider-session/provider-session-usage-capture')
  >(
    '../../../../../agent-sdk/src/lib/provider-session/provider-session-usage-capture',
  ).readProviderSessionStats,
  ProviderSessionChatAdapterError: jest.requireActual<
    typeof import('../../../../../agent-sdk/src/lib/provider-session/provider-session-chat-adapter-error')
  >(
    '../../../../../agent-sdk/src/lib/provider-session/provider-session-chat-adapter-error',
  ).ProviderSessionChatAdapterError,
}));

const id = SessionId.from('22222222-2222-4222-8222-222222222222');

function stored(overrides: Record<string, unknown> = {}) {
  return {
    sessionId: id,
    workspaceId: '/Work/Repo',
    providerSessionExecution: {
      version: 1,
      sessionId: id,
      runtime: 'provider-session',
      providerId: 'antigravity-cli',
      workspaceId: '/work/repo',
      providerSession: { profile: 'antigravity' },
    },
    providerSessionThread: {
      nativeSessionId: 'native-1',
      processGeneration: 1,
    },
    ...overrides,
  };
}

function harness(metadata: unknown = stored()) {
  const events = [{ id: 'e1' } as FlatStreamEventUnion];
  const request = { profile: 'antigravity' } as ProviderSessionPoolRequest;
  const deps = {
    logger: { warn: jest.fn(), error: jest.fn() },
    usageSink: { readSessionUsage: jest.fn().mockResolvedValue(null) },
    metadata: { get: jest.fn(async () => metadata) },
    readPi: jest.fn(async () => events),
    pool: { acquireForHistory: jest.fn(async () => ({ events })) },
    openRequests: { request: jest.fn(() => request) },
  };
  const port = createProviderSessionHistoryPort(
    deps as unknown as Parameters<typeof createProviderSessionHistoryPort>[0],
  );
  return { port, deps, events, request };
}

describe('provider-session history port', () => {
  afterEach(() => {
    jest.useRealTimers();
  });
  it.each(['antigravity-cli', 'gemini-api'])(
    'restores saved totals after acquiring %s history',
    async (providerId) => {
      const row = stored();
      row.providerSessionExecution.providerId = providerId;
      const h = harness(row);
      const read = h.deps.usageSink.readSessionUsage;
      read.mockResolvedValue({
        events: 1,
        maxRevision: 1,
        durationMs: 500,
        models: [
          {
            modelId: 'gemini-pro',
            inputTokens: 10,
            outputTokens: 4,
            cacheReadTokens: 2,
            cacheCreationTokens: 0,
            knownCostMicroUsd: 1000,
            events: 1,
            unpricedEvents: 0,
            costAuthorities: ['model-priced'],
          },
        ],
      });
      await expect(h.port.read(id)).resolves.toMatchObject({
        events: h.events,
        stats: {
          sessionId: id,
          messageCount: 1,
          tokenCount: 16,
          durationMs: 500,
        },
      });
      expect(read).toHaveBeenCalledWith(id, 'provider-session');
      expect(read.mock.invocationCallOrder[0]).toBeGreaterThan(
        h.deps.pool.acquireForHistory.mock.invocationCallOrder[0],
      );
    },
  );
  it.each(['absent', 'failed'])(
    'returns history when usage is %s',
    async (state) => {
      const h = harness();
      if (state === 'failed')
        h.deps.usageSink.readSessionUsage.mockRejectedValue(
          new Error('offline'),
        );
      await expect(h.port.read(id)).resolves.toEqual({
        events: h.events,
        stats: null,
      });
      expect(h.deps.usageSink.readSessionUsage).toHaveBeenCalledTimes(1);
    },
  );
  it('waits at most two seconds for saved usage', async () => {
    jest.useFakeTimers();
    const h = harness();
    h.deps.usageSink.readSessionUsage.mockReturnValue(
      new Promise(() => undefined),
    );
    const done = jest.fn();
    void h.port.read(id).then(done);
    await jest.advanceTimersByTimeAsync(1999);
    expect(done).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledWith({ events: h.events, stats: null });
  });
  it('propagates cancellation while waiting for saved usage', async () => {
    jest.useFakeTimers();
    const h = harness();
    h.deps.usageSink.readSessionUsage.mockReturnValue(
      new Promise(() => undefined),
    );
    const controller = new AbortController();
    const result = h.port.read(id, controller.signal);
    await jest.advanceTimersByTimeAsync(0);
    controller.abort(new Error('stop'));
    await expect(result).rejects.toThrow('stop');
  });
  it('skips saved usage for Copilot', async () => {
    const row = stored();
    row.providerSessionExecution.providerSession.profile = 'copilot';
    row.providerSessionExecution.providerId = 'copilot-cli';
    const h = harness(row);
    await expect(h.port.read(id)).resolves.toEqual({
      events: h.events,
      stats: null,
    });
    expect(h.deps.usageSink.readSessionUsage).not.toHaveBeenCalled();
  });
  it('routes Pi to local history before opening any provider', async () => {
    const row = stored();
    row.workspaceId = '/work/repo';
    row.providerSessionExecution.providerId = 'ptah-pi';
    row.providerSessionExecution.providerSession.profile = 'pi';
    const h = harness(row);
    await expect(h.port.read(id)).resolves.toEqual({
      events: h.events,
      stats: null,
    });
    expect(h.deps.readPi).toHaveBeenCalledWith(id, '/work/repo', 'native-1');
    Object.assign(row.providerSessionThread, { piCwd: '/child' });
    await h.port.read(id);
    expect(h.deps.readPi).toHaveBeenLastCalledWith(id, '/child', 'native-1');
    Object.assign(row.providerSessionThread, { piCwd: '../child' });
    await expect(h.port.read(id)).rejects.toThrow();
    Object.assign(row.providerSessionThread, { piCwd: '/child' });
    row.workspaceId = '/different';
    await expect(h.port.read(id)).rejects.toThrow();
    row.workspaceId = '/work/repo';
    row.providerSessionExecution.sessionId = SessionId.create();
    await expect(h.port.read(id)).rejects.toThrow();
    expect(h.deps.readPi).toHaveBeenCalledTimes(2);
    expect(h.deps.usageSink.readSessionUsage).not.toHaveBeenCalled();
    expect(h.deps.openRequests.request).not.toHaveBeenCalled();
    expect(h.deps.pool.acquireForHistory).not.toHaveBeenCalled();
  });
  it('forks the Pi thread under its source cwd and retains the workspace identity', async () => {
    const row = stored();
    row.workspaceId = '/work/repo';
    row.providerSessionExecution.providerId = 'ptah-pi';
    row.providerSessionExecution.providerSession.profile = 'pi';
    Object.assign(row.providerSessionThread, { piCwd: '/child' });
    Object.assign(row, { questionCards: 'page' });
    const port = {
      fork: jest.fn().mockReturnValue({ nativeId: 'fork', discard: jest.fn() }),
      rewind: jest.fn().mockReturnValue({}),
      remove: jest.fn(),
    };
    const actions = piBranchActions(
      row as unknown as Parameters<typeof piBranchActions>[0],
      id,
      port,
    );
    if (!actions) throw new Error('Missing Pi branches');
    const updateProviderSessionExecution = jest.fn();
    const { newSessionId } = await actions.fork(
      { updateProviderSessionExecution },
      { sessionId: id } as Parameters<typeof actions.fork>[1],
    );
    const [, identity, thread, , questionCards] =
      updateProviderSessionExecution.mock.calls[0];
    expect(questionCards).toBe('page');
    expect(identity()).toMatchObject({
      sessionId: newSessionId,
      workspaceId: row.workspaceId,
    });
    expect(thread()).toEqual({
      nativeSessionId: 'fork',
      processGeneration: 1,
      piCwd: '/child',
    });
    const source = {
      session: id,
      nativeId: 'native-1',
      workspacePath: '/child',
    };
    expect(port.fork).toHaveBeenCalledWith(source, newSessionId, undefined);
    actions.rewind({
      sessionId: id,
      userMessageId: 'entry/first',
      dryRun: true,
    } as Parameters<typeof actions.rewind>[0]);
    expect(port.rewind).toHaveBeenCalledWith(
      source,
      expect.objectContaining({ messageId: 'entry/first' }),
      true,
    );
  });

  it('removes a Pi journal also when the saved folder or binding is damaged', () => {
    const row = stored();
    row.providerSessionExecution.providerId = 'ptah-pi';
    row.providerSessionExecution.providerSession.profile = 'pi';
    row.providerSessionExecution.workspaceId = '/elsewhere';
    Object.assign(row.providerSessionThread, { piCwd: 'not/absolute' });
    const port = { fork: jest.fn(), rewind: jest.fn(), remove: jest.fn() };
    const metadata = row as unknown as Parameters<typeof piJournalRemoval>[0];
    expect(() => piBranchActions(metadata, id, port)).toThrow('binding');
    piJournalRemoval(metadata, id, port)?.();
    expect(port.remove).toHaveBeenCalledWith(
      expect.objectContaining({ session: id, nativeId: 'native-1' }),
      undefined,
    );
    expect(() => piJournalRemoval(metadata, id, undefined)).toThrow('binding');
    // Without a native ID there is no journal, and the chat can still go.
    const bare = { ...metadata, providerSessionThread: undefined };
    expect(piJournalRemoval(bare, id, port)).toBeUndefined();
  });

  it('loads the stored native session through the pool and returns its replay', async () => {
    const h = harness();
    const signal = new AbortController().signal;
    await expect(h.port.read(id, signal)).resolves.toEqual({
      events: h.events,
      stats: null,
    });
    // The caller's spelling of the workspace, not the normalized key.
    expect(h.deps.openRequests.request).toHaveBeenCalledWith({
      sessionId: id,
      providerId: 'antigravity-cli',
      profile: 'antigravity',
      workspacePath: '/Work/Repo',
      nativeSessionId: 'native-1',
    });
    expect(h.deps.pool.acquireForHistory).toHaveBeenCalledWith(
      id,
      h.request,
      signal,
    );
  });

  it('preserves the API connection on a stored agy thread', async () => {
    const metadata = stored();
    metadata.providerSessionExecution.providerId = 'gemini-api';
    const h = harness(metadata);
    await h.port.read(id);
    expect(h.deps.openRequests.request).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: 'gemini-api',
        profile: 'antigravity',
      }),
    );
  });

  it.each([
    ['no metadata', null],
    ['no thread mapping', stored({ providerSessionThread: undefined })],
    [
      'no provider-session binding',
      stored({ providerSessionExecution: undefined }),
    ],
    ['no workspace', stored({ workspaceId: '' })],
  ])('rejects with %s before any open', async (_label, metadata) => {
    const h = harness(metadata);
    await expect(h.port.read(id)).rejects.toBeInstanceOf(
      ProviderSessionHistoryError,
    );
    expect(h.deps.openRequests.request).not.toHaveBeenCalled();
    expect(h.deps.pool.acquireForHistory).not.toHaveBeenCalled();
  });

  it('rejects a session id that is not a chat session id', async () => {
    const h = harness();
    await expect(h.port.read('not-a-uuid')).rejects.toMatchObject({
      reason: 'history-unavailable',
    });
    expect(h.deps.metadata.get).not.toHaveBeenCalled();
  });

  it('propagates a pool refusal for the router to map', async () => {
    const h = harness();
    h.deps.pool.acquireForHistory.mockRejectedValueOnce(
      new ProviderSessionHistoryError('busy'),
    );
    await expect(h.port.read(id)).rejects.toMatchObject({ reason: 'busy' });
  });
});
