import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { Logger } from '@ptah-extension/vscode-core';
import type { SubagentRegistryService } from '@ptah-extension/vscode-core';
import type {
  AISessionConfig,
  BotRunPolicySnapshot,
  SessionId,
} from '@ptah-extension/shared';
import { SessionAdmissionRefusedError } from '../../errors';
import { BOT_HOST_DENIED_TOOLS } from '../../permission/bot-host-denied-tools';
import type {
  BotRunPolicyLookup,
  BotRunPolicyProvider,
} from '../../permission/bot-run-policy.provider';
import type { ISdkPermissionHandler } from '@ptah-extension/shared';
import type { IModelResolver } from '../../auth-env.port';
import type { SdkMessageFactory } from '../sdk-message-factory';
import type { SdkModuleLoader } from '../sdk-module-loader';
import type { SdkQueryOptionsBuilder } from '../sdk-query-options-builder';
import type { SdkQueryRunner } from '../sdk-query-runner.service';
import type { SessionEndCallbackRegistry } from '../session-end-callback-registry';
import { SessionLifecycleManager } from '../session-lifecycle-manager';
import type { SessionMetadataStore } from '../../session-metadata-store';
import type {
  Query,
  SDKUserMessage,
} from '../../types/sdk-types/claude-sdk.types';
import { emptySections } from './first-call-metrics';
import { SessionRegistry } from './session-registry.service';
import {
  SessionStreamPump,
  type BotTurnDispatch,
} from './session-stream-pump.service';

const TAB = 'tab_bot_pump' as SessionId;
const ORDINARY_TAB = 'tab_ordinary_pump' as SessionId;
const BOT_ID = 'bot-alpha';
const ACTIVE_RUN_ID = 'run-active-1';

function makeLogger(): Logger {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    trace: jest.fn(),
  } as unknown as Logger;
}

function makePolicy(): BotRunPolicySnapshot {
  return {
    mode: 'ask',
    initialLevel: 'ask',
    allow: [],
    deny: [],
    hostDeny: [...BOT_HOST_DENIED_TOOLS],
  };
}

function makeProvider(
  lookupImpl: () => BotRunPolicyLookup = () => ({
    kind: 'active',
    botId: BOT_ID,
    runId: ACTIVE_RUN_ID,
    policy: makePolicy(),
  }),
): BotRunPolicyProvider {
  return {
    lookup: jest.fn(lookupImpl),
  };
}

function makePumpHarness(options: {
  provider?: BotRunPolicyProvider | null;
  botMarked?: boolean;
  useConfigBotIdOnly?: boolean;
  deferCreateMessage?: boolean;
  onRefusedBotTurn?: (sessionId: SessionId, token: string) => void;
}) {
  const logger = makeLogger();
  const registry = new SessionRegistry(logger);
  let releaseCreate: (() => void) | undefined;
  const createUserMessage = jest.fn(
    async ({
      content,
      origin,
    }: {
      content: string;
      origin?: SDKUserMessage['origin'];
    }): Promise<SDKUserMessage> => {
      if (options.deferCreateMessage) {
        await new Promise<void>((resolve) => {
          releaseCreate = resolve;
        });
      }
      return {
        type: 'user',
        uuid: randomUUID(),
        session_id: TAB,
        parent_tool_use_id: null,
        origin,
        message: { role: 'user', content },
      };
    },
  );
  const messageFactory = {
    createUserMessage,
  } as unknown as SdkMessageFactory;

  const pump = new SessionStreamPump(
    logger,
    registry,
    messageFactory,
    options.provider === undefined ? makeProvider() : options.provider,
    options.onRefusedBotTurn ?? null,
  );
  const abortController = new AbortController();
  const config: AISessionConfig =
    options.useConfigBotIdOnly || options.botMarked
      ? ({
          model: 'claude-sonnet-4',
          projectPath: '/tmp/bot-ws',
          ...(options.useConfigBotIdOnly ? { botId: BOT_ID } : {}),
        } as AISessionConfig)
      : ({
          model: 'claude-sonnet-4',
          projectPath: '/tmp/ordinary-ws',
        } as AISessionConfig);

  const sessionId =
    options.botMarked || options.useConfigBotIdOnly ? TAB : ORDINARY_TAB;
  const record = registry.register(sessionId, config, abortController);
  if (options.botMarked && !options.useConfigBotIdOnly) {
    record.bot = {
      botId: BOT_ID,
      getLookupIds: () => ({
        routingId: record.tabId,
        sessionId: record.realSessionId ?? record.tabId,
      }),
    };
  }
  const stream = pump.createUserMessageStream(sessionId, abortController);
  const iterator = stream[Symbol.asyncIterator]();

  return {
    pump,
    registry,
    record,
    sessionId,
    iterator,
    abortController,
    createUserMessage,
    releaseCreate: () => releaseCreate?.(),
  };
}

