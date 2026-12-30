/**
 * SessionHandoffChainRpcHandlers specs (TASK_2026_876, plan component 5).
 */
import 'reflect-metadata';
import { resolve } from 'node:path';

// The real package pulls an ESM-only wasm module (workspace-intelligence)
// that Jest cannot load as CommonJS; the handler only needs the tokens and the
// completion predicate, which its own file provides without that module.
jest.mock('@ptah-extension/cli-agent-runtime', () => ({
  CLI_AGENT_RUNTIME_TOKENS: {
    SESSION_HANDOFF_CHAIN: Symbol.for('SessionHandoffChain'),
    SESSION_HANDOFF: Symbol.for('SessionHandoff'),
  },
  hasUndeliveredWakingCompletion: jest.requireActual(
    '../../../../cli-agent-runtime/src/lib/session-children/session-child.registry',
  ).hasUndeliveredWakingCompletion,
}));

import { container } from 'tsyringe';
import { TOKENS } from '@ptah-extension/vscode-core';
import {
  createMockRpcHandler,
  type MockRpcHandler,
} from '@ptah-extension/vscode-core/testing';
import { SDK_TOKENS } from '@ptah-extension/agent-sdk';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import {
  CLI_AGENT_RUNTIME_TOKENS,
  SessionChildRegistry,
  type ISessionHandoff,
  type ISessionHandoffChain,
} from '@ptah-extension/cli-agent-runtime';
import type { SessionHandoffChainResult } from '@ptah-extension/shared';
import {
  createMockLogger,
  type MockLogger,
} from '@ptah-extension/shared/testing';
import { SessionHandoffChainRpcHandlers } from './session-handoff-rpc.handlers';
import { CHAT_TOKENS } from '../chat/tokens';

const WORKSPACE = '/fake/workspace';
const SESSION_A = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000001';
const SESSION_B = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000002';
const SESSION_C = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000003';
const METHOD = 'session:handoffChain';
const STATUS_METHOD = 'session:handoffStatus';
const WORK_STATUS_METHOD = 'session:handoffWorkStatus';

interface Fakes {
  logger: MockLogger;
  rpcHandler: MockRpcHandler;
  chain: jest.Mocked<ISessionHandoffChain>;
  handoff: jest.Mocked<ISessionHandoff>;
  metadataStore: { get: jest.Mock };
  lifecycle: { find: jest.Mock };
  turns: { get: jest.Mock };
  subagents: {
    recheckBackground: jest.Mock;
    getRunningBySession: jest.Mock;
    getBackgroundAgents: jest.Mock;
  };
  stream: { isStreaming: jest.Mock };
  lanes: { listTrackedAgents: jest.Mock };
  runtime: { resolve: jest.Mock };
  children: { childrenOf: jest.Mock };
}

function makeFakes(): Fakes {
  return {
    logger: createMockLogger(),
    rpcHandler: createMockRpcHandler(),
    chain: {
      append: jest.fn().mockResolvedValue(undefined),
      read: jest.fn().mockResolvedValue([]),
      onLinkWritten: jest.fn().mockReturnValue(() => undefined),
    },
    handoff: {
      handoff: jest.fn(),
      acknowledge: jest.fn(),
      status: jest
        .fn()
        .mockResolvedValue({ state: 'absent', successorSessionId: null }),
    },
    metadataStore: { get: jest.fn().mockResolvedValue(null) },
    lifecycle: { find: jest.fn() },
    turns: { get: jest.fn() },
    subagents: {
      getRunningBySession: jest.fn().mockReturnValue([]),
      recheckBackground: jest.fn(),
      getBackgroundAgents: jest.fn().mockReturnValue([]),
    },
    stream: { isStreaming: jest.fn().mockReturnValue(true) },
    lanes: { listTrackedAgents: jest.fn().mockReturnValue([]) },
    runtime: { resolve: jest.fn().mockReturnValue({ kind: 'unresolved' }) },
    children: { childrenOf: jest.fn().mockReturnValue([]) },
  };
}

