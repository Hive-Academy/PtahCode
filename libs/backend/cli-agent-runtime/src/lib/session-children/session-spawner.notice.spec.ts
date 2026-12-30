/**
 * End-to-end quiet/carried notice replay test through the REAL
 * `SessionSpawnerService` (`deliverSettle`, `recordDelivery`, `takeQuietCarried`),
 * `AgentReportRouter`, `LaneCompletionNotifier`, `ChildNoticeLedger`, and
 * `ParentNoticeGate` with an in-memory pump adapter fake.
 */
import 'reflect-metadata';

jest.mock('node:fs/promises', () => {
  const actual =
    jest.requireActual<typeof import('node:fs/promises')>('node:fs/promises');
  return {
    ...actual,
    realpath: jest.fn(async (path: string) => path),
  };
});

import { resolve } from 'node:path';
import { container as rootContainer } from 'tsyringe';
import {
  SDK_TOKENS,
  SdkAdapterEvents,
  SessionEndCallbackRegistry,
  SessionIdResolvedCallbackRegistry,
  SessionToolDispositionRegistry,
  UnattendedSessionPolicyRegistry,
  type SdkAdapterTurnEndedEvent,
} from '@ptah-extension/agent-sdk';
import {
  parseJoinedLaneNotices,
  parseLaneEnvelope,
  type AIMessageOptions,
  type IAgentAdapter,
} from '@ptah-extension/shared';
import {
  FileType,
  type IFileSystemProvider,
} from '@ptah-extension/platform-core';
import { resolveWorktreePath, type Logger } from '@ptah-extension/vscode-core';
import { ampleFreeMemory } from '../__fixtures__/memory-probe';
import type { AgentProcessManager } from '../cli-agents/agent-process-manager.service';
import { AgentReportCoalescer } from '../cli-agents/agent-report-coalescer';
import { AgentReportRouter } from '../cli-agents/agent-report-router.service';
import { ChildNoticeLedger } from '../cli-agents/child-notice-ledger';
import { LaneCompletionNotifier } from '../cli-agents/lane-completion-notifier.service';
import { FakeStateStorage } from '../cli-agents/parent-delivery/__fixtures__/fake-state-storage';
import { ParentDeliveryDrainerService } from '../cli-agents/parent-delivery/parent-delivery-drainer.service';
import { ParentEnvelopeStoreService } from '../cli-agents/parent-delivery/parent-envelope-store.service';
import { ParentNoticeGate } from '../cli-agents/parent-delivery/parent-notice-gate';
import { CLI_AGENT_RUNTIME_TOKENS } from '../di/tokens';
import type {
  ChildChatSessionStartInput,
  IChildChatSessionHost,
} from './child-chat-session-host.port';
import { SessionChildRegistry } from './session-child.registry';
import { SessionSpawnerService } from './session-spawner.service';

const PARENT = '11111111-2222-4333-8444-555555555555';
const PARENT_SDK = '22222222-2222-4333-8444-555555555555';
const ROOT = resolve('/repo');

function createLogger(): Logger {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  } as unknown as Logger;
}

interface QueuedTurn {
  readonly target: string;
  readonly content: string;
  readonly options?: AIMessageOptions;
}