function makeManagerHarness(options: {
  provider?: BotRunPolicyProvider | null;
  storedBotId?: string;
  registerBotSession?: boolean;
  configBotId?: string;
  buildRunId?: string;
}) {
  const logger = makeLogger();
  const permissionHandler = {
    getPermissionLevel: jest.fn().mockReturnValue('ask'),
    cleanupPendingPermissions: jest.fn(),
    getPendingPermissionCount: () => 0,
  } as unknown as ISdkPermissionHandler;

  const sdkQuery = {
    next: jest.fn().mockResolvedValue({ done: true, value: undefined }),
    return: jest.fn().mockResolvedValue({ done: true, value: undefined }),
    throw: jest.fn(),
    interrupt: jest.fn().mockResolvedValue(undefined),
    streamInput: jest.fn().mockResolvedValue(undefined),
    [Symbol.asyncIterator]() {
      return this;
    },
  } as unknown as Query;

  const queryFn = jest.fn().mockReturnValue(sdkQuery);
  const moduleLoader = {
    getQueryFunction: jest.fn().mockResolvedValue(queryFn),
  } as unknown as SdkModuleLoader;

  const queryOptionsBuilder = {
    build: jest.fn().mockImplementation(async (input) => ({
      options: {
        model: 'claude-sonnet-4',
        cwd: '/tmp/bot-ws',
        permissionMode: input.permissionMode ?? 'default',
        settingSources: ['project', 'local'],
        env: {},
      },
      firstCallSections: emptySections(),
      prompt: input.userMessageStream,
      ...(input.sessionConfig?.botId || options.storedBotId
        ? {
            botInitialLevel: 'ask' as const,
            botSession: {
              botId:
                input.sessionConfig?.botId ?? options.storedBotId ?? BOT_ID,
              runId: options.buildRunId ?? ACTIVE_RUN_ID,
              getBotLookupIds: () => ({
                routingId: input.sessionConfig?.tabId ?? (TAB as string),
                sessionId: input.sessionId,
              }),
            },
          }
        : {}),
    })),
    resolveBotInitialLevel: jest
      .fn()
      .mockResolvedValue(
        options.registerBotSession || options.storedBotId || options.configBotId
          ? 'ask'
          : undefined,
      ),
    revokeMcpSubject: jest.fn(),
  } as unknown as SdkQueryOptionsBuilder;

  const messageFactory = {
    createUserMessage: jest.fn(async ({ content, sessionId }) => ({
      type: 'user',
      uuid: randomUUID(),
      session_id: String(sessionId),
      parent_tool_use_id: null,
      message: { role: 'user', content },
    })),
  } as unknown as SdkMessageFactory;

  const subagentRegistry = {
    markAllInterrupted: jest.fn(),
    beginSessionTeardown: jest.fn(),
    endSessionTeardown: jest.fn(),
    getRunningBySession: jest.fn().mockReturnValue([]),
    getBackgroundAgents: jest.fn().mockReturnValue([]),
  } as unknown as SubagentRegistryService;
  const modelResolver = {
    resolve: jest.fn((m: string) => m),
  } as unknown as IModelResolver;
  const sessionEndRegistry = {
    notifyAll: jest.fn(),
  } as unknown as SessionEndCallbackRegistry;
  const queryRunner = {
    invokeWithLoadedQuery: jest.fn((fn, prompt, opts) => ({
      sdkQuery: fn({ prompt, options: opts }),
    })),
  } as unknown as SdkQueryRunner;

  const metadataStore = {
    get: jest.fn(async () =>
      options.storedBotId ? { botId: options.storedBotId } : null,
    ),
  } as unknown as Pick<SessionMetadataStore, 'get'>;

  const manager = new SessionLifecycleManager(
    logger,
    permissionHandler,
    moduleLoader,
    queryOptionsBuilder,
    messageFactory,
    subagentRegistry,
    { get: () => ({}), active: () => ({}), revision: () => 0 } as never,
    modelResolver,
    sessionEndRegistry,
    queryRunner,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    options.provider === undefined ? makeProvider() : options.provider,
    metadataStore,
  );

  if (options.registerBotSession) {
    const rec = manager['_registry'].register(
      TAB,
      {
        model: 'claude-sonnet-4',
        projectPath: '/tmp/bot-ws',
        botId: options.configBotId ?? BOT_ID,
      } as AISessionConfig,
      new AbortController(),
    );
    rec.query = sdkQuery;
  }

  return {
    manager,
    queryFn,
    queryOptionsBuilder,
    metadataStore,
    sdkQuery,
    sessionEndRegistry,
  };
}