function build(
  fakes: Fakes,
  opts: {
    withChain?: boolean;
    withMetadata?: boolean;
    withHandoff?: boolean;
    withLifecycle?: boolean;
  } = {},
): void {
  const child = container.createChildContainer();
  child.registerInstance(TOKENS.LOGGER, fakes.logger);
  child.registerInstance(TOKENS.RPC_HANDLER, fakes.rpcHandler);
  if (opts.withLifecycle ?? true) {
    child.registerInstance(
      SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER,
      fakes.lifecycle,
    );
  }
  child.registerInstance(
    SDK_TOKENS.SDK_SESSION_TURN_STATE_REGISTRY,
    fakes.turns,
  );
  child.registerInstance(TOKENS.SUBAGENT_REGISTRY_SERVICE, fakes.subagents);
  child.registerInstance(CHAT_TOKENS.STREAM_BROADCASTER, fakes.stream);
  child.registerInstance(TOKENS.AGENT_PROCESS_MANAGER, fakes.lanes);
  child.registerInstance(
    PLATFORM_TOKENS.LIVE_CHAT_SESSION_RESOLVER,
    fakes.runtime,
  );
  child.registerInstance(
    SessionChildRegistry,
    fakes.children as unknown as SessionChildRegistry,
  );
  if (opts.withChain ?? true) {
    child.registerInstance(
      CLI_AGENT_RUNTIME_TOKENS.SESSION_HANDOFF_CHAIN,
      fakes.chain,
    );
  }
  if (opts.withMetadata ?? true) {
    child.registerInstance(
      SDK_TOKENS.SDK_SESSION_METADATA_STORE,
      fakes.metadataStore,
    );
  }
  if (opts.withHandoff ?? true) {
    child.registerInstance(
      CLI_AGENT_RUNTIME_TOKENS.SESSION_HANDOFF,
      fakes.handoff,
    );
  }
  child.register(SessionHandoffChainRpcHandlers, {
    useClass: SessionHandoffChainRpcHandlers,
  });
  child.resolve(SessionHandoffChainRpcHandlers).register();
}

function callRaw(fakes: Fakes, params: unknown) {
  return fakes.rpcHandler.handleMessage({
    method: METHOD,
    params: params as Record<string, unknown>,
    correlationId: 'corr-handoff-chain',
  });
}

async function call(
  fakes: Fakes,
  params: unknown,
): Promise<SessionHandoffChainResult> {
  const response = await callRaw(fakes, params);
  if (!response.success) {
    throw new Error(`RPC ${METHOD} failed: ${response.error}`);
  }
  return response.data as SessionHandoffChainResult;
}

function metadata(name: string) {
  return { sessionId: 'x', name, workspaceId: WORKSPACE };
}