function createFakePump(activeIds: readonly string[]) {
  const active = new Set<string>(activeIds);
  const queue: QueuedTurn[] = [];

  const sendMessageToSession = jest.fn(
    async (target: string, content: string, options?: AIMessageOptions) => {
      const resolved = options?.resolveContent?.() ?? content;
      queue.push({ target, content: resolved, options });
    },
  );

  const adapter = {
    isSessionActive: jest.fn((id: string) => active.has(id)),
    resolveLiveSessionId: jest.fn(() => undefined),
    getPermissionLevel: jest.fn(() => undefined),
    batchesPeerNotices: jest.fn(() => true),
    isTurnQueued: jest.fn((target: string, hook: () => string | undefined) =>
      queue.some(
        (turn) =>
          turn.target === target && turn.options?.renderAtDelivery === hook,
      ),
    ),
    peerNoticeKey: jest.fn((id: string) => id),
    queuedInputCount: jest.fn(
      (id: string) => queue.filter((turn) => turn.target === id).length,
    ),
    sendMessageToSession,
    interruptCurrentTurn: jest.fn().mockResolvedValue(true),
    interruptSession: jest.fn(async (id: string) => {
      active.delete(id);
    }),
    endSession: jest.fn((id: string) => {
      active.delete(id);
    }),
    claimHeldPeerMessages: jest.fn().mockReturnValue([]),
  } as unknown as IAgentAdapter & {
    sendMessageToSession: jest.Mock;
  };

  function releaseTurn(): string | undefined {
    const turn = queue.shift();
    if (!turn) return undefined;
    return turn.options?.renderAtDelivery?.() ?? turn.content;
  }

  return { adapter, active, queue, sendMessageToSession, releaseTurn };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
  }
}

