/**
 * SessionQueryExecutor — permission-level seeding spec (TASK_2026_155, F1).
 *
 * Covers the caller-supplied `permissionLevel` seed added in Task 1.2:
 *
 * 1. `config.permissionLevel = 'yolo'` seeds `rec.permissionLevel === 'yolo'`
 *    AND the SDK options builder is invoked with `permissionMode === 'default'`
 *    (never `'bypassPermissions'` — the load-bearing invariant from
 *    permission-mode-map.ts).
 * 2. `config.permissionLevel` omitted falls back to the GLOBAL
 *    `permissionHandler.getPermissionLevel()` — byte-identical to prior
 *    behavior.
 * 3. `config.permissionLevel = 'auto-edit'` maps to SDK `permissionMode ===
 *    'acceptEdits'`.
 *
 * Uses the REAL `SessionRegistry` (not a mock) so `rec.permissionLevel` is
 * observed via actual mutation, not a stubbed return value — a behavioral
 * check, not contract theater. All other collaborators (module loader, query
 * options builder, message factory, query runner, permission handler) are
 * mocked; no real SDK is invoked.
 */

import 'reflect-metadata';
import type { FirstCallMetrics } from '@ptah-extension/platform-core';
import { emptySections } from './first-call-metrics';

import type { Logger } from '@ptah-extension/vscode-core';
import type {
  AISessionConfig,
  SessionId,
  AuthEnv,
  ISdkPermissionHandler,
  PermissionLevel,
  SubagentPromptCacheTtl,
  PhaseDispatchV1,
} from '@ptah-extension/shared';

import { SessionControl } from './session-control.service';
import { isRootBusy, whenRootQuiet } from './root-quiet';
import type { SubagentRegistryService } from '@ptah-extension/vscode-core';
import type { IModelResolver } from '../../auth-env.port';
import type { SessionEndCallbackRegistry } from '../session-end-callback-registry';
import {
  SessionQueryExecutor,
  classifyUsageCostSource,
  resolveCapacityRoute,
  type CompactionCoordinatorSink,
} from './session-query-executor.service';
import type { SubagentBudgetSink } from './session-query-executor.service';
import { CompactionCoordinator } from '../compaction/compaction-coordinator';
import {
  SubagentBudgetMonitor,
  type SubagentHandoffFilesPort,
  type SubagentHandoffIndexPort,
  type SubagentHandoffRecordsPort,
} from '../compaction/subagent-budget-monitor';
import { SubagentStopNotices } from '../compaction/subagent-stop-notices';
import { SubagentBudgetStopCallbackRegistry } from '../subagent-budget-stop-callback-registry';
import type { CompactionConfigProvider } from '../compaction-config-provider';
import type { IdleCompactionSignals } from '../compaction/idle/idle-compaction.types';

/** A monitor's handoff files when the session has no workspace. */
const noHandoffFiles: SubagentHandoffFilesPort = {
  paths: () => undefined,
  saveTask: async () => false,
  notesExist: async () => false,
  redactNotes: async () => false,
};
/** A monitor's handoff records: every write succeeds, nothing touches disk. */
const memoryHandoffRecords: SubagentHandoffRecordsPort = {
  workspaceOf: () => undefined,
  writeOnce: async () => ({
    ok: true,
    path: '/ws/.ptah/subagent-handoffs/record.handoff.md',
    workspace: '/ws',
    name: 'record.handoff.md',
  }),
  markInvoked: () => undefined,
  publishIfOwned: (_toolCallId, _recordPath, publish) => {
    publish();
    return true;
  },
  withdraw: async () => undefined,
  disposeUnsafe: async () => undefined,
  markScrubbed: async () => true,
  forget: () => undefined,
  writeStub: async () => undefined,
};
/** A monitor's record index that never names a record. */
const noHandoffIndex: SubagentHandoffIndexPort = {
  publish: () => undefined,
  forgetCursor: () => undefined,
  pointerFor: async () => undefined,
};
import {
  COMPACTION_MAX_DWELL_MS,
  type CompactionTimers,
} from '../compaction/compaction-state.types';
import type {
  ContextUsageReading,
  IContextUsagePort,
} from '../compaction/context-usage.port';
import type {
  CanUseTool,
  Options,
  SDKMessage,
} from '../../types/sdk-types/claude-sdk.types';
import {
  NO_ACTIVITY_TIMEOUT_MS,
  ProviderTurnEndError,
} from '../no-activity-watchdog';
import { SessionRegistry } from './session-registry.service';
import { SessionStreamPump } from './session-stream-pump.service';
import { FALSE_CANCELLATION_CONTINUATION } from './false-cancellation-guard';
import { buildHostPermissionDenyMessage } from '../../system-abort-permission-message';
import type { SdkModuleLoader } from '../sdk-module-loader';
import type { SdkQueryOptionsBuilder } from '../sdk-query-options-builder';
import type { SdkMessageFactory } from '../sdk-message-factory';
import type { SdkQueryRunner } from '../sdk-query-runner.service';
import type {
  ExecuteQueryConfig,
  ExecuteQueryResult,
  Query,
  SDKUserMessage,
} from '../session-lifecycle-manager';
import { StreamTransformer } from '../stream-transformer';
import { SessionStatsOwnerService } from '../../session-stats/session-stats-owner.service';
import type { SdkMessageTransformer } from '../../sdk-message-transformer';
import type { IPricingProvider } from '../../pricing.port';
import type { SessionMcpStatusCallbackRegistry } from '../session-mcp-status-callback-registry';
import type { SessionPlanLimitCallbackRegistry } from '../plan-limits/session-plan-limit-callback-registry';

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function makeLogger(): Logger {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  } as unknown as Logger;
}

function emptyAsyncIterable<T>(): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator]() {
      return {
        next: async () => ({ done: true as const, value: undefined }),
      };
    },
  };
}

function makeSdkQuery(): Query {
  return {
    [Symbol.asyncIterator]: emptyAsyncIterable<never>()[Symbol.asyncIterator],
    next: async () => ({ done: true, value: undefined }),
    interrupt: async () => undefined,
    setPermissionMode: async () => undefined,
    setModel: async () => undefined,
    applyFlagSettings: async () => undefined,
    streamInput: async () => undefined,
    stopTask: async () => undefined,
    rewindFiles: async () => ({ canRewind: false }),
  } as unknown as Query;
}

interface Harness {
  executor: SessionQueryExecutor;
  registry: SessionRegistry;
  messageFactory: SdkMessageFactory;
  buildSpy: jest.Mock;
  invokeSpy: jest.Mock;
  getPermissionLevelSpy: jest.Mock;
  cleanupSpy: jest.Mock;
  sdkQuery: Query;
  queryRunner: SdkQueryRunner;
  streamPump: SessionStreamPump;
}

function makeHarness(
  globalPermissionLevel: PermissionLevel,
  activeAuth: AuthEnv | (() => Readonly<AuthEnv> | null) = {} as AuthEnv,
  compaction: {
    recordFirstCall?: (sample: FirstCallMetrics) => Promise<void>;
    coordinator?: CompactionCoordinatorSink;
    port?: IContextUsagePort;
    subagentMonitor?: SubagentBudgetSink;
    logger?: Logger;
    /** What the options build reports as the effective subagent cache TTL. */
    subagentCacheTtl?: SubagentPromptCacheTtl;
    idle?: IdleCompactionSignals;
    canUseTool?: CanUseTool;
    hooks?: Options['hooks'];
    stderr?: Options['stderr'];
  } = {},
): Harness {
  const logger = compaction.logger ?? makeLogger();
  const registry = new SessionRegistry(logger);
  const readActiveAuthEnv =
    typeof activeAuth === 'function' ? activeAuth : () => activeAuth;
  const authEnv: AuthEnv = typeof activeAuth === 'function' ? {} : activeAuth;

  const getPermissionLevelSpy = jest
    .fn()
    .mockReturnValue(globalPermissionLevel);
  const cleanupSpy = jest.fn();
  const permissionHandler = {
    getPermissionLevel: getPermissionLevelSpy,
    cleanupPendingPermissions: cleanupSpy,
    getPendingPermissionCount: () => 2,
  } as unknown as ISdkPermissionHandler;

  const queryFn = jest.fn();
  const moduleLoader = {
    getQueryFunction: jest.fn().mockResolvedValue(queryFn),
  } as unknown as SdkModuleLoader;

  // Mirrors the real SdkQueryOptionsBuilder.build() contract: it forwards the
  // caller-supplied `permissionMode` straight into `options.permissionMode`
  // (sdk-query-options-builder.ts:609,641) — the seam this test asserts on.
  const invokeSpy = jest.fn();
  const buildSpy = jest.fn().mockImplementation(
    async (input: { permissionMode?: string; authEnvOverride?: AuthEnv }) =>
      ({
        options: {
          model: 'test-model',
          cwd: '/tmp/test',
          permissionMode: input.permissionMode,
          canUseTool: compaction.canUseTool,
          hooks: compaction.hooks,
          stderr: compaction.stderr,
          settingSources: ['project', 'local'],
          env: { ...authEnv, ...input.authEnvOverride },
        },
        firstCallSections: emptySections(),
        prompt: emptyAsyncIterable<SDKUserMessage>(),
        ...(compaction.subagentCacheTtl
          ? { subagentPromptCacheTtl: compaction.subagentCacheTtl }
          : {}),
      }) as const,
  );
  const queryOptionsBuilder = {
    build: buildSpy,
  } as unknown as SdkQueryOptionsBuilder;

  const messageFactory = {
    createUserMessage: jest.fn(
      async ({
        content,
        origin,
        sessionId,
      }: Parameters<SdkMessageFactory['createUserMessage']>[0]) => ({
        type: 'user',
        session_id: String(sessionId),
        message: { role: 'user', content },
        parent_tool_use_id: null,
        origin,
      }),
    ),
  } as unknown as SdkMessageFactory;
  const streamPump = new SessionStreamPump(logger, registry, messageFactory);

  const sdkQuery = makeSdkQuery();
  invokeSpy.mockReturnValue({ sdkQuery });
  const queryRunner = {
    invokeWithLoadedQuery: invokeSpy,
  } as unknown as SdkQueryRunner;

  const executor = new SessionQueryExecutor(
    logger,
    registry,
    streamPump,
    permissionHandler,
    moduleLoader,
    queryOptionsBuilder,
    messageFactory,
    readActiveAuthEnv,
    queryRunner,
    null,
    null,
    compaction.coordinator ?? null,
    compaction.port ?? null,
    compaction.subagentMonitor ?? null,
    compaction.idle ?? null,
    null,
    null,
    undefined,
    compaction.recordFirstCall
      ? { recordFirstCall: compaction.recordFirstCall }
      : null,
  );

  return {
    executor,
    registry,
    messageFactory,
    buildSpy,
    invokeSpy,
    getPermissionLevelSpy,
    cleanupSpy,
    sdkQuery,
    queryRunner,
    streamPump,
  };
}

