/**
 * SessionHandoffService (TASK_2026_655).
 *
 * Real: a tsyringe child container holding the fake host port (pattern
 * `session-spawner.service.spec.ts`) and a temp workspace folder with the
 * handoff file on disk. Fake: the child registry, lifecycle, workspace,
 * output channel, adapter and MCP status.
 */
import 'reflect-metadata';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { container as rootContainer, type DependencyContainer } from 'tsyringe';
import { SDK_TOKENS } from '@ptah-extension/agent-sdk';
import type {
  IStateStorage,
  LiveChatSessionResolver,
} from '@ptah-extension/platform-core';
import {
  SESSION_HANDOFF_START_FAILED_DETAIL,
  SESSION_HANDOFF_START_TIMEOUT_DETAIL,
  SESSION_HANDOFF_START_TIMEOUT_MS,
  SESSION_HANDOFF_RECONCILE_MS,
  SessionHandoffService,
} from './session-handoff.service';
import type { SessionHandoffRequest } from './session-handoff.port';
import {
  HANDOFF_ACK_STORAGE_KEY,
  SessionHandoffAckStore,
} from './session-handoff-ack.store';
import type {
  ChildChatSessionStartOutcome,
  HandoffChatSessionStartInput,
} from './child-chat-session-host.port';
import { CLI_AGENT_RUNTIME_TOKENS } from '../di/tokens';
import {
  SessionChildRegistry,
  type SessionChildRecord,
} from './session-child.registry';

const CALLER = '11111111-2222-4333-8444-555555555555';
const CALLER_SDK = '22222222-3333-4444-8555-666666666666';
const CALLER_NEW_TAB = '33333333-4444-4555-8666-777777777777';
const PROMPT = 'Continue TASK_X from HANDOFF.md: finish batch 3.';

interface FakeRecord {
  tabId: string;
  realSessionId: string | null;
  config: {
    projectPath?: string;
    workspaceId?: string;
    sessionName?: string;
    sessionRole?: 'command-center';
  };
  permissionLevel: string;
  currentModel: string;
}

let root: string;
let outside: string;
let handoffPath: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'ptah-handoff-root-'));
  outside = mkdtempSync(join(tmpdir(), 'ptah-handoff-outside-'));
  handoffPath = join(root, 'HANDOFF.md');
  writeFileSync(handoffPath, '# Handoff\n');
  mkdirSync(join(root, 'a-directory'));
  writeFileSync(join(outside, 'HANDOFF.md'), '# Elsewhere\n');
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

function makeHarness(storage?: IStateStorage) {
  const stored = new Map<string, unknown>();
  const ackStore = new SessionHandoffAckStore(
    storage ?? {
      get: <T>(key: string) => stored.get(key) as T | undefined,
      update: async (key: string, value: unknown) => {
        stored.set(key, value);
      },
      keys: () => [...stored.keys()],
    },
  );
  const records = new Map<string, FakeRecord>();
  const readLiveWork = jest.fn<
    readonly string[] | undefined,
    [options?: { includeWakeups?: boolean }]
  >(() => []);
  const addRecord = (record: FakeRecord) => {
    const live = Object.assign(record, {
      token: `query-${records.size}`,
      query: {},
      activityHold: { readLiveWork },
    });
    records.set(record.tabId, live);
    if (record.realSessionId) records.set(record.realSessionId, live);
  };
  addRecord({
    tabId: CALLER,
    realSessionId: CALLER_SDK,
    config: {
      projectPath: root,
      workspaceId: root,
      sessionName: 'Refactor auth',
    },
    permissionLevel: 'yolo',
    currentModel: 'claude-sonnet-4-5',
  });
  const endSession = jest.fn<Promise<void>, [string, string]>(
    async () => undefined,
  );
  const lifecycle = {
    find: jest.fn((id: string) => records.get(id)),
    endSession,
    endSessionIfTokenMatches: jest.fn(
      async (id: string, _token: string, cause: string) => {
        await endSession(id, cause);
        return true;
      },
    ),
  };
  const turnState = { forceIdle: jest.fn() };
  const stopLogger = { error: jest.fn(), warn: jest.fn(), info: jest.fn() };
  const chain = {
    append: jest.fn(
      async (_from: string, _to: string, _workspace?: string) => undefined,
    ),
    read: jest.fn(async () => [] as readonly string[]),
    onLinkWritten: jest.fn(() => () => undefined),
  };
  const idListeners: Array<
    (payload: {
      tabId: string | undefined;
      realSessionId: string;
      previousSessionId?: string;
      timestamp: number;
    }) => void
  > = [];
  const idResolved = {
    register: jest.fn(
      (
        cb: (payload: {
          tabId: string | undefined;
          realSessionId: string;
          previousSessionId?: string;
          timestamp: number;
        }) => void,
      ) => {
        idListeners.push(cb);
        return () => {
          const index = idListeners.indexOf(cb);
          if (index >= 0) idListeners.splice(index, 1);
        };
      },
    ),
  };
  const notifyResolved = (payload: {
    tabId: string | undefined;
    realSessionId: string;
    previousSessionId?: string;
  }): void => {
    for (const cb of [...idListeners]) cb({ timestamp: 1, ...payload });
  };
  const endListeners: Array<(event: { sessionId: string }) => void> = [];
  const sessionEnds = {
    register: (cb: (event: { sessionId: string }) => void) => {
      endListeners.push(cb);
      return () => undefined;
    },
  };
  const children = new Set<string>();
  // The depth guard is faked; the parent links are a real registry.
  const links = new SessionChildRegistry();
  const registry = {
    isChild: jest.fn((id: string | undefined) => !!id && children.has(id)),
    childrenOf: jest.fn((ids: readonly (string | undefined)[]) =>
      links.childrenOf(ids),
    ),
    reparent: jest.fn(
      (childId: string, parent: string, parentSdk: string | undefined) =>
        links.reparent(childId, parent, parentSdk),
    ),
    get: jest.fn((id: string | undefined) => links.get(id)),
  };
  const agents = {
    listTrackedAgents: jest.fn<
      Array<{ agentId: string; status: string; parentSessionId: string }>,
      []
    >(() => []),
    adoptLanes: jest.fn(
      (_from: readonly string[], _to: string): string[] => [],
    ),
    settleLaneAdoption: jest.fn(
      (_ids: readonly string[], _outcome: 'kept' | 'reverted'): void =>
        undefined,
    ),
  };
  const workspace = { getWorkspaceFolders: jest.fn(() => [root]) };
  const lines: string[] = [];
  const output = { appendLine: jest.fn((line: string) => lines.push(line)) };
  const adapter = { isSessionActive: jest.fn(() => true) };
  const mcpStatus = { getPort: jest.fn((): number | null => 4321) };
  const host = {
    startChildSession: jest.fn(),
    startHandoffSession: jest.fn(
      async (
        input: HandoffChatSessionStartInput,
      ): Promise<ChildChatSessionStartOutcome> => {
        // The new session is an ordinary chat session the lifecycle now knows.
        addRecord({
          tabId: input.tabId,
          realSessionId: null,
          config: {
            projectPath: input.cwd,
            workspaceId: input.workspaceRoot,
            sessionName: input.sessionName,
          },
          permissionLevel: input.permissionLevel ?? 'ask',
          currentModel: input.model ?? '',
        });
        return { started: true, uiAnnounced: true };
      },
    ),
  };
  const closer = { close: jest.fn(async () => ({ kind: 'closed' as const })) };

  const containerWith = (hostValue: unknown): DependencyContainer => {
    const scope = rootContainer.createChildContainer();
    if (hostValue !== null) {
      scope.register(CLI_AGENT_RUNTIME_TOKENS.CHILD_CHAT_SESSION_HOST, {
        useValue: hostValue,
      });
    }
    scope.register(CLI_AGENT_RUNTIME_TOKENS.HANDOFF_PREDECESSOR_CLOSER, {
      useValue: closer,
    });
    return scope;
  };

  const build = (
    overrides: {
      adapter?: unknown;
      container?: DependencyContainer | null;
      mcpStatus?: unknown;
      turnState?: unknown;
      logger?: unknown;
      idResolved?: unknown;
      chain?: unknown;
      spawner?: unknown;
      liveChatSessions?: LiveChatSessionResolver;
      backgroundUse?: unknown;
    } = {},
  ) =>
    new SessionHandoffService(
      registry as never,
      lifecycle as never,
      workspace as never,
      output as never,
      agents as never,
      ('adapter' in overrides ? overrides.adapter : adapter) as never,
      'container' in overrides
        ? (overrides.container ?? null)
        : containerWith(host),
      ('mcpStatus' in overrides ? overrides.mcpStatus : mcpStatus) as never,
      ('turnState' in overrides ? overrides.turnState : turnState) as never,
      ('logger' in overrides ? overrides.logger : stopLogger) as never,
      ('idResolved' in overrides ? overrides.idResolved : idResolved) as never,
      ('chain' in overrides ? overrides.chain : chain) as never,
      ackStore,
      ('spawner' in overrides ? overrides.spawner : null) as never,
      sessionEnds as never,
      overrides.liveChatSessions,
      undefined,
      overrides.backgroundUse as never,
    );

  const request = (
    overrides: Partial<SessionHandoffRequest> = {},
  ): SessionHandoffRequest => ({
    callerSessionId: CALLER,
    handoffPath,
    prompt: PROMPT,
    ...overrides,
  });

  return {
    service: build(),
    build,
    containerWith,
    request,
    readLiveWork,
    host,
    records,
    addRecord,
    children,
    workspace,
    lines,
    output,
    mcpStatus,
    registry,
    links,
    agents,
    lifecycle,
    turnState,
    stopLogger,
    chain,
    ackStore,
    closer,
    notifyResolved,
    notifyEnded: (sessionId: string) =>
      endListeners.forEach((cb) => cb({ sessionId })),
    notifyEndedWith: (
      sessionId: string,
      cause: string,
      zeroOutwardEvents?: boolean,
    ) =>
      endListeners.forEach((cb) =>
        cb({ sessionId, cause, zeroOutwardEvents } as { sessionId: string }),
      ),
  };
}

function scopedAckStorage() {
  const documents = new Map<string, Map<string, unknown>>([
    [root, new Map()],
    [outside, new Map()],
    ['proxy', new Map()],
  ]);
  let outsideUnreadable = false;
  const delegate = (path: string): IStateStorage => ({
    get: <T>(key: string) => documents.get(path)?.get(key) as T | undefined,
    update: async (key, value) => {
      documents.get(path)?.set(key, value);
    },
    keys: () => [...(documents.get(path)?.keys() ?? [])],
  });
  const current = delegate(root);
  const other = delegate(outside);
  const proxy = delegate('proxy');
  const unavailable = new Error('newer handoff document unavailable');
  const failing = {
    ...other,
    getReadinessState: () => ({ status: 'not-ready' as const }),
    whenReady: async () => {
      throw unavailable;
    },
  };
  const storage = {
    get: <T>(key: string) => proxy.get<T>(key),
    update: (key: string, value: unknown) => proxy.update(key, value),
    keys: () => proxy.keys(),
    getAllWorkspacePaths: () => [root, outside],
    getStorageForWorkspace: (path: string) =>
      path === root
        ? current
        : path === outside
          ? outsideUnreadable
            ? failing
            : other
          : undefined,
  };
  const setNewerRecord = (record: object) => {
    documents.get(outside)?.set(HANDOFF_ACK_STORAGE_KEY, {
      schemaVersion: 1,
      records: [record],
    });
  };
  return {
    storage,
    setNewerRecord,
    makeOutsideUnreadable: () => {
      outsideUnreadable = true;
    },
  };
}