describe('SessionHandoffChainRpcHandlers', () => {
  it('owns exactly session:handoffChain', () => {
    expect([...SessionHandoffChainRpcHandlers.METHODS]).toEqual([
      METHOD,
      STATUS_METHOD,
      WORK_STATUS_METHOD,
    ]);
  });

  it.each([
    ['a non-UUID id', { sessionId: 'not-a-uuid' }],
    ['a missing id', {}],
    ['null params', null],
  ])('rejects %s with INVALID_PARAMS and reads nothing', async (_l, params) => {
    const fakes = makeFakes();
    build(fakes);

    const response = await callRaw(fakes, params);

    expect(response.success).toBe(false);
    expect(response.errorCode).toBe('INVALID_PARAMS');
    expect(fakes.chain.read).not.toHaveBeenCalled();
  });

  it('answers an empty list for a session with no handoff', async () => {
    const fakes = makeFakes();
    build(fakes);

    await expect(call(fakes, { sessionId: SESSION_A })).resolves.toEqual({
      sessions: [],
    });
  });

  it('returns A→B→C root first with metadata labels, read in the session workspace', async () => {
    const fakes = makeFakes();
    fakes.chain.read.mockResolvedValue([SESSION_A, SESSION_B, SESSION_C]);
    const names: Record<string, string> = {
      [SESSION_A]: 'Plan',
      [SESSION_B]: 'Build',
      [SESSION_C]: 'Review',
    };
    fakes.metadataStore.get.mockImplementation(async (id: string) =>
      metadata(names[id]),
    );
    build(fakes);

    const result = await call(fakes, { sessionId: SESSION_B });

    expect(fakes.chain.read).toHaveBeenCalledTimes(1);
    expect(fakes.chain.read).toHaveBeenCalledWith(SESSION_B, WORKSPACE);
    expect(result.sessions).toEqual([
      { sessionId: SESSION_A, label: 'Plan' },
      { sessionId: SESSION_B, label: 'Build' },
      { sessionId: SESSION_C, label: 'Review' },
    ]);
  });

  it('uses the single-store read and null labels when metadata is missing', async () => {
    const fakes = makeFakes();
    fakes.chain.read.mockResolvedValue([SESSION_A, SESSION_B]);
    build(fakes);

    const result = await call(fakes, { sessionId: SESSION_A });

    expect(fakes.chain.read).toHaveBeenCalledWith(SESSION_A, undefined);
    expect(result.sessions).toEqual([
      { sessionId: SESSION_A, label: null },
      { sessionId: SESSION_B, label: null },
    ]);
  });

  it('logs a metadata read failure and keeps the rest of the chain', async () => {
    const fakes = makeFakes();
    fakes.chain.read.mockResolvedValue([SESSION_A, SESSION_B]);
    fakes.metadataStore.get.mockImplementation(async (id: string) => {
      if (id === SESSION_B) throw new Error('disk gone');
      return metadata('Plan');
    });
    build(fakes);

    const result = await call(fakes, { sessionId: SESSION_A });

    expect(result.sessions).toEqual([
      { sessionId: SESSION_A, label: 'Plan' },
      { sessionId: SESSION_B, label: null },
    ]);
    expect(fakes.logger.error).toHaveBeenCalledWith(
      expect.stringContaining('metadata read failed'),
      expect.any(Error),
    );
  });

  it('answers an empty list when the chain port is not registered', async () => {
    const fakes = makeFakes();
    build(fakes, { withChain: false });

    await expect(call(fakes, { sessionId: SESSION_A })).resolves.toEqual({
      sessions: [],
    });
  });

  it('answers an empty list when the chain read throws', async () => {
    const fakes = makeFakes();
    fakes.chain.read.mockRejectedValue(new Error('broken'));
    build(fakes);

    await expect(call(fakes, { sessionId: SESSION_A })).resolves.toEqual({
      sessions: [],
    });
    expect(fakes.logger.error).toHaveBeenCalledWith(
      expect.stringContaining('chain read failed'),
      expect.any(Error),
    );
  });

  it('works without a metadata store (null labels)', async () => {
    const fakes = makeFakes();
    fakes.chain.read.mockResolvedValue([SESSION_A, SESSION_B]);
    build(fakes, { withMetadata: false });

    const result = await call(fakes, { sessionId: SESSION_B });

    expect(fakes.chain.read).toHaveBeenCalledWith(SESSION_B, undefined);
    expect(result.sessions.map((s) => s.label)).toEqual([null, null]);
  });
});

