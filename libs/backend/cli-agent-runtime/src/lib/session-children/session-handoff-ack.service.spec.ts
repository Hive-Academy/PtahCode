import 'reflect-metadata';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { container as rootContainer } from 'tsyringe';
import { SDK_TOKENS } from '@ptah-extension/agent-sdk';
import type { IStateStorage, LiveChatSessionResolver } from '@ptah-extension/platform-core';
import { CLI_AGENT_RUNTIME_TOKENS } from '../di/tokens';
import { SessionHandoffAckStore } from './session-handoff-ack.store';
import { SessionHandoffService } from './session-handoff.service';
import type { HandoffCloseResult } from './session-handoff.port';

describe('SessionHandoffService acknowledgement recovery', () => {
  const predecessorSessionId = '11111111-2222-4333-8444-555555555555';
  const successorSessionId = '33333333-4444-4555-8666-777777777777';
  let root: string;
  let handoffPath: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ptah-handoff-ack-'));
    handoffPath = join(root, 'HANDOFF.md');
    writeFileSync(handoffPath, '# Handoff\n');
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function harness() {
    const values = new Map<string, unknown>();
    const storage: IStateStorage = {
      get: <T>(key: string) => values.get(key) as T | undefined,
      update: async (key, value) => {
        values.set(key, value);
      },
      keys: () => [...values.keys()],
    };
    const endSession = jest.fn(async () => undefined);
    const lifecycle = {
      find: jest.fn((id: string) => id === predecessorSessionId ? {
        token: 'predecessor-query',
        query: {},
        activityHold: { readLiveWork: () => [] },
      } : undefined),
      endSession,
      endSessionIfTokenMatches: jest.fn(async () => {
        await endSession();
        return true;
      }),
    };
    const closer = {
      close: jest.fn<Promise<HandoffCloseResult>, []>(async () => ({
        kind: 'closed',
      })),
    };
    const request = {
      predecessorSessionId,
      callerSessionId: successorSessionId,
      handoffPath,
    };
    const makeStore = () => new SessionHandoffAckStore(storage);
    const makeService = (
      store: SessionHandoffAckStore,
      logger: { warn: jest.Mock } | null = null,
      codex?: { resolver: LiveChatSessionResolver; closeSession: () => Promise<void> },
    ) => {
      const scope = rootContainer.createChildContainer();
      scope.register(CLI_AGENT_RUNTIME_TOKENS.HANDOFF_PREDECESSOR_CLOSER, {
        useValue: closer,
      });
      if (codex) scope.register(SDK_TOKENS.CODEX_CHAT_ADAPTER, { useValue: codex });
      return new SessionHandoffService(
        { isChild: jest.fn(() => false), childrenOf: () => [] } as never,
        lifecycle as never,
        { getWorkspaceFolders: jest.fn(() => [root]) } as never,
        { appendLine: jest.fn() } as never,
        { adoptLanes: jest.fn(), listTrackedAgents: () => [] } as never,
        null,
        scope,
        null,
        { forceIdle: jest.fn() },
        logger as never,
        null,
        null,
        store,
        null,
        null,
        codex?.resolver,
      );
    };
    return { closer, lifecycle, request, makeStore, makeService };
  }

  async function record(store: SessionHandoffAckStore): Promise<void> {
    await store.record({
      predecessorTabId: predecessorSessionId,
      predecessorSdkId: null,
      successorTabId: successorSessionId,
      successorSdkId: null,
      workspaceRoot: root,
      handoffPath,
      state: 'recorded',
    });
  }

  async function armAndFlush(
    service: SessionHandoffService,
    request: {
      predecessorSessionId: string;
      callerSessionId: string;
      handoffPath: string;
    },
  ): Promise<void> {
    expect(await service.acknowledge(request)).toMatchObject({
      status: 'retryable-failure',
    });
    service.onCallerTurnFlushed({
      tabId: predecessorSessionId,
      sessionId: predecessorSessionId,
    });
  }

  it('keeps closePending after the closer fails and retries only the close', async () => {
    const h = harness();
    const store = h.makeStore();
    await record(store);
    const service = h.makeService(store);
    await armAndFlush(service, h.request);
    h.closer.close.mockResolvedValueOnce({ kind: 'timeout' });

    expect(await service.acknowledge(h.request)).toMatchObject({
      status: 'retryable-failure',
    });
    expect(await store.findByPredecessor(predecessorSessionId)).toMatchObject({
      state: 'closePending',
    });
    expect(h.lifecycle.endSession).toHaveBeenCalledTimes(1);

    expect(await service.acknowledge(h.request)).toMatchObject({
      status: 'closed',
    });
    expect(h.lifecycle.endSession).toHaveBeenCalledTimes(1);
    expect(h.closer.close).toHaveBeenCalledTimes(2);
    expect(await store.findByPredecessor(predecessorSessionId)).toMatchObject({
      state: 'closeCompleted',
    });
  });

  it('keeps closePending across service instances until the Codex close succeeds', async () => {
    const h = harness();
    const store = h.makeStore();
    await record(store);
    let live = true;
    const closeSession = jest
      .fn(async () => undefined)
      .mockImplementationOnce(async () => {
        live = false;
        throw new Error('Codex teardown failed');
      });
    const resolver: LiveChatSessionResolver = {
      resolve: () =>
        live
          ? {
              kind: 'resolved',
              session: {
                runtime: 'codex-app-server',
                sessionId: predecessorSessionId,
              },
            }
          : { kind: 'unresolved' },
    };
    const service = h.makeService(store, null, { resolver, closeSession });

    await armAndFlush(service, h.request);
    expect(await service.acknowledge(h.request)).toMatchObject({ status: 'retryable-failure' });
    service.onCallerTurnFlushed({
      tabId: predecessorSessionId,
      sessionId: predecessorSessionId,
    });
    expect(await service.acknowledge(h.request)).toMatchObject({ status: 'retryable-failure' });
    expect(closeSession).toHaveBeenCalledTimes(1);
    expect(h.lifecycle.endSession).not.toHaveBeenCalled();
    expect(h.closer.close).not.toHaveBeenCalled();
    expect(await store.findByPredecessor(predecessorSessionId)).toMatchObject({
      state: 'closePending',
      runtimeClosePending: 'codex-app-server',
    });

    const restartedStore = h.makeStore();
    const restarted = h.makeService(restartedStore, null, {
      resolver,
      closeSession,
    });
    await armAndFlush(restarted, h.request);
    expect(await restarted.acknowledge(h.request)).toMatchObject({
      status: 'retryable-failure',
    });
    expect(closeSession).toHaveBeenCalledTimes(1);
    expect(h.lifecycle.endSession).not.toHaveBeenCalled();
    expect(h.closer.close).not.toHaveBeenCalled();
    expect(await restartedStore.findByPredecessor(predecessorSessionId)).toMatchObject({
      state: 'closePending',
      runtimeClosePending: 'codex-app-server',
    });

    live = true;
    await armAndFlush(restarted, h.request);
    expect(await restarted.acknowledge(h.request)).toMatchObject({
      status: 'closed',
    });
    expect(closeSession).toHaveBeenCalledTimes(2);
    expect(h.closer.close).toHaveBeenCalledTimes(1);
    const completed = await restartedStore.findByPredecessor(predecessorSessionId);
    expect(completed?.state).toBe('closeCompleted');
    expect(completed?.runtimeClosePending).toBeUndefined();
  });

  it('retires a predecessor after its successful runtime close could not be persisted', async () => {
    const h = harness();
    const store = h.makeStore();
    await record(store);
    let live = true;
    const closeSession = jest.fn(async () => {
      live = false;
    });
    const resolver: LiveChatSessionResolver = {
      resolve: () => live
        ? {
            kind: 'resolved',
            session: { runtime: 'codex-app-server', sessionId: predecessorSessionId },
          }
        : { kind: 'unresolved' },
    };
    const compareAndSet = store.compareAndSet.bind(store);
    let failSuccessWrite = true;
    jest.spyOn(store, 'compareAndSet').mockImplementation(async (...args) => {
      if (args[2].runtimeCloseSucceeded && failSuccessWrite) {
        failSuccessWrite = false;
        throw new Error('Could not persist runtime close');
      }
      return compareAndSet(...args);
    });
    const service = h.makeService(store, null, { resolver, closeSession });

    await armAndFlush(service, h.request);
    expect(await service.acknowledge(h.request)).toMatchObject({ status: 'retryable-failure' });
    expect(await store.findByPredecessor(predecessorSessionId)).toMatchObject({
      state: 'closePending',
      runtimeClosePending: 'codex-app-server',
    });
    expect(h.closer.close).not.toHaveBeenCalled();

    await armAndFlush(service, h.request);
    h.closer.close.mockResolvedValueOnce({ kind: 'timeout' });
    expect(await service.acknowledge(h.request)).toMatchObject({ status: 'retryable-failure' });
    expect(await store.findByPredecessor(predecessorSessionId)).toMatchObject({
      state: 'closePending',
      runtimeCloseSucceeded: true,
    });

    const restartedStore = h.makeStore();
    const restarted = h.makeService(restartedStore, null, { resolver, closeSession });
    await armAndFlush(restarted, h.request);
    expect(await restarted.acknowledge(h.request)).toMatchObject({ status: 'closed' });
    expect(closeSession).toHaveBeenCalledTimes(1);
    expect(h.closer.close).toHaveBeenCalledTimes(2);
    const completed = await restartedStore.findByPredecessor(predecessorSessionId);
    expect(completed?.state).toBe('closeCompleted');
    expect(completed?.runtimeClosePending).toBeUndefined();
    expect(completed?.runtimeCloseSucceeded).toBeUndefined();
  });

  it('retries when a record found for acknowledgement disappears during transition', async () => {
    const h = harness();
    const store = h.makeStore();
    await record(store);
    jest.spyOn(store, 'transition').mockResolvedValueOnce('missing');
    const warning = jest.fn();
    const service = h.makeService(store, { warn: warning });
    const result = await service.acknowledge(h.request);
    expect(result).toEqual({
      status: 'retryable-failure',
      reason: 'handoff record not yet available; retry later',
    });
    expect(h.closer.close).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledWith(
      expect.stringContaining(predecessorSessionId),
    );
    expect(warning).toHaveBeenCalledWith(expect.stringContaining(root));
  });

  it('resumes closePending through a new service and store instance', async () => {
    const h = harness();
    const firstStore = h.makeStore();
    await record(firstStore);
    const first = h.makeService(firstStore);
    await armAndFlush(first, h.request);
    h.closer.close.mockResolvedValueOnce({ kind: 'timeout' });
    expect(await first.acknowledge(h.request)).toMatchObject({
      status: 'retryable-failure',
    });

    const resumedStore = h.makeStore();
    expect(
      await resumedStore.findByPredecessor(predecessorSessionId),
    ).toMatchObject({ state: 'closePending' });
    const resumed = h.makeService(resumedStore);
    await armAndFlush(resumed, h.request);
    expect(await resumed.acknowledge(h.request)).toMatchObject({
      status: 'closed',
    });
    expect(
      await resumedStore.findByPredecessor(predecessorSessionId),
    ).toMatchObject({ state: 'closeCompleted' });
    expect(h.closer.close).toHaveBeenCalledTimes(2);
  });

  it('does not call the closer for a repeated ack after closeCompleted', async () => {
    const h = harness();
    const store = h.makeStore();
    await record(store);
    const service = h.makeService(store);
    await armAndFlush(service, h.request);
    expect(await service.acknowledge(h.request)).toMatchObject({
      status: 'closed',
    });
    expect(await service.acknowledge(h.request)).toMatchObject({
      status: 'already-closed',
    });
    expect(h.closer.close).toHaveBeenCalledTimes(1);
  });

  it('reports closed when closeCompleted persistence failed, and a repeated ack settles it without another close', async () => {
    const h = harness();
    const store = h.makeStore();
    await record(store);
    const service = h.makeService(store);
    await armAndFlush(service, h.request);
    const original = store.compareAndSet.bind(store);
    jest
      .spyOn(store, 'compareAndSet')
      .mockRejectedValueOnce(new Error('disk unavailable'))
      .mockImplementation(original);
    expect(await service.acknowledge(h.request)).toMatchObject({
      status: 'closed',
    });
    expect(await store.findByPredecessor(predecessorSessionId)).toMatchObject({
      state: 'closePending',
    });
    h.closer.close.mockResolvedValue({ kind: 'absent' });
    expect(await service.acknowledge(h.request)).toMatchObject({
      status: 'already-closed',
    });
    expect(await store.findByPredecessor(predecessorSessionId)).toMatchObject({
      state: 'closeCompleted',
    });
    expect(h.closer.close).toHaveBeenCalledTimes(1);
  });

  it('keeps the unsettled close when the settlement write reports no change', async () => {
    const h = harness();
    const store = h.makeStore();
    await record(store);
    const service = h.makeService(store);
    await armAndFlush(service, h.request);
    const original = store.compareAndSet.bind(store);
    jest
      .spyOn(store, 'compareAndSet')
      .mockRejectedValueOnce(new Error('disk unavailable'))
      .mockResolvedValueOnce(false)
      .mockImplementation(original);
    expect(await service.acknowledge(h.request)).toMatchObject({
      status: 'closed',
    });
    h.closer.close.mockResolvedValue({ kind: 'absent' });
    expect(await service.acknowledge(h.request)).toMatchObject({
      status: 'retryable-failure',
    });
    expect(await service.acknowledge(h.request)).toMatchObject({
      status: 'already-closed',
    });
    expect(await store.findByPredecessor(predecessorSessionId)).toMatchObject({
      state: 'closeCompleted',
    });
    expect(h.closer.close).toHaveBeenCalledTimes(1);
  });

  it('refuses an absent predecessor on the first acknowledgement', async () => {
    const h = harness();
    const store = h.makeStore();
    await record(store);
    const service = h.makeService(store);
    await armAndFlush(service, h.request);
    h.closer.close.mockResolvedValue({ kind: 'absent' });
    expect(await service.acknowledge(h.request)).toMatchObject({
      status: 'refused',
    });
    expect(await store.findByPredecessor(predecessorSessionId)).toMatchObject({
      state: 'closePending',
    });
  });

  it('closes the original tab when the predecessor is identified by its resolved SDK session ID', async () => {
    const h = harness();
    const store = h.makeStore();
    const tabId = 'aaaaaaaa-2222-4333-8444-555555555555';
    await store.record({
      predecessorTabId: tabId,
      predecessorSdkId: predecessorSessionId,
      successorTabId: successorSessionId,
      successorSdkId: null,
      workspaceRoot: root,
      handoffPath,
      state: 'recorded',
    });
    const service = h.makeService(store);
    expect(await service.acknowledge(h.request)).toMatchObject({
      status: 'retryable-failure',
    });
    service.onCallerTurnFlushed({ tabId, sessionId: predecessorSessionId });
    expect(await service.acknowledge(h.request)).toMatchObject({ status: 'closed' });
    expect(h.closer.close).toHaveBeenCalledWith(tabId, predecessorSessionId);
  });

  it('reports already-closed when the record completes after the lookup', async () => {
    const h = harness();
    const store = h.makeStore();
    await record(store);
    const service = h.makeService(store);
    await armAndFlush(service, h.request);
    const original = store.transition.bind(store);
    jest.spyOn(store, 'transition').mockImplementationOnce(async (...args) => {
      await original(...args);
      await store.compareAndSet(predecessorSessionId, 'closePending', {
        state: 'closeCompleted',
      });
      return original(...args);
    });
    expect(await service.acknowledge(h.request)).toMatchObject({
      status: 'already-closed',
    });
    expect(h.closer.close).not.toHaveBeenCalled();
  });

  it('deduplicates concurrent aliases by recorded predecessor', async () => {
    const h = harness();
    const store = h.makeStore();
    await record(store);
    const service = h.makeService(store);
    await armAndFlush(service, h.request);
    const [first, second] = await Promise.all([
      service.acknowledge(h.request),
      service.acknowledge({
        ...h.request,
        handoffPath: join(root, '.', 'HANDOFF.md'),
      }),
    ]);
    expect(first.status).toBe('closed');
    expect(second.status).toBe('closed');
    expect(h.closer.close).toHaveBeenCalledTimes(1);
  });
  it('accepts the recorded normalized path after the handoff file is removed', async () => {
    const h = harness();
    const store = h.makeStore();
    await record(store);
    const service = h.makeService(store);
    rmSync(handoffPath);
    expect(await service.acknowledge(h.request)).toMatchObject({
      status: 'retryable-failure',
    });
  });
  it.each([
    [{ kind: 'blocked', code: 'unsent-input' }, 'refused', 'unsent input'],
    [{ kind: 'blocked', code: 'queued-message' }, 'refused', 'queued message'],
    [{ kind: 'blocked', code: 'streaming' }, 'retryable-failure', 'streaming'],
    [{ kind: 'absent' }, 'refused', 'not found'],
    [{ kind: 'timeout' }, 'retryable-failure', 'timeout'],
  ] as const)(
    'returns the actual close cause %j',
    async (closeResult, status, phrase) => {
      const h = harness();
      const store = h.makeStore();
      await record(store);
      const service = h.makeService(store);
      await armAndFlush(service, h.request);
      h.closer.close.mockResolvedValueOnce(closeResult);
      const result = await service.acknowledge(h.request);
      expect(result.status).toBe(status);
      expect(result.reason).toContain(phrase);
      expect(result.reason).not.toContain(
        'predecessor tab close failed; retry later',
      );
    },
  );
});