async function closePendingHandoff(h: ReturnType<typeof makeHarness>) {
  const started = await h.service.handoff(h.request());
  if (!started.ok) throw new Error('handoff should start');
  h.service.onCallerTurnFlushed({ tabId: CALLER, sessionId: CALLER_SDK });
  expect(
    await h.ackStore.compareAndSet(CALLER, 'recorded', {
      state: 'closePending',
    }),
  ).toBe(true);
  const record = await h.ackStore.findByPredecessor(CALLER);
  if (!record) throw new Error('handoff record missing');
  return {
    record,
    request: {
      callerSessionId: started.tabId,
      predecessorSessionId: CALLER,
      handoffPath,
    },
  };
}

/** A child record of `parent`, stored through a real reservation. */
function addLink(
  links: SessionChildRegistry,
  childSessionId: string,
  overrides: Partial<SessionChildRecord> = {},
): SessionChildRecord {
  const reservation = links.reserveSlot(Number.MAX_SAFE_INTEGER);
  if (!reservation) throw new Error('no slot');
  return links.add(
    {
      childSessionId,
      parentSessionId: CALLER,
      label: `child ${childSessionId}`,
      task: 'do the thing',
      branch: `feat/${childSessionId}`,
      baseRef: 'abc123',
      workspaceRoot: root,
      worktreePath: join(root, childSessionId),
      deliverables: [],
      subagentPtahTools: 'available',
      startedAt: '2026-10-01T10:00:00.000Z',
      turnsSettled: 0,
      reportsDelivered: 0,
      reportsRefused: 0,
      ...overrides,
    },
    reservation,
  );
}