describe('SessionStreamPump & SessionLifecycleManager — bot send admission (R1 & R2)', () => {
  describe('SessionStreamPump.sendMessage bot run admission', () => {
    it('refuses a bot-marked session when botRunId is omitted, queuing nothing and leaving no receipt', async () => {
      const h = makePumpHarness({ botMarked: true });

      const err = await h.pump
        .sendMessage(TAB, 'hello', undefined, undefined, {
          queueIntent: 'next-turn',
          clientMessageId: 'msg-1',
        })
        .catch((e: unknown) => e);

      expect(err).toBeInstanceOf(SessionAdmissionRefusedError);
      expect((err as SessionAdmissionRefusedError).reason).toBe(
        'bot-run-required',
      );
      expect(h.record.messageQueue).toHaveLength(0);
      expect(h.pump.listQueuedFollowUps(TAB)).toHaveLength(0);
      expect(h.createUserMessage).not.toHaveBeenCalled();

      h.abortController.abort();
      await h.iterator.next();
    });

    it('refuses a bot-marked session with an unknown or settled run id', async () => {
      const h = makePumpHarness({ botMarked: true });

      await expect(
        h.pump.sendMessage(TAB, 'hello', undefined, undefined, {
          botRunId: 'run-unknown',
        }),
      ).rejects.toMatchObject({
        name: 'SessionAdmissionRefusedError',
        reason: 'bot-run-required',
      });

      await expect(
        h.pump.sendMessage(TAB, 'hello', undefined, undefined, {
          botRunId: 'run-settled-0',
        }),
      ).rejects.toMatchObject({
        name: 'SessionAdmissionRefusedError',
        reason: 'bot-run-required',
      });

      expect(h.record.messageQueue).toHaveLength(0);
      h.abortController.abort();
      await h.iterator.next();
    });

    it('refuses when policy provider is missing or lookup is unavailable, refused, none, or throws', async () => {
      const cases: Array<BotRunPolicyProvider | null> = [
        null,
        makeProvider(() => ({ kind: 'unavailable', reason: 'sqlite locked' })),
        makeProvider(() => ({ kind: 'refused', reason: 'superseded' })),
        makeProvider(() => ({ kind: 'none' })),
        makeProvider(() => {
          throw new Error('store read failed');
        }),
        makeProvider(() => ({
          kind: 'active',
          botId: 'different-bot',
          runId: ACTIVE_RUN_ID,
          policy: makePolicy(),
        })),
      ];

      for (const provider of cases) {
        const h = makePumpHarness({ botMarked: true, provider });
        await expect(
          h.pump.sendMessage(TAB, 'hello', undefined, undefined, {
            botRunId: ACTIVE_RUN_ID,
          }),
        ).rejects.toMatchObject({
          name: 'SessionAdmissionRefusedError',
          reason: 'bot-run-required',
        });
        expect(h.record.messageQueue).toHaveLength(0);
        h.abortController.abort();
        await h.iterator.next();
      }
    });

    it('admits a bot-marked session (via marker or config botId) when botRunId matches active policy', async () => {
      for (const opts of [
        { botMarked: true },
        { useConfigBotIdOnly: true },
      ] as const) {
        const h = makePumpHarness(opts);
        await h.pump.sendMessage(TAB, 'hello bot', undefined, undefined, {
          botRunId: ACTIVE_RUN_ID,
        });
        expect(h.record.messageQueue).toHaveLength(1);
        const yielded = await h.iterator.next();
        expect(yielded.done).toBe(false);
        expect(yielded.value.message.content).toBe('hello bot');
        h.abortController.abort();
        await h.iterator.next();
      }
    });

    it('refuses if the bot run settles while message preparation is awaiting, leaving no receipt', async () => {
      let active = true;
      const provider = makeProvider(() =>
        active
          ? {
              kind: 'active',
              botId: BOT_ID,
              runId: ACTIVE_RUN_ID,
              policy: makePolicy(),
            }
          : { kind: 'none' },
      );
      const h = makePumpHarness({
        botMarked: true,
        provider,
        deferCreateMessage: true,
      });

      const sendPromise = h.pump.sendMessage(
        TAB,
        'hello',
        undefined,
        undefined,
        {
          botRunId: ACTIVE_RUN_ID,
          queueIntent: 'next-turn',
          clientMessageId: 'msg-prep',
        },
      );
      await new Promise((r) => setTimeout(r, 5));
      active = false;
      h.releaseCreate();

      await expect(sendPromise).rejects.toMatchObject({
        name: 'SessionAdmissionRefusedError',
        reason: 'bot-run-required',
      });
      expect(h.record.messageQueue).toHaveLength(0);
      expect(h.pump.listQueuedFollowUps(TAB)).toHaveLength(0);
      h.abortController.abort();
      await h.iterator.next();
    });

    it('drops a message held mid-turn if the bot run settles before dispatch', async () => {
      let active = true;
      const provider = makeProvider(() =>
        active
          ? {
              kind: 'active',
              botId: BOT_ID,
              runId: ACTIVE_RUN_ID,
              policy: makePolicy(),
            }
          : { kind: 'none' },
      );
      const h = makePumpHarness({ botMarked: true, provider });
      const states: string[] = [];
      h.pump.onQueuedFollowUpState((change) => states.push(change.state));

      await h.pump.sendMessage(TAB, 'turn-1', undefined, undefined, {
        botRunId: ACTIVE_RUN_ID,
      });
      const first = await h.iterator.next();
      expect(first.value.message.content).toBe('turn-1');
      expect(h.record.turnInFlight).toBe(true);

      await h.pump.sendMessage(TAB, 'held-turn', undefined, undefined, {
        botRunId: ACTIVE_RUN_ID,
        queueIntent: 'next-turn',
        clientMessageId: 'held-1',
      });
      expect(h.record.messageQueue).toHaveLength(1);

      active = false;
      h.registry.markTurnEnded(TAB);
      const nextPromise = h.iterator.next();
      await Promise.resolve();
      h.abortController.abort();
      const next = await nextPromise;
      expect(next.done).toBe(true);
      expect(h.record.messageQueue).toHaveLength(0);
      expect(states).toContain('failed');
    });

    it('ends the session when a held bot turn is refused at dispatch and no other run is active', async () => {
      let lookup: BotRunPolicyLookup = {
        kind: 'active',
        botId: BOT_ID,
        runId: ACTIVE_RUN_ID,
        policy: makePolicy(),
      };
      const onRefusedBotTurn = jest.fn();
      const h = makePumpHarness({
        botMarked: true,
        provider: makeProvider(() => lookup),
        onRefusedBotTurn,
      });

      await h.pump.sendMessage(TAB, 'turn-1', undefined, undefined, {
        botRunId: ACTIVE_RUN_ID,
      });
      await h.iterator.next();
      await h.pump.sendMessage(TAB, 'held-turn', undefined, undefined, {
        botRunId: ACTIVE_RUN_ID,
        queueIntent: 'next-turn',
        clientMessageId: 'held-2',
      });

      lookup = { kind: 'unavailable', reason: 'store busy' };
      h.registry.markTurnEnded(TAB);
      const nextPromise = h.iterator.next();
      await Promise.resolve();
      h.abortController.abort();
      await nextPromise;

      expect(h.record.messageQueue).toHaveLength(0);
      expect(onRefusedBotTurn).toHaveBeenCalledTimes(1);
      expect(onRefusedBotTurn).toHaveBeenCalledWith(TAB, h.record.token);
    });

    it('drops a held turn of an older run without ending the session while another run is active', async () => {
      let lookup: BotRunPolicyLookup = {
        kind: 'active',
        botId: BOT_ID,
        runId: ACTIVE_RUN_ID,
        policy: makePolicy(),
      };
      const onRefusedBotTurn = jest.fn();
      const h = makePumpHarness({
        botMarked: true,
        provider: makeProvider(() => lookup),
        onRefusedBotTurn,
      });

      await h.pump.sendMessage(TAB, 'turn-1', undefined, undefined, {
        botRunId: ACTIVE_RUN_ID,
      });
      await h.iterator.next();
      await h.pump.sendMessage(TAB, 'held-turn', undefined, undefined, {
        botRunId: ACTIVE_RUN_ID,
        queueIntent: 'next-turn',
        clientMessageId: 'held-2',
      });

      lookup = {
        kind: 'active',
        botId: BOT_ID,
        runId: 'run-active-2',
        policy: makePolicy(),
      };
      h.registry.markTurnEnded(TAB);
      const nextPromise = h.iterator.next();
      await Promise.resolve();
      h.abortController.abort();
      await nextPromise;

      expect(h.record.messageQueue).toHaveLength(0);
      expect(onRefusedBotTurn).not.toHaveBeenCalled();
    });

    it('reports each admitted bot turn to dispatch listeners after claiming it and before yielding it', async () => {
      const h = makePumpHarness({ botMarked: true });
      const dispatches: Array<BotTurnDispatch & { turnInFlight: boolean }> = [];
      const dispose = h.pump.onBotTurnDispatched((dispatch) =>
        dispatches.push({ ...dispatch, turnInFlight: h.record.turnInFlight }),
      );

      await h.pump.sendMessage(TAB, 'turn-1', undefined, undefined, {
        botRunId: ACTIVE_RUN_ID,
      });
      const first = await h.iterator.next();
      expect(first.value.message.content).toBe('turn-1');
      expect(dispatches).toEqual([
        {
          sessionId: TAB,
          tabId: TAB,
          realSessionId: null,
          botRunId: ACTIVE_RUN_ID,
          previousEndRetirementId: null,
          turnInFlight: true,
        },
      ]);

      // A held turn is reported only when the previous turn ended.
      await h.pump.sendMessage(TAB, 'turn-2', undefined, undefined, {
        botRunId: ACTIVE_RUN_ID,
        queueIntent: 'next-turn',
        clientMessageId: 'held-dispatch',
      });
      expect(dispatches).toHaveLength(1);
      h.registry.markTurnEnded(TAB);
      const second = await h.iterator.next();
      expect(second.value.message.content).toBe('turn-2');
      expect(dispatches).toHaveLength(2);

      dispose();
      h.registry.markTurnEnded(TAB);
      await h.pump.sendMessage(TAB, 'turn-3', undefined, undefined, {
        botRunId: ACTIVE_RUN_ID,
      });
      await h.iterator.next();
      expect(dispatches).toHaveLength(2);
      h.abortController.abort();
      await h.iterator.next();
    });

    it('reports a pending interrupt retirement of the previous turn at dispatch', async () => {
      const h = makePumpHarness({ botMarked: true });
      const dispatches: BotTurnDispatch[] = [];
      h.pump.onBotTurnDispatched((dispatch) => dispatches.push(dispatch));

      await h.pump.sendMessage(TAB, 'turn-a', undefined, undefined, {
        botRunId: ACTIVE_RUN_ID,
        clientMessageId: 'msg-a',
      });
      await h.iterator.next();
      await h.pump.sendMessage(TAB, 'steer', undefined, undefined, {
        botRunId: ACTIVE_RUN_ID,
        queueIntent: 'next-turn',
        clientMessageId: 'msg-s',
      });
      // An acknowledged interrupt queues the retirement of turn A, then
      // releases the pump before the stream drains it.
      h.record.interruptRetirement = 'msg-a';
      h.registry.markTurnEnded(TAB);
      const steer = await h.iterator.next();
      expect(steer.value.message.content).toBe('steer');

      // Drained before the next turn: nothing is pending at that dispatch.
      h.record.interruptRetirement = null;
      h.registry.markTurnEnded(TAB);
      await h.pump.sendMessage(TAB, 'turn-c', undefined, undefined, {
        botRunId: ACTIVE_RUN_ID,
      });
      await h.iterator.next();

      expect(dispatches.map((d) => d.previousEndRetirementId)).toEqual([
        null,
        'msg-a',
        null,
      ]);
      h.abortController.abort();
      await h.iterator.next();
    });

    it('yields the turn when a dispatch listener throws', async () => {
      const h = makePumpHarness({ botMarked: true });
      h.pump.onBotTurnDispatched(() => {
        throw new Error('listener failed');
      });

      await h.pump.sendMessage(TAB, 'turn-1', undefined, undefined, {
        botRunId: ACTIVE_RUN_ID,
      });
      const first = await h.iterator.next();

      expect(first.done).toBe(false);
      expect(first.value.message.content).toBe('turn-1');
      h.abortController.abort();
      await h.iterator.next();
    });

    it('reports no dispatch for a held bot turn refused at dispatch or for an ordinary session', async () => {
      let lookup: BotRunPolicyLookup = {
        kind: 'active',
        botId: BOT_ID,
        runId: ACTIVE_RUN_ID,
        policy: makePolicy(),
      };
      const h = makePumpHarness({
        botMarked: true,
        provider: makeProvider(() => lookup),
      });
      const dispatches: BotTurnDispatch[] = [];
      h.pump.onBotTurnDispatched((dispatch) => dispatches.push(dispatch));
      await h.pump.sendMessage(TAB, 'turn-1', undefined, undefined, {
        botRunId: ACTIVE_RUN_ID,
      });
      await h.iterator.next();
      await h.pump.sendMessage(TAB, 'held-turn', undefined, undefined, {
        botRunId: ACTIVE_RUN_ID,
        queueIntent: 'next-turn',
        clientMessageId: 'held-refused',
      });
      lookup = { kind: 'none' };
      h.registry.markTurnEnded(TAB);
      const nextPromise = h.iterator.next();
      await Promise.resolve();
      h.abortController.abort();
      await nextPromise;
      expect(dispatches.map((d) => d.botRunId)).toEqual([ACTIVE_RUN_ID]);

      const ordinary = makePumpHarness({ botMarked: false });
      const ordinaryDispatches: BotTurnDispatch[] = [];
      ordinary.pump.onBotTurnDispatched((dispatch) =>
        ordinaryDispatches.push(dispatch),
      );
      await ordinary.pump.sendMessage(
        ORDINARY_TAB,
        'ordinary message',
        undefined,
        undefined,
        { botRunId: 'ignored-run-id' },
      );
      await ordinary.iterator.next();
      expect(ordinaryDispatches).toEqual([]);
      ordinary.abortController.abort();
      await ordinary.iterator.next();
    });

    it('leaves ordinary sessions unchanged with and without botRunId', async () => {
      const unavailableProvider = makeProvider(() => ({
        kind: 'unavailable',
        reason: 'down',
      }));
      for (const botRunId of [undefined, 'ignored-run-id']) {
        const h = makePumpHarness({
          botMarked: false,
          provider: unavailableProvider,
        });
        await h.pump.sendMessage(
          ORDINARY_TAB,
          'ordinary message',
          undefined,
          undefined,
          {
            ...(botRunId ? { botRunId } : {}),
          },
        );
        const yielded = await h.iterator.next();
        expect(yielded.done).toBe(false);
        expect(yielded.value.message.content).toBe('ordinary message');
        h.abortController.abort();
        await h.iterator.next();
      }
    });
  });

  describe('SessionLifecycleManager refused bot turn wiring', () => {
    it('retires the session record and notifies session-ended when a held bot turn is refused at dispatch', async () => {
      let lookup: BotRunPolicyLookup = {
        kind: 'active',
        botId: BOT_ID,
        runId: ACTIVE_RUN_ID,
        policy: makePolicy(),
      };
      const h = makeManagerHarness({
        registerBotSession: true,
        provider: makeProvider(() => lookup),
      });
      const registry: SessionRegistry = h.manager['_registry'];
      const pump: SessionStreamPump = h.manager['_streamPump'];
      const record = registry.find(TAB as string);
      if (!record) throw new Error('bot session record missing');
      // No live query: the teardown then starts no 5 s interrupt timer that
      // would outlive the test.
      record.query = null;
      const stream = pump.createUserMessageStream(TAB, record.abortController);
      const iterator = stream[Symbol.asyncIterator]();

      await pump.sendMessage(TAB, 'turn-1', undefined, undefined, {
        botRunId: ACTIVE_RUN_ID,
      });
      await iterator.next();
      await pump.sendMessage(TAB, 'held-turn', undefined, undefined, {
        botRunId: ACTIVE_RUN_ID,
        queueIntent: 'next-turn',
        clientMessageId: 'held-wired',
      });

      lookup = { kind: 'none' };
      registry.markTurnEnded(TAB as string);
      const next = await iterator.next();
      for (let i = 0; i < 5; i++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }

      expect(next.done).toBe(true);
      expect(registry.find(TAB as string)).toBeUndefined();
      expect(record.abortController.signal.aborted).toBe(true);
      expect(h.sessionEndRegistry.notifyAll).toHaveBeenCalledTimes(1);
      expect(h.sessionEndRegistry.notifyAll).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: TAB, cause: 'internal-abort' }),
      );
      h.manager.dispose();
    });
  });

  describe('SessionLifecycleManager.executeSlashCommandQuery bot run admission', () => {
    it('refuses a live bot session without botRunId, with wrong id, or unavailable provider without retiring the session', async () => {
      const cases: Array<{
        provider?: BotRunPolicyProvider | null;
        botRunId?: string;
      }> = [
        { botRunId: undefined },
        { botRunId: 'wrong-run' },
        { provider: null, botRunId: ACTIVE_RUN_ID },
        {
          provider: makeProvider(() => ({
            kind: 'unavailable',
            reason: 'down',
          })),
          botRunId: ACTIVE_RUN_ID,
        },
        {
          provider: makeProvider(() => ({
            kind: 'refused',
            reason: 'stopped',
          })),
          botRunId: ACTIVE_RUN_ID,
        },
        {
          provider: makeProvider(() => {
            throw new Error('boom');
          }),
          botRunId: ACTIVE_RUN_ID,
        },
      ];

      for (const c of cases) {
        const h = makeManagerHarness({
          registerBotSession: true,
          provider: c.provider,
        });
        const liveBefore = h.manager.find(TAB);

        await expect(
          h.manager.executeSlashCommandQuery(TAB, '/compact', {
            ...(c.botRunId ? { botRunId: c.botRunId } : {}),
            sessionConfig: {
              model: 'claude-sonnet-4',
              projectPath: '/tmp/bot-ws',
            },
          }),
        ).rejects.toMatchObject({
          name: 'SessionAdmissionRefusedError',
          reason: 'bot-run-required',
        });
        expect(h.manager.find(TAB)).toBe(liveBefore);
        expect(h.queryFn).not.toHaveBeenCalled();
        h.manager.dispose();
      }
    });

    it('refuses a stored bot session without an active matching botRunId', async () => {
      const h = makeManagerHarness({
        registerBotSession: false,
        storedBotId: BOT_ID,
      });

      await expect(
        h.manager.executeSlashCommandQuery(TAB, '/compact', {
          sessionConfig: {
            model: 'claude-sonnet-4',
            projectPath: '/tmp/bot-ws',
          },
        }),
      ).rejects.toMatchObject({
        name: 'SessionAdmissionRefusedError',
        reason: 'bot-run-required',
      });
      expect(h.queryFn).not.toHaveBeenCalled();
      h.manager.dispose();
    });

    it('admits a bot-marked session slash command when botRunId matches active policy', async () => {
      const h = makeManagerHarness({
        registerBotSession: true,
      });

      await expect(
        h.manager.executeSlashCommandQuery(TAB, '/compact', {
          botRunId: ACTIVE_RUN_ID,
          sessionConfig: {
            model: 'claude-sonnet-4',
            projectPath: '/tmp/bot-ws',
          },
        }),
      ).resolves.toBeDefined();
      expect(h.queryFn).toHaveBeenCalledTimes(1);
      h.manager.dispose();
    });

    it('keeps the caller run id on the queued slash turn instead of the run active at build time', async () => {
      const h = makeManagerHarness({
        registerBotSession: true,
        buildRunId: 'run-claimed-later',
      });
      let queuedRunIds: Array<string | undefined> = [];
      h.queryFn.mockImplementation(() => {
        queuedRunIds =
          h.manager['_registry']
            .find(TAB)
            ?.messageQueue.map((turn) => turn.botRunId) ?? [];
        return h.sdkQuery;
      });

      await h.manager.executeSlashCommandQuery(TAB, '/compact', {
        botRunId: ACTIVE_RUN_ID,
        sessionConfig: {
          model: 'claude-sonnet-4',
          projectPath: '/tmp/bot-ws',
        },
      });

      expect(h.queryFn).toHaveBeenCalledTimes(1);
      expect(queuedRunIds).toEqual([ACTIVE_RUN_ID]);
      h.manager.dispose();
    });

    it('keeps ordinary session slash commands unchanged with and without botRunId', async () => {
      for (const botRunId of [undefined, 'ignored-run-id']) {
        const h = makeManagerHarness({
          registerBotSession: false,
          provider: null,
        });
        await expect(
          h.manager.executeSlashCommandQuery(ORDINARY_TAB, '/compact', {
            ...(botRunId ? { botRunId } : {}),
            sessionConfig: {
              model: 'claude-sonnet-4',
              projectPath: '/tmp/ordinary-ws',
            },
          }),
        ).resolves.toBeDefined();
        expect(h.queryFn).toHaveBeenCalledTimes(1);
        h.manager.dispose();
      }
    });
  });

  describe('Live session record bot marker (R2)', () => {
    it('stores a bot marker on the live record for a bot launch and leaves it absent for ordinary sessions', async () => {
      const botHarness = makeManagerHarness({
        registerBotSession: false,
        configBotId: BOT_ID,
      });
      await botHarness.manager.executeQuery({
        sessionId: TAB,
        sessionConfig: {
          model: 'claude-sonnet-4',
          projectPath: '/tmp/bot-ws',
          botId: BOT_ID,
        },
        initialPrompt: { content: 'start bot', files: [], images: [] },
      });
      const botRecord = botHarness.manager.find(TAB);
      expect(botRecord?.bot).toBeDefined();
      expect(botRecord?.bot?.botId).toBe(BOT_ID);
      expect(botRecord?.bot?.getLookupIds()).toEqual({
        routingId: TAB,
        sessionId: TAB,
      });
      expect(botRecord?.messageQueue[0]?.botRunId).toBe(ACTIVE_RUN_ID);
      expect(botHarness.manager.isBotSession(TAB)).toBe(true);
      botHarness.manager.dispose();

      const ordinaryHarness = makeManagerHarness({
        registerBotSession: false,
        provider: null,
      });
      await ordinaryHarness.manager.executeQuery({
        sessionId: ORDINARY_TAB,
        sessionConfig: {
          model: 'claude-sonnet-4',
          projectPath: '/tmp/ordinary-ws',
        },
      });
      const ordinaryRecord = ordinaryHarness.manager.find(ORDINARY_TAB);
      expect(ordinaryRecord?.bot).toBeUndefined();
      expect(ordinaryHarness.manager.isBotSession(ORDINARY_TAB)).toBe(false);
      ordinaryHarness.manager.dispose();
    });
  });
});