describe('hosted Claude runtime cancellation', () => {
  const tab = 'cancellation-tab' as SessionId;
  const session_id = 'claude-cancellation-session';
  const toolUseId = 'toolu_cancelled';
  const assistant = {
    type: 'assistant',
    session_id,
    message: {
      content: [{ type: 'tool_use', id: toolUseId, name: 'Read', input: {} }],
    },
  } as SDKMessage;
  const cancellation = {
    type: 'user',
    session_id,
    parent_tool_use_id: null,
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: toolUseId,
          is_error: true,
          content: "The user doesn't want to take this action right now. STOP.",
        },
      ],
    },
  } as SDKMessage;
  const result = {
    type: 'result',
    subtype: 'success',
    session_id,
  } as SDKMessage;

  it('waits for the root result through SDK-native tool activity and a child result', async () => {
    const h = makeHarness('ask');
    const run = await h.executor.executeQuery(makeConfig(tab));
    const record = h.registry.find(tab);
    if (!record) throw new Error('Expected a session record');
    await run.onMessage(assistant);
    expect(record.turnInFlight).toBe(false);
    expect(isRootBusy(record)).toBe(true);

    const settled = jest.fn();
    const quiet = whenRootQuiet(record, record.token).then(settled);
    await run.onMessage({
      ...result,
      parent_tool_use_id: toolUseId,
    } as SDKMessage);
    expect(isRootBusy(record)).toBe(true);
    expect(settled).not.toHaveBeenCalled();
    await run.onMessage(result);
    h.registry.markTurnEnded(tab);
    await quiet;
    expect(settled).toHaveBeenCalledTimes(1);
  });

  it.each(['idle', 'retirement'] as const)(
    'wakes a state-based root waiter on %s',
    async (boundary) => {
      const h = makeHarness('ask');
      const run = await h.executor.executeQuery(makeConfig(tab));
      const record = h.registry.find(tab);
      if (!record) throw new Error('Expected a session record');
      const state = {
        type: 'system',
        subtype: 'session_state_changed',
        session_id,
        uuid: '11111111-1111-1111-1111-111111111111',
      } as const;
      await run.onMessage({ ...state, state: 'requires_action' } as SDKMessage);
      expect(isRootBusy(record)).toBe(true);
      const settled = jest.fn();
      const quiet = whenRootQuiet(record, record.token).then(settled);
      await run.onMessage({
        ...state,
        state: 'idle',
        parent_tool_use_id: toolUseId,
      } as SDKMessage);
      expect(isRootBusy(record)).toBe(true);
      expect(settled).not.toHaveBeenCalled();
      if (boundary === 'idle') {
        await run.onMessage({ ...state, state: 'idle' } as SDKMessage);
        expect(isRootBusy(record)).toBe(false);
      } else {
        h.registry.remove(record);
      }
      await quiet;
      expect(settled).toHaveBeenCalledTimes(1);
    },
  );

  it('treats an authoritative root idle as quiet even when no root result arrived', async () => {
    const h = makeHarness('ask');
    const run = await h.executor.executeQuery(makeConfig(tab));
    const record = h.registry.find(tab);
    if (!record) throw new Error('Expected a session record');
    const state = {
      type: 'system',
      subtype: 'session_state_changed',
      session_id,
      uuid: '22222222-2222-2222-2222-222222222222',
    } as const;
    await run.onMessage({ ...state, state: 'running' } as SDKMessage);
    await run.onMessage(assistant);
    expect(record.nativeTurnActive).toBe(true);
    const settled = jest.fn();
    const quiet = whenRootQuiet(record, record.token).then(settled);
    // An acknowledged interrupt can end with `idle` and no root `result`.
    await run.onMessage({ ...state, state: 'idle' } as SDKMessage);
    await quiet;
    expect(settled).toHaveBeenCalledTimes(1);
    expect(isRootBusy(record)).toBe(false);
    // The guard keeps its turn for late-result classification.
    expect(record.nativeTurnActive).toBe(true);
  });

  it('wakes a quiet waiter on root idle after an acknowledged interrupt and still classifies a late result', async () => {
    const logger = makeLogger();
    const h = makeHarness('ask', {}, { logger });
    const run = await h.executor.executeQuery(makeConfig(tab));
    const rec = h.registry.find(tab);
    if (!rec || !run.onMessage) throw new Error('Expected a hosted stream');
    const state = {
      type: 'system',
      subtype: 'session_state_changed',
      session_id,
      uuid: '33333333-3333-3333-3333-333333333333',
    } as const;

    const userMessageStream = h.streamPump.createUserMessageStream(
      tab,
      run.abortController,
    );
    const input = userMessageStream[Symbol.asyncIterator]();
    await h.streamPump.sendMessage(tab, 'First turn');
    await input.next();
    rec.currentTurnUserMessageUuid = 'interrupted-uuid';
    await run.onMessage({ ...state, state: 'running' } as SDKMessage);
    await run.onMessage(assistant);
    const control = new SessionControl(
      makeLogger(),
      h.registry,
      {} as ISdkPermissionHandler,
      {} as SubagentRegistryService,
      {} as IModelResolver,
      {} as SessionEndCallbackRegistry,
    );
    await expect(control.interruptCurrentTurn(tab)).resolves.toBe(true);
    expect(rec.nativeTurnActive).toBe(true);

    const settled = jest.fn();
    const quiet = whenRootQuiet(rec, rec.token).then(settled);
    // The interrupted turn ends with root idle and no root result.
    await run.onMessage({ ...state, state: 'idle' } as SDKMessage);
    await quiet;
    expect(settled).toHaveBeenCalledTimes(1);
    expect(isRootBusy(rec)).toBe(false);

    // A later turn starts; the interrupted turn's result then arrives late.
    await h.streamPump.sendMessage(tab, 'Follow-up turn');
    await input.next();
    rec.currentTurnUserMessageUuid = 'follow-up-uuid';
    await run.onMessage({
      ...result,
      user_message_uuid: 'interrupted-uuid',
    } as SDKMessage);
    expect(logger.info).toHaveBeenCalledWith(
      '[SessionLifecycle] Cancellation result classified',
      expect.objectContaining({
        classification: 'stale-turn',
        tabId: tab,
        turnSequence: 1,
        operationId: expect.any(String),
      }),
    );
    await input.return?.();
  });

  it.each([false, true])(
    'recovers the next yielded turn after an interrupt (identified late result: %s)',
    async (lateResult) => {
      const logger = makeLogger();
      const h = makeHarness('ask', {}, { logger });
      const run = await h.executor.executeQuery(makeConfig(tab));
      const rec = h.registry.find(tab);
      if (!rec || !run.onMessage) throw new Error('Expected a hosted stream');

      const userMessageStream = h.streamPump.createUserMessageStream(
        tab,
        run.abortController,
      );
      const input = userMessageStream[Symbol.asyncIterator]();
      await h.streamPump.sendMessage(tab, 'First turn');
      await input.next();
      rec.currentTurnUserMessageUuid = 'interrupted-uuid';
      const control = new SessionControl(
        makeLogger(),
        h.registry,
        {} as ISdkPermissionHandler,
        {} as SubagentRegistryService,
        {} as IModelResolver,
        {} as SessionEndCallbackRegistry,
      );
      await expect(control.interruptCurrentTurn(tab)).resolves.toBe(true);

      await h.streamPump.sendMessage(tab, 'Follow-up turn');
      await input.next();
      rec.currentTurnUserMessageUuid = 'follow-up-uuid';
      await run.onMessage(assistant);
      await run.onMessage(cancellation);
      if (lateResult) {
        await run.onMessage({
          ...result,
          user_message_uuid: 'interrupted-uuid',
        } as SDKMessage);
        expect(rec.messageQueue).toHaveLength(0);
        expect(logger.info).toHaveBeenCalledWith(
          '[SessionLifecycle] Cancellation result classified',
          expect.objectContaining({
            classification: 'stale-turn',
            tabId: tab,
            turnSequence: 1,
            operationId: expect.any(String),
          }),
        );
      }
      await run.onMessage({
        ...result,
        user_message_uuid: 'follow-up-uuid',
      } as SDKMessage);
      expect(rec.messageQueue).toHaveLength(1);
      expect(rec.messageQueue[0]?.automaticContinuation?.isCurrent()).toBe(
        true,
      );
      await input.return?.();
    },
  );

  it.each([
    { kind: 'native', authEnvOverride: {} },
    {
      kind: 'proxy',
      authEnvOverride: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:418' },
    },
  ] as const)(
    'recovers with standard settings tiers on a $kind route',
    async ({ kind, authEnvOverride }) => {
      const h = makeHarness('ask');
      const run = await h.executor.executeQuery(
        makeConfig(tab, { authEnvOverride }),
      );
      if (!run.onMessage) throw new Error('Expected a hosted stream');
      expect(run.capacityRoute?.kind).toBe(kind);
      expect(h.queryRunner.invokeWithLoadedQuery).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.objectContaining({
          settingSources: ['project', 'local'],
          env: authEnvOverride,
        }),
      );

      await run.onMessage(cancellation);
      await run.onMessage(result);
      expect(h.registry.find(tab)?.messageQueue).toHaveLength(1);
      expect(
        h.registry
          .find(tab)
          ?.messageQueue[0]?.automaticContinuation?.isCurrent(),
      ).toBe(true);
    },
  );

  it('records a PreToolUse policy answer without logging hook input or its reason', async () => {
    const logger = makeLogger();
    const denial = {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: 'private-hook-reason',
      },
    } as const;
    const h = makeHarness(
      'ask',
      {},
      {
        logger,
        hooks: { PreToolUse: [{ hooks: [async () => denial] }] },
      },
    );
    const run = await h.executor.executeQuery(makeConfig(tab));
    const hook = jest.mocked(h.queryRunner.invokeWithLoadedQuery).mock
      .calls[0]?.[2]?.hooks?.PreToolUse?.[0]?.hooks[0];
    if (!hook) throw new Error('Expected hosted permission hook');
    await run.onMessage?.(assistant);
    await expect(
      hook(
        {
          hook_event_name: 'PreToolUse',
          tool_name: 'Bash',
          tool_use_id: toolUseId,
          tool_input: { command: 'private-hook-input' },
          session_id,
          transcript_path: '',
          cwd: '',
        },
        toolUseId,
        { signal: run.abortController.signal },
      ),
    ).resolves.toBe(denial);
    expect(logger.debug).toHaveBeenCalledWith(
      '[SessionLifecycle] Permission callback disposition',
      {
        sessionId: session_id,
        tabId: tab,
        turnId: expect.any(String),
        turnSequence: 0,
        toolUseIds: [toolUseId],
        operationId: expect.any(String),
        disposition: 'policy-deny',
        origin: 'pre-tool-use',
        callback: 'pre-tool-use',
        elapsedMs: expect.any(Number),
      },
    );
    expect(JSON.stringify(jest.mocked(logger.info).mock.calls)).not.toMatch(
      /private-hook-input|private-hook-reason/,
    );
  });

  it.each([
    ['the main chat opt-in', { continuationRedelivery: true }, true],
    ['no opt-in (Ptah CLI, Apps, surface, other hosts)', {}, false],
    // A restarted main chat passes its own level. The teardown still
    // redelivers only when that level equals the global one.
    [
      'an opt-in with a caller-supplied level',
      { continuationRedelivery: true, permissionLevel: 'plan' as const },
      true,
    ],
  ])(
    'marks continuation redelivery for %s',
    async (_name, overrides, expected) => {
      const h = makeHarness('ask');
      await h.executor.executeQuery(makeConfig(tab, overrides));
      expect(h.registry.find(tab)?.redeliversContinuation).toBe(expected);
    },
  );

  it('keeps CLI stderr as cancellation evidence and still forwards it to the builder handler', async () => {
    const logger = makeLogger();
    const stderr = jest.fn();
    const h = makeHarness('ask', {}, { logger, stderr });
    const run = await h.executor.executeQuery(makeConfig(tab));
    const options = jest.mocked(h.queryRunner.invokeWithLoadedQuery).mock
      .calls[0]?.[2];
    if (!options?.stderr || !run.onMessage)
      throw new Error('Expected a hosted stream with stderr');
    expect(options.debugFile).toBeUndefined();
    options.stderr('[WARN] control request timed out\n');
    expect(stderr).toHaveBeenCalledWith('[WARN] control request timed out\n');
    await run.onMessage(assistant);
    await run.onMessage(cancellation);
    await run.onMessage(result);
    expect(logger.info).toHaveBeenCalledWith(
      '[SessionLifecycle] Cancellation result classified',
      expect.objectContaining({
        classification: 'ambiguous',
        callbacks: [{ toolUseId, reachedCallback: false }],
        cliStderrTail: ['[WARN] control request timed out'],
      }),
    );
  });

  it.each([
    ['false cancellation', true, undefined, undefined],
    ['parallel running cancellations', true, undefined, undefined],
    ['pre-execution refusal', false, undefined, undefined],
    ['human turn', true, undefined, undefined],
    ['user hard deny', false, 'user-deny', 'user-response'],
    ['user deny with message', false, 'user-deny', 'user-response'],
    ['policy deny', true, 'policy-deny', 'permission-policy'],
    ['host permission timeout', true, 'host-cancel', 'host-timeout'],
    ['permission host origin', true, 'host-cancel', 'host-delivery-failed'],
    ['AskUserQuestion aborted', true, 'host-cancel', 'question-aborted'],
    ['permission failure', true, 'host-cancel', 'callback-threw'],
    ['permission signal aborted', true, 'unknown', 'callback-signal-aborted'],
    ['stop during permission', false, 'host-cancel', 'host-teardown'],
    ['host interrupt', false, undefined, undefined],
    ['parent steer', false, undefined, undefined],
    ['human steer', false, undefined, undefined],
    ['user stop', false, undefined, undefined],
    ['send now', false, undefined, undefined],
    ['user input', false, undefined, undefined],
    ['peer queued', false, undefined, undefined],
    ['stop', false, undefined, undefined],
  ] as const)(
    'handles %s through the hosted stream and input queue',
    async (scenario, recovers, permissionDisposition, permissionOrigin) => {
      const logger = makeLogger();
      const h = makeHarness(
        'ask',
        {},
        {
          logger,
          canUseTool: async (toolName) => {
            if (scenario === 'permission failure')
              throw new Error('Permission gate failed');
            if (scenario === 'permission signal aborted')
              return { behavior: 'allow' };
            if (scenario === 'user hard deny')
              return {
                behavior: 'deny',
                message: 'private-denial-reason',
                interrupt: true,
              };
            if (scenario === 'user deny with message')
              return {
                behavior: 'deny',
                message: `Permission denied by user for tool "${toolName}". The user reviewed this tool call and explicitly chose to deny it. User's message: "private-denial-reason".`,
                interrupt: false,
              };
            if (scenario === 'host permission timeout')
              return {
                behavior: 'deny',
                message: buildHostPermissionDenyMessage(
                  toolName,
                  'host-timeout',
                ),
                interrupt: false,
              };
            if (scenario === 'permission host origin')
              return {
                behavior: 'deny',
                message: 'private-denial-reason',
                origin: 'host-delivery-failed',
              };
            if (scenario === 'stop during permission')
              return {
                behavior: 'deny',
                message: buildHostPermissionDenyMessage(
                  toolName,
                  'host-teardown',
                ),
                origin: 'host-teardown',
              };
            if (scenario === 'AskUserQuestion aborted')
              return {
                behavior: 'deny',
                message: 'Question request was aborted',
              };
            return { behavior: 'deny', message: 'private-denial-reason' };
          },
        },
      );
      const run = await h.executor.executeQuery(makeConfig(tab));
      const rec = h.registry.find(tab);
      if (!rec || !run.onMessage) throw new Error('Expected a hosted stream');
      h.registry.markTurnStarted(rec);
      if (scenario === 'human turn') {
        h.registry.falseCancellation.recordHostTurn(rec, 'human');
      } else {
        await run.onMessage({
          type: 'system',
          subtype: 'task_notification',
          session_id,
        } as SDKMessage);
      }
      await run.onMessage(assistant);
      if (permissionDisposition) {
        const options = jest.mocked(h.queryRunner.invokeWithLoadedQuery).mock
          .calls[0]?.[2];
        if (!options?.canUseTool)
          throw new Error('Expected hosted permission handling');
        const permission = options.canUseTool(
          scenario === 'AskUserQuestion aborted' ? 'AskUserQuestion' : 'Read',
          { command: 'private-tool-input' },
          {
            signal:
              scenario === 'permission signal aborted'
                ? AbortSignal.abort()
                : run.abortController.signal,
            toolUseID: toolUseId,
            requestId: 'test',
          },
        );
        if (scenario === 'permission failure') {
          await expect(permission).rejects.toThrow('Permission gate failed');
        } else if (scenario === 'stop during permission') {
          h.registry.recordAbort(
            rec,
            'control.interrupt-current-turn',
            'user-stop',
          );
          await expect(permission).resolves.toMatchObject({
            behavior: 'deny',
            message:
              'Ptah closed the permission request because the turn was stopped.',
          });
        } else {
          await expect(permission).resolves.toMatchObject({
            behavior:
              scenario === 'permission signal aborted' ? 'allow' : 'deny',
          });
        }
        expect(logger.debug).toHaveBeenCalledWith(
          '[SessionLifecycle] Permission callback disposition',
          {
            sessionId: session_id,
            tabId: tab,
            turnId: expect.any(String),
            turnSequence: 0,
            toolUseIds: [toolUseId],
            operationId: 'test',
            disposition: permissionDisposition,
            origin: permissionOrigin,
            callback: 'can-use-tool',
            elapsedMs: expect.any(Number),
          },
        );
      }
      if (
        scenario === 'host interrupt' ||
        scenario === 'user stop' ||
        scenario === 'send now' ||
        scenario === 'parent steer' ||
        scenario === 'human steer'
      ) {
        const control = new SessionControl(
          logger,
          h.registry,
          {} as ISdkPermissionHandler,
          {} as SubagentRegistryService,
          {} as IModelResolver,
          {} as SessionEndCallbackRegistry,
        );
        const stopCause = (
          {
            'host interrupt': 'host-stop',
            'user stop': 'user-stop',
            'send now': 'send-now',
            'parent steer': 'parent-steer',
            'human steer': undefined,
          } as const
        )[scenario];
        await expect(
          scenario === 'send now'
            ? control.interruptForQueuedFollowUp(tab)
            : control.interruptCurrentTurn(tab, stopCause),
        ).resolves.toBe(true);
        expect(h.registry.falseCancellation.recentAborts(rec)).toEqual([
          {
            sessionId: session_id,
            tabId: tab,
            turnId: expect.any(String),
            turnSequence: 0,
            toolUseIds: [toolUseId],
            operationId: expect.any(String),
            stopCause: stopCause ?? 'human-steer',
            origin:
              scenario === 'send now'
                ? 'control.interrupt-for-queued-follow-up'
                : 'control.interrupt-current-turn',
          },
        ]);
      }
      const shapeB = scenario === 'parallel running cancellations';
      if (shapeB || scenario === 'pre-execution refusal') {
        const toolResult = {
          type: 'tool_result',
          tool_use_id: toolUseId,
          is_error: true,
          content:
            "The user doesn't want to proceed with this tool use. private-tool-output" +
            (shapeB
              ? ' Correction to the text above: No permission prompt was involved.'
              : ''),
        };
        await run.onMessage({
          ...cancellation,
          message: {
            role: 'user',
            content: shapeB
              ? [toolResult, { ...toolResult, tool_use_id: 'toolu_parallel' }]
              : [toolResult],
          },
        } as SDKMessage);
      } else {
        await run.onMessage(cancellation);
      }
      if (scenario === 'user input')
        await h.streamPump.sendMessage(tab, 'I will take over');
      if (scenario === 'peer queued') {
        await h.streamPump.sendMessage(
          tab,
          'Peer follow-up',
          undefined,
          undefined,
          {
            origin: { kind: 'peer', from: 'peer-session', name: 'Peer' },
          },
        );
      }
      if (scenario === 'stop') rec.ending = true;
      await run.onMessage(result);
      await run.onMessage(result);
      const continuations = jest
        .mocked(h.messageFactory.createUserMessage)
        .mock.calls.filter(([input]) =>
          input.content.startsWith(FALSE_CANCELLATION_CONTINUATION),
        );
      expect(continuations).toHaveLength(
        recovers || scenario === 'peer queued' ? 1 : 0,
      );
      expect(rec.messageQueue).toHaveLength(
        scenario === 'peer queued'
          ? 2
          : Number(recovers || scenario === 'user input'),
      );
      if (scenario === 'peer queued') {
        h.registry.markTurnEnded(tab);
        const userMessageStream = h.streamPump.createUserMessageStream(
          tab,
          run.abortController,
        );
        const input = userMessageStream[Symbol.asyncIterator]();
        expect((await input.next()).value?.message.content).toEqual([
          { type: 'text', text: 'Peer follow-up' },
          { type: 'text', text: FALSE_CANCELLATION_CONTINUATION },
        ]);
        await input.return?.();
      }
      if (recovers) {
        const toolUseIds = shapeB ? [toolUseId, 'toolu_parallel'] : [toolUseId];
        expect(continuations[0]?.[0].content).toContain(
          'The Ptah host cancelled the tool call(s). The user did not deny anything or ask you to stop.',
        );
        if (shapeB)
          expect(continuations[0]?.[0].content).toContain(
            'check whether it completed partly or fully, or started work that is still running',
          );
        expect(logger.info).toHaveBeenCalledWith(
          '[SessionLifecycle] Cancellation result classified',
          expect.objectContaining({
            sessionId: session_id,
            tabId: tab,
            toolUseIds,
            turnId: expect.any(String),
            turnSequence: 0,
          }),
        );
        expect(rec.messageQueue[0]?.automaticContinuation?.isCurrent()).toBe(
          true,
        );
        if (rec.turnInFlight) expect(h.registry.markTurnEnded(tab)).toBe(true);
        const userMessageStream = h.streamPump.createUserMessageStream(
          tab,
          run.abortController,
        );
        const input = userMessageStream[Symbol.asyncIterator]();
        expect(await input.next()).toMatchObject({
          done: false,
          value: { type: 'user' },
        });
        expect(rec.messageQueue).toHaveLength(0);
        expect(logger.info).toHaveBeenCalledWith(
          '[SessionLifecycle] Cancellation continuation yielded',
          expect.objectContaining({
            sessionId: session_id,
            tabId: tab,
            toolUseIds,
          }),
        );
        await input.return?.();
      }
      const diagnostics = JSON.stringify(jest.mocked(logger.info).mock.calls);
      expect(diagnostics).not.toMatch(
        /private-tool-input|private-tool-output|private-denial-reason/,
      );
    },
  );
});