async function createRealSpawnerNoticeHarness() {
  const logger = createLogger();
  const pump = createFakePump([PARENT]);
  const storage = new FakeStateStorage();
  const store = new ParentEnvelopeStoreService(logger, storage);
  await store.ready;

  const registry = new SessionChildRegistry();
  const coalescer = new AgentReportCoalescer(logger);
  const ledger = new ChildNoticeLedger();
  const gate = new ParentNoticeGate();
  const drainer = new ParentDeliveryDrainerService(
    logger,
    store,
    pump.adapter,
    null,
    null,
    registry,
    null,
    null,
    gate,
  );
  const fileSystem = {
    exists: jest.fn(async () => false),
    stat: jest.fn(async () => ({
      type: FileType.File,
      ctime: Date.now(),
      mtime: Date.now(),
      size: 0,
    })),
  } as unknown as IFileSystemProvider;

  const notifier = new LaneCompletionNotifier(
    logger,
    fileSystem,
    pump.adapter,
    () => null,
    drainer,
    () => null,
    coalescer,
    null,
    () => null,
    gate,
    ledger,
  );

  const manager = {
    findAgentInfo: jest.fn(() => undefined),
    recordAgentNote: jest.fn(),
    markReportDelivered: jest.fn(),
    stop: jest.fn().mockResolvedValue(undefined),
    listTrackedAgents: jest.fn(() => []),
    adoptLanes: jest.fn(() => []),
    settleLaneAdoption: jest.fn(),
  } as unknown as AgentProcessManager;

  const router = new AgentReportRouter(
    logger,
    manager,
    pump.adapter,
    registry,
    drainer,
    coalescer,
    null,
    null,
    gate,
    ledger,
  );

  let nextBranchIndex = 0;
  const provisioner = {
    create: jest.fn(
      async (
        root: string,
        branch: string,
        _base?: string,
        _signal?: AbortSignal,
        onLeaseAcquired?: () => void,
      ) => {
        onLeaseAcquired?.();
        nextBranchIndex += 1;
        return {
          ok: true as const,
          worktree: {
            root,
            branch,
            worktreePath: resolveWorktreePath(
              root,
              `${branch}-${nextBranchIndex}`,
            ),
            baseSha: 'a'.repeat(40),
          },
        };
      },
    ),
    attach: jest.fn(),
    reconcile: jest.fn().mockResolvedValue({ kind: 'liveness-unknown' }),
    commitCheckout: jest.fn().mockResolvedValue(undefined),
    rollback: jest.fn().mockResolvedValue([
      { step: 'remove-worktree', ok: true },
      { step: 'delete-branch', ok: true },
    ]),
  };

  const adapterEvents = new SdkAdapterEvents(logger);
  const idResolved = new SessionIdResolvedCallbackRegistry(logger);
  const sessionEnd = new SessionEndCallbackRegistry(logger);
  const policies = new UnattendedSessionPolicyRegistry();
  const dispositions = new SessionToolDispositionRegistry();

  const host: IChildChatSessionHost = {
    recoverAfterWatchdogStop: jest.fn(async () => ({
      recovered: true as const,
    })),
    listChildModels: jest.fn(async () => ['claude-haiku-4']),
    resolveChildModel: jest.fn(async ({ model }) => ({
      accepted: true as const,
      resolvedModel: model,
    })),
    startChildSession: jest.fn(async (input: ChildChatSessionStartInput) => {
      pump.active.add(input.tabId);
      return { started: true as const, uiAnnounced: true };
    }),
    startHandoffSession: jest.fn(async () => ({
      started: true as const,
      uiAnnounced: true,
    })),
    isNamedAccountParent: jest.fn(async () => false),
  };

  const scope = rootContainer.createChildContainer();
  scope.registerInstance(SDK_TOKENS.SDK_SESSION_TOOL_DISPOSITION, dispositions);
  scope.register(CLI_AGENT_RUNTIME_TOKENS.CHILD_CHAT_SESSION_HOST, {
    useValue: host,
  });

  const lifecycle = {
    find: jest.fn((id: string) => ({
      tabId: id,
      token: id,
      nativeTurnActive: false,
      abortController: new AbortController(),
      query: {},
      activityHold: { readLiveWork: () => [] },
      realSessionId:
        id === PARENT ? PARENT_SDK : (registry.get(id)?.sdkSessionId ?? null),
      permissionLevel: 'yolo' as const,
    })),
    endSessionIfTokenMatches: jest.fn(async () => true),
  };
  const turnState = {
    get: jest.fn(() => undefined),
    onGeneratingChange: jest.fn(() => () => undefined),
  };
  const permissions = {
    onPromptLifecycle: jest.fn(() => () => undefined),
  };
  const environment = {
    scopedWorkspaceRoot: jest.fn(() => ROOT),
  };
  const workspace = {
    getConfiguration: jest.fn((_s: string, _k: string, fb?: unknown) => fb),
    getWorkspaceFolders: jest.fn(() => [ROOT]),
  };
  const output = { appendLine: jest.fn() };
  const registrar = {
    retainRoot: jest.fn().mockResolvedValue({ registered: true }),
    releaseRoot: jest.fn().mockResolvedValue(undefined),
  };

  const spawner = new SessionSpawnerService(
    registry,
    provisioner as never,
    notifier,
    environment as never,
    manager,
    policies,
    adapterEvents,
    idResolved,
    sessionEnd,
    permissions as never,
    lifecycle as never,
    turnState as never,
    { read: jest.fn().mockResolvedValue('') },
    workspace as never,
    output as never,
    pump.adapter,
    scope,
    { getPort: jest.fn(() => 4321) } as never,
    registrar,
    null,
    null,
    logger,
    null,
    ampleFreeMemory,
    null,
    null,
  );
  gate.setCarrySource(spawner);

  function emitTurnEnded(
    childSessionId: string,
    worktreePath: string,
    overrides: Partial<SdkAdapterTurnEndedEvent> = {},
  ): void {
    adapterEvents.emitTurnEnded({
      sessionId: childSessionId,
      cwd: worktreePath,
      lastAssistantMessage: '',
      backgroundTasks: [],
      sessionCrons: [],
      terminalReason: null,
      timestamp: Date.now(),
      ...overrides,
    });
  }

  function emitTurnFailed(
    childSessionId: string,
    worktreePath: string,
    overrides: {
      timestamp?: number;
      turnRevision?: number;
      lastAssistantMessage?: string;
    } = {},
  ): void {
    adapterEvents.emitTurnFailed({
      sessionId: childSessionId,
      cwd: worktreePath,
      lastAssistantMessage: overrides.lastAssistantMessage ?? null,
      error: 'unknown' as never,
      errorDetails: null,
      terminalReason: null,
      timestamp: overrides.timestamp ?? Date.now(),
      ...(overrides.turnRevision !== undefined
        ? { turnRevision: overrides.turnRevision }
        : {}),
    });
  }

  async function cleanup() {
    spawner.dispose();
    drainer.dispose();
    await coalescer.dispose();
    gate.clear();
  }

  return {
    pump,
    registry,
    router,
    spawner,
    emitTurnEnded,
    emitTurnFailed,
    cleanup,
  };
}