describe('session:handoffStatus', () => {
  function callStatus(fakes: Fakes, params: Record<string, unknown>) {
    return fakes.rpcHandler.handleMessage({
      method: STATUS_METHOD,
      params,
      correlationId: 'corr-handoff-status',
    });
  }

  it.each([
    ['absent', null],
    ['starting', null],
    ['recorded', SESSION_B],
    ['closePending', SESSION_B],
    ['closeCompleted', SESSION_B],
    ['unavailable', null],
  ] as const)(
    'passes through %s with the session workspace',
    async (state, successorSessionId) => {
      const fakes = makeFakes();
      fakes.metadataStore.get.mockResolvedValue(metadata('Plan'));
      fakes.handoff.status.mockResolvedValue({ state, successorSessionId });
      build(fakes);

      const response = await callStatus(fakes, {
        sessionId: SESSION_A,
        tabId: 'tab-a',
      });

      expect(response.success).toBe(true);
      expect(response.data).toEqual({ state, successorSessionId });
      expect(fakes.handoff.status).toHaveBeenCalledWith({
        sessionId: SESSION_A,
        tabId: 'tab-a',
        workspaceRoot: resolve(WORKSPACE),
      });
    },
  );

  it('normalizes a stored workspace before looking up handoff status', async () => {
    const fakes = makeFakes();
    fakes.metadataStore.get.mockResolvedValue({
      ...metadata('Plan'),
      workspaceId: `  ${WORKSPACE}/  `,
    });
    build(fakes);
    await callStatus(fakes, { sessionId: SESSION_A, tabId: 'tab-a' });
    expect(fakes.handoff.status).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceRoot: resolve(WORKSPACE) }),
    );
  });

  it('forwards deferred retirement and its work count', async () => {
    const fakes = makeFakes();
    fakes.metadataStore.get.mockResolvedValue(metadata('Plan'));
    const status = {
      state: 'closePending',
      successorSessionId: SESSION_B,
      retirementDeferred: 'live-work',
      retirementWorkCount: 2,
    } as const;
    fakes.handoff.status.mockResolvedValue(status);
    build(fakes);
    const response = await callStatus(fakes, {
      sessionId: SESSION_A,
      tabId: 'tab-a',
    });
    expect(response.data).toEqual(status);
  });

  it.each([
    {},
    { sessionId: '', tabId: 'tab-a' },
    { sessionId: SESSION_A, tabId: '' },
    { sessionId: SESSION_A },
  ])('rejects invalid params with INVALID_PARAMS', async (params) => {
    const fakes = makeFakes();
    build(fakes);
    const response = await callStatus(fakes, params);
    expect(response.success).toBe(false);
    expect(response.errorCode).toBe('INVALID_PARAMS');
    expect(fakes.handoff.status).not.toHaveBeenCalled();
  });

  it('returns unavailable without a session workspace', async () => {
    const fakes = makeFakes();
    build(fakes);
    const response = await callStatus(fakes, {
      sessionId: SESSION_A,
      tabId: 'tab-a',
    });
    expect(response.data).toEqual({
      state: 'unavailable',
      successorSessionId: null,
    });
    expect(fakes.handoff.status).not.toHaveBeenCalled();
  });

  it('returns unavailable and logs when status throws', async () => {
    const fakes = makeFakes();
    fakes.metadataStore.get.mockResolvedValue(metadata('Plan'));
    const failure = new Error('storage failed');
    fakes.handoff.status.mockRejectedValue(failure);
    build(fakes);
    const response = await callStatus(fakes, {
      sessionId: SESSION_A,
      tabId: 'tab-a',
    });
    expect(response.data).toEqual({
      state: 'unavailable',
      successorSessionId: null,
    });
    expect(fakes.logger.error).toHaveBeenCalledWith(
      expect.stringContaining('status read failed'),
      failure,
    );
  });
});