/**
 * Mirror the streaming pump's first yield: `markTurnStarted` releases the idle
 * hold the executor took at registration (TASK_2026_363), so the watchdog can
 * arm on `start()`.
 */
function startFirstTurn(registry: SessionRegistry, tabId: string): void {
  const rec = registry.find(tabId);
  expect(rec).toBeDefined();
  if (rec) {
    registry.markTurnStarted(rec);
  }
}

/**
 * One stream message, as `StreamTransformer` delivers it: the watchdog
 * observes it, then the run's `onMessage` (TASK_2026_614 D.11).
 */
function feed(
  run: Pick<ExecuteQueryResult, 'activityWatchdog' | 'onMessage'>,
  message: SDKMessage,
): void {
  run.activityWatchdog.observe(message);
  run.onMessage(message);
}

function makeConfig(
  sessionId: string,
  overrides: Partial<ExecuteQueryConfig> = {},
): ExecuteQueryConfig {
  return {
    sessionId: sessionId as ExecuteQueryConfig['sessionId'],
    sessionConfig: {
      model: 'test-model',
      projectPath: '/tmp/test',
    } as AISessionConfig,
    ...overrides,
  };
}

it('captures one live response per cold or resumed query and ignores released taps', async () => {
  const recordFirstCall = jest.fn().mockResolvedValue(undefined);
  const { executor } = makeHarness('ask', {}, { recordFirstCall });
  const [cold, resumed, ended, aborted] = await Promise.all([
    executor.executeQuery(makeConfig('cold')),
    executor.executeQuery(
      makeConfig('resumed', { resumeSessionId: 'resumed' }),
    ),
    executor.executeQuery(makeConfig('ended')),
    executor.executeQuery(makeConfig('aborted')),
  ]);
  const response = (tokens: number) =>
    ({
      type: 'assistant',
      parent_tool_use_id: null,
      message: { content: [], usage: { input_tokens: tokens } },
    }) as unknown as SDKMessage;
  ended.onStreamEnd?.();
  aborted.abortController.abort();
  await ended.onMessage?.(response(10));
  await aborted.onMessage?.(response(11));
  await resumed.onMessage?.(response(2));
  await cold.onMessage?.(response(1));
  await cold.onMessage?.(response(3));
  expect(
    recordFirstCall.mock.calls.map(([sample]) => sample.input_tokens),
  ).toEqual([2, 1]);
});

it('forwards the resolved phase and skills to the SDK options builder', async () => {
  const { executor, buildSpy } = makeHarness('ask');
  const toolProfile = { disallowedTools: [], permission: 'allow' as const };
  const phase: PhaseDispatchV1 = {
    version: 1,
    kind: 'implement',
    text: 'Implement the change',
    definition: {
      version: 1,
      kind: 'implement',
      input: [],
      deliverable: [],
      verdict: [],
      acceptanceStep: [],
      requiredCapabilities: [],
      machineCapabilities: [],
      toolProfile,
      discipline: {
        method: '',
        outputContract: '',
        returnValue: '',
        refusals: '',
        escalationProtocol: '',
      },
    },
    toolProfile,
  };
  const skills = [{ name: 'checks', text: 'Verify output' }];
  const run = await executor.executeQuery(
    makeConfig('phase-delivery', { phase, skills }),
  );
  expect(buildSpy).toHaveBeenCalledWith(
    expect.objectContaining({ phase, skills }),
  );
  run.abortController.abort();
});

// ---------------------------------------------------------------------------
// Specs
// ---------------------------------------------------------------------------

