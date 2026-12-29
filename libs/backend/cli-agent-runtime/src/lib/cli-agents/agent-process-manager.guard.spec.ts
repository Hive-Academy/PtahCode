/**
 * AgentProcessManager — the lane tool-call counter hook and the blocked-model
 * refusal (TASK_2026_597, component 16 and R9.5; TASK_2026_2423).
 *
 * The contract under test: a lane's `tool-call` segments feed one counter;
 * Ptah never asks, pauses or stops a lane over its tool calls, repeated or
 * not; the completion signal context carries the call count; a caller's new
 * turn resets the count; the counter is dropped when the lane ends; and a
 * blocked model is refused before the adapter is asked to start anything.
 */
import 'reflect-metadata';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import type {
  AgentActionNotice,
  AgentProcessInfo,
  CliOutputSegment,
  SpawnAgentRequest,
} from '@ptah-extension/shared';
import {
  AgentProcessManager,
  LaneModelBlockedError,
} from './agent-process-manager.service';
import { AgentMessageRouter } from './agent-message-router.service';
import { AgentSpawnEnvironment } from './agent-spawn-environment.service';
import { AgentOutputBuffer } from './agent-output-buffer.service';
import type { SdkHandle } from './cli-adapters/cli-adapter.interface';

const ROOT = 'D:\\projects\\workspace-a';

interface Harness {
  readonly manager: AgentProcessManager;
  readonly logger: Record<'info' | 'warn' | 'error' | 'debug', jest.Mock>;
  /** The completion notifier's `signal`: `(info, context)`. */
  readonly signal: jest.Mock;
  /** The notifier's non-terminal parent notice: `(info, notice, text)`. */
  readonly notifyActionNotice: jest.Mock;
}

function makeHarness(): Harness {
  const logger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
  const workspaceProvider = {
    getWorkspaceRoot: jest.fn().mockReturnValue(ROOT),
    getWorkspaceFolders: jest.fn().mockReturnValue([ROOT]),
    getConfiguration: jest.fn(
      (_section: string, _key: string, dflt?: unknown) => dflt,
    ),
    setConfiguration: jest.fn(),
    onDidChangeConfiguration: jest.fn(),
    onDidChangeWorkspaceFolders: jest.fn(),
  } as unknown as IWorkspaceProvider;

  type Args = ConstructorParameters<typeof AgentProcessManager>;
  type EnvironmentArgs = ConstructorParameters<typeof AgentSpawnEnvironment>;
  const cliDetection = { getAdapter: jest.fn() } as unknown as Args[1];
  const sentryService = { captureException: jest.fn() };
  const signal = jest.fn();
  const notifyActionNotice = jest.fn().mockResolvedValue('queued');
  const environment = new AgentSpawnEnvironment(
    logger as unknown as Args[0],
    cliDetection,
    workspaceProvider,
    { effort: { get: jest.fn(() => '') } } as unknown as EnvironmentArgs[3],
    sentryService as unknown as EnvironmentArgs[4],
    null,
    null,
    null,
  );
  jest.spyOn(environment, 'validateWorkingDirectory').mockResolvedValue();
  const manager = new AgentProcessManager(
    logger as unknown as Args[0],
    cliDetection,
    {
      getRunningBySession: jest.fn().mockReturnValue([]),
    } as unknown as Args[2],
    sentryService as unknown as Args[3],
    new AgentMessageRouter(logger as unknown as Args[0], cliDetection),
    environment,
    new AgentOutputBuffer(logger as unknown as Args[0]),
    { signal, notifyActionNotice } as unknown as Args[7],
    { evaluate: jest.fn() } as unknown as Args[8],
    // No quota owner and no ledger: plan limits are pinned by the manager spec.
    { ownerForLane: jest.fn(() => undefined) } as unknown as Args[9],
    {
      recordWindowEvidence: jest.fn(),
      recordOwnerEvidence: jest.fn(),
      recordSuccess: jest.fn(),
    } as unknown as Args[10],
  );
  return { manager, logger, signal, notifyActionNotice };
}

interface FakeLane {
  readonly handle: SdkHandle;
  emit(segment: CliOutputSegment): void;
  finish(code: number): void;
}

interface LaneOptions {
  /** Give the handle continuation, so a caller can start another turn. */
  readonly continuation?: boolean;
}