describe('session:handoffWorkStatus', () => {
  const tabId = 'tab-a';
  const quietTurn = {
    phase: 'idle',
    backgroundTasks: [],
    sessionCrons: [],
    lastAssistantMessage: 'Task finished',
  };
  function harness(withLifecycle = true) {
    const fakes = makeFakes();
    const record = {
      tabId,
      realSessionId: SESSION_A,
      query: {},
      abortController: new AbortController(),
      turnInFlight: false,
      messageQueue: [],
      awaitingEcho: null,
      activityHold: { readLiveWork: jest.fn().mockReturnValue([]) },
    };
    fakes.lifecycle.find.mockReturnValue(record);
    fakes.turns.get.mockReturnValue(quietTurn);
    build(fakes, { withLifecycle });
    const callWorkStatus = () =>
      fakes.rpcHandler.handleMessage({
        method: WORK_STATUS_METHOD,
        params: { sessionId: SESSION_A, tabId },
        correlationId: 'corr-handoff-work-status',
      });
    return { fakes, record, callWorkStatus };
  }

  it('requires an attached query, turn state and live work inventory', async () => {
    const { fakes, record, callWorkStatus } = harness();
    expect((await callWorkStatus()).data).toEqual({ state: 'quiet' });
    record.activityHold.readLiveWork.mockReturnValueOnce(undefined);
    expect((await callWorkStatus()).data).toEqual({ state: 'unknown' });
    fakes.turns.get.mockReturnValue(undefined);
    expect((await callWorkStatus()).data).toEqual({ state: 'unknown' });
    fakes.turns.get.mockReturnValue(quietTurn);
    fakes.stream.isStreaming.mockReturnValue(false);
    expect((await callWorkStatus()).data).toEqual({ state: 'unknown' });
  });

  it('defers a starting task reported by the live query before the next Stop snapshot', async () => {
    const { record, callWorkStatus } = harness();
    record.activityHold.readLiveWork.mockReturnValueOnce(['starting-task']);
    expect((await callWorkStatus()).data).toEqual({
      state: 'busy',
      work: [
        {
          kind: 'sdk-work',
          ids: ['starting-task'],
          items: [
            { id: 'starting-task', label: 'background tool starting-task' },
          ],
        },
      ],
    });
    expect((await callWorkStatus()).data).toEqual({ state: 'quiet' });
  });

  it.each(['starting', 'running'])(
    'defers a %s CLI lane owned by the session',
    async (status) => {
      const { fakes, callWorkStatus } = harness();
      fakes.lanes.listTrackedAgents.mockReturnValue([
        { parentSessionId: SESSION_B, status },
        {
          agentId: 'lane-a',
          parentSessionId: tabId,
          status,
          displayName: 'Builder',
          task: 'Compile\nThen test',
        },
      ]);
      expect((await callWorkStatus()).data).toEqual({
        state: 'busy',
        work: [
          {
            kind: 'lane',
            ids: ['lane-a'],
            items: [{ id: 'lane-a', label: 'Builder: Compile' }],
          },
        ],
      });
      fakes.lanes.listTrackedAgents.mockReturnValue([
        { parentSessionId: SESSION_B, status },
        { parentSessionId: tabId, status: 'completed' },
      ]);
      expect((await callWorkStatus()).data).toEqual({ state: 'quiet' });
    },
  );

  it.each(['codex-app-server', 'provider-session'] as const)(
    'uses the %s runtime without an SDK lifecycle',
    async (runtime) => {
      const { fakes, callWorkStatus } = harness(false);
      fakes.runtime.resolve.mockReturnValue({
        kind: 'resolved',
        session: { runtime, tabId, sessionId: SESSION_A },
      });
      expect((await callWorkStatus()).data).toEqual({ state: 'quiet' });
      fakes.turns.get.mockReturnValue({ ...quietTurn, phase: 'generating' });
      expect((await callWorkStatus()).data).toMatchObject({
        state: 'busy',
        work: [{ kind: 'turn' }],
      });
      fakes.turns.get.mockReturnValue(quietTurn);
      fakes.children.childrenOf.mockReturnValue([
        { childSessionId: 'child-a', label: 'Release review' },
      ]);
      expect((await callWorkStatus()).data).toEqual({
        state: 'busy',
        work: [
          {
            kind: 'child',
            ids: ['child-a'],
            items: [{ id: 'child-a', label: 'Release review' }],
          },
        ],
      });
    },
  );

  it('does not count a finished child with only a quiet completion as work', async () => {
    const { fakes, callWorkStatus } = harness();
    const held = { heldSince: '2026-10-01T10:00:00.000Z', envelope: {} };
    const child = {
      childSessionId: 'child-a',
      label: 'Release review',
      terminalStatus: 'ended',
    };
    fakes.children.childrenOf.mockReturnValue([
      {
        ...child,
        heldCompletion: { ...held, quiet: true },
        quietCarry: 'Note',
      },
    ]);
    expect((await callWorkStatus()).data).toEqual({ state: 'quiet' });
    fakes.children.childrenOf.mockReturnValue([
      { ...child, heldCompletion: held },
    ]);
    expect((await callWorkStatus()).data).toMatchObject({
      state: 'busy',
      work: [{ kind: 'child', ids: ['child-a'] }],
    });
  });

  it('checks the inventory for a query-less Claude session and keeps read failures unknown', async () => {
    const { fakes, callWorkStatus } = harness();
    fakes.lifecycle.find.mockReturnValue(undefined);
    fakes.turns.get.mockReturnValue({ ...quietTurn, phase: 'sleeping' });
    expect((await callWorkStatus()).data).toEqual({ state: 'quiet' });
    fakes.lanes.listTrackedAgents.mockImplementation(() => {
      throw new Error('Unavailable');
    });
    expect((await callWorkStatus()).data).toEqual({ state: 'unknown' });
  });

  it('treats a rebound tab as unknown', async () => {
    const { record, callWorkStatus } = harness();
    record.realSessionId = SESSION_B;
    expect((await callWorkStatus()).data).toEqual({ state: 'unknown' });
  });

  it('defers an SDK turn before the turn snapshot reports generating', async () => {
    const { record, callWorkStatus } = harness();
    record.turnInFlight = true;
    expect((await callWorkStatus()).data).toMatchObject({
      state: 'busy',
      work: [{ kind: 'turn' }],
    });
  });

  it('rechecks both owners before reading background records', async () => {
    const { fakes, callWorkStatus } = harness();
    const stale = new Set([SESSION_A, tabId] as string[]);
    fakes.subagents.recheckBackground.mockImplementation((id) =>
      stale.delete(id),
    );
    fakes.subagents.getBackgroundAgents.mockImplementation((id) =>
      stale.has(id) ? [{ toolCallId: 'stale', agentType: 'Explore' }] : [],
    );
    expect((await callWorkStatus()).data).toEqual({ state: 'quiet' });
    expect(stale.size).toBe(0);
  });

  it.each(['getRunningBySession', 'getBackgroundAgents'] as const)(
    'includes live subagents from %s under either owner',
    async (method) => {
      const { fakes, callWorkStatus } = harness();
      for (const owner of [SESSION_A, tabId]) {
        fakes.subagents[method].mockImplementation((id) =>
          id === owner
            ? [
                {
                  toolCallId: 'agent-a',
                  agentType: 'Explore',
                  teammateName: 'Review',
                },
              ]
            : [],
        );
        expect((await callWorkStatus()).data).toEqual({
          state: 'busy',
          work: [
            {
              kind: 'subagent',
              ids: ['agent-a'],
              items: [{ id: 'agent-a', label: 'Explore: Review' }],
            },
          ],
        });
      }
    },
  );

  it('labels a background task once and ignores wake-ups when only crons remain', async () => {
    const { fakes, record, callWorkStatus } = harness();
    fakes.turns.get.mockReturnValue({
      ...quietTurn,
      backgroundTasks: [{ id: 'shell', description: 'x'.repeat(61) }],
    });
    record.activityHold.readLiveWork.mockReturnValueOnce(['shell']);
    expect((await callWorkStatus()).data).toEqual({
      state: 'busy',
      work: [
        {
          kind: 'background-task',
          ids: ['shell'],
          items: [{ id: 'shell', label: 'x'.repeat(59) + '…' }],
        },
      ],
    });
    fakes.turns.get.mockReturnValue({
      ...quietTurn,
      phase: 'sleeping',
      sessionCrons: [{ id: 'wake' }],
    });
    expect((await callWorkStatus()).data).toEqual({ state: 'quiet' });
    expect(record.activityHold.readLiveWork).toHaveBeenLastCalledWith({
      includeWakeups: false,
    });
  });
});