describe('SessionQueryExecutor — permission-level seeding (F1, Task 1.2)', () => {
  it('freezes the exact effective profile capacity route on the query record', async () => {
    const { executor, registry } = makeHarness('ask');
    const authEnvOverride = {
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:418',
      ANTHROPIC_AUTH_TOKEN: 'openrouter-proxy-token',
    };
    const result = await executor.executeQuery(
      makeConfig('capacity-profile', { authEnvOverride }),
    );
    authEnvOverride.ANTHROPIC_AUTH_TOKEN = 'changed-token';
    expect(result.capacityRoute).toEqual({
      kind: 'proxy',
      providerId: 'openrouter',
    });
    expect(registry.find('capacity-profile')?.capacityRoute).toBe(
      result.capacityRoute,
    );
    expect(Object.isFrozen(result.capacityRoute)).toBe(true);
  });

  it('freezes the capacity route at registration and leaves the launch env to the builder', async () => {
    // U-1: the active entry is read once, synchronously, at registration. A
    // later change cannot re-label the running session, and the builder gets
    // no active-provider snapshot: it decides the launch from the session's
    // own resolution (B14b).
    const globalAuthEnv: AuthEnv = {
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:418',
      ANTHROPIC_AUTH_TOKEN: 'openrouter-proxy-token',
    };
    const { executor, buildSpy } = makeHarness('ask', globalAuthEnv);
    buildSpy.mockImplementationOnce(
      async (input: { authEnvOverride?: AuthEnv }) => {
        expect(input.authEnvOverride).toBeUndefined();
        return {
          options: { model: 'test-model', cwd: '/tmp/test' },
          firstCallSections: emptySections(),
          prompt: emptyAsyncIterable<SDKUserMessage>(),
        };
      },
    );
    const pending = executor.executeQuery(makeConfig('capacity-snapshot'));
    globalAuthEnv.ANTHROPIC_BASE_URL = 'https://openrouter.ai/api';
    globalAuthEnv.ANTHROPIC_AUTH_TOKEN = 'sk-or-live';

    const result = await pending;

    expect(buildSpy).toHaveBeenCalledTimes(1);
    const buildInput = buildSpy.mock.calls[0][0] as {
      authEnvOverride?: AuthEnv;
    };
    expect(buildInput.authEnvOverride).toBeUndefined();
    expect(Object.isFrozen(result.accountingAuthEnv)).toBe(true);
    expect(result.accountingAuthEnv.ANTHROPIC_BASE_URL).toBe(
      'http://127.0.0.1:418',
    );
    expect(result.capacityRoute).toEqual({
      kind: 'proxy',
      providerId: 'openrouter',
    });
  });

  it('rejects route substrings and remote proxy-token impersonation for capacity', () => {
    expect(resolveCapacityRoute({})).toEqual({
      kind: 'native',
      providerId: 'claude-cli',
    });
    expect(resolveCapacityRoute({ ANTHROPIC_API_KEY: 'key' })).toEqual({
      kind: 'native',
      providerId: 'anthropic',
    });
    expect(
      resolveCapacityRoute({
        ANTHROPIC_BASE_URL: 'https://openrouter.ai/api',
      }),
    ).toEqual({ kind: 'proxy', providerId: 'openrouter' });
    for (const url of [
      'https://api.anthropic.com.evil.test',
      'https://evil.test/openrouter.ai',
      'https://openrouter.ai/api/v1/custom',
      'not-a-url',
    ]) {
      expect(
        resolveCapacityRoute({
          ANTHROPIC_BASE_URL: url,
          ANTHROPIC_AUTH_TOKEN: 'openrouter-proxy-token',
        }),
      ).toEqual({ kind: 'proxy', providerId: null });
    }
  });
  it('config.permissionLevel = "yolo" seeds rec.permissionLevel and maps to SDK permissionMode "default" (never bypassPermissions)', async () => {
    const { executor, registry, buildSpy } = makeHarness('ask');

    await executor.executeQuery(
      makeConfig('tab-yolo', { permissionLevel: 'yolo' }),
    );

    const rec = registry.find('tab-yolo');
    expect(rec?.permissionLevel).toBe('yolo');

    expect(buildSpy).toHaveBeenCalledTimes(1);
    const buildInput = buildSpy.mock.calls[0][0] as {
      permissionMode?: string;
    };
    expect(buildInput.permissionMode).toBe('default');
    expect(buildInput.permissionMode).not.toBe('bypassPermissions');
  });

  it('config.permissionLevel omitted falls back to the GLOBAL permissionHandler.getPermissionLevel() — byte-identical to prior behavior', async () => {
    const { executor, registry, buildSpy, getPermissionLevelSpy } =
      makeHarness('auto-edit');

    await executor.executeQuery(makeConfig('tab-fallback'));

    expect(getPermissionLevelSpy).toHaveBeenCalledTimes(1);
    const rec = registry.find('tab-fallback');
    expect(rec?.permissionLevel).toBe('auto-edit');

    const buildInput = buildSpy.mock.calls[0][0] as {
      permissionMode?: string;
    };
    // auto-edit -> acceptEdits via PERMISSION_MODE_MAP, exactly as before F1.
    expect(buildInput.permissionMode).toBe('acceptEdits');
  });

  it('config.permissionLevel omitted (global "ask") falls back to "ask" and permissionMode "default"', async () => {
    const { executor, registry, getPermissionLevelSpy } = makeHarness('ask');

    await executor.executeQuery(makeConfig('tab-fallback-ask'));

    expect(getPermissionLevelSpy).toHaveBeenCalledTimes(1);
    const rec = registry.find('tab-fallback-ask');
    expect(rec?.permissionLevel).toBe('ask');
  });

  it.each<[PermissionLevel, PermissionLevel, string]>([
    ['yolo', 'plan', 'plan'],
    ['auto-edit', 'ask', 'default'],
    ['ask', 'yolo', 'default'],
  ])(
    'a change from %s to %s before the query is seeded wins over the snapshot',
    async (snapshot, choice, mode) => {
      const { executor, registry, buildSpy } = makeHarness('ask');
      let latest = snapshot;
      const pending = executor.executeQuery(
        makeConfig('tab-latest', {
          permissionLevel: snapshot,
          resolvePermissionLevel: () => latest,
        }),
      );
      latest = choice;
      await pending;

      expect(registry.find('tab-latest')?.permissionLevel).toBe(choice);
      expect(buildSpy.mock.calls[0][0]).toEqual(
        expect.objectContaining({ permissionMode: mode }),
      );
    },
  );

  it.each<[PermissionLevel, PermissionLevel, string]>([
    ['yolo', 'plan', 'plan'],
    ['auto-edit', 'ask', 'default'],
  ])(
    'a change from %s to %s while the options are built reaches the launched query',
    async (snapshot, choice, mode) => {
      const { executor, registry, buildSpy, invokeSpy } = makeHarness('ask');
      let latest: PermissionLevel = snapshot;
      buildSpy.mockImplementationOnce(async () => {
        latest = choice;
        return {
          options: { model: 'test-model', cwd: '/tmp/test' },
          firstCallSections: emptySections(),
          prompt: emptyAsyncIterable<SDKUserMessage>(),
        };
      });
      await executor.executeQuery(
        makeConfig('tab-building', {
          permissionLevel: snapshot,
          resolvePermissionLevel: () => latest,
        }),
      );

      expect(registry.find('tab-building')?.permissionLevel).toBe(choice);
      expect(invokeSpy.mock.calls[0]?.[2]).toEqual(
        expect.objectContaining({ permissionMode: mode }),
      );
    },
  );

  it('config.permissionLevel = "auto-edit" maps to SDK permissionMode "acceptEdits"', async () => {
    const { executor, registry, buildSpy, getPermissionLevelSpy } =
      makeHarness('ask');

    await executor.executeQuery(
      makeConfig('tab-auto-edit', { permissionLevel: 'auto-edit' }),
    );

    // Caller-supplied level wins; the global getter is never consulted.
    expect(getPermissionLevelSpy).not.toHaveBeenCalled();

    const rec = registry.find('tab-auto-edit');
    expect(rec?.permissionLevel).toBe('auto-edit');

    const buildInput = buildSpy.mock.calls[0][0] as {
      permissionMode?: string;
    };
    expect(buildInput.permissionMode).toBe('acceptEdits');
  });
});

// ---------------------------------------------------------------------------
// Cost authority frozen at query creation (TASK_2026_533)
// ---------------------------------------------------------------------------

describe('SessionQueryExecutor — cost and capacity follow the active provider (U-1, B14b)', () => {
  it('labels each session from the active entry published when it registered', async () => {
    const published = new Map<string, AuthEnv>();
    let activeProviderId = 'anthropic';
    const read = jest.fn(() => published.get(activeProviderId) ?? null);
    const { executor, registry } = makeHarness('ask', read);

    published.set('anthropic', { ANTHROPIC_API_KEY: 'k-a' } as AuthEnv);
    const s1 = await executor.executeQuery(makeConfig('s1'));

    published.set('openrouter', {
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:418',
      ANTHROPIC_AUTH_TOKEN: 'openrouter-proxy-token',
    } as AuthEnv);
    activeProviderId = 'openrouter';
    const s2 = await executor.executeQuery(makeConfig('s2'));

    expect(s1.usageCostSource).toBe('reported');
    expect(s1.capacityRoute).toEqual({
      kind: 'native',
      providerId: 'anthropic',
    });
    expect(s2.usageCostSource).toBe('unreported');
    expect(s2.capacityRoute).toEqual({
      kind: 'proxy',
      providerId: 'openrouter',
    });
    // Records registered earlier are not rewritten by the switch.
    expect(registry.find('s1')?.usageCostSource).toBe('reported');
    // One synchronous read per registration; the executor has no resolver
    // collaborator, so it cannot re-resolve the session's own env.
    expect(read).toHaveBeenCalledTimes(2);
  });

  // U-1 "keep today's behaviour" (deviation from the plan's pricing guard):
  // no entry (cold start, failed configure) classifies against an EMPTY env,
  // as the wiped shared carrier did before the change.
  it('classifies an empty env when the active provider has no entry (cold start)', async () => {
    const { executor, registry } = makeHarness('ask', () => null);

    const result = await executor.executeQuery(makeConfig('no-entry'));

    expect(result.usageCostSource).toBe(classifyUsageCostSource({} as AuthEnv));
    expect(result.usageCostSource).toBe('reported');
    expect(result.capacityRoute).toEqual(resolveCapacityRoute({}));
    expect(result.accountingAuthEnv).toEqual({});
    expect(registry.find('no-entry')?.usageCostSource).toBe('reported');
  });
});

describe('SessionQueryExecutor — usage cost authority (TASK_2026_533)', () => {
  it('classifies the route: native SDK-priced -> reported; translated or custom -> unreported', () => {
    expect(classifyUsageCostSource({} as AuthEnv)).toBe('reported');
    expect(
      classifyUsageCostSource({
        ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
      } as AuthEnv),
    ).toBe('reported');
    expect(
      classifyUsageCostSource({
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:43123',
      } as AuthEnv),
    ).toBe('unreported');
  });

  it('freezes the authority of the EFFECTIVE route on the record and returns it with the run token', async () => {
    const { executor, registry, messageFactory } = makeHarness('ask');

    const direct = await executor.executeQuery(makeConfig('tab-direct'));
    const proxied = await executor.executeQuery(
      makeConfig('tab-proxied', {
        authEnvOverride: {
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:43123',
        } as AuthEnv,
      }),
    );

    expect(direct.usageCostSource).toBe('reported');
    expect(registry.find('tab-direct')?.usageCostSource).toBe('reported');
    // The per-session provider profile wins over the global route.
    expect(proxied.usageCostSource).toBe('unreported');
    expect(registry.find('tab-proxied')?.usageCostSource).toBe('unreported');
    expect(proxied.sessionToken).toBe(registry.find('tab-proxied')?.token);
  });

  // Review F4: pricing alias resolution uses a frozen COPY of the effective
  // env, so mutating the source env later cannot re-price the running query.
  it('freezes a copy of the effective auth env for pricing', async () => {
    const { executor, registry } = makeHarness('ask');
    const override = {
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:43123',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'model-a',
    } as AuthEnv;

    const result = await executor.executeQuery(
      makeConfig('tab-frozen', { authEnvOverride: override }),
    );
    (override as Record<string, string>)['ANTHROPIC_DEFAULT_SONNET_MODEL'] =
      'model-b';

    expect(result.accountingAuthEnv).not.toBe(override);
    expect(result.accountingAuthEnv['ANTHROPIC_DEFAULT_SONNET_MODEL']).toBe(
      'model-a',
    );
    expect(Object.isFrozen(result.accountingAuthEnv)).toBe(true);
    expect(registry.find('tab-frozen')?.accountingAuthEnv).toBe(
      result.accountingAuthEnv,
    );
  });
});

// ---------------------------------------------------------------------------
// No-activity watchdog policy (TASK_2026_190)
// ---------------------------------------------------------------------------
//
// executeQuery() builds a NoActivityWatchdog whose onTimeout is the abort
// policy that replaced the stderr-pattern `onProviderError`. The StreamTransformer
// arms/kicks/stops it in production; here we drive it directly with fake timers
// to prove the policy: resolve pending permissions BEFORE aborting (the
// session-lifecycle-abort invariant), then abort the controller with a
// descriptive error that is NOT classified as a benign user abort.