/** A segment-streaming handle whose `done` settles on abort or `finish`. */
function makeLane(options: LaneOptions = {}): FakeLane {
  let segmentListener: ((segment: CliOutputSegment) => void) | undefined;
  let settle: (code: number) => void = () => undefined;
  const done = new Promise<number>((resolve) => {
    settle = resolve;
  });
  const abort = new AbortController();
  abort.signal.addEventListener('abort', () => settle(130));
  const handle = {
    abort,
    done,
    getSessionId: () => 'thread-guard-test',
    onOutput: jest.fn(),
    onSegment: (listener: (segment: CliOutputSegment) => void) => {
      segmentListener = listener;
    },
    ...(options.continuation
      ? {
          supportsContinuation: () => true,
          continue: jest.fn(async () => ({
            done: new Promise<number>(() => undefined),
          })),
        }
      : {}),
  } as unknown as SdkHandle;
  return {
    handle,
    emit: (segment) => segmentListener?.(segment),
    finish: (code) => settle(code),
  };
}

function toolCall(toolName: string, path: string): CliOutputSegment {
  return {
    type: 'tool-call',
    content: '',
    toolName,
    toolInput: { path },
  } as CliOutputSegment;
}

async function startLane(
  manager: AgentProcessManager,
  options: LaneOptions = {},
): Promise<{
  readonly lane: FakeLane;
  readonly agentId: string;
}> {
  const lane = makeLane(options);
  const result = await manager.spawnFromSdkHandle(lane.handle, {
    task: 'build the thing',
    cli: 'codex',
    workingDirectory: ROOT,
    expectsMcp: false,
  });
  return { lane, agentId: result.agentId };
}

function counterCount(manager: AgentProcessManager): number {
  return (manager as unknown as { laneCounters: Map<string, unknown> })
    .laneCounters.size;
}