describe('SessionHandoffService', () => {
  it('returns unavailable when identity cannot be resolved', async () => {
    const h = makeHarness();
    await expect(
      h.service.status({ tabId: CALLER, sessionId: '', workspaceRoot: root }),
    ).resolves.toEqual({ state: 'unavailable', successorSessionId: null });
  });
  it('returns read-only status and hides mismatched identities', async () => {
    const h = makeHarness();
    await h.ackStore.record({
      predecessorTabId: CALLER,
      predecessorSdkId: CALLER_SDK,
      successorTabId: CALLER_NEW_TAB,
      successorSdkId: 'sdk-successor',
      workspaceRoot: root,
      handoffPath,
      state: 'closePending',
    });
    const query = { tabId: CALLER, sessionId: CALLER_SDK, workspaceRoot: root };
    await expect(h.service.status(query)).resolves.toEqual({
      state: 'closePending',
      successorSessionId: 'sdk-successor',
    });
    await expect(
      h.service.status({ ...query, sessionId: 'wrong' }),
    ).resolves.toEqual({ state: 'absent', successorSessionId: null });
  });

  it('does not report absence for a known in-flight handoff with no persisted record', async () => {
    const h = makeHarness();
    h.service['inFlight'].set(CALLER, CALLER_NEW_TAB);
    h.service['inFlightSdkIds'].set(CALLER, CALLER_SDK);
    await expect(
      h.service.status({
        tabId: CALLER,
        sessionId: CALLER_SDK,
        workspaceRoot: root,
      }),
    ).resolves.toEqual({ state: 'unavailable', successorSessionId: null });
  });

  it('logs a storage read failure and returns unavailable', async () => {
    const failure = new Error('storage read failed');
    const storage: IStateStorage = {
      get: () => {
        throw failure;
      },
      update: jest.fn(async () => undefined),
      keys: () => [],
    };
    const h = makeHarness(storage);
    await expect(
      h.service.status({
        tabId: CALLER,
        sessionId: CALLER_SDK,
        workspaceRoot: root,
      }),
    ).resolves.toEqual({ state: 'unavailable', successorSessionId: null });
    expect(h.stopLogger.error).toHaveBeenCalledWith(
      expect.stringContaining('handoff status lookup failed'),
      failure,
    );
    expect(storage.update).not.toHaveBeenCalled();
  });
  it('retries a closePending acknowledgement when a newer handoff document is unreadable', async () => {
    const fixture = scopedAckStorage();
    const h = makeHarness(fixture.storage);
    const { record, request } = await closePendingHandoff(h);
    fixture.setNewerRecord({
      ...record,
      workspaceRoot: outside,
      successorTabId: 'new-successor',
      generation: (record.generation ?? 0) + 1,
      state: 'recorded',
    });
    fixture.makeOutsideUnreadable();

    await expect(h.service.acknowledge(request)).resolves.toMatchObject({
      status: 'retryable-failure',
    });
    expect(h.closer.close).not.toHaveBeenCalled();
  });

  it('refuses a closePending acknowledgement superseded in a readable document', async () => {
    const fixture = scopedAckStorage();
    const h = makeHarness(fixture.storage);
    const { record, request } = await closePendingHandoff(h);
    fixture.setNewerRecord({
      ...record,
      workspaceRoot: outside,
      successorTabId: 'new-successor',
      generation: (record.generation ?? 0) + 1,
      state: 'recorded',
    });

    await expect(h.service.acknowledge(request)).resolves.toMatchObject({
      status: 'refused',
    });
    expect(h.closer.close).not.toHaveBeenCalled();
  });

  it('closes the current successor from closePending and records completion', async () => {
    const h = makeHarness();
    const { request } = await closePendingHandoff(h);

    await expect(h.service.acknowledge(request)).resolves.toMatchObject({
      status: 'closed',
    });
    expect(h.closer.close).toHaveBeenCalledTimes(1);
    expect(await h.ackStore.findByPredecessor(CALLER)).toMatchObject({
      state: 'closeCompleted',
    });
  });

  it('reports closed when completion persistence rejects after the closer succeeds', async () => {
    const h = makeHarness();
    const { request } = await closePendingHandoff(h);
    jest
      .spyOn(h.ackStore, 'compareAndSet')
      .mockRejectedValueOnce(new Error('completion write unavailable'));

    await expect(h.service.acknowledge(request)).resolves.toMatchObject({
      status: 'closed',
    });
    expect(h.closer.close).toHaveBeenCalledTimes(1);
    expect(await h.ackStore.findByPredecessor(CALLER)).toMatchObject({
      state: 'closePending',
    });
  });

  it('refuses an acknowledgement replaced before transition without closing the predecessor', async () => {
    const h = makeHarness();
    const started = await h.service.handoff(h.request());
    if (!started.ok) throw new Error('handoff should start');
    h.service.onCallerTurnFlushed({ tabId: CALLER, sessionId: CALLER_SDK });
    const previous = await h.ackStore.findByPredecessor(CALLER);
    if (!previous) throw new Error('handoff record missing');
    const transition = h.ackStore.transition.bind(h.ackStore);
    jest
      .spyOn(h.ackStore, 'transition')
      .mockImplementationOnce(async (...args) => {
        await h.ackStore.record({ ...previous, successorTabId: 'replacement' });
        return transition(...args);
      });
    await expect(
      h.service.acknowledge({
        callerSessionId: started.tabId,
        predecessorSessionId: CALLER,
        handoffPath,
      }),
    ).resolves.toMatchObject({
      status: 'refused',
      reason: 'handoff record superseded by a newer handoff',
    });
    expect(h.closer.close).not.toHaveBeenCalled();
    expect(h.lifecycle.endSession).not.toHaveBeenCalled();
    expect(await h.ackStore.findByPredecessor(CALLER)).toMatchObject({
      successorTabId: 'replacement',
      state: 'recorded',
    });
  });
  it('requires the recorded successor and exact file before closing after flush', async () => {
    const h = makeHarness();
    const started = await h.service.handoff(h.request());
    if (!started.ok) throw new Error('handoff should start');
    h.service.onCallerTurnFlushed({ tabId: CALLER, sessionId: CALLER_SDK });
    expect(h.lifecycle.endSession).not.toHaveBeenCalled();
    const request = {
      callerSessionId: started.tabId,
      predecessorSessionId: CALLER,
      handoffPath,
    };
    expect(
      (await h.service.acknowledge({ ...request, callerSessionId: CALLER }))
        .status,
    ).toBe('refused');
    expect(
      (
        await h.service.acknowledge({
          ...request,
          handoffPath: join(outside, 'HANDOFF.md'),
        })
      ).status,
    ).toBe('refused');
    expect(h.closer.close).not.toHaveBeenCalled();
    const first = await h.service.acknowledge(request);
    expect(first.status).toBe('closed');
    expect(await h.service.acknowledge(request)).toMatchObject({
      status: 'already-closed',
    });
    expect(h.lifecycle.endSession).toHaveBeenCalledTimes(1);
    expect(h.closer.close).toHaveBeenCalledTimes(1);
    expect(h.closer.close).toHaveBeenCalledWith(CALLER, CALLER_SDK);
  });
  it.each(['codex-app-server', 'provider-session'] as const)(
    'starts a successor and retires a %s predecessor after verified acknowledgement',
    async (runtime) => {
      const h = makeHarness();
      const closeSession = jest.fn().mockResolvedValue(undefined);
      const scope = h.containerWith(h.host);
      scope.register(
        runtime === 'codex-app-server'
          ? SDK_TOKENS.CODEX_CHAT_ADAPTER
          : SDK_TOKENS.PROVIDER_SESSION_CHAT_ADAPTER,
        { useValue: { closeSession } },
      );
      h.host.startHandoffSession.mockImplementationOnce(async (input) => {
        h.notifyResolved({ tabId: input.tabId, realSessionId: CALLER_NEW_TAB });
        return { started: true, uiAnnounced: true };
      });
      const service = h.build({
        container: scope,
        liveChatSessions: {
          resolve: (id) =>
            id === CALLER || id === CALLER_SDK
              ? {
                  kind: 'resolved',
                  session: {
                    runtime,
                    sessionId: CALLER_SDK,
                    tabId: CALLER,
                    workspaceRoot: root,
                    cwd: root,
                  },
                }
              : { kind: 'unresolved' },
        },
      });
      const started = await service.handoff(h.request());
      if (!started.ok) throw new Error('handoff should start');
      expect(h.host.startHandoffSession).toHaveBeenCalledWith(
        expect.objectContaining({
          expectedRuntime: runtime,
          workspaceRoot: root,
          cwd: root,
        }),
      );
      service.onCallerTurnFlushed({ tabId: CALLER, sessionId: CALLER_SDK });
      expect(closeSession).not.toHaveBeenCalled();
      const acknowledgement = {
        callerSessionId: CALLER_NEW_TAB,
        predecessorSessionId: CALLER,
        handoffPath,
      };
      expect(
        (
          await service.acknowledge({
            ...acknowledgement,
            callerSessionId: CALLER_SDK,
          })
        ).status,
      ).toBe('refused');
      expect((await service.acknowledge(acknowledgement)).status).toBe(
        'closed',
      );
      expect(closeSession).toHaveBeenCalledWith(CALLER_SDK);
      expect(h.lifecycle.endSession).not.toHaveBeenCalled();
    },
  );

  it('removes a reservation when the predecessor ends', async () => {
    const h = makeHarness();
    await h.service.handoff(h.request());
    expect(h.service['handedOff'].has(CALLER)).toBe(true);
    h.notifyEnded(CALLER);
    expect(h.service['handedOff'].has(CALLER)).toBe(false);
  });

  it('acknowledges after the handoff file is removed during start', async () => {
    const h = makeHarness();
    const path = join(root, 'removed-handoff.md');
    writeFileSync(path, 'handoff');
    h.host.startHandoffSession.mockImplementationOnce(async () => {
      rmSync(path);
      return { started: true, uiAnnounced: true };
    });
    const started = await h.service.handoff(h.request({ handoffPath: path }));
    if (!started.ok) throw new Error('handoff should start');
    h.service.onCallerTurnFlushed({ tabId: CALLER, sessionId: CALLER_SDK });
    expect(
      await h.service.acknowledge({
        callerSessionId: started.tabId,
        predecessorSessionId: CALLER,
        handoffPath: path,
      }),
    ).toMatchObject({ status: 'closed' });
  });

  it('recovers an unpersisted acknowledgement by predecessor SDK id', async () => {
    const h = makeHarness();
    jest
      .spyOn(h.ackStore, 'record')
      .mockRejectedValueOnce(new Error('temporary'));
    const started = await h.service.handoff(h.request());
    if (!started.ok) throw new Error('handoff should start');
    h.service.onCallerTurnFlushed({ tabId: CALLER, sessionId: CALLER_SDK });
    expect(
      await h.service.acknowledge({
        callerSessionId: started.tabId,
        predecessorSessionId: CALLER_SDK,
        handoffPath,
      }),
    ).toMatchObject({ status: 'closed' });
  });

  it('recovers an unpersisted acknowledgement after the successor SDK id resolves', async () => {
    const h = makeHarness();
    jest
      .spyOn(h.ackStore, 'record')
      .mockRejectedValueOnce(new Error('temporary'));
    const started = await h.service.handoff(h.request());
    if (!started.ok) throw new Error('handoff should start');
    const sdkId = '99999999-aaaa-4bbb-8ccc-dddddddddddd';
    h.notifyResolved({ tabId: started.tabId, realSessionId: sdkId });
    h.service.onCallerTurnFlushed({ tabId: CALLER, sessionId: CALLER_SDK });
    expect(
      await h.service.acknowledge({
        callerSessionId: sdkId,
        predecessorSessionId: CALLER,
        handoffPath,
      }),
    ).toMatchObject({ status: 'closed' });
  });

  it('starts a top-level session in the caller cwd with its permission, model and descriptor', async () => {
    const h = makeHarness();

    const result = await h.service.handoff(h.request());

    expect(result).toEqual({
      ok: true,
      tabId: expect.any(String),
      label: 'Continued: Refactor auth',
      workspaceRoot: root,
      cwd: root,
      tabOpened: true,
      adoptedLanes: [],
      adoptedChildSessions: [],
    });
    expect(h.host.startHandoffSession).toHaveBeenCalledTimes(1);
    const input = h.host.startHandoffSession.mock.calls[0][0];
    expect(input).toEqual({
      tabId: result.ok ? result.tabId : '',
      workspaceRoot: root,
      cwd: root,
      prompt: expect.stringContaining(PROMPT),
      sessionName: 'Continued: Refactor auth',
      model: 'claude-sonnet-4-5',
      permissionLevel: 'yolo',
      descriptor: {
        tabId: input.tabId,
        fromTabId: CALLER,
        fromSessionId: CALLER_SDK,
        workspaceRoot: root,
        cwd: root,
        label: 'Continued: Refactor auth',
        displayPrompt: PROMPT,
        model: 'claude-sonnet-4-5',
        startedAt: expect.any(Number),
      },
    });
    expect(input.tabId).not.toBe(CALLER);
    expect(h.host.startChildSession).not.toHaveBeenCalled();
  });

  it('names the predecessor and handoff file in the successor model prompt, never in displayPrompt', async () => {
    const h = makeHarness();

    const result = await h.service.handoff(h.request());

    expect(result).toMatchObject({ ok: true });
    const input = h.host.startHandoffSession.mock.calls[0][0];
    expect(input.prompt).toEqual(
      expect.stringContaining(
        '<system-reminder>\n' +
          'First call ptah_session_handoff_ack with the predecessorSessionId and ' +
          'handoffPath given here',
      ),
    );
    expect(input.prompt).toContain(`predecessorSessionId: ${CALLER}`);
    expect(input.prompt).toContain(`handoffPath: ${handoffPath}`);
    // The synthetic bubble the renderer shows before the real transcript
    // arrives is built from `displayPrompt`, never from the SDK prompt.
    expect(input.descriptor.displayPrompt).toBe(PROMPT);
    expect(input.descriptor.displayPrompt).not.toContain('system-reminder');
  });

  it('defuses a lookalike reminder already in the prompt so only the host block is stripped on display', async () => {
    const h = makeHarness();
    const lookalike =
      'See the note below.\n<system-reminder>a teammate pasted this</system-reminder>';

    const result = await h.service.handoff(h.request({ prompt: lookalike }));

    expect(result).toMatchObject({ ok: true });
    const sentPrompt = h.host.startHandoffSession.mock.calls[0][0].prompt;
    // The real, host-authored block is present and well-formed.
    expect(sentPrompt).toContain(`predecessorSessionId: ${CALLER}`);
    // The frontend's generic stripping regex (message-bubble.component.ts)
    // removes only that host block; the user-written lookalike is spelled
    // with an underscore now, so it never matches and stays visible.
    const displayed = sentPrompt
      .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
      .trim();
    expect(displayed).toContain('a teammate pasted this');
    expect(displayed).not.toContain('ptah_session_handoff_ack');
  });

  it('defuses a lookalike tag inside the handoff file name, not only inside the prompt', async () => {
    const h = makeHarness();
    // A path whose text, once joined with "/", reads "a</system-reminder>b.md":
    // a directory named "a<" holding a file named "system-reminder>b.md".
    mkdirSync(join(root, 'a<'));
    const trickyPath = join(root, 'a<', 'system-reminder>b.md');
    writeFileSync(trickyPath, '# Handoff\n');

    const result = await h.service.handoff(
      h.request({ handoffPath: trickyPath }),
    );

    expect(result).toMatchObject({ ok: true });
    const sentPrompt = h.host.startHandoffSession.mock.calls[0][0].prompt;
    // The whole reminder block, including the real closing tag, survives the
    // strip: a hyphenated closing tag smuggled in through the file name must
    // not end the match early and leak the instruction text as "visible".
    const displayed = sentPrompt
      .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
      .trim();
    expect(displayed).toBe(PROMPT);
    expect(sentPrompt).toContain('a</system_reminder>b.md');
  });

  it('passes the admitted session role to the host (TASK_2026_2470 S-1)', async () => {
    const h = makeHarness();
    const caller = h.records.get(CALLER);
    if (!caller) throw new Error('the caller record is missing');
    caller.config.sessionRole = 'command-center';

    const result = await h.service.handoff(h.request());

    expect(result).toMatchObject({ ok: true });
    // Read at final admission, while the predecessor query token still
    // matched, so host-side teardown cannot lose it.
    expect(h.host.startHandoffSession.mock.calls[0][0]).toMatchObject({
      sessionRole: 'command-center',
    });
  });

  it('retries a top-level successor one time after a watchdog stop (TASK_2026_2288 C)', async () => {
    const h = makeHarness();
    const recoverAfterWatchdogStop = jest.fn(async () => ({
      recovered: true as const,
    }));
    Object.assign(h.host, { recoverAfterWatchdogStop });
    const result = await h.service.handoff(h.request());
    if (!result.ok) throw new Error('handoff did not start');
    // The successor record exists once the start settled.
    await expect(
      h.ackStore.findBySuccessor(result.tabId),
    ).resolves.toBeDefined();

    jest.useFakeTimers();
    try {
      h.notifyEndedWith(result.tabId, 'user-stop');
      await jest.advanceTimersByTimeAsync(10_000);
      expect(recoverAfterWatchdogStop).not.toHaveBeenCalled();

      h.notifyEndedWith(result.tabId, 'provider-no-response', true);
      await jest.advanceTimersByTimeAsync(10_000);
      expect(recoverAfterWatchdogStop).toHaveBeenCalledTimes(1);
      expect(recoverAfterWatchdogStop).toHaveBeenCalledWith(
        expect.objectContaining({
          tabId: result.tabId,
          senderName: 'Ptah recovery',
          endedAt: expect.any(Number),
        }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('uses a given label, truncated to 60 characters', async () => {
    const h = makeHarness();

    const result = await h.service.handoff(
      h.request({ label: 'x'.repeat(80) }),
    );

    expect(result.ok && result.label).toHaveLength(60);
  });

  it('omits the model when the caller has none, and reports a tab no webview took', async () => {
    const h = makeHarness();
    const caller = h.records.get(CALLER);
    if (caller) caller.currentModel = '';
    h.host.startHandoffSession.mockResolvedValueOnce({
      started: true,
      uiAnnounced: false,
    });

    const result = await h.service.handoff(h.request());

    expect(result).toMatchObject({ ok: true, tabOpened: false });
    expect(h.host.startHandoffSession.mock.calls[0][0]).not.toHaveProperty(
      'model',
    );
  });

  it('never logs the prompt text', async () => {
    const h = makeHarness();

    await h.service.handoff(h.request());
    await h.service.handoff(h.request());

    expect(h.lines).toHaveLength(2);
    expect(h.lines.every((line) => line.startsWith('[SessionHandoff]'))).toBe(
      true,
    );
    expect(h.lines.join('\n')).not.toContain(PROMPT);
  });

  describe('refusals', () => {
    it('succeeds a child in its worktree without starting a top-level session', async () => {
      const h = makeHarness();
      h.children.add(CALLER);
      const successor = {
        childSessionId: CALLER_NEW_TAB,
        label: 'Next child',
        workspaceRoot: root,
        worktreePath: root,
      };
      const spawner = {
        succeed: jest.fn().mockResolvedValue({
          ok: true,
          successor,
          adoptedLanes: ['lane-1'],
          tabOpened: true,
        }),
      };
      const request = h.request({ label: 'Next child' });
      await expect(h.build({ spawner }).handoff(request)).resolves.toEqual({
        ok: true,
        tabId: CALLER_NEW_TAB,
        label: 'Next child',
        workspaceRoot: root,
        cwd: root,
        tabOpened: true,
        adoptedLanes: ['lane-1'],
        adoptedChildSessions: [],
      });
      expect(spawner.succeed).toHaveBeenCalledTimes(1);
      expect(spawner.succeed).toHaveBeenCalledWith({
        callerSessionId: CALLER,
        handoffPath,
        prompt: PROMPT,
        label: 'Next child',
      });
      expect(h.host.startHandoffSession).not.toHaveBeenCalled();
    });

    it.each([
      ['not-a-live-child', 'unattributed-caller'],
      ['succession-in-progress', 'already-handed-off'],
      ['max-successions-reached', 'child-session'],
      ['chat-runtime-unavailable', 'chat-runtime-unavailable'],
      ['session-start-failed', 'session-start-failed'],
    ])('maps child succession refusal %s', async (refusal, mapped) => {
      const h = makeHarness();
      h.children.add(CALLER);
      const spawner = {
        succeed: jest
          .fn()
          .mockResolvedValue({ ok: false, refusal, detail: 'specific detail' }),
      };
      await expect(h.build({ spawner }).handoff(h.request())).resolves.toEqual({
        ok: false,
        refusal: mapped,
        detail: 'specific detail',
      });
    });

    it('checks the child handoff file before calling the spawner', async () => {
      const h = makeHarness();
      h.children.add(CALLER);
      const spawner = { succeed: jest.fn() };
      await expect(
        h
          .build({ spawner })
          .handoff(h.request({ handoffPath: join(root, 'missing.md') })),
      ).resolves.toMatchObject({ ok: false, refusal: 'handoff-file-missing' });
      expect(spawner.succeed).not.toHaveBeenCalled();
    });

    it('never opens a top-level session for a resumed limited child (empty registry)', async () => {
      const h = makeHarness();
      // After a restart the child registry is empty; only the spawner knows
      // the caller as a limited child through its stored policy mark.
      const spawner = {
        isChildSession: jest.fn(() => true),
        succeed: jest.fn().mockResolvedValue({
          ok: false,
          refusal: 'not-a-live-child',
          detail: 'no live child',
        }),
      };
      await expect(
        h.build({ spawner }).handoff(h.request()),
      ).resolves.toMatchObject({
        ok: false,
      });
      expect(h.host.startHandoffSession).not.toHaveBeenCalled();
    });

    it('treats a resumed limited child acknowledgement as unnecessary', async () => {
      const h = makeHarness();
      const spawner = {
        isChildSession: jest.fn(() => true),
        succeed: jest.fn(),
      };
      await expect(
        h.build({ spawner }).acknowledge({
          callerSessionId: CALLER,
          predecessorSessionId: CALLER_SDK,
          handoffPath,
        }),
      ).resolves.toMatchObject({ status: 'already-closed' });
    });

    it('treats a successor child acknowledgement as unnecessary', async () => {
      const h = makeHarness();
      h.children.add(CALLER);
      await expect(
        h.service.acknowledge({
          callerSessionId: CALLER,
          predecessorSessionId: CALLER_SDK,
          handoffPath,
        }),
      ).resolves.toEqual({
        status: 'already-closed',
        reason:
          'A successor child needs no acknowledgement; the host retires its predecessor.',
      });
    });
    it('lets the spawner retire the predecessor when a successor child acknowledges', async () => {
      const h = makeHarness();
      h.children.add(CALLER);
      const spawner = {
        succeed: jest.fn(),
        retireAcknowledgedPredecessor: jest.fn(() => 'retired' as const),
      };
      await expect(
        h.build({ spawner }).acknowledge({
          callerSessionId: CALLER,
          predecessorSessionId: CALLER_SDK,
          handoffPath,
        }),
      ).resolves.toMatchObject({ status: 'already-closed' });
      expect(spawner.retireAcknowledgedPredecessor).toHaveBeenCalledWith(
        CALLER,
      );
      expect(h.lifecycle.endSession).not.toHaveBeenCalled();
    });
    it('lets a successor retry while its late-start record is being written', async () => {
      const h = makeHarness();
      await expect(
        h.service.acknowledge({
          callerSessionId: CALLER_NEW_TAB,
          predecessorSessionId: CALLER,
          handoffPath,
        }),
      ).resolves.toMatchObject({ status: 'retryable-failure' });
    });
    describe('session-private', () => {
      const readerFor = (marked: string | null) => ({
        isBackgroundUseOff: jest.fn(async (id: string) => id === marked),
      });

      it('refuses a marked caller named by its tab id', async () => {
        const h = makeHarness();
        const service = h.build({ backgroundUse: readerFor(CALLER_SDK) });

        await expect(service.handoff(h.request())).resolves.toEqual({
          ok: false,
          refusal: 'session-private',
          detail: 'this session is private',
        });
        expect(h.host.startHandoffSession).not.toHaveBeenCalled();
      });

      it('refuses a marked child before its succession', async () => {
        const h = makeHarness();
        h.children.add(CALLER);
        const spawner = { succeed: jest.fn() };
        const service = h.build({
          spawner,
          backgroundUse: readerFor(CALLER_SDK),
        });

        await expect(service.handoff(h.request())).resolves.toMatchObject({
          ok: false,
          refusal: 'session-private',
        });
        expect(spawner.succeed).not.toHaveBeenCalled();
      });

      it('does not start a session when the mark cannot be read', async () => {
        const h = makeHarness();
        const service = h.build({
          backgroundUse: {
            isBackgroundUseOff: jest.fn().mockRejectedValue(new Error('io')),
          },
        });

        await expect(service.handoff(h.request())).resolves.toMatchObject({
          ok: false,
          refusal: 'session-start-failed',
        });
        expect(h.host.startHandoffSession).not.toHaveBeenCalled();
      });

      it.each([
        ['an unmarked caller', readerFor(null)],
        ['a host without the reader', undefined],
      ])('proceeds for %s', async (_name, backgroundUse) => {
        const h = makeHarness();
        const service = h.build({ backgroundUse });

        await expect(service.handoff(h.request())).resolves.toMatchObject({
          ok: true,
        });
        expect(h.host.startHandoffSession).toHaveBeenCalledTimes(1);
      });
    });

    it('chat-runtime-unavailable: no host registered', async () => {
      const h = makeHarness();
      const service = h.build({ container: null });

      await expect(service.handoff(h.request())).resolves.toMatchObject({
        ok: false,
        refusal: 'chat-runtime-unavailable',
      });
    });

    it('chat-runtime-unavailable: no agent adapter', async () => {
      const h = makeHarness();
      const service = h.build({ adapter: null });

      await expect(service.handoff(h.request())).resolves.toMatchObject({
        ok: false,
        refusal: 'chat-runtime-unavailable',
      });
    });

    it.each([
      ['no caller id', undefined],
      ['a malformed caller id', 'not-a-session'],
      ['a caller with no live session', CALLER_NEW_TAB],
    ])('unattributed-caller: %s', async (_name, callerSessionId) => {
      const h = makeHarness();

      await expect(
        h.service.handoff(h.request({ callerSessionId })),
      ).resolves.toMatchObject({ ok: false, refusal: 'unattributed-caller' });
      expect(h.host.startHandoffSession).not.toHaveBeenCalled();
    });

    it.each([
      ['its tab id', CALLER],
      ['its SDK id', CALLER_SDK],
    ])('child-session: a child caller, known by %s', async (_name, id) => {
      const h = makeHarness();
      h.children.add(id);

      await expect(h.service.handoff(h.request())).resolves.toMatchObject({
        ok: false,
        refusal: 'child-session',
      });
      expect(h.host.startHandoffSession).not.toHaveBeenCalled();
    });

    it.each([
      ['no MCP status', null],
      ['a port-less MCP status', { getPort: () => null }],
    ])('mcp-unavailable: %s', async (_name, mcpStatus) => {
      const h = makeHarness();
      const service = h.build({ mcpStatus });

      await expect(service.handoff(h.request())).resolves.toMatchObject({
        ok: false,
        refusal: 'mcp-unavailable',
      });
    });

    it('no-workspace: the caller has no cwd', async () => {
      const h = makeHarness();
      const caller = h.records.get(CALLER);
      if (caller) caller.config = { sessionName: 'x' };

      await expect(h.service.handoff(h.request())).resolves.toMatchObject({
        ok: false,
        refusal: 'no-workspace',
      });
    });

    it('no-workspace: the caller cwd is outside the open folders', async () => {
      const h = makeHarness();
      const caller = h.records.get(CALLER);
      if (caller) caller.config = { projectPath: outside, workspaceId: root };

      await expect(h.service.handoff(h.request())).resolves.toMatchObject({
        ok: false,
        refusal: 'no-workspace',
        detail: expect.stringContaining(outside),
      });
    });

    it.each([
      ['a relative path', () => 'HANDOFF.md'],
      ['a missing file', () => join(root, 'MISSING.md')],
      ['a directory', () => join(root, 'a-directory')],
      ['a file outside the open folders', () => join(outside, 'HANDOFF.md')],
    ])('handoff-file-missing: %s', async (_name, path) => {
      const h = makeHarness();

      const result = await h.service.handoff(
        h.request({ handoffPath: path() }),
      );

      expect(result).toMatchObject({
        ok: false,
        refusal: 'handoff-file-missing',
        detail: expect.stringContaining(path()),
      });
      expect(h.host.startHandoffSession).not.toHaveBeenCalled();
    });

    it('handoff-file-missing: the detail carries a safe error kind, not the fs message', async () => {
      const h = makeHarness();
      const path = join(root, 'MISSING.md');

      const result = await h.service.handoff(h.request({ handoffPath: path }));

      expect(result).toMatchObject({
        ok: false,
        refusal: 'handoff-file-missing',
      });
      const detail = (result as { detail: string }).detail;
      expect(detail).not.toContain('no such file');
      expect(detail).toContain('could not be read');
      expect(detail).not.toContain('stat ');
    });

    it('session-start-failed: the host did not start the session', async () => {
      const h = makeHarness();
      h.host.startHandoffSession.mockResolvedValueOnce({
        started: false,
        error: 'workspace is unsafe',
      });

      await expect(h.service.handoff(h.request())).resolves.toEqual({
        ok: false,
        refusal: 'session-start-failed',
        detail: SESSION_HANDOFF_START_FAILED_DETAIL,
      });
    });

    it('session-start-failed: the host threw', async () => {
      const h = makeHarness();
      h.host.startHandoffSession.mockRejectedValueOnce(new Error('kaput'));

      await expect(h.service.handoff(h.request())).resolves.toEqual({
        ok: false,
        refusal: 'session-start-failed',
        detail: SESSION_HANDOFF_START_FAILED_DETAIL,
      });
    });

    it.each([
      [
        'throws',
        (): Promise<ChildChatSessionStartOutcome> =>
          Promise.reject(new TypeError(`could not send: ${PROMPT}`)),
      ],
      [
        'reports',
        (): Promise<ChildChatSessionStartOutcome> =>
          Promise.resolve({ started: false, error: `bad input ${PROMPT}` }),
      ],
      [
        'throws (prompt in message, name and code)',
        (): Promise<ChildChatSessionStartOutcome> => {
          const error = Object.assign(new Error(`could not send: ${PROMPT}`), {
            code: `E_${PROMPT}`,
          });
          error.name = `Quoting ${PROMPT}`;
          return Promise.reject(error);
        },
      ],
    ])(
      'session-start-failed: a host that %s an error quoting the prompt leaks it nowhere',
      async (_name, outcome) => {
        const h = makeHarness();
        h.host.startHandoffSession.mockImplementationOnce(outcome);

        const result = await h.service.handoff(h.request());

        expect(result).toEqual({
          ok: false,
          refusal: 'session-start-failed',
          detail: SESSION_HANDOFF_START_FAILED_DETAIL,
        });
        expect(JSON.stringify(result)).not.toContain(PROMPT);
        expect(h.output.appendLine).toHaveBeenCalled();
        for (const [line] of h.output.appendLine.mock.calls) {
          expect(line).not.toContain(PROMPT);
          expect(line).not.toContain('could not send');
        }
      },
    );

    it('already-handed-off: a second call names the earlier tab', async () => {
      const h = makeHarness();
      const first = await h.service.handoff(h.request());
      if (!first.ok) throw new Error('first handoff should start');

      const second = await h.service.handoff(h.request());

      expect(second).toEqual({
        ok: false,
        refusal: 'already-handed-off',
        detail: expect.stringContaining(first.tabId),
      });
      expect(h.host.startHandoffSession).toHaveBeenCalledTimes(1);
    });

    it('already-handed-off: the same SDK session from a new tab', async () => {
      const h = makeHarness();
      await h.service.handoff(h.request());
      h.addRecord({
        tabId: CALLER_NEW_TAB,
        realSessionId: CALLER_SDK,
        config: { projectPath: root },
        permissionLevel: 'ask',
        currentModel: '',
      });

      await expect(
        h.service.handoff(h.request({ callerSessionId: CALLER_NEW_TAB })),
      ).resolves.toMatchObject({ ok: false, refusal: 'already-handed-off' });
    });

    it('already-handed-off: a concurrent second call while the first starts', async () => {
      const h = makeHarness();
      let release: () => void = () => undefined;
      h.host.startHandoffSession.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = () => resolve({ started: true, uiAnnounced: true });
          }),
      );

      const first = h.service.handoff(h.request());
      // Let the first call pass its awaited file check and reach the host.
      while (h.host.startHandoffSession.mock.calls.length === 0) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      const second = await h.service.handoff(h.request());
      release();

      expect(second).toMatchObject({
        ok: false,
        refusal: 'already-handed-off',
      });
      await expect(first).resolves.toMatchObject({ ok: true });
    });

    it('already-handed-off: a concurrent call by the SDK id while the tab id call starts', async () => {
      const h = makeHarness();
      let release: () => void = () => undefined;
      h.host.startHandoffSession.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = () => resolve({ started: true, uiAnnounced: true });
          }),
      );

      const first = h.service.handoff(h.request({ callerSessionId: CALLER }));
      while (h.host.startHandoffSession.mock.calls.length === 0) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      const second = await h.service.handoff(
        h.request({ callerSessionId: CALLER_SDK }),
      );
      release();

      expect(second).toEqual({
        ok: false,
        refusal: 'already-handed-off',
        detail: `a handoff from this session to tab ${h.host.startHandoffSession.mock.calls[0]?.[0].tabId} is already in progress`,
      });
      await expect(first).resolves.toMatchObject({ ok: true });
      expect(h.host.startHandoffSession).toHaveBeenCalledTimes(1);
    });

    it('a failed start does not count as a handoff', async () => {
      const h = makeHarness();
      h.host.startHandoffSession.mockResolvedValueOnce({
        started: false,
        error: 'boom',
      });
      await h.service.handoff(h.request());

      await expect(h.service.handoff(h.request())).resolves.toMatchObject({
        ok: true,
      });
    });
  });

  describe('a host start that does not settle in time', () => {
    beforeEach(() => {
      jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    });
    afterEach(() => {
      jest.useRealTimers();
    });

    const flush = () => new Promise((resolve) => setImmediate(resolve));

    /** Runs a handoff past its deadline; the host start settles on `settle`. */
    async function startHanging(h: ReturnType<typeof makeHarness>) {
      let settle: (outcome: ChildChatSessionStartOutcome) => void = () =>
        undefined;
      h.host.startHandoffSession.mockImplementationOnce(
        () =>
          new Promise<ChildChatSessionStartOutcome>((resolve) => {
            settle = resolve;
          }),
      );
      const pending = h.service.handoff(h.request());
      while (h.host.startHandoffSession.mock.calls.length === 0) {
        await flush();
      }
      jest.advanceTimersByTime(SESSION_HANDOFF_START_TIMEOUT_MS);
      return {
        result: await pending,
        settle: (o: ChildChatSessionStartOutcome) => settle(o),
      };
    }

    it('refuses at the deadline, saying it may still open late', async () => {
      const h = makeHarness();

      const { result } = await startHanging(h);

      expect(result).toEqual({
        ok: false,
        refusal: 'session-start-timeout',
        detail: SESSION_HANDOFF_START_TIMEOUT_DETAIL,
      });
      expect(SESSION_HANDOFF_START_TIMEOUT_DETAIL).toContain(
        'may still open late',
      );
      expect(jest.getTimerCount()).toBe(1);
    });

    it('retains a predecessor reservation beyond 64 subsequent handoffs', async () => {
      const h = makeHarness();
      await h.service.handoff(h.request());
      for (let i = 0; i < 65; i++) {
        h.service['remember'](`other-${i}`, {
          sdkSessionId: null,
          tabId: `successor-${i}`,
        });
      }
      await expect(h.service.handoff(h.request())).resolves.toMatchObject({
        refusal: 'already-handed-off',
      });
      expect(h.host.startHandoffSession).toHaveBeenCalledTimes(1);
    });

    it('re-adopts work after absent reconciliation and late success but the ack never closes the predecessor', async () => {
      const h = makeHarness();
      h.agents.adoptLanes.mockReturnValue(['lane-a']);
      addLink(h.links, 'child-live');
      const { settle } = await startHanging(h);
      const tab = h.host.startHandoffSession.mock.calls[0][0].tabId;
      jest.advanceTimersByTime(SESSION_HANDOFF_RECONCILE_MS);
      await flush();
      expect(h.agents.settleLaneAdoption).toHaveBeenCalledWith(
        ['lane-a'],
        'reverted',
      );
      await expect(h.service.handoff(h.request())).resolves.toMatchObject({
        refusal: 'already-handed-off',
      });
      settle({ started: true, uiAnnounced: true });
      for (
        let i = 0;
        i < 30 && h.links.get('child-live')?.parentSessionId !== tab;
        i++
      )
        await flush();
      for (let i = 0; i < 10; i++) await flush();
      // Results that completed after the revert went to the predecessor:
      // the record keeps the identity binding but never permits the close.
      expect(await h.ackStore.findBySuccessor(tab)).toMatchObject({
        successorTabId: tab,
        keepPredecessor: true,
      });
      const ack = await h.service.acknowledge({
        callerSessionId: tab,
        predecessorSessionId: CALLER,
        handoffPath,
      });
      expect(ack.status).toBe('refused');
      expect(h.closer.close).not.toHaveBeenCalled();
      expect(h.lifecycle.endSession).not.toHaveBeenCalled();
      expect(h.links.get('child-live')?.parentSessionId).toBe(tab);
      expect(h.agents.settleLaneAdoption).toHaveBeenCalledWith(
        ['lane-a'],
        'kept',
      );
      await expect(h.service.handoff(h.request())).resolves.toMatchObject({
        refusal: 'already-handed-off',
      });
      expect(h.host.startHandoffSession).toHaveBeenCalledTimes(1);
    });

    it('withholds acknowledgement when re-adoption fails', async () => {
      const h = makeHarness();
      addLink(h.links, 'child-live');
      const { settle } = await startHanging(h);
      const tab = h.host.startHandoffSession.mock.calls[0][0].tabId;
      jest.advanceTimersByTime(SESSION_HANDOFF_RECONCILE_MS);
      await flush();
      h.agents.adoptLanes.mockImplementationOnce(() => {
        throw new Error('adoption failed');
      });
      settle({ started: true, uiAnnounced: true });
      for (let i = 0; i < 30; i++) await flush();
      expect(await h.ackStore.findBySuccessor(tab)).toBeUndefined();
      expect(h.links.get('child-live')?.parentSessionId).toBe(CALLER);
      expect(h.closer.close).not.toHaveBeenCalled();
    });

    it('retries a transient late acknowledgement record failure', async () => {
      const h = makeHarness();
      const record = jest
        .spyOn(h.ackStore, 'record')
        .mockRejectedValueOnce(new Error('temporary'));
      const { settle } = await startHanging(h);
      const tab = h.host.startHandoffSession.mock.calls[0][0].tabId;
      settle({ started: true, uiAnnounced: true });
      while (record.mock.calls.length === 0) await flush();
      await flush();
      jest.advanceTimersByTime(100);
      while (record.mock.calls.length < 2) await flush();
      await record.mock.results[1].value;
      expect(await h.ackStore.findBySuccessor(tab)).toBeDefined();
    });

    it('keeps adoption after a late success and records its real SDK id for acknowledgement', async () => {
      const h = makeHarness();
      h.agents.adoptLanes.mockReturnValue(['lane-a']);
      addLink(h.links, 'child-live');

      const { result, settle } = await startHanging(h);

      expect(result).toMatchObject({ ok: false });
      expect(h.agents.settleLaneAdoption).not.toHaveBeenCalled();
      const lateTab = h.host.startHandoffSession.mock.calls[0]?.[0].tabId;
      h.notifyResolved({
        tabId: lateTab,
        realSessionId: '99999999-aaaa-4bbb-8ccc-dddddddddddd',
      });

      settle({ started: true, uiAnnounced: true });
      while (h.agents.settleLaneAdoption.mock.calls.length === 0) await flush();

      expect(h.agents.settleLaneAdoption).toHaveBeenCalledWith(
        ['lane-a'],
        'kept',
      );
      expect(h.links.get('child-live')).toMatchObject({
        parentSessionId: lateTab,
        parentSdkSessionId: '99999999-aaaa-4bbb-8ccc-dddddddddddd',
      });
      expect(await h.ackStore.findBySuccessor(lateTab)).toMatchObject({
        successorSdkId: '99999999-aaaa-4bbb-8ccc-dddddddddddd',
      });
    });

    it('keeps the caller reserved and refuses another handoff after a late success', async () => {
      const h = makeHarness();
      const { settle } = await startHanging(h);

      await expect(
        h.service.handoff(h.request({ callerSessionId: CALLER_SDK })),
      ).resolves.toEqual({
        ok: false,
        refusal: 'already-handed-off',
        detail: `a handoff from this session to tab ${h.host.startHandoffSession.mock.calls[0]?.[0].tabId} is already in progress`,
      });

      settle({ started: true, uiAnnounced: true });
      await flush();
      const lateTab = h.host.startHandoffSession.mock.calls[0]?.[0].tabId;
      h.notifyResolved({
        tabId: lateTab,
        realSessionId: '99999999-aaaa-4bbb-8ccc-dddddddddddd',
      });
      for (let i = 0; i < 50 && h.chain.append.mock.calls.length === 0; i++)
        await flush();

      await expect(h.service.handoff(h.request())).resolves.toMatchObject({
        ok: false,
        refusal: 'already-handed-off',
        detail: `this session already handed off to tab ${lateTab}`,
      });
      expect(h.host.startHandoffSession).toHaveBeenCalledTimes(1);
      expect(h.lifecycle.endSession).not.toHaveBeenCalled();
      expect(h.chain.append).toHaveBeenCalledTimes(1);
    });

    it('frees the caller after a late failure', async () => {
      const h = makeHarness();
      h.agents.adoptLanes.mockReturnValue(['lane-a']);
      addLink(h.links, 'child-live');
      const { settle } = await startHanging(h);

      settle({ started: false, error: 'boom' });
      await flush();
      expect(h.agents.settleLaneAdoption).toHaveBeenCalledWith(
        ['lane-a'],
        'reverted',
      );
      expect(h.links.get('child-live')?.parentSessionId).toBe(CALLER);

      await expect(h.service.handoff(h.request())).resolves.toMatchObject({
        ok: true,
      });
      expect(h.host.startHandoffSession).toHaveBeenCalledTimes(2);
    });
  });

  describe('an output channel that throws', () => {
    const throwing = () => {
      throw new Error('channel closed');
    };

    it('still resolves a successful start', async () => {
      const h = makeHarness();
      h.output.appendLine.mockImplementation(throwing);

      await expect(h.service.handoff(h.request())).resolves.toMatchObject({
        ok: true,
        tabOpened: true,
      });
      expect(h.host.startHandoffSession).toHaveBeenCalledTimes(1);
    });

    it('still resolves the refusal already decided', async () => {
      const h = makeHarness();
      h.output.appendLine.mockImplementation(throwing);

      await expect(
        h.service.handoff(h.request({ handoffPath: 'HANDOFF.md' })),
      ).resolves.toMatchObject({
        ok: false,
        refusal: 'handoff-file-missing',
      });
    });
  });

  describe("adopting the caller's background work", () => {
    const OTHER_PARENT = '44444444-5555-4666-8777-888888888888';

    it('re-parents running lanes by both caller ids to the new tab and lists them', async () => {
      const h = makeHarness();
      h.agents.adoptLanes.mockReturnValue(['lane-a', 'lane-b']);

      const result = await h.service.handoff(h.request());

      if (!result.ok) throw new Error('handoff should start');
      expect(h.agents.adoptLanes).toHaveBeenCalledTimes(1);
      expect(h.agents.adoptLanes).toHaveBeenCalledWith(
        [CALLER, CALLER_SDK],
        result.tabId,
      );
      expect(result.adoptedLanes).toEqual(['lane-a', 'lane-b']);
    });

    it('adopts before the host start is awaited, then keeps the adoption', async () => {
      const h = makeHarness();
      h.agents.adoptLanes.mockReturnValue(['lane-a']);
      addLink(h.links, 'child-live', { parentSdkSessionId: CALLER_SDK });
      let parentDuringStart: string | undefined;
      let lanesAdoptedBeforeStart = false;
      h.host.startHandoffSession.mockImplementationOnce(async () => {
        parentDuringStart = h.links.get('child-live')?.parentSessionId;
        lanesAdoptedBeforeStart = h.agents.adoptLanes.mock.calls.length === 1;
        return { started: true, uiAnnounced: true };
      });

      const result = await h.service.handoff(h.request());

      if (!result.ok) throw new Error('handoff should start');
      expect(parentDuringStart).toBe(result.tabId);
      expect(lanesAdoptedBeforeStart).toBe(true);
      expect(h.agents.settleLaneAdoption).toHaveBeenCalledTimes(1);
      expect(h.agents.settleLaneAdoption).toHaveBeenCalledWith(
        ['lane-a'],
        'kept',
      );
      expect(h.links.get('child-live')?.parentSessionId).toBe(result.tabId);
    });

    it('gives the work back to the caller when the start fails', async () => {
      const h = makeHarness();
      h.agents.adoptLanes.mockReturnValue(['lane-a']);
      addLink(h.links, 'child-live', { parentSdkSessionId: CALLER_SDK });
      h.host.startHandoffSession.mockResolvedValueOnce({
        started: false,
        error: 'boom',
      });

      const result = await h.service.handoff(h.request());

      expect(result).toMatchObject({ ok: false });
      expect(h.agents.settleLaneAdoption).toHaveBeenCalledWith(
        ['lane-a'],
        'reverted',
      );
      expect(h.links.get('child-live')).toMatchObject({
        parentSessionId: CALLER,
        parentSdkSessionId: CALLER_SDK,
      });
    });

    it('gives the work back to the caller when the host start throws', async () => {
      const h = makeHarness();
      addLink(h.links, 'child-live');
      h.host.startHandoffSession.mockRejectedValueOnce(new Error('boom'));

      const result = await h.service.handoff(h.request());

      expect(result).toMatchObject({ ok: false });
      expect(h.agents.settleLaneAdoption).toHaveBeenCalledWith([], 'reverted');
      expect(h.links.get('child-live')?.parentSessionId).toBe(CALLER);
      expect(h.links.get('child-live')).not.toHaveProperty(
        'parentSdkSessionId',
      );
    });

    it('re-parents all children, including terminal children, to the successor', async () => {
      const h = makeHarness();
      addLink(h.links, 'child-by-tab', { parentSdkSessionId: CALLER_SDK });
      // Started while the caller ran under an older tab of the same SDK session.
      addLink(h.links, 'child-by-sdk', {
        parentSessionId: OTHER_PARENT,
        parentSdkSessionId: CALLER_SDK,
      });
      addLink(h.links, 'child-held');
      h.links.update('child-held', {
        heldCompletion: {
          heldSince: '2026-10-01T11:00:00.000Z',
          envelope: {
            childSessionId: 'child-held',
            turn: 1,
            verdict: 'unverified',
            text: '<agent-lane-completed/>',
          },
        },
      });
      h.links.markEnded('child-held', 'ended', 'done');
      addLink(h.links, 'child-quiet');
      h.links.update('child-quiet', { quietCarry: 'Late note' });
      h.links.markEnded('child-quiet', 'ended', 'done');
      addLink(h.links, 'child-ended');
      h.links.markEnded('child-ended', 'ended', 'done');
      addLink(h.links, 'child-of-other', { parentSessionId: OTHER_PARENT });

      const result = await h.service.handoff(h.request());

      if (!result.ok) throw new Error('handoff should start');
      expect(result.adoptedChildSessions).toEqual([
        'child-by-tab',
        'child-by-sdk',
        'child-held',
        'child-quiet',
        'child-ended',
      ]);
      for (const id of [
        'child-by-tab',
        'child-by-sdk',
        'child-held',
        'child-quiet',
        'child-ended',
      ]) {
        const child = h.links.get(id);
        expect(child?.parentSessionId).toBe(result.tabId);
        // The new session has no SDK id yet: readers follow its tab.
        expect(child && 'parentSdkSessionId' in child).toBe(false);
      }
      // The successor collects the quiet note with its next tool call or notice.
      expect(h.links.get('child-quiet')?.quietCarry).toBe('Late note');
      expect(h.links.get('child-of-other')?.parentSessionId).toBe(OTHER_PARENT);
      expect(
        h.links.childrenOf([CALLER, CALLER_SDK]).map((c) => c.childSessionId),
      ).toEqual([]);
      expect(
        h.links.childrenOf([result.tabId]).map((c) => c.childSessionId),
      ).toEqual([
        'child-by-tab',
        'child-by-sdk',
        'child-held',
        'child-quiet',
        'child-ended',
      ]);
    });

    it('binds the successor SDK spelling to adopted children when it resolves', async () => {
      const h = makeHarness();
      addLink(h.links, 'child-live');
      const result = await h.service.handoff(h.request());
      if (!result.ok) throw new Error('handoff should start');
      const successorSdkId = '44444444-5555-4666-8777-888888888888';
      h.notifyResolved({ tabId: result.tabId, realSessionId: successorSdkId });

      expect(h.links.get('child-live')?.parentSdkSessionId).toBe(
        successorSdkId,
      );
      expect(
        h.links.childrenOf([successorSdkId]).map((c) => c.childSessionId),
      ).toEqual(['child-live']);
      expect(h.links.childrenOf([CALLER, CALLER_SDK])).toEqual([]);
    });

    it('adopts nothing when the handoff is refused before the start', async () => {
      const h = makeHarness();
      addLink(h.links, 'child-live');

      const result = await h.service.handoff(
        h.request({ handoffPath: 'HANDOFF.md' }),
      );

      expect(result).toMatchObject({
        ok: false,
        refusal: 'handoff-file-missing',
      });
      expect(h.agents.adoptLanes).not.toHaveBeenCalled();
      expect(h.registry.reparent).not.toHaveBeenCalled();
      expect(h.links.get('child-live')?.parentSessionId).toBe(CALLER);
    });

    it('still adopts the children and succeeds when lane adoption throws', async () => {
      const h = makeHarness();
      h.agents.adoptLanes.mockImplementation(() => {
        throw new Error('manager fault');
      });
      addLink(h.links, 'child-live');

      const result = await h.service.handoff(h.request());

      expect(result).toMatchObject({
        ok: true,
        adoptedLanes: [],
        adoptedChildSessions: ['child-live'],
      });
      expect(h.lines.some((l) => l.includes('lane adoption faulted'))).toBe(
        true,
      );
    });
  });

  it('a session started by a handoff can itself hand off', async () => {
    const h = makeHarness();
    const first = await h.service.handoff(h.request());
    if (!first.ok) throw new Error('first handoff should start');

    const second = await h.service.handoff(
      h.request({ callerSessionId: first.tabId }),
    );

    expect(second).toMatchObject({ ok: true, cwd: root });
    expect(h.host.startHandoffSession).toHaveBeenCalledTimes(2);
    expect(
      h.host.startHandoffSession.mock.calls[1][0].descriptor.fromTabId,
    ).toBe(first.tabId);
  });

  describe('kept-handoff stop and chain bind (TASK_2026_876)', () => {
    const SUCCESSOR_SDK = '99999999-aaaa-4bbb-8ccc-dddddddddddd';
    const tick = () => new Promise((resolve) => setImmediate(resolve));

    async function acknowledgeAfterFlush(
      h: ReturnType<typeof makeHarness>,
      successorId: string,
    ) {
      h.service.onCallerTurnFlushed({ tabId: CALLER, sessionId: CALLER_SDK });
      return h.service.acknowledge({
        callerSessionId: successorId,
        predecessorSessionId: CALLER,
        handoffPath,
      });
    }

    it('waits for a native root turn and rechecks live work after the wake', async () => {
      const h = makeHarness();
      const result = await h.service.handoff(h.request());
      if (!result.ok) throw new Error('handoff should start');
      const caller = h.records.get(CALLER);
      if (!caller) throw new Error('expected caller record');
      const record = Object.assign(caller, {
        nativeTurnActive: true,
        abortController: new AbortController(),
      });
      const waiting = new Promise<string>((resolve) => {
        h.output.appendLine.mockImplementation((line) => {
          if (line.includes('turn-in-flight')) resolve('waiting');
          return h.lines.push(line);
        });
      });
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      try {
        const pending = acknowledgeAfterFlush(h, result.tabId);
        await expect(Promise.race([waiting, pending])).resolves.toBe('waiting');
        expect(h.lifecycle.endSessionIfTokenMatches).not.toHaveBeenCalled();
        expect(h.closer.close).not.toHaveBeenCalled();

        h.readLiveWork.mockReturnValue(['late-work']);
        record.nativeTurnActive = false;
        record.abortController.signal.dispatchEvent(new Event('abort'));
        await expect(pending).resolves.toMatchObject({
          status: 'retryable-failure',
          reason: expect.stringContaining('live-work'),
        });
        expect(h.lifecycle.endSessionIfTokenMatches).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it('admits the handoff and retires a predecessor with only a scheduled wake-up', async () => {
      const h = makeHarness();
      h.readLiveWork.mockImplementation((options) =>
        options?.includeWakeups === false ? [] : ['wake-id'],
      );
      const result = await h.service.handoff(h.request());
      if (!result.ok) throw new Error('wake-up should allow handoff');
      expect(await acknowledgeAfterFlush(h, result.tabId)).toMatchObject({
        status: 'closed',
      });
    });

    it.each([
      {
        work: ['sdk-agent-1'],
        detail: '1 subagents/tasks are still running (sdk-agent-1)',
      },
      {
        work: undefined,
        detail: 'could not check whether subagents or tasks are still running',
      },
    ])(
      'refuses and can retry when admission work is $work',
      async ({ work, detail }) => {
        const h = makeHarness();
        h.readLiveWork.mockReturnValue(work);
        const refused = await h.service.handoff(h.request());
        expect(refused).toEqual({
          ok: false,
          refusal: 'live-work',
          detail: expect.stringContaining(detail),
        });
        expect(refused).toMatchObject({
          detail: expect.stringContaining(
            'call ptah_session_handoff again. Nothing was closed.',
          ),
        });
        expect(h.host.startHandoffSession).not.toHaveBeenCalled();
        expect(h.lifecycle.endSession).not.toHaveBeenCalled();
        expect(h.closer.close).not.toHaveBeenCalled();
        expect(await h.ackStore.findByPredecessor(CALLER)).toBeUndefined();
        h.readLiveWork.mockReturnValue([]);
        expect(await h.service.handoff(h.request())).toMatchObject({
          ok: true,
        });
      },
    );

    it('retries adoption and waits for an unadopted lane to settle', async () => {
      const h = makeHarness();
      const lane = {
        agentId: 'lane-live',
        status: 'starting',
        parentSessionId: CALLER_SDK,
      };
      h.agents.listTrackedAgents.mockReturnValue([lane]);
      h.agents.adoptLanes.mockImplementation(() => {
        throw new Error('adoption failed');
      });
      const result = await h.service.handoff(h.request());
      if (!result.ok) throw new Error('handoff should start');
      expect(result.adoptedLanes).toEqual([]);
      expect(await acknowledgeAfterFlush(h, result.tabId)).toMatchObject({
        status: 'retryable-failure',
        reason: expect.stringContaining('live-work'),
      });
      expect(h.agents.adoptLanes).toHaveBeenCalledTimes(2);
      expect(h.lifecycle.endSession).not.toHaveBeenCalled();
      expect(h.closer.close).not.toHaveBeenCalled();
      lane.status = 'completed';
      expect(await acknowledgeAfterFlush(h, result.tabId)).toMatchObject({
        status: 'closed',
      });
      expect(h.lifecycle.endSession).toHaveBeenCalledTimes(1);
    });

    it('checks again after the provisional acknowledgement write and before starting the successor', async () => {
      const h = makeHarness();
      h.agents.adoptLanes.mockReturnValue(['provisional-lane']);
      const record = h.ackStore.record.bind(h.ackStore);
      jest.spyOn(h.ackStore, 'record').mockImplementationOnce(async (entry) => {
        await record(entry);
        h.readLiveWork.mockReturnValue(['late-sdk-task']);
      });
      expect(await h.service.handoff(h.request())).toMatchObject({
        ok: false,
        refusal: 'live-work',
        detail: expect.stringContaining('late-sdk-task'),
      });
      expect(h.host.startHandoffSession).not.toHaveBeenCalled();
      expect(h.agents.settleLaneAdoption).toHaveBeenCalledWith(
        ['provisional-lane'],
        'reverted',
      );
      expect(await h.ackStore.findByPredecessor(CALLER)).toBeUndefined();
    });

    it('checks late SDK work and publishes and logs the deferred retirement', async () => {
      const h = makeHarness();
      const result = await h.service.handoff(h.request());
      if (!result.ok) throw new Error('handoff should start');
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      try {
        h.readLiveWork.mockReturnValue(['sdk-shell-1']);
        expect(await acknowledgeAfterFlush(h, result.tabId)).toMatchObject({
          status: 'retryable-failure',
        });
        expect(
          await h.service.status({
            tabId: CALLER,
            sessionId: CALLER_SDK,
            workspaceRoot: root,
          }),
        ).toMatchObject({
          state: 'closePending',
          retirementDeferred: 'live-work',
          retirementWorkCount: 1,
        });
        expect(h.lines).toContainEqual(
          expect.stringContaining(
            JSON.stringify({
              event: 'retirement-deferred',
              origin: 'handoff-ack',
              sessionId: CALLER_SDK,
              disposition: 'live-work',
              predecessorTabId: CALLER,
              predecessorSessionId: CALLER_SDK,
              successorTabId: result.tabId,
              reason: 'live-work',
              workIds: ['sdk-shell-1'],
            }),
          ),
        );
        expect(h.lifecycle.endSession).not.toHaveBeenCalled();
        expect(h.closer.close).not.toHaveBeenCalled();
        const closed = new Promise<void>((resolveClose) => {
          h.closer.close.mockImplementationOnce(async () => {
            resolveClose();
            return { kind: 'closed' };
          });
        });
        h.readLiveWork.mockReturnValue([]);
        await jest.advanceTimersByTimeAsync(1_000);
        await closed;
        expect(h.lifecycle.endSession).toHaveBeenCalledTimes(1);
        expect(h.closer.close).toHaveBeenCalledTimes(1);
        expect(h.lines).toContainEqual(
          expect.stringContaining('"event":"retired"'),
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('keeps an unreadable query open and never closes a replacement with the same IDs', async () => {
      const h = makeHarness();
      const result = await h.service.handoff(h.request());
      if (!result.ok) throw new Error('handoff should start');
      h.readLiveWork.mockImplementation(() => {
        throw new Error('unreadable');
      });
      expect(await acknowledgeAfterFlush(h, result.tabId)).toMatchObject({
        status: 'retryable-failure',
        reason: expect.stringContaining('work-state-unknown'),
      });
      const caller = h.records.get(CALLER);
      if (!caller) throw new Error('caller should still be registered');
      h.addRecord({ ...caller });
      h.readLiveWork.mockReturnValue([]);
      expect(await acknowledgeAfterFlush(h, result.tabId)).toMatchObject({
        status: 'retryable-failure',
      });
      expect(h.lifecycle.endSession).not.toHaveBeenCalled();
      expect(h.closer.close).not.toHaveBeenCalled();
    });

    it('adopts a starting lane that appeared after the successor started', async () => {
      const h = makeHarness();
      const result = await h.service.handoff(h.request());
      if (!result.ok) throw new Error('handoff should start');
      const lane = {
        agentId: 'late-lane',
        status: 'starting',
        parentSessionId: CALLER,
      };
      h.agents.listTrackedAgents.mockReturnValue([lane]);
      h.agents.adoptLanes.mockImplementation((_from, successor) => {
        lane.parentSessionId = successor;
        return [lane.agentId];
      });
      expect(await acknowledgeAfterFlush(h, result.tabId)).toMatchObject({
        status: 'closed',
      });
      expect(h.agents.settleLaneAdoption).toHaveBeenLastCalledWith(
        ['late-lane'],
        'kept',
      );
      expect(lane.parentSessionId).toBe(result.tabId);
      expect(h.lifecycle.endSession).toHaveBeenCalledTimes(1);
    });

    it('publishes a provisional record before the successor first turn', async () => {
      const h = makeHarness();
      h.host.startHandoffSession.mockImplementationOnce(
        async (input: HandoffChatSessionStartInput) => {
          const record = await h.ackStore.findByPredecessor(CALLER_SDK);
          expect(record).toMatchObject({
            successorTabId: input.tabId,
            state: 'starting',
          });
          expect(
            await h.service.acknowledge({
              callerSessionId: input.tabId,
              predecessorSessionId: CALLER_SDK,
              handoffPath,
            }),
          ).toMatchObject({ status: 'retryable-failure' });
          return { started: true, uiAnnounced: true };
        },
      );
      const result = await h.service.handoff(h.request());
      expect(result.ok).toBe(true);
      expect(await h.ackStore.findByPredecessor(CALLER_SDK)).toMatchObject({
        state: 'recorded',
      });
    });

    it('waits for acknowledgement after flush and stops only the caller tab', async () => {
      const h = makeHarness();
      h.agents.adoptLanes.mockReturnValue(['lane-a']);
      addLink(h.links, 'child-live');
      const result = await h.service.handoff(h.request());
      if (!result.ok) throw new Error('handoff should start');

      expect(h.lifecycle.endSession).not.toHaveBeenCalled();
      expect(h.chain.append).not.toHaveBeenCalled();
      h.service.onCallerTurnFlushed({ tabId: 'other-tab', sessionId: 'other' });
      await tick();
      expect(h.lifecycle.endSession).not.toHaveBeenCalled();

      h.service.onCallerTurnFlushed({ tabId: CALLER, sessionId: CALLER_SDK });
      await tick();
      expect(h.lifecycle.endSession).not.toHaveBeenCalled();

      expect(
        await h.service.acknowledge({
          callerSessionId: result.tabId,
          predecessorSessionId: CALLER,
          handoffPath,
        }),
      ).toMatchObject({ status: 'closed' });

      expect(h.lifecycle.endSession).toHaveBeenCalledTimes(1);
      expect(h.lifecycle.endSession).toHaveBeenCalledWith(
        CALLER,
        'parent-stop',
      );
      expect(h.lifecycle.endSession).not.toHaveBeenCalledWith(CALLER_SDK);
      expect(h.lifecycle.endSession).not.toHaveBeenCalledWith('lane-a');
      expect(h.lifecycle.endSession).not.toHaveBeenCalledWith('child-live');
      expect(h.turnState.forceIdle.mock.calls.map((call) => call[0])).toEqual([
        CALLER,
        CALLER_SDK,
      ]);
      expect(h.links.get('child-live')?.terminalStatus).toBeUndefined();
      expect(h.agents.settleLaneAdoption).toHaveBeenCalledWith(
        ['lane-a'],
        'kept',
      );

      h.service.onCallerTurnFlushed({ tabId: CALLER, sessionId: CALLER_SDK });
      await tick();
      expect(h.lifecycle.endSession).toHaveBeenCalledTimes(1);
    });

    it('commits an SDK id resolved during the awaited start', async () => {
      const h = makeHarness();
      h.host.startHandoffSession.mockImplementationOnce(
        async (input: HandoffChatSessionStartInput) => {
          h.notifyResolved({
            tabId: input.tabId,
            realSessionId: SUCCESSOR_SDK,
          });
          expect(h.chain.append).not.toHaveBeenCalled();
          return { started: true, uiAnnounced: true };
        },
      );
      const result = await h.service.handoff(h.request());
      expect(result.ok).toBe(true);
      await tick();
      expect(h.chain.append).toHaveBeenCalledWith(
        CALLER_SDK,
        SUCCESSOR_SDK,
        root,
      );
    });

    it('keeps caller live until acknowledged stop resolves and retries a rejected stop', async () => {
      const h = makeHarness();
      let release: () => void = () => undefined;
      h.lifecycle.endSession.mockImplementationOnce(
        () =>
          new Promise<undefined>((resolve) => {
            release = () => resolve(undefined);
          }),
      );
      const started = await h.service.handoff(h.request());
      if (!started.ok) throw new Error('handoff should start');
      const ack = {
        callerSessionId: started.tabId,
        predecessorSessionId: CALLER,
        handoffPath,
      };
      expect(await h.service.acknowledge(ack)).toMatchObject({
        status: 'retryable-failure',
      });
      h.service.onCallerTurnFlushed({ tabId: CALLER, sessionId: CALLER_SDK });
      await tick();
      expect(h.turnState.forceIdle).not.toHaveBeenCalled();
      h.service.onCallerTurnFlushed({ tabId: CALLER, sessionId: CALLER_SDK });
      expect(h.lifecycle.endSession).toHaveBeenCalledTimes(1);
      release();
      await tick();
      expect(h.turnState.forceIdle).toHaveBeenCalled();

      const retry = makeHarness();
      retry.lifecycle.endSession.mockRejectedValueOnce(
        new Error('stop failed'),
      );
      const retryStarted = await retry.service.handoff(retry.request());
      if (!retryStarted.ok) throw new Error('handoff should start');
      const retryAck = {
        callerSessionId: retryStarted.tabId,
        predecessorSessionId: CALLER,
        handoffPath,
      };
      expect(await retry.service.acknowledge(retryAck)).toMatchObject({
        status: 'retryable-failure',
      });
      retry.service.onCallerTurnFlushed({
        tabId: CALLER,
        sessionId: CALLER_SDK,
      });
      await tick();
      expect(retry.turnState.forceIdle).not.toHaveBeenCalled();
      expect(retry.stopLogger.error).toHaveBeenCalledWith(
        expect.stringContaining('caller stop failed'),
        expect.any(Error),
      );
      retry.service.onCallerTurnFlushed({
        tabId: CALLER,
        sessionId: CALLER_SDK,
      });
      await tick();
      expect(retry.lifecycle.endSession).toHaveBeenCalledTimes(2);
      expect(retry.turnState.forceIdle).toHaveBeenCalled();
      expect(await retry.service.acknowledge(retryAck)).toMatchObject({
        status: 'closed',
      });
    });

    it('matches a flush that names only the caller SDK id', async () => {
      const h = makeHarness();
      const started = await h.service.handoff(h.request());
      if (!started.ok) throw new Error('handoff should start');
      expect(
        await h.service.acknowledge({
          callerSessionId: started.tabId,
          predecessorSessionId: CALLER,
          handoffPath,
        }),
      ).toMatchObject({ status: 'retryable-failure' });
      h.service.onCallerTurnFlushed({
        tabId: 'not-the-caller',
        sessionId: CALLER_SDK,
      });
      await tick();
      expect(h.lifecycle.endSession).toHaveBeenCalledWith(
        CALLER,
        'parent-stop',
      );
    });

    it('does not arm on refusal', async () => {
      const h = makeHarness();
      h.host.startHandoffSession.mockResolvedValueOnce({
        started: false,
        error: 'boom',
      });
      await h.service.handoff(h.request());
      h.service.onCallerTurnFlushed({ tabId: CALLER, sessionId: CALLER_SDK });
      await tick();
      expect(h.lifecycle.endSession).not.toHaveBeenCalled();
      expect(h.chain.append).not.toHaveBeenCalled();
      expect(h.turnState.forceIdle).not.toHaveBeenCalled();
    });

    it('stops a caller with no SDK id and writes no edge', async () => {
      const h = makeHarness();
      const caller = h.records.get(CALLER);
      if (!caller) throw new Error('caller');
      caller.realSessionId = null;
      h.records.delete(CALLER_SDK);
      const result = await h.service.handoff(h.request());
      if (!result.ok) throw new Error('handoff should start');
      h.notifyResolved({ tabId: result.tabId, realSessionId: SUCCESSOR_SDK });
      await tick();
      expect(
        await h.service.acknowledge({
          callerSessionId: result.tabId,
          predecessorSessionId: CALLER,
          handoffPath,
        }),
      ).toMatchObject({ status: 'retryable-failure' });
      h.service.onCallerTurnFlushed({ tabId: CALLER, sessionId: CALLER });
      await tick();
      expect(h.chain.append).not.toHaveBeenCalled();
      expect(h.lifecycle.endSession).toHaveBeenCalledWith(
        CALLER,
        'parent-stop',
      );
      expect(h.turnState.forceIdle.mock.calls.map((call) => call[0])).toEqual([
        CALLER,
      ]);
    });

    it('appends the resolved SDK ids for the handoff workspace', async () => {
      const h = makeHarness();
      const result = await h.service.handoff(h.request());
      if (!result.ok) throw new Error('handoff should start');
      h.notifyResolved({
        tabId: undefined,
        realSessionId: SUCCESSOR_SDK,
        previousSessionId: result.tabId,
      });
      h.notifyResolved({ tabId: result.tabId, realSessionId: '' });
      await tick();
      expect(h.chain.append).not.toHaveBeenCalled();

      const again = await h.service.handoff(h.request({ label: 'second' }));
      expect(again).toMatchObject({ ok: false, refusal: 'already-handed-off' });

      const fresh = makeHarness();
      const kept = await fresh.service.handoff(fresh.request());
      if (!kept.ok) throw new Error('handoff should start');
      fresh.notifyResolved({
        tabId: kept.tabId,
        realSessionId: SUCCESSOR_SDK,
        previousSessionId: 'rotated-away',
      });
      await tick();
      expect(fresh.chain.append).toHaveBeenCalledWith(
        CALLER_SDK,
        SUCCESSOR_SDK,
        root,
      );
    });

    it('ignores a Codex resolution for another tab while a successor waits', async () => {
      const h = makeHarness();
      const result = await h.service.handoff(h.request());
      if (!result.ok) throw new Error('handoff should start');
      h.notifyResolved({
        tabId: 'other-codex-tab',
        realSessionId: SUCCESSOR_SDK,
      });
      await tick();
      expect(h.chain.append).not.toHaveBeenCalled();
      h.notifyResolved({ tabId: result.tabId, realSessionId: SUCCESSOR_SDK });
      await tick();
      expect(h.chain.append).toHaveBeenCalledWith(
        CALLER_SDK,
        SUCCESSOR_SDK,
        root,
      );
    });

    it('drops a pending bind when the successor tab is gone', async () => {
      const h = makeHarness();
      const result = await h.service.handoff(h.request());
      if (!result.ok) throw new Error('handoff should start');
      h.records.delete(result.tabId);
      h.service.onCallerTurnFlushed({ tabId: CALLER, sessionId: CALLER_SDK });
      await tick();
      h.notifyResolved({ tabId: result.tabId, realSessionId: SUCCESSOR_SDK });
      await tick();
      expect(h.chain.append).not.toHaveBeenCalled();
    });

    it('still ends the caller when forceIdle throws, and logs a rejected endSession', async () => {
      const h = makeHarness();
      h.turnState.forceIdle.mockImplementation(() => {
        throw new Error('turn state down');
      });
      const started = await h.service.handoff(h.request());
      if (!started.ok) throw new Error('handoff should start');
      expect(
        await h.service.acknowledge({
          callerSessionId: started.tabId,
          predecessorSessionId: CALLER,
          handoffPath,
        }),
      ).toMatchObject({ status: 'retryable-failure' });
      h.service.onCallerTurnFlushed({ tabId: CALLER, sessionId: CALLER });
      await tick();
      expect(h.lifecycle.endSession).toHaveBeenCalledWith(
        CALLER,
        'parent-stop',
      );
      expect(h.stopLogger.error).toHaveBeenCalledWith(
        expect.stringContaining('forceIdle'),
        expect.any(Error),
      );

      const rejected = makeHarness();
      rejected.lifecycle.endSession.mockRejectedValueOnce(
        new Error('abort failed'),
      );
      const rejectedStarted = await rejected.service.handoff(
        rejected.request(),
      );
      if (!rejectedStarted.ok) throw new Error('handoff should start');
      expect(
        await rejected.service.acknowledge({
          callerSessionId: rejectedStarted.tabId,
          predecessorSessionId: CALLER,
          handoffPath,
        }),
      ).toMatchObject({ status: 'retryable-failure' });
      expect(() =>
        rejected.service.onCallerTurnFlushed({
          tabId: CALLER,
          sessionId: CALLER,
        }),
      ).not.toThrow();
      await tick();
      expect(rejected.stopLogger.error).toHaveBeenCalledWith(
        expect.stringContaining('caller stop failed'),
        expect.any(Error),
      );
    });
  });

  it('returns success when acknowledgement record persistence fails after start', async () => {
    const h = makeHarness();
    jest
      .spyOn(h.ackStore, 'record')
      .mockRejectedValueOnce(new Error('storage down'));
    const result = await h.service.handoff(h.request());
    expect(result.ok).toBe(true);
    expect(h.host.startHandoffSession).toHaveBeenCalledTimes(1);
    expect(h.stopLogger.error).toHaveBeenCalled();
    expect(await h.service.handoff(h.request())).toMatchObject({
      ok: false,
      refusal: 'already-handed-off',
    });
  });
});