describe('SessionQueryExecutor — no-activity watchdog policy (TASK_2026_190)', () => {
  it('returns a watchdog that, on timeout, cleans up pending permissions then aborts with a surfaced error', async () => {
    const { executor, registry, cleanupSpy, queryRunner } = makeHarness('ask');

    const result = await executor.executeQuery(
      makeConfig('tab-timeout', {
        authEnvOverride: {
          ANTHROPIC_BASE_URL: 'https://private-provider.example',
        } as AuthEnv,
        sessionConfig: { model: 'private-model' },
      }),
    );
    startFirstTurn(registry, 'tab-timeout');
    expect(queryRunner.invokeWithLoadedQuery).toHaveBeenCalledWith(
      expect.any(Function),
      expect.anything(),
      expect.objectContaining({ includeHookEvents: true }),
    );

    // Not aborted before the window elapses.
    expect(result.abortController.signal.aborted).toBe(false);

    jest.useFakeTimers();
    try {
      result.activityWatchdog.start();
      // The quiet window and its one grace window (TASK_2026_2574).
      jest.advanceTimersByTime(2 * NO_ACTIVITY_TIMEOUT_MS);
    } finally {
      jest.useRealTimers();
    }

    // Invariant: pending permissions resolved for THIS tab before the abort.
    expect(cleanupSpy).toHaveBeenCalledTimes(1);
    expect(cleanupSpy).toHaveBeenCalledWith('tab-timeout');

    expect(result.abortController.signal.aborted).toBe(true);
    const reason = result.abortController.signal.reason as ProviderTurnEndError;
    expect(reason).toBeInstanceOf(ProviderTurnEndError);
    expect(reason.endCause).toBe('provider-no-response');
    expect(reason.message).toBe(result.activityWatchdog.failure?.message);
    expect(reason.message).toContain('Ptah watchdog');
    expect(reason.message).not.toMatch(
      /private-provider|private-model|abort|cancel/i,
    );
    // The true total silence reaches the person, not one window (TASK_2026_2574).
    expect(reason.message).toContain(
      `for ${(2 * NO_ACTIVITY_TIMEOUT_MS) / 1000} seconds`,
    );
  });

  it('logs the grace start and the stop with counts only, naming neither prompt nor tool', async () => {
    const logger = makeLogger();
    const { executor, registry } = makeHarness('ask', {}, { logger });

    const result = await executor.executeQuery(makeConfig('tab-silence'));
    startFirstTurn(registry, 'tab-silence');

    jest.useFakeTimers();
    try {
      result.activityWatchdog.start();
      jest.advanceTimersByTime(NO_ACTIVITY_TIMEOUT_MS);
      const granted = jest
        .mocked(logger.info)
        .mock.calls.find(([message]) =>
          String(message).includes('granting the guard grace window'),
        );
      expect(granted).toBeDefined();
      expect(granted?.[1]).toEqual(
        expect.objectContaining({
          silentMs: NO_ACTIVITY_TIMEOUT_MS,
          windowMs: NO_ACTIVITY_TIMEOUT_MS,
          openTools: 0,
          retryAnnounced: false,
          graceUsed: true,
        }),
      );
      // Metadata only: no prompt, message or tool content in the payload.
      expect(JSON.stringify(granted?.[1])).not.toMatch(
        /prompt|content|tool_use/i,
      );
      // A grace starts on turns that then recover, so the configured base URL,
      // which can carry a token, stays out of it.
      expect(granted?.[1]).not.toHaveProperty('providerBaseUrl');

      jest.advanceTimersByTime(NO_ACTIVITY_TIMEOUT_MS);
      const stopped = jest
        .mocked(logger.warn)
        .mock.calls.find(([message]) =>
          String(message).includes(
            'stayed silent through the guard grace window',
          ),
        );
      expect(stopped).toBeDefined();
      expect(stopped?.[1]).not.toHaveProperty('providerBaseUrl');
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not fire the watchdog (no cleanup, no abort) when it is kicked within the window', async () => {
    const { executor, registry, cleanupSpy } = makeHarness('ask');

    const result = await executor.executeQuery(makeConfig('tab-active'));
    startFirstTurn(registry, 'tab-active');

    jest.useFakeTimers();
    try {
      result.activityWatchdog.start();
      // A slow-but-alive turn: kick just before every deadline.
      for (let i = 0; i < 5; i++) {
        jest.advanceTimersByTime(NO_ACTIVITY_TIMEOUT_MS - 1);
        result.activityWatchdog.kick();
      }
    } finally {
      // stop() in finally mirrors the StreamTransformer teardown.
      result.activityWatchdog.stop();
      jest.useRealTimers();
    }

    expect(cleanupSpy).not.toHaveBeenCalled();
    expect(result.abortController.signal.aborted).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Idle watchdog hold (TASK_2026_363)
// ---------------------------------------------------------------------------
//
// The watchdog fired exactly 180 s after every `result` because idle between
// turns is silent on the parent stream. The executor now hands the watchdog to
// the record and takes the initial idle hold only when the prompt is EMPTY;
// the pump's first yield (`markTurnStarted`) releases it and `markTurnEnded`
// re-takes it. A queued initial prompt is startup work, not between-turn idle,
// so it takes no hold — and since TASK_2026_472 a slash command is a queued
// prompt like any other, so it lands on that same branch.

describe('SessionQueryExecutor — idle watchdog hold (TASK_2026_363)', () => {
  it('a non-slash prompt: the record owns the watchdog and it is held until the first turn starts', async () => {
    const { executor, registry } = makeHarness('ask');

    const result = await executor.executeQuery(
      makeConfig('tab-idle', { initialPrompt: { content: 'hello' } }),
    );

    const rec = registry.find('tab-idle');
    expect(rec?.activityHold).toBe(result.activityWatchdog);
    expect(result.activityWatchdog.isHeld).toBe(false);

    // Turn cycle: the pump releases on yield, the result branch re-holds.
    startFirstTurn(registry, 'tab-idle');
    expect(result.activityWatchdog.isHeld).toBe(false);
    registry.markTurnEnded('tab-idle');
    expect(result.activityWatchdog.isHeld).toBe(true);
  });

  it('an empty initial prompt (resume path) is not a slash command and takes the idle hold', async () => {
    const { executor, registry } = makeHarness('ask');

    const result = await executor.executeQuery(makeConfig('tab-idle-empty'));

    expect(registry.find('tab-idle-empty')?.activityHold).toBe(
      result.activityWatchdog,
    );
    expect(result.activityWatchdog.isHeld).toBe(true);
  });

  it('a slash-command prompt hands the watchdog to the record but takes no idle hold (it is queued content, TASK_2026_472)', async () => {
    const { executor, registry } = makeHarness('ask');

    const result = await executor.executeQuery(
      makeConfig('tab-slash', { initialPrompt: { content: '/compact' } }),
    );

    expect(registry.find('tab-slash')?.activityHold).toBe(
      result.activityWatchdog,
    );
    expect(result.activityWatchdog.isHeld).toBe(false);
  });
});

describe('real watchdog query ownership regressions', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('bounds initial startup even when SDK never consumes input', async () => {
    const { executor } = makeHarness('ask');
    const result = await executor.executeQuery(
      makeConfig('startup', { initialPrompt: { content: 'hello' } }),
    );
    result.activityWatchdog.start();
    // The quiet window and its one grace window (TASK_2026_2574).
    jest.advanceTimersByTime(2 * NO_ACTIVITY_TIMEOUT_MS);
    expect(result.abortController.signal.aborted).toBe(true);
  });

  it('real pump starts a turn, result protects idle, and pending approval protects long wait', async () => {
    const { executor, registry, messageFactory } = makeHarness('ask');
    const result = await executor.executeQuery(
      makeConfig('pump', { initialPrompt: { content: 'hello' } }),
    );
    const pump = new SessionStreamPump(makeLogger(), registry, messageFactory);
    result.activityWatchdog.start();
    const stream = pump.createUserMessageStream(
      'pump' as SessionId,
      result.abortController,
    );
    const iterator = stream[Symbol.asyncIterator]();
    await iterator.next();
    expect(registry.find('pump')?.turnInFlight).toBe(true);
    result.activityWatchdog.hold();
    jest.advanceTimersByTime(NO_ACTIVITY_TIMEOUT_MS * 5);
    expect(result.abortController.signal.aborted).toBe(false);
    result.activityWatchdog.release();
    registry.markTurnEnded('pump');
    jest.advanceTimersByTime(NO_ACTIVITY_TIMEOUT_MS * 5);
    expect(result.abortController.signal.aborted).toBe(false);
    result.abortController.abort();
    await iterator.return?.();
  });

  it.each(['reject', 'timeout'])(
    'retires %s interrupt query; delayed A hooks cannot protect replacement B',
    async (mode) => {
      const { executor, registry, sdkQuery } = makeHarness('ask');
      const a = await executor.executeQuery(
        makeConfig('same', { initialPrompt: { content: 'A' } }),
      );
      a.activityWatchdog.start();
      const oldHook =
        a.activityWatchdog.lifecycleHooks().PreToolUse![0].hooks[0];
      const input = {
        hook_event_name: 'PreToolUse' as const,
        session_id: 'same',
        cwd: '/ws',
        transcript_path: '/ws/a',
        tool_name: 'Agent',
        tool_use_id: 'old',
        tool_input: {},
      };
      const opts = { signal: new AbortController().signal };
      sdkQuery.interrupt =
        mode === 'reject'
          ? jest.fn().mockRejectedValue(new Error('transport failed'))
          : jest.fn().mockReturnValue(new Promise(() => undefined));
      const cleanup = jest.fn(() => {
        if (mode === 'reject') throw new Error('cleanup failed');
      });
      const children = {
        beginSessionTeardown: jest.fn(),
        markAllInterrupted: jest.fn(),
        endSessionTeardown: jest.fn(),
      };
      const control = new SessionControl(
        makeLogger(),
        registry,
        {
          cleanupPendingPermissions: cleanup,
        } as unknown as ISdkPermissionHandler,
        children as unknown as SubagentRegistryService,
        {} as IModelResolver,
        {} as SessionEndCallbackRegistry,
      );
      const interruption = control.interruptCurrentTurn('same' as SessionId);
      if (mode === 'timeout') await jest.advanceTimersByTimeAsync(3000);
      expect(await interruption).toBe(false);
      expect(cleanup).toHaveBeenCalledTimes(1);
      expect(children.markAllInterrupted).toHaveBeenCalledTimes(1);
      expect(children.endSessionTeardown).toHaveBeenCalledTimes(1);
      expect(a.abortController.signal.aborted).toBe(true);
      expect(registry.find('same')).toBeUndefined();
      await oldHook(input, 'old', opts);
      const b = await executor.executeQuery(
        makeConfig('same', { initialPrompt: { content: 'B' } }),
      );
      b.activityWatchdog.start();
      await oldHook(input, 'old', opts);
      // The quiet window and its one grace window (TASK_2026_2574).
      jest.advanceTimersByTime(2 * NO_ACTIVITY_TIMEOUT_MS);
      expect(b.abortController.signal.aborted).toBe(true);
    },
  );
});

// ---------------------------------------------------------------------------
// A8 compaction coordinator + context-usage port wiring (TASK_2026_597, 27b)
// ---------------------------------------------------------------------------

describe('SessionQueryExecutor — compaction coordinator wiring (TASK_2026_597 A8)', () => {
  it('binds native route evidence and releases before stats disposal once across teardown paths', async () => {
    const bound = jest.fn();
    const released = jest.fn();
    const idle: IdleCompactionSignals = {
      sessionBound: bound,
      requestStarted: jest.fn(),
      turnEnded: jest.fn(),
      turnContext: jest.fn(),
      input: jest.fn(),
      promptPrefixChanged: jest.fn(),
      rateLimit: jest.fn(),
      compactBoundary: jest.fn(),
      sessionReleased: released,
      rekey: jest.fn(),
    };
    const native = makeHarness('ask', {} as AuthEnv, { idle });
    const nativeRun = await native.executor.executeQuery(
      makeConfig('native-route'),
    );
    feed(nativeRun, {
      type: 'system',
      subtype: 'init',
      session_id: 'native-sdk',
    } as SDKMessage);
    expect(bound).toHaveBeenCalledWith(
      'native-sdk',
      nativeRun.sessionToken,
      true,
    );
    nativeRun.beforeLiveStatsDispose?.();
    nativeRun.onStreamEnd();
    nativeRun.abortController.abort();
    expect(released).toHaveBeenCalledTimes(1);

    const proxy = makeHarness('ask', {} as AuthEnv, { idle });
    const proxyRun = await proxy.executor.executeQuery(
      makeConfig('proxy-route', {
        authEnvOverride: {
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:418',
          ANTHROPIC_AUTH_TOKEN: 'openrouter-proxy-token',
        },
      }),
    );
    feed(proxyRun, {
      type: 'system',
      subtype: 'init',
      session_id: 'proxy-sdk',
    } as SDKMessage);
    expect(bound).toHaveBeenCalledWith(
      'proxy-sdk',
      proxyRun.sessionToken,
      false,
    );
    proxyRun.abortController.abort();
  });
  const noTimers: CompactionTimers = {
    setTimeout: () => undefined,
    clearTimeout: () => undefined,
  };
  const REAL = 'sdk-real-uuid';

  function msg(value: Record<string, unknown>): SDKMessage {
    return value as unknown as SDKMessage;
  }
  const init = () => msg({ type: 'system', subtype: 'init', session_id: REAL });
  const result = () =>
    msg({
      type: 'result',
      subtype: 'success',
      session_id: REAL,
      parent_tool_use_id: null,
    });
  const compacting = () =>
    msg({
      type: 'system',
      subtype: 'status',
      status: 'compacting',
      session_id: REAL,
    });
  const boundary = (pre = 170_000, post = 30_000) =>
    msg({
      type: 'system',
      subtype: 'compact_boundary',
      session_id: REAL,
      compact_metadata: { trigger: 'auto', pre_tokens: pre, post_tokens: post },
    });

  function makePort(reading?: ContextUsageReading): {
    port: IContextUsagePort;
    readAtTurnEnd: jest.Mock;
    release: jest.Mock;
  } {
    const readAtTurnEnd = jest.fn().mockResolvedValue(reading);
    const release = jest.fn();
    return {
      port: { readAtTurnEnd, release, getLast: jest.fn(), rekey: jest.fn() },
      readAtTurnEnd,
      release,
    };
  }

  /** A coordinator whose class decision is forced to "may act" for the spec. */
  function actingCoordinator(): CompactionCoordinator {
    const coordinator = new CompactionCoordinator(noTimers);
    const register = coordinator.register.bind(coordinator);
    jest
      .spyOn(coordinator, 'register')
      .mockImplementation((id) => register(id, { e2Passed: true }));
    return coordinator;
  }

  const flush = () => new Promise((resolve) => setImmediate(resolve));

  it('registers under the real SDK session id from the stream, not the tab id', async () => {
    const coordinator = new CompactionCoordinator(noTimers);
    const registerSpy = jest.spyOn(coordinator, 'register');
    const { executor } = makeHarness('ask', {} as AuthEnv, { coordinator });

    const run = await executor.executeQuery(
      makeConfig('tab_1', {
        sessionConfig: { tabId: 'tab_1', model: 'm' } as AISessionConfig,
      }),
    );
    feed(run, init());
    feed(run, init());

    expect(registerSpy).toHaveBeenCalledTimes(1);
    expect(registerSpy).toHaveBeenCalledWith(REAL, {
      e2Passed: null,
    });
    // No E2 has passed yet, so the session only observes.
    expect(coordinator.getState(REAL)).toBe('OBSERVE_ONLY');
    expect(coordinator.getState('tab_1')).toBeUndefined();
    run.abortController.abort();
  });

  it('feeds status:compacting and compact_boundary to the coordinator', async () => {
    const coordinator = actingCoordinator();
    const { executor } = makeHarness('ask', {} as AuthEnv, { coordinator });
    const run = await executor.executeQuery(makeConfig('tab_2'));
    feed(run, init());
    coordinator.onPreCompact(REAL, 'auto'); // as the PreCompact hook does

    feed(run, compacting());
    expect(coordinator.getState(REAL)).toBe('COMPACTING');

    const boundarySpy = jest.spyOn(coordinator, 'onCompactBoundary');
    feed(run, boundary(170_000, 30_000));
    expect(boundarySpy).toHaveBeenCalledWith(REAL, {
      preTokens: 170_000,
      postTokens: 30_000,
    });
    expect(coordinator.getState(REAL)).toBe('COOLDOWN');
    run.abortController.abort();
  });

  it('ignores subagent messages', async () => {
    const coordinator = actingCoordinator();
    const { executor } = makeHarness('ask', {} as AuthEnv, { coordinator });
    const run = await executor.executeQuery(makeConfig('tab_3'));
    feed(run, init());
    coordinator.onPreCompact(REAL, 'auto');

    feed(
      run,
      msg({
        type: 'system',
        subtype: 'status',
        status: 'compacting',
        session_id: REAL,
        parent_tool_use_id: 'toolu_child',
      }),
    );

    expect(coordinator.getState(REAL)).toBe('TRIGGERED');
    run.abortController.abort();
  });

  it('calls the port exactly once per turn end, keyed on the real id, and feeds the reading', async () => {
    const coordinator = actingCoordinator();
    const reading: ContextUsageReading = {
      totalTokens: 170_000,
      maxTokens: 200_000,
      source: 'sdk-getContextUsage',
    };
    const { port, readAtTurnEnd } = makePort(reading);
    const { executor, sdkQuery } = makeHarness('ask', {} as AuthEnv, {
      coordinator,
      port,
    });
    const run = await executor.executeQuery(makeConfig('tab_4'));
    feed(run, init());
    feed(
      run,
      msg({ type: 'assistant', session_id: REAL, parent_tool_use_id: null }),
    );
    expect(readAtTurnEnd).not.toHaveBeenCalled();

    feed(run, result());
    await flush();

    expect(readAtTurnEnd).toHaveBeenCalledTimes(1);
    expect(readAtTurnEnd).toHaveBeenCalledWith(
      REAL,
      expect.any(String),
      sdkQuery,
    );
    expect(coordinator.getState(REAL)).toBe('ARMED');

    feed(run, result());
    await flush();
    expect(readAtTurnEnd).toHaveBeenCalledTimes(2);
    // Each turn end gets its own turn id.
    expect(readAtTurnEnd.mock.calls[0][1]).not.toBe(
      readAtTurnEnd.mock.calls[1][1],
    );
    run.abortController.abort();
  });

  it('releases the coordinator and the port on session end, idempotently', async () => {
    const coordinator = new CompactionCoordinator(noTimers);
    const { port, release, readAtTurnEnd } = makePort();
    const { executor } = makeHarness('ask', {} as AuthEnv, {
      coordinator,
      port,
    });
    const run = await executor.executeQuery(makeConfig('tab_5'));
    feed(run, init());
    expect(coordinator.getState(REAL)).toBeDefined();

    run.abortController.abort();
    run.abortController.abort();

    expect(coordinator.getState(REAL)).toBeUndefined();
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith(REAL);

    // Nothing is fed after release.
    feed(run, init());
    feed(run, result());
    expect(coordinator.getState(REAL)).toBeUndefined();
    expect(readAtTurnEnd).not.toHaveBeenCalled();
  });

  it('releases on a normal stream end with no abort, and a resumed run registers afresh (TASK_2026_614 D.2)', async () => {
    const coordinator = new CompactionCoordinator(noTimers);
    const registerSpy = jest.spyOn(coordinator, 'register');
    const { port, release } = makePort();
    const monitorRelease = jest.fn();
    const monitor = {
      observe: jest.fn().mockResolvedValue(undefined),
      release: monitorRelease,
      currentSessionId: jest.fn((id: string) => id),
    } as unknown as SubagentBudgetSink;
    const { executor } = makeHarness('ask', {} as AuthEnv, {
      coordinator,
      port,
      subagentMonitor: monitor,
    });
    const run = await executor.executeQuery(makeConfig('tab_end'));
    feed(run, init());
    feed(
      run,
      msg({ type: 'assistant', session_id: REAL, parent_tool_use_id: 'tu_1' }),
    );
    expect(coordinator.getState(REAL)).toBeDefined();

    // What StreamTransformer's `finally` does when the stream simply ends; the
    // real transformer drives it in the "stream callbacks" block below.
    run.onStreamEnd();
    run.onStreamEnd();

    expect(run.abortController.signal.aborted).toBe(false);
    expect(coordinator.getState(REAL)).toBeUndefined();
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith(REAL);
    expect(monitorRelease).toHaveBeenCalledTimes(1);
    expect(monitorRelease).toHaveBeenCalledWith(REAL);

    // A later abort of the ended run releases nothing twice.
    run.abortController.abort();
    expect(release).toHaveBeenCalledTimes(1);
    expect(monitorRelease).toHaveBeenCalledTimes(1);

    // The resumed run of the same SDK session finds no stale record.
    const resumed = await executor.executeQuery(
      makeConfig(REAL, { resumeSessionId: REAL }),
    );
    feed(resumed, init());
    expect(registerSpy).toHaveBeenCalledTimes(2);
    expect(coordinator.getState(REAL)).toBe('OBSERVE_ONLY');
    resumed.abortController.abort();
  });

  describe('PostCompact rekey and run ownership (TASK_2026_614 G.2 FM-4, FM-5, FM-9)', () => {
    const NEW = 'sdk-post-compact-uuid';

    function realMonitor(): SubagentBudgetMonitor {
      const config = {
        getAgentBudgetSettings: () => ({
          warnRatio: 0.85,
          handoffContextTokens: Number.MAX_SAFE_INTEGER,
          stopWeightedTokens: Number.MAX_SAFE_INTEGER,
          maxDurationMin: 90,
        }),
        getConfig: () => ({
          enabled: true,
          subagentHandoffTokens: Number.MAX_SAFE_INTEGER,
          subagentStopWeightedTokens: Number.MAX_SAFE_INTEGER,
        }),
      } as unknown as CompactionConfigProvider;
      return new SubagentBudgetMonitor(
        makeLogger(),
        config,
        {
          pushParentMessage: jest.fn(),
          postMainThreadNotice: jest.fn(),
          withdrawMainThreadNotice: jest.fn(),
          postSubagentNotice: jest.fn(),
          withdrawSubagentNotice: jest.fn(),
        },
        {} as SubagentRegistryService,
        noHandoffFiles,
        memoryHandoffRecords,
        noHandoffIndex,
        new SubagentBudgetStopCallbackRegistry(makeLogger()),
        new SubagentStopNotices(),
      );
    }

    /** What the PostCompact hook does for coordinator, port and monitor. */
    function postCompact(
      coordinator: CompactionCoordinator,
      monitor: SubagentBudgetMonitor,
    ): void {
      coordinator.onPostCompact(REAL, NEW);
      monitor.rekey(REAL, NEW);
    }

    it('feeds a turn-end reading taken across a PostCompact to the new id (FM-4)', async () => {
      const coordinator = actingCoordinator();
      const monitor = realMonitor();
      const { port, readAtTurnEnd } = makePort();
      let deliver: (reading: ContextUsageReading) => void = () => undefined;
      readAtTurnEnd.mockReturnValueOnce(
        new Promise<ContextUsageReading>((resolve) => (deliver = resolve)),
      );
      const { executor } = makeHarness('ask', {} as AuthEnv, {
        coordinator,
        port,
        subagentMonitor: monitor,
      });
      const run = await executor.executeQuery(makeConfig('tab_fm4'));
      feed(run, init());
      feed(run, result());
      expect(readAtTurnEnd).toHaveBeenCalledTimes(1);

      postCompact(coordinator, monitor);
      deliver({
        totalTokens: 170_000,
        maxTokens: 200_000,
        source: 'sdk-getContextUsage',
      });
      await flush();

      expect(coordinator.getState(REAL)).toBeUndefined();
      expect(coordinator.getState(NEW)).toBe('ARMED');
      run.abortController.abort();
    });

    it('releases the id a PostCompact moved the session to when the stream ends first (FM-5)', async () => {
      const coordinator = new CompactionCoordinator(noTimers);
      const monitor = realMonitor();
      const { port, release } = makePort();
      const { executor } = makeHarness('ask', {} as AuthEnv, {
        coordinator,
        port,
        subagentMonitor: monitor,
      });
      const run = await executor.executeQuery(makeConfig('tab_fm5'));
      feed(run, init());
      feed(
        run,
        msg({
          type: 'assistant',
          session_id: REAL,
          parent_tool_use_id: 'toolu_fm5',
          message: {
            id: 'msg_1',
            usage: { input_tokens: 10, output_tokens: 1 },
          },
        }),
      );
      await flush();
      postCompact(coordinator, monitor);
      expect(coordinator.getState(NEW)).toBeDefined();
      expect(monitor.getSnapshot(NEW, 'toolu_fm5')).toBeDefined();

      run.onStreamEnd();

      expect(coordinator.getState(NEW)).toBeUndefined();
      expect(release).toHaveBeenCalledWith(REAL);
      expect(release).toHaveBeenCalledWith(NEW);
      expect(monitor.getSnapshot(NEW, 'toolu_fm5')).toBeUndefined();
      expect(monitor.currentSessionId(REAL)).toBe(REAL);
    });

    it('an ended run leaves the id a newer run of the same session has bound (FM-9)', async () => {
      const coordinator = new CompactionCoordinator(noTimers);
      const { port, release } = makePort();
      const { executor } = makeHarness('ask', {} as AuthEnv, {
        coordinator,
        port,
      });
      const older = await executor.executeQuery(makeConfig('tab_fm9'));
      feed(older, init());
      const newer = await executor.executeQuery(
        makeConfig(REAL, { resumeSessionId: REAL }),
      );
      feed(newer, init());

      older.onStreamEnd();
      expect(coordinator.getState(REAL)).toBeDefined();
      expect(release).not.toHaveBeenCalled();

      newer.abortController.abort();
      expect(coordinator.getState(REAL)).toBeUndefined();
      expect(release).toHaveBeenCalledTimes(1);
      expect(release).toHaveBeenCalledWith(REAL);
    });

    it('does not reclaim a rekeyed id that a newer run bound first', async () => {
      const coordinator = new CompactionCoordinator(noTimers);
      const { executor } = makeHarness('ask', {} as AuthEnv, { coordinator });
      const older = await executor.executeQuery(makeConfig('tab_rekey_owner'));
      feed(older, init());
      const newer = await executor.executeQuery(makeConfig('tab_newer'));
      feed(newer, { ...init(), session_id: NEW } as SDKMessage);

      feed(older, { ...init(), session_id: NEW } as SDKMessage);
      older.onStreamEnd();

      expect(coordinator.getState(NEW)).toBeDefined();
      newer.abortController.abort();
    });
  });

  describe('stream callbacks through a real StreamTransformer (TASK_2026_614 D.11)', () => {
    function makeStreamTransformer(logger: Logger): StreamTransformer {
      const messageTransformer = {
        transform: jest.fn().mockReturnValue([]),
        createIsolated: jest.fn(),
        clearBackgroundTaskSession: jest.fn(),
      };
      messageTransformer.createIsolated.mockReturnValue(messageTransformer);
      const pricingProvider: IPricingProvider = {
        getPricing: jest.fn().mockResolvedValue(null),
        ensureHydrated: jest.fn().mockResolvedValue(true),
      };
      return new StreamTransformer(
        logger,
        messageTransformer as unknown as SdkMessageTransformer,
        {
          resolveForPricing: (m: string) => m,
          isSubscriptionCovered: () => false,
          resolveForCost: (m: string) => ({
            modelId: m,
            pricing: undefined,
            subscriptionCovered: false,
          }),
        } as unknown as IModelResolver,
        pricingProvider,
        { notifyAll: jest.fn() } as unknown as SessionMcpStatusCallbackRegistry,
        new SessionStatsOwnerService(),
        { notifyAll: jest.fn() } as unknown as SessionPlanLimitCallbackRegistry,
      );
    }

    function stream(
      messages: SDKMessage[],
      failWith?: Error,
    ): AsyncIterable<SDKMessage> {
      return {
        async *[Symbol.asyncIterator]() {
          for (const m of messages) yield m;
          if (failWith) throw failWith;
        },
      };
    }

    /** The transformer reads the init message's tool list. */
    const streamInit = () =>
      msg({ type: 'system', subtype: 'init', session_id: REAL, tools: [] });
    /** ... and the result message's usage. */
    const streamResult = () =>
      msg({
        type: 'result',
        subtype: 'success',
        session_id: REAL,
        parent_tool_use_id: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      });

    /** Drive the run the way the adapter does: watchdog plus both callbacks. */
    async function drive(
      run: ExecuteQueryResult,
      messages: SDKMessage[],
      options: { failWith?: Error; logger?: Logger } = {},
    ): Promise<void> {
      const transformer = makeStreamTransformer(options.logger ?? makeLogger());
      const events = transformer.transform({
        sdkQuery: stream(messages, options.failWith),
        sessionId: 'tab' as SessionId,
        initialModel: 'test-model',
        runToken: run.sessionToken,
        usageCostSource: run.usageCostSource,
        accountingAuthEnv: run.accountingAuthEnv,
        statsGeneration: null,
        activityWatchdog: run.activityWatchdog,
        onMessage: run.onMessage,
        onStreamEnd: run.onStreamEnd,
      });
      for await (const event of events) {
        expect(event).toBeDefined();
      }
    }

    it('delivers result, status:compacting and compact_boundary to the tap, then releases on a normal end', async () => {
      const coordinator = actingCoordinator();
      const statusSpy = jest.spyOn(coordinator, 'onStatusCompacting');
      const boundarySpy = jest.spyOn(coordinator, 'onCompactBoundary');
      const turnEndSpy = jest.spyOn(coordinator, 'onTurnEnd');
      const { port, readAtTurnEnd, release } = makePort();
      const { executor } = makeHarness('ask', {} as AuthEnv, {
        coordinator,
        port,
      });
      const run = await executor.executeQuery(makeConfig('tab_stream_ok'));
      const onStreamEnd = jest.spyOn(run, 'onStreamEnd');
      // Registration happens on the first id the tap sees.
      const registerSpy = jest.spyOn(coordinator, 'register');

      await drive(run, [
        streamInit(),
        compacting(),
        boundary(170_000, 30_000),
        streamResult(),
      ]);
      await flush();

      expect(registerSpy).toHaveBeenCalledWith(REAL, {
        e2Passed: null,
      });
      expect(statusSpy).toHaveBeenCalledWith(REAL);
      expect(boundarySpy).toHaveBeenCalledWith(REAL, {
        preTokens: 170_000,
        postTokens: 30_000,
      });
      expect(turnEndSpy).toHaveBeenCalledWith(REAL);
      expect(readAtTurnEnd).toHaveBeenCalledTimes(1);
      // Normal end: no abort, released exactly once.
      expect(run.abortController.signal.aborted).toBe(false);
      expect(onStreamEnd).toHaveBeenCalledTimes(1);
      expect(coordinator.getState(REAL)).toBeUndefined();
      expect(release).toHaveBeenCalledTimes(1);
      expect(release).toHaveBeenCalledWith(REAL);
      run.abortController.abort();
      expect(release).toHaveBeenCalledTimes(1);
    });

    it('releases once when the stream fails, and the error still reaches the consumer', async () => {
      const coordinator = new CompactionCoordinator(noTimers);
      const { port, release } = makePort();
      const { executor } = makeHarness('ask', {} as AuthEnv, {
        coordinator,
        port,
      });
      const run = await executor.executeQuery(makeConfig('tab_stream_err'));
      const onStreamEnd = jest.spyOn(run, 'onStreamEnd');

      await expect(
        drive(run, [streamInit()], {
          failWith: new Error('provider exploded'),
        }),
      ).rejects.toThrow('provider exploded');

      expect(onStreamEnd).toHaveBeenCalledTimes(1);
      expect(coordinator.getState(REAL)).toBeUndefined();
      expect(release).toHaveBeenCalledTimes(1);
      expect(release).toHaveBeenCalledWith(REAL);
      run.abortController.abort();
    });

    it('the plain watchdog no longer feeds the tap: only onMessage does', async () => {
      const coordinator = new CompactionCoordinator(noTimers);
      const registerSpy = jest.spyOn(coordinator, 'register');
      const { executor } = makeHarness('ask', {} as AuthEnv, { coordinator });
      const run = await executor.executeQuery(makeConfig('tab_plain_wd'));

      run.activityWatchdog.observe(init());
      expect(registerSpy).not.toHaveBeenCalled();

      run.onMessage(init());
      expect(registerSpy).toHaveBeenCalledTimes(1);
      run.abortController.abort();
    });
  });

  describe('compaction overdue notices', () => {
    /** Starts the watchdog under fake timers and opens a root compaction. */
    async function openCompaction(
      coordinator: CompactionCoordinator,
      tabId: string,
    ) {
      const { executor, registry } = makeHarness('ask', {} as AuthEnv, {
        coordinator,
      });
      const run = await executor.executeQuery(makeConfig(tabId));
      startFirstTurn(registry, tabId);
      jest.useFakeTimers();
      run.activityWatchdog.start();
      feed(run, init());
      feed(run, compacting());
      return run;
    }

    afterEach(() => {
      jest.clearAllTimers();
      jest.useRealTimers();
    });

    it('an OBSERVE_ONLY session survives a 400 s compaction (B8 behaviour)', async () => {
      const coordinator = new CompactionCoordinator(noTimers);
      const run = await openCompaction(coordinator, 'tab_dwell_observe');
      expect(coordinator.getState(REAL)).toBe('OBSERVE_ONLY');

      jest.advanceTimersByTime(400_000);
      expect(run.abortController.signal.aborted).toBe(false);

      feed(run, boundary());
      jest.advanceTimersByTime(NO_ACTIVITY_TIMEOUT_MS - 1);
      expect(run.abortController.signal.aborted).toBe(false);
      run.activityWatchdog.stop();
      run.abortController.abort();
    });

    it('continues an acting compaction beyond the dwell threshold', async () => {
      const coordinator = actingCoordinator();
      const run = await openCompaction(coordinator, 'tab_dwell_acting');
      expect(coordinator.getState(REAL)).not.toBe('OBSERVE_ONLY');

      jest.advanceTimersByTime(COMPACTION_MAX_DWELL_MS * 3);
      expect(run.abortController.signal.aborted).toBe(false);
      expect(run.activityWatchdog.failure).toBeUndefined();

      feed(run, boundary());
      // The quiet window and its one grace window (TASK_2026_2574).
      jest.advanceTimersByTime(2 * NO_ACTIVITY_TIMEOUT_MS - 1);
      expect(run.abortController.signal.aborted).toBe(false);
      jest.advanceTimersByTime(1);
      expect(run.activityWatchdog.failure?.endCause).toBe(
        'provider-no-response',
      );
    });

    it('a controlled session still completes a 216 s compaction (B8 measurement)', async () => {
      const coordinator = actingCoordinator();
      const run = await openCompaction(coordinator, 'tab_dwell_b8');

      jest.advanceTimersByTime(216_000);
      feed(run, boundary());
      jest.advanceTimersByTime(NO_ACTIVITY_TIMEOUT_MS - 1);

      expect(run.abortController.signal.aborted).toBe(false);
      run.activityWatchdog.stop();
      run.abortController.abort();
    });
  });

  it('is fail-open: a throwing coordinator or a rejecting port never breaks the turn', async () => {
    const logger = makeLogger();
    const boom = () => {
      throw new Error('coordinator boom');
    };
    const coordinator: CompactionCoordinatorSink = {
      register: jest.fn(boom),
      unregister: jest.fn(boom),
      getState: jest.fn(() => undefined),
      onStatusCompacting: jest.fn(boom),
      onCompactBoundary: jest.fn(boom),
      onTurnEnd: jest.fn(boom),
      onContextUsage: jest.fn(boom),
    };
    const readAtTurnEnd = jest.fn().mockRejectedValue(new Error('port boom'));
    const port: IContextUsagePort = {
      readAtTurnEnd,
      getLast: jest.fn(),
      release: jest.fn(),
      rekey: jest.fn(),
    };
    const { executor } = makeHarness('ask', {} as AuthEnv, {
      coordinator,
      port,
      logger,
    });
    const run = await executor.executeQuery(makeConfig('tab_6'));

    expect(() => {
      feed(run, init());
      feed(run, compacting());
      feed(run, boundary());
      feed(run, result());
    }).not.toThrow();
    await flush();

    const warnTexts = (logger.warn as jest.Mock).mock.calls.map(
      (call) => call[0] as string,
    );
    // One line per failed event: register, status, boundary, turn end, port.
    expect(
      warnTexts.filter((t) => t.includes('the turn continues')),
    ).toHaveLength(5);
    expect(logger.error).not.toHaveBeenCalled();
    expect(readAtTurnEnd).toHaveBeenCalledTimes(1);
    expect(() => run.abortController.abort()).not.toThrow();
  });

  it('keeps no compaction bookkeeping without a coordinator or port', async () => {
    const { executor } = makeHarness('ask');
    const run = await executor.executeQuery(makeConfig('tab_7'));
    expect(() => {
      feed(run, init());
      feed(run, result());
    }).not.toThrow();
    run.abortController.abort();
  });
});

describe('SessionQueryExecutor — subagent budget monitor wiring (TASK_2026_597 28b)', () => {
  const REAL = 'sdk-real-uuid';
  const msg = (value: Record<string, unknown>) =>
    value as unknown as SDKMessage;
  const init = () => msg({ type: 'system', subtype: 'init', session_id: REAL });
  const mainAssistant = () =>
    msg({ type: 'assistant', session_id: REAL, parent_tool_use_id: null });
  const subAssistant = () =>
    msg({ type: 'assistant', session_id: REAL, parent_tool_use_id: 'toolu_1' });
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  function makeMonitor(
    observe = jest.fn().mockResolvedValue(undefined),
    recordTaskStarted = jest.fn(),
  ) {
    const release = jest.fn();
    const recordTaskTerminal = jest.fn().mockResolvedValue(undefined);
    const monitor = {
      observe,
      recordTaskStarted,
      recordTaskTerminal,
      release,
      currentSessionId: jest.fn((id: string) => id),
    } as unknown as SubagentBudgetSink;
    return { monitor, observe, recordTaskStarted, recordTaskTerminal, release };
  }

  const taskStarted = (extra: Record<string, unknown>) =>
    msg({
      type: 'system',
      subtype: 'task_started',
      session_id: REAL,
      task_id: 'task-1',
      description: 'Map auth',
      ...extra,
    });

  it.each([
    ['stopped', 'stopped'],
    ['killed', 'stopped'],
    ['failed', 'failed'],
    ['completed', 'completed'],
  ])(
    'routes the SDK task outcome %s to the budget monitor as %s',
    async (status, expected) => {
      const { monitor, recordTaskTerminal } = makeMonitor();
      const { executor } = makeHarness('ask', {} as AuthEnv, {
        subagentMonitor: monitor,
      });
      const run = await executor.executeQuery(makeConfig('tab_terminal'));
      feed(run, init());
      feed(
        run,
        msg({
          type: 'system',
          subtype: 'task_notification',
          session_id: REAL,
          task_id: 'task-1',
          run_id: 'run-1',
          tool_use_id: 'toolu_1',
          status,
        }),
      );
      expect(recordTaskTerminal).toHaveBeenCalledWith(
        REAL,
        'task-1',
        expected,
        'run-1',
        'toolu_1',
        undefined,
      );
      run.abortController.abort();
    },
  );

  it('delivers the child report and terminal output path when the record fails final validation', async () => {
    const logger = makeLogger();
    const pushParentMessage = jest.fn().mockResolvedValue(undefined);
    const markScrubbed = jest.fn().mockResolvedValue(false);
    const lookupTranscript = jest.fn().mockResolvedValue(undefined);
    const monitor = new SubagentBudgetMonitor(
      logger,
      {
        getAgentBudgetSettings: () => ({
          warnRatio: 0.85,
          handoffContextTokens: 150_000,
          stopWeightedTokens: 3_000_000,
          maxDurationMin: 90,
        }),
      } as unknown as CompactionConfigProvider,
      {
        pushParentMessage,
        postMainThreadNotice: jest.fn(),
        withdrawMainThreadNotice: jest.fn(),
        postSubagentNotice: jest.fn(),
        withdrawSubagentNotice: jest.fn(),
      },
      {
        get: () => ({
          agentId: 'a1',
          agentType: 'Explore',
          taskId: 'task-1',
          status: 'running',
          isBackground: true,
        }),
        getToolCallIdByAgentId: () => undefined,
        update: jest.fn(),
      } as unknown as SubagentRegistryService,
      noHandoffFiles,
      { ...memoryHandoffRecords, workspaceOf: () => '/ws', markScrubbed },
      noHandoffIndex,
      new SubagentBudgetStopCallbackRegistry(logger),
      new SubagentStopNotices(),
      lookupTranscript,
    );
    const { executor } = makeHarness('ask', {} as AuthEnv, {
      subagentMonitor: monitor,
    });
    const run = await executor.executeQuery(makeConfig('tab_terminal_report'));
    const send = async (message: SDKMessage) => {
      run.activityWatchdog.observe(message);
      await run.onMessage(message);
    };
    try {
      await send(init());
      await send(
        taskStarted({
          tool_use_id: 'toolu_1',
          run_id: 'run-1',
          is_backgrounded: true,
        }),
      );
      await send(
        msg({
          type: 'user',
          session_id: REAL,
          parent_tool_use_id: null,
          message: {
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'toolu_1',
                content: 'Async agent launched',
              },
            ],
          },
        }),
      );
      await send(
        msg({
          type: 'assistant',
          session_id: REAL,
          parent_tool_use_id: 'toolu_1',
          message: {
            id: 'usage-frame',
            model: 'claude-sonnet-4-5-20250929',
            usage: { input_tokens: 310_000, output_tokens: 1 },
            content: [
              { type: 'text', text: 'Still looking for the entry points.' },
            ],
          },
        }),
      );
      expect(monitor.notesGatePhase('a1')).toBe('asked');
      await send(
        msg({
          type: 'assistant',
          session_id: REAL,
          parent_tool_use_id: 'toolu_1',
          message: {
            id: 'report-frame',
            content: [
              { type: 'text', text: 'The entry point is src/auth.ts.' },
            ],
          },
        }),
      );
      await send(
        msg({
          type: 'system',
          subtype: 'task_notification',
          session_id: REAL,
          task_id: 'task-1',
          run_id: 'run-1',
          tool_use_id: 'toolu_1',
          status: 'completed',
          output_file: '/tmp/sdk/tasks/task-1.output',
        }),
      );

      expect(lookupTranscript).toHaveBeenCalledTimes(1);
      expect(markScrubbed).toHaveBeenCalledTimes(1);
      expect(monitor.notesGatePhase('a1')).toBeUndefined();
      expect(pushParentMessage).toHaveBeenCalledTimes(1);
      const [, handoff] = pushParentMessage.mock.calls[0];
      expect(handoff).toContain(
        'Ptah could not save the handoff record for a1',
      );
      expect(handoff).toContain('The entry point is src/auth.ts.');
      expect(handoff).toContain(
        'Subagent output file: /tmp/sdk/tasks/task-1.output',
      );
    } finally {
      run.abortController.abort();
    }
  });

  it('applies a resumed run start without a tool_use id to the spawn that owns the task', async () => {
    const logger = makeLogger();
    const monitor = new SubagentBudgetMonitor(
      logger,
      {
        getAgentBudgetSettings: () => ({
          warnRatio: 0.85,
          handoffContextTokens: 150_000,
          stopWeightedTokens: 3_000_000,
          maxDurationMin: 90,
        }),
      } as unknown as CompactionConfigProvider,
      {
        pushParentMessage: jest.fn().mockResolvedValue(undefined),
        postMainThreadNotice: jest.fn(),
        withdrawMainThreadNotice: jest.fn(),
        postSubagentNotice: jest.fn(),
        withdrawSubagentNotice: jest.fn(),
      },
      {
        get: () => ({
          agentId: 'a1',
          agentType: 'Explore',
          taskId: 'task-1',
          status: 'running',
          isBackground: true,
        }),
        getToolCallIdByAgentId: () => undefined,
        update: jest.fn(),
      } as unknown as SubagentRegistryService,
      noHandoffFiles,
      { ...memoryHandoffRecords, workspaceOf: () => '/ws' },
      noHandoffIndex,
      new SubagentBudgetStopCallbackRegistry(logger),
      new SubagentStopNotices(),
      jest.fn().mockResolvedValue(undefined),
    );
    const { executor } = makeHarness('ask', {} as AuthEnv, {
      subagentMonitor: monitor,
    });
    const run = await executor.executeQuery(makeConfig('tab_resume_toolless'));
    const send = async (message: SDKMessage) => {
      run.activityWatchdog.observe(message);
      await run.onMessage(message);
    };
    try {
      await send(init());
      await send(
        taskStarted({
          tool_use_id: 'toolu_1',
          run_id: 'run-1',
          is_backgrounded: true,
        }),
      );
      await send(
        msg({
          type: 'user',
          session_id: REAL,
          parent_tool_use_id: null,
          message: {
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'toolu_1',
                content: 'Async agent launched',
              },
            ],
          },
        }),
      );
      await send(
        msg({
          type: 'assistant',
          session_id: REAL,
          parent_tool_use_id: 'toolu_1',
          message: {
            id: 'usage-frame',
            model: 'claude-sonnet-4-5-20250929',
            usage: { input_tokens: 310_000, output_tokens: 1 },
            content: [],
          },
        }),
      );
      expect(monitor.notesGatePhase('a1', REAL)).toBe('asked');
      // The resumed run 2 starts without a tool_use id: the executor must not drop it.
      await send(taskStarted({ run_id: 'run-2', is_backgrounded: true }));
      expect(monitor.notesGatePhase('a1', REAL)).toBeUndefined();
      // The stale terminal of run 1 is ignored; the terminal of run 2 is accepted.
      await send(
        msg({
          type: 'system',
          subtype: 'task_notification',
          session_id: REAL,
          task_id: 'task-1',
          run_id: 'run-1',
          tool_use_id: 'toolu_1',
          status: 'failed',
        }),
      );
      expect(
        monitor.getAgentBudgetState('a1', REAL)?.sdkOutcome,
      ).toBeUndefined();
    } finally {
      run.abortController.abort();
    }
  });

  describe('task_started (TASK_2026_627 R5)', () => {
    it('records the task id of an agent task under the real session id', async () => {
      const { monitor, recordTaskStarted, observe } = makeMonitor();
      const { executor } = makeHarness('ask', {} as AuthEnv, {
        subagentMonitor: monitor,
      });
      const run = await executor.executeQuery(makeConfig('tab_ts1'));
      feed(run, init());
      feed(
        run,
        taskStarted({
          tool_use_id: 'toolu_1',
          subagent_type: 'Explore',
          run_id: 'run-1',
          is_backgrounded: false,
          task_type: 'local_agent',
        }),
      );
      expect(recordTaskStarted).toHaveBeenCalledTimes(1);
      expect(recordTaskStarted).toHaveBeenCalledWith(
        REAL,
        'toolu_1',
        'task-1',
        'Explore',
        'run-1',
        false,
      );
      expect(observe).not.toHaveBeenCalled();
      run.abortController.abort();
    });

    it('passes a non-agent task through (the monitor ignores its id) and forwards one without a tool_use id', async () => {
      const { monitor, recordTaskStarted } = makeMonitor();
      const { executor } = makeHarness('ask', {} as AuthEnv, {
        subagentMonitor: monitor,
      });
      const run = await executor.executeQuery(makeConfig('tab_ts2'));
      feed(run, init());
      feed(
        run,
        taskStarted({ tool_use_id: 'toolu_bash', task_type: 'local_bash' }),
      );
      feed(run, taskStarted({ task_type: 'local_workflow' }));
      expect(recordTaskStarted).toHaveBeenCalledTimes(2);
      expect(recordTaskStarted).toHaveBeenNthCalledWith(
        1,
        REAL,
        'toolu_bash',
        'task-1',
        undefined,
        undefined,
        undefined,
      );
      // The monitor resolves the missing id from the task id.
      expect(recordTaskStarted).toHaveBeenNthCalledWith(
        2,
        REAL,
        undefined,
        'task-1',
        undefined,
        undefined,
        undefined,
      );
      run.abortController.abort();
    });

    it('a throwing monitor becomes one WARN and the turn goes on', async () => {
      const logger = makeLogger();
      const { monitor } = makeMonitor(
        jest.fn().mockResolvedValue(undefined),
        jest.fn(() => {
          throw new Error('boom');
        }),
      );
      const { executor } = makeHarness('ask', {} as AuthEnv, {
        subagentMonitor: monitor,
        logger,
      });
      const run = await executor.executeQuery(makeConfig('tab_ts3'));
      feed(run, init());
      expect(() =>
        feed(run, taskStarted({ tool_use_id: 'toolu_1' })),
      ).not.toThrow();
      const lines = (logger.warn as jest.Mock).mock.calls.filter((c) =>
        (c[0] as string).includes('failed to record a task start'),
      );
      expect(lines).toHaveLength(1);
      expect(logger.error).not.toHaveBeenCalled();
      run.abortController.abort();
    });
  });

  it('forwards a subagent message to the monitor and ignores a main-session one', async () => {
    const { monitor, observe } = makeMonitor();
    const { executor } = makeHarness('ask', {} as AuthEnv, {
      subagentMonitor: monitor,
    });
    const run = await executor.executeQuery(makeConfig('tab_m1'));
    feed(run, init());
    feed(run, mainAssistant());
    expect(observe).not.toHaveBeenCalled();
    const sub = subAssistant();
    feed(run, sub);
    expect(observe).toHaveBeenCalledTimes(1);
    expect(observe).toHaveBeenCalledWith(REAL, sub, {
      kind: 'native',
      providerId: 'claude-cli',
    });
    run.abortController.abort();
  });

  it('forwards a main-session message with a tool_use so the monitor can read the task (D.8)', async () => {
    const { monitor, observe } = makeMonitor();
    const { executor } = makeHarness('ask', {} as AuthEnv, {
      subagentMonitor: monitor,
    });
    const run = await executor.executeQuery(makeConfig('tab_m2'));
    feed(run, init());
    const spawning = msg({
      type: 'assistant',
      session_id: REAL,
      parent_tool_use_id: null,
      message: {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_1',
            name: 'Agent',
            input: { description: 'Map auth', prompt: 'List entry points' },
          },
        ],
      },
    });
    feed(run, spawning);
    expect(observe).toHaveBeenCalledTimes(1);
    expect(observe).toHaveBeenCalledWith(REAL, spawning, {
      kind: 'native',
      providerId: 'claude-cli',
    });
    run.abortController.abort();
  });

  it('releases the monitor once on session end', async () => {
    const { monitor, release } = makeMonitor();
    const { executor } = makeHarness('ask', {} as AuthEnv, {
      subagentMonitor: monitor,
    });
    const run = await executor.executeQuery(makeConfig('tab_m2'));
    feed(run, init());
    feed(run, subAssistant());
    run.abortController.abort();
    run.abortController.abort();
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith(REAL);
  });

  it('a throwing or rejecting monitor does not break the turn', async () => {
    const logger = makeLogger();
    const throwing = makeMonitor(
      jest.fn(() => {
        throw new Error('sync boom');
      }),
    );
    const { executor } = makeHarness('ask', {} as AuthEnv, {
      subagentMonitor: throwing.monitor,
      logger,
    });
    const run = await executor.executeQuery(makeConfig('tab_m3'));
    feed(run, init());
    expect(() => feed(run, subAssistant())).not.toThrow();

    const rejecting = makeMonitor(jest.fn().mockRejectedValue(new Error('x')));
    const h2 = makeHarness('ask', {} as AuthEnv, {
      subagentMonitor: rejecting.monitor,
      logger,
    });
    const run2 = await h2.executor.executeQuery(makeConfig('tab_m4'));
    feed(run2, init());
    feed(run2, subAssistant());
    await flush();
    const lines = (logger.warn as jest.Mock).mock.calls.filter((c) =>
      (c[0] as string).includes('Subagent budget monitor failed'),
    );
    expect(lines).toHaveLength(2);
    expect(logger.error).not.toHaveBeenCalled();
    run.abortController.abort();
    run2.abortController.abort();
  });
});