/** Let the fire-and-forget stop promise run to completion. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

function statusOf(
  manager: AgentProcessManager,
  agentId: string,
): AgentProcessInfo {
  return manager.getStatus(agentId) as AgentProcessInfo;
}

describe('AgentProcessManager lane tool-call counter', () => {
  it('never asks, pauses or stops a lane over its tool calls, repeated or not', async () => {
    const { manager, notifyActionNotice } = makeHarness();
    const { lane, agentId } = await startLane(manager);
    const stop = jest.spyOn(manager, 'stop');
    const send = jest.spyOn(manager, 'sendToAgent');
    const notices: AgentActionNotice[] = [];
    manager.events.on(
      'agent:action-notice',
      (event: { notice: AgentActionNotice }) => notices.push(event.notice),
    );

    for (let i = 0; i < 100; i++) lane.emit(toolCall('read', `file-${i}`));
    for (let i = 0; i < 100; i++) lane.emit(toolCall('read', 'same'));
    await settle();

    expect(notices).toEqual([]);
    expect(notifyActionNotice).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(lane.handle.abort.signal.aborted).toBe(false);
    expect(manager.laneToolGateFor(agentId)()).toBeUndefined();
    const info = statusOf(manager, agentId);
    expect(info.status).toBe('running');
    expect(info.stopReason).toBeUndefined();
    expect(info.actionNotice).toBeUndefined();
    expect(counterCount(manager)).toBe(1);
  });

  it('passes the call count, without repeatedCalls, for a lane that ends on its own', async () => {
    const { manager, signal } = makeHarness();
    const { lane, agentId } = await startLane(manager);

    for (const path of ['a', 'b', 'a', 'a']) lane.emit(toolCall('read', path));
    lane.finish(0);
    await settle();

    expect(statusOf(manager, agentId).status).toBe('completed');
    const [info, context] = signal.mock.calls[0];
    expect(info.stopReason).toBeUndefined();
    expect(context).toEqual(expect.objectContaining({ toolCalls: 4 }));
    expect(context).not.toHaveProperty('repeatedCalls');
    expect(context).not.toHaveProperty('queuedMessagesDropped');
  });

  it('releases the counter when the lane exits, and ignores later segments', async () => {
    const { manager } = makeHarness();
    const { lane, agentId } = await startLane(manager);
    const send = jest.spyOn(manager, 'sendToAgent');
    expect(counterCount(manager)).toBe(1);

    lane.finish(0);
    await settle();

    expect(counterCount(manager)).toBe(0);
    expect(statusOf(manager, agentId).status).toBe('completed');
    for (let i = 0; i < 4; i++) lane.emit(toolCall('read', 'same'));
    await settle();
    expect(send).not.toHaveBeenCalled();
    expect(statusOf(manager, agentId).stopReason).toBeUndefined();
  });

  it('gives a new caller task a fresh call count', async () => {
    const { manager, signal } = makeHarness();
    const { lane, agentId } = await startLane(manager, { continuation: true });

    for (let i = 0; i < 2; i++) lane.emit(toolCall('read', 'same'));
    lane.finish(0);
    await settle();
    expect(statusOf(manager, agentId).status).toBe('completed');
    expect(signal.mock.calls[0][1]).toEqual(
      expect.objectContaining({ toolCalls: 2 }),
    );

    await manager.continueConversation(agentId, 'next task');
    lane.emit(toolCall('read', 'same'));
    await settle();

    const counter = (
      manager as unknown as {
        laneCounters: Map<string, { toolCallCount: number }>;
      }
    ).laneCounters.get(agentId);
    expect(counter?.toolCallCount).toBe(1);
    expect(statusOf(manager, agentId).status).toBe('running');
  });
});

describe('AgentProcessManager blocked lane models', () => {
  it('returns the launched model alongside the default exclusion for MCP resume', async () => {
    const { manager } = makeHarness();
    const lane = makeLane();
    const model = 'gemini-4-hydrogen-high';
    const routeFacts = {
      routeId: 'r', phaseId: 'review', laneId: 'antigravity', source: 'ranking',
      model: 'lane-default', belowFloorModel: 'gemini-4-hydrogen-low', effort: 'high',
      decisionModel: null, proposalConfidence: null,
    } as const;
    await manager.spawnFromSdkHandle(lane.handle, {
      task: 'review', cli: 'antigravity', workingDirectory: ROOT, expectsMcp: false, model, routeFacts,
    });
    lane.finish(0);
    await settle();
    expect(manager.resumeRecord('thread-guard-test')).toMatchObject({ model, routeFacts });
  });

  it('refuses a blocked model before runSdk and starts nothing', async () => {
    const { manager } = makeHarness();
    const runSdk = jest.fn();
    const spawned = jest.fn();
    manager.events.on('agent:spawned', spawned);
    const doSpawnSdk = (
      manager as unknown as {
        doSpawnSdk(options: unknown): Promise<unknown>;
      }
    ).doSpawnSdk.bind(manager);
    const request: SpawnAgentRequest = {
      task: 'build the thing',
      cli: 'codex',
      model: 'openrouter/MIMO-v2.6-flash-free',
    };

    const attempt = doSpawnSdk({
      runSdk,
      request,
      task: request.task,
      workingDirectory: ROOT,
      cli: 'codex',
      displayName: 'Codex',
      roleChannel: 'developer-instructions',
    });

    await expect(attempt).rejects.toBeInstanceOf(LaneModelBlockedError);
    await expect(attempt).rejects.toThrow(
      'Model `openrouter/MIMO-v2.6-flash-free` is blocked for lanes because it is known to loop. Choose another model.',
    );
    expect(runSdk).not.toHaveBeenCalled();
    expect(spawned).not.toHaveBeenCalled();
    expect(manager.getStatus()).toEqual([]);
    expect(counterCount(manager)).toBe(0);
  });

  it('refuses a blocked model on the Ptah CLI path before any handle is built', async () => {
    const { manager } = makeHarness();
    const spawned = jest.fn();
    manager.events.on('agent:spawned', spawned);

    const attempt = manager.prepareSdkHandleSpawn({
      cli: 'ptah-cli',
      task: 'build the thing',
      model: 'mimo-v2.6-flash-free',
    });

    await expect(attempt).rejects.toBeInstanceOf(LaneModelBlockedError);
    expect(spawned).not.toHaveBeenCalled();
    expect(manager.getStatus()).toEqual([]);
  });

  it('leaves a Ptah CLI model left to the agent default unchecked', async () => {
    const { manager } = makeHarness();

    await expect(
      manager.prepareSdkHandleSpawn({ cli: 'ptah-cli', task: 'build' }),
    ).resolves.toEqual({ task: 'build' });
  });
});