describe('SessionSpawnerService real notice/quiet/carry path', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('replays blocker report -> paraphrased quiet -> empty quiet -> repeated quiet -> carried notice batch', async () => {
    jest.useFakeTimers();
    const baseMs = Date.UTC(2026, 9, 1, 12, 0, 0);
    jest.setSystemTime(baseMs);

    const h = await createRealSpawnerNoticeHarness();
    const start1 = await h.spawner.start({
      callerSessionId: PARENT,
      task: 'Investigate auth keys',
      branch: 'feat/replay-child',
      label: 'replay-child',
    });
    if (!start1.ok) {
      throw new Error(`start1 failed: ${start1.refusal} ${start1.detail}`);
    }
    if (!('child' in start1)) throw new Error('start1 failed');
    const child1 = start1.child;

    const start2 = await h.spawner.start({
      callerSessionId: PARENT,
      task: 'Handle unrelated sibling work',
      branch: 'feat/other-child',
      label: 'other-child',
    });
    if (!start2.ok) {
      throw new Error(`start2 failed: ${start2.refusal} ${start2.detail}`);
    }
    if (!('child' in start2)) throw new Error('start2 failed');
    const child2 = start2.child;

    // Track every lastCompletion recorded by the real spawner across the 3 turns.
    const recordedLastCompletions: Array<{
      turn: number;
      quiet?: boolean;
    }> = [];
    const origUpdate = h.registry.update.bind(h.registry);
    jest.spyOn(h.registry, 'update').mockImplementation((id, patch) => {
      const updated = origUpdate(id, patch);
      if (id === child1.childSessionId && patch.lastCompletion) {
        recordedLastCompletions.push({
          turn: patch.lastCompletion.turn,
          quiet: patch.lastCompletion.quiet,
        });
      }
      return updated;
    });

    // 1. Blocker report (no final) sent through real router -> wakes parent once.
    const reportRes = await h.router.deliver({
      childSessionId: child1.childSessionId,
      message: 'Blocked on upstream API credentials.',
    });
    expect(reportRes.delivered).toBe(true);
    expect(h.pump.sendMessageToSession).toHaveBeenCalledTimes(1);
    expect(h.pump.releaseTurn()).toContain(
      'Blocked on upstream API credentials.',
    );

    // 2. Turn 1 settles with a paraphrase -> quiet, carried.
    const paraphrase =
      'Still waiting on the upstream API keys before continuing.';
    jest.setSystemTime(baseMs + 5_000);
    h.emitTurnEnded(child1.childSessionId, child1.worktreePath, {
      timestamp: baseMs + 5_000,
      turnRevision: 1,
      lastAssistantMessage: paraphrase,
    });
    await flushMicrotasks();

    // 3. Turn 2 settles with no recap -> quiet, does not drop or duplicate carried note.
    jest.setSystemTime(baseMs + 10_000);
    h.emitTurnEnded(child1.childSessionId, child1.worktreePath, {
      timestamp: baseMs + 10_000,
      turnRevision: 2,
      lastAssistantMessage: '',
    });
    await flushMicrotasks();

    // 4. Turn 3 settles with the old recap text again -> quiet.
    jest.setSystemTime(baseMs + 15_000);
    h.emitTurnEnded(child1.childSessionId, child1.worktreePath, {
      timestamp: baseMs + 15_000,
      turnRevision: 3,
      lastAssistantMessage: paraphrase,
    });
    await flushMicrotasks();

    // Exactly ONE adapter message from replay-child, and 3 quiet lastCompletion entries.
    expect(h.pump.sendMessageToSession).toHaveBeenCalledTimes(1);
    expect(recordedLastCompletions).toEqual([
      { turn: 1, quiet: true },
      { turn: 2, quiet: true },
      { turn: 3, quiet: true },
    ]);

    // Next notice batch for the parent carries the "--- Not new, written after the report ---" part once and parses.
    const siblingReport = await h.router.deliver({
      childSessionId: child2.childSessionId,
      message: 'Sibling status update.',
    });
    expect(siblingReport.delivered).toBe(true);
    expect(h.pump.sendMessageToSession).toHaveBeenCalledTimes(2);
    const batchText = h.pump.releaseTurn() ?? '';
    expect(batchText).toContain('Notices while you were busy (1):');
    expect(batchText).toContain('--- Not new, written after the report ---');
    expect(
      batchText.match(/--- Not new, written after the report ---/g),
    ).toHaveLength(1);
    expect(
      batchText.match(
        /Not new, written after the report \(replay-child\): Still waiting on the upstream API keys before continuing\./g,
      ),
    ).toHaveLength(1);

    const parsed = parseJoinedLaneNotices(batchText);
    expect(parsed).toHaveLength(1);
    expect(parsed?.[0]).toMatchObject({
      kind: 'report',
      agentId: child2.childSessionId,
      agent: 'other-child',
      cli: 'ptah-session',
      body: 'Sibling status update.',
    });
    expect(parseLaneEnvelope(batchText)).toBeNull();

    // A later notice does not repeat the already-handed-over quiet note.
    await h.router.deliver({
      childSessionId: child2.childSessionId,
      message: 'Follow-up sibling update.',
    });
    const followUpText = h.pump.releaseTurn() ?? '';
    expect(followUpText).not.toContain('Not new, written after the report');
    expect(parseLaneEnvelope(followUpText)?.kind).toBe('report');

    await h.cleanup();
  });

  it('preserves carried quiet note on a subsequent waking turn without duplicating it in the gate', async () => {
    jest.useFakeTimers();
    const baseMs = Date.UTC(2026, 9, 1, 13, 0, 0);
    jest.setSystemTime(baseMs);

    const h = await createRealSpawnerNoticeHarness();
    const start1 = await h.spawner.start({
      callerSessionId: PARENT,
      task: 'Work on fix',
      branch: 'feat/wake-child',
      label: 'wake-child',
    });
    if (!start1.ok) {
      throw new Error(`start1 failed: ${start1.refusal} ${start1.detail}`);
    }
    if (!('child' in start1)) throw new Error('start1 failed');
    const child1 = start1.child;

    await h.router.deliver({
      childSessionId: child1.childSessionId,
      message: 'Initial report.',
    });
    h.pump.releaseTurn();

    // Turn 1: quiet with carried recap.
    jest.setSystemTime(baseMs + 5_000);
    h.emitTurnEnded(child1.childSessionId, child1.worktreePath, {
      timestamp: baseMs + 5_000,
      turnRevision: 1,
      lastAssistantMessage: 'Quiet paraphrase.',
    });
    await flushMicrotasks();
    expect(h.registry.get(child1.childSessionId)?.heldCompletion?.quiet).toBe(
      true,
    );

    // Turn 2: waking turn (failed) overwrites lastRecap, must carry prior quiet note inside wake envelope once.
    jest.setSystemTime(baseMs + 10_000);
    h.emitTurnFailed(child1.childSessionId, child1.worktreePath, {
      timestamp: baseMs + 10_000,
      turnRevision: 2,
      lastAssistantMessage: 'Hit an error on turn 2.',
    });
    await flushMicrotasks();

    expect(h.pump.sendMessageToSession).toHaveBeenCalledTimes(2);
    const wakeText = h.pump.releaseTurn() ?? '';
    expect(wakeText).toContain('Hit an error on turn 2.');
    expect(
      wakeText.match(/Not new, written after the report: Quiet paraphrase\./g),
    ).toHaveLength(1);
    expect(wakeText).not.toContain('--- Not new, written after the report ---');
    expect(
      h.registry.get(child1.childSessionId)?.heldCompletion,
    ).toBeUndefined();

    await h.cleanup();
  });
});
