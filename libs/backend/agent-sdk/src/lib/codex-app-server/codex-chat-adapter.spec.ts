import 'reflect-metadata';
import { Logger } from '@ptah-extension/vscode-core';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { container, type DependencyContainer } from 'tsyringe';
import {
  CODEX_RUNTIME_TOKENS,
  CodexContextStateError,
  CodexRequestRejectedError,
  CodexResumeProfileChangedError,
  CodexTurnTooLargeError,
  assertCodexSpawnAllowed,
  bindCodexSpawnGate,
  type ApprovalSink,
  type CodexContext,
  type CodexExecutionProfile,
  type CodexRuntimeEvent,
  type CodexRuntime,
  type CodexUserInputAnswer,
} from '@ptah-extension/codex-runtime';
import {
  MESSAGE_TYPES,
  SessionId,
  TabId,
  type FlatStreamEventUnion,
} from '@ptah-extension/shared';
import { createMockStateStorage } from '@ptah-extension/platform-core/testing';
import {
  CodexChatAdapter,
  type CodexChatAdapterPorts,
} from './codex-chat-adapter';
import {
  CodexChatAdapterError,
  isCodexChatAdapterError,
  type CodexChatAdapterErrorCode,
} from './codex-chat-adapter-error';
import { SessionApprovalRouter } from './session-approval-router';
import { CodexChatApprovalSink } from './codex-chat-approval-sink';
import { SessionTurnStateRegistry } from '../helpers/session-turn-state.registry';
import { SessionIdResolvedCallbackRegistry } from '../helpers/session-id-resolved-callback-registry';
import { SessionAdmissionRefusedError } from '../errors/session-admission-refused.error';
import { restoreChildLimit } from '../permission/restore-child-limit';
import { UnattendedSessionPolicyRegistry } from '../permission/unattended-session-policy.registry';
import type { ChildSessionLevel } from '../permission/child-limit-record';
import {
  SessionMetadataStore,
  flushSessionMetadataStores,
  sessionQuestionCards,
} from '../session-metadata-store';
import { createCodexChatMetadataPort } from '../wiring/codex-chat-metadata-port';
import { SdkPermissionHandler } from '../sdk-permission-handler';
import { PAGE_QUESTION_DENY_MESSAGE } from '../permission/page-question-policy';

const id = SessionId.from('11111111-1111-4111-8111-111111111111');
const tabId = SessionId.from('22222222-2222-4222-8222-222222222222');
const identity = {
  contextId: 'context',
  threadId: id,
  processGeneration: 1,
  normalizedHome: '/home',
  workspaceId: '/workspace',
  providerId: 'openai-codex',
  profileFingerprint: 'fp',
};
const profile: CodexExecutionProfile = {
  ...identity,
  consumer: 'chat',
  cwd: 'C:\\repo',
  model: 'gpt',
  permissionLevel: 'ask',
  approvalPolicy: 'on-request',
  sandboxPolicy: { mode: 'read-only', networkAccess: false, writableRoots: [] },
  instructionSources: [],
  mcpServers: [],
  attachments: [],
};
const apiLaunch = {
  selection: {
    selected: {
      source: 'installed' as const,
      path: '/tmp/codex',
      version: '0.177.3',
      reason: 'Using installed Codex 0.177.3.',
    },
  },
  apiCredential: {
    revision: 1,
    materializeEnv: jest.fn(() => ({
      PTAH_CODEX_API_KEY: 'FAKE_CHAT_SENTINEL',
    })),
  },
};
const apiProfile = {
  ...profile,
  providerId: 'codex-api',
  disabledUserMcpServers: ['user-child'],
  admitChatDispatch: async () => true,
};
const terminal: CodexRuntimeEvent = {
  ...identity,
  turnId: 'turn',
  sequence: 2,
  type: 'terminal',
  status: 'completed',
};

function mockLogger(): Logger {
  return Object.assign(Object.create(Logger.prototype), createMockLogger());
}

function setup(
  resolveRuntime?: CodexChatAdapterPorts['resolveRuntime'],
  registry?: SessionIdResolvedCallbackRegistry,
) {
  const logger = mockLogger();
  const setUserInputAnswerHandler = jest.fn<
    void,
    [Parameters<NonNullable<CodexContext['setUserInputAnswerHandler']>>[0]]
  >();
  const cancelPendingUserInput = jest.fn<void, []>();
  const resolveSkillCommand = jest
    .fn<
      ReturnType<NonNullable<CodexContext['resolveSkillCommand']>>,
      Parameters<NonNullable<CodexContext['resolveSkillCommand']>>
    >()
    .mockResolvedValue(undefined);
  const context: jest.Mocked<CodexContext> = {
    resolveSkillCommand,
    listModels: jest.fn(async () => [
      { id: 'catalog-gpt', model: 'gpt', displayName: 'GPT', isDefault: true },
    ]),
    identity,
    turnPermissionLevel: profile.permissionLevel,
    events: jest.fn<
      ReturnType<CodexContext['events']>,
      Parameters<CodexContext['events']>
    >(() =>
      (async function* () {
        yield terminal;
        yield terminal;
      })(),
    ),
    startTurn: jest.fn<
      ReturnType<CodexContext['startTurn']>,
      Parameters<CodexContext['startTurn']>
    >(async () => ({
      threadId: id,
      turnId: 'turn',
      revision: 1,
    })),
    steer: jest.fn<
      ReturnType<CodexContext['steer']>,
      Parameters<CodexContext['steer']>
    >(async () => ({ threadId: id, turnId: 'turn', revision: 2 })),
    interrupt: jest.fn<
      ReturnType<CodexContext['interrupt']>,
      Parameters<CodexContext['interrupt']>
    >(async () => true),
    updateNextTurn: jest.fn<
      ReturnType<CodexContext['updateNextTurn']>,
      Parameters<CodexContext['updateNextTurn']>
    >(async () => ({
      timing: 'nextTurn' as const,
      revision: 2,
    })),
    compact: jest.fn(async () => undefined),
    close: jest.fn(async () => undefined),
    setUserInputAnswerHandler,
    cancelPendingUserInput,
  };
  const callbacks = {
    result: jest.fn(),
    content: jest.fn(),
    live: jest.fn(),
    compaction: jest.fn(),
    error: jest.fn(),
  };
  const lifecycle = { opened: jest.fn(), closed: jest.fn() };
  const scope = container.createChildContainer();
  const open = jest.fn(async () => context);
  scope.register(CODEX_RUNTIME_TOKENS.Logger, {
    useValue: { warn: jest.fn() },
  });
  scope.register(CODEX_RUNTIME_TOKENS.Runtime, { useValue: { open } });
  const dispose = jest.fn(async () => {
    await scope.dispose();
  });
  let sink: ApprovalSink | undefined;
  const cancelPrompt = jest.fn();
  const approvals = new SessionApprovalRouter(
    { handleResponse: jest.fn() },
    cancelPrompt,
  );
  const ports: CodexChatAdapterPorts = {
    driver: { admit: jest.fn(async () => ({ release: jest.fn() })) },
    checkOptions: jest.fn(),
    logger,
    resolveApprovalPath: async (value) => value,
    info: {
      id: 'ptah-cli',
      name: 'Codex',
      vendor: 'OpenAI',
      version: '1',
      description: 'Native chat',
      capabilities: {
        streaming: true,
        fileAttachments: true,
        contextManagement: true,
        sessionPersistence: true,
        multiTurn: true,
        codeGeneration: true,
        imageAnalysis: true,
        functionCalling: true,
      },
    },
    resolveBilling: jest.fn(async () => ({
      billingMode: 'subscription' as const,
    })),
    profile: jest.fn(async (_config, resumeId) => ({
      profile,
      ...(resumeId ? { resume: identity } : {}),
    })),
    createScope: (value) => {
      sink = value;
      return { container: scope, dispose };
    },
    resolveRuntime,
    metadata: {
      save: jest.fn(async () => undefined),
      completedTurn: jest.fn(async () => undefined),
    },
    approvals,
    presentation: {
      present: jest.fn(),
      dismiss: jest.fn(),
      cancelPrompt,
    },
    replacement: { validateReplacement: jest.fn(), failed: jest.fn() },
    callbacks: jest.fn(() => callbacks),
    sessions: lifecycle,
    publish: jest.fn(async (_id, stream) => {
      for await (const event of stream) void event;
    }),
    publishNotice: jest.fn(async () => undefined),
  };
  return {
    adapter: new CodexChatAdapter(
      ports,
      new SessionTurnStateRegistry(),
      registry,
    ),
    ports,
    context,
    resolveSkillCommand,
    open,
    dispose,
    callbacks,
    lifecycle,
    setUserInputAnswerHandler,
    cancelPendingUserInput,
    sink: () => {
      if (!sink) throw new Error('Expected an approval sink after opening');
      return sink;
    },
  };
}

describe('CodexChatAdapter', () => {
  it('releases a prepared credential when profile identity validation fails', async () => {
    const h = setup();
    const releasePtahCredential = jest.fn();
    h.ports.profile = jest.fn(async () => ({
      profile: { ...profile, consumer: 'gateway' as const },
      releasePtahCredential,
    }));
    await expect(h.adapter.startChatSession({ tabId })).rejects.toMatchObject({
      code: 'identity-mismatch',
    });
    expect(releasePtahCredential).toHaveBeenCalledTimes(1);
    expect(h.open).not.toHaveBeenCalled();
    expect(h.lifecycle.opened).not.toHaveBeenCalled();
  });

  it('holds the first native turn until the host confirms the Ptah catalog', async () => {
    const h = setup();
    const catalog = deferred<boolean>();
    h.ports.profile = jest.fn(async () => ({
      profile,
      awaitPtahCatalog: (_signal: AbortSignal) => catalog.promise,
    }));
    const opening = h.adapter.startChatSession({ tabId });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.context.startTurn).not.toHaveBeenCalled();
    catalog.resolve(true);
    const stream = await opening;
    for await (const event of stream) void event;
    expect(h.context.startTurn).toHaveBeenCalledTimes(1);
  });

  it('fails visibly without starting a turn when the Ptah catalog is unavailable', async () => {
    const h = setup();
    const releasePtahCredential = jest.fn();
    h.ports.profile = jest.fn(async () => ({
      profile,
      awaitPtahCatalog: async (_signal: AbortSignal) => false,
      releasePtahCredential,
    }));
    await expect(h.adapter.startChatSession({ tabId })).rejects.toMatchObject({
      code: 'ptah-mcp-unavailable',
    });
    expect(h.context.startTurn).not.toHaveBeenCalled();
    expect(releasePtahCredential).toHaveBeenCalledTimes(1);
    expect(h.lifecycle.closed).not.toHaveBeenCalled();
  });

  it('aborts a pending catalog wait when its opening tab closes', async () => {
    const h = setup();
    const releasePtahCredential = jest.fn();
    let observedSignal: AbortSignal | undefined;
    h.ports.profile = jest.fn(async () => ({
      profile,
      releasePtahCredential,
      awaitPtahCatalog: (signal: AbortSignal) =>
        new Promise<boolean>((resolve) => {
          observedSignal = signal;
          signal.addEventListener('abort', () => resolve(false), {
            once: true,
          });
        }),
    }));
    const opening = h.adapter.startChatSession({ tabId });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(observedSignal).toBeDefined();
    h.adapter.endSession(tabId);
    await expect(opening).rejects.toMatchObject({ code: 'cancelled' });
    expect(observedSignal?.aborted).toBe(true);
    expect(h.context.startTurn).not.toHaveBeenCalled();
    expect(releasePtahCredential).toHaveBeenCalledTimes(1);
  });

  it('isolates a throwing follow-up listener from other listeners and queue settlement', async () => {
    const h = setup();
    const release = deferred<void>();
    h.context.events.mockImplementation(() =>
      (async function* () {
        yield {
          ...identity,
          turnId: 'turn',
          sequence: 1,
          type: 'textDelta' as const,
          itemId: 'item',
          delta: 'working',
        };
        await release.promise;
        yield terminal;
      })(),
    );
    h.adapter.onQueuedFollowUpState(() => {
      throw new Error('listener failed');
    });
    const states: string[] = [];
    h.adapter.onQueuedFollowUpState((change) => states.push(change.state));
    const stream = await h.adapter.startChatSession({ tabId });
    const iterator = stream[Symbol.asyncIterator]();
    await iterator.next();
    await h.adapter.sendMessageToSession(id, 'next', {
      clientMessageId: 'listener-1',
      queueIntent: 'next-turn',
    });
    expect(states).toEqual(['queued']);
    release.resolve();
    await iterator.return?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(states).toContain('delivered');
    expect(h.context.startTurn).toHaveBeenCalledTimes(2);
    await h.adapter.dispose();
  });
  it('accepts a busy next-turn follow-up and admits it only after idle', async () => {
    const h = setup();
    const published: FlatStreamEventUnion[] = [];
    jest.mocked(h.ports.publish).mockImplementation(async (_id, stream) => {
      for await (const event of stream) published.push(event);
    });
    const release = deferred<void>();
    h.context.events.mockImplementation(() =>
      (async function* () {
        yield {
          ...identity,
          turnId: 'turn',
          sequence: 1,
          type: 'textDelta' as const,
          itemId: 'item',
          delta: 'working',
        };
        await release.promise;
        yield terminal;
      })(),
    );
    const states: string[] = [];
    h.adapter.onQueuedFollowUpState((change) => states.push(change.state));
    const stream = await h.adapter.startChatSession({ tabId });
    const iterator = stream[Symbol.asyncIterator]();
    await iterator.next();
    await h.adapter.sendMessageToSession(id, 'next', {
      clientMessageId: 'next-1',
      queueIntent: 'next-turn',
    });
    expect(states).toEqual(['queued']);
    expect(h.adapter.listQueuedFollowUps(id)).toEqual([
      expect.objectContaining({ clientMessageId: 'next-1', content: 'next' }),
    ]);
    expect(h.context.startTurn).toHaveBeenCalledTimes(1);
    release.resolve();
    await iterator.return?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.context.startTurn).toHaveBeenCalledTimes(2);
    expect(states).toContain('delivered');
    expect(published).toContainEqual(
      expect.objectContaining({
        eventType: 'message_start',
        role: 'user',
        messageId: 'next-1',
        promptBoundary: 'delivered',
      }),
    );
    await h.adapter.dispose();
  });

  it('fails a queued follow-up when both steer and automatic start refuse its size', async () => {
    const h = setup();
    h.context.events.mockImplementationOnce(() =>
      (async function* () {
        yield {
          ...identity,
          turnId: 'turn',
          sequence: 1,
          type: 'textDelta' as const,
          itemId: 'item',
          delta: 'working',
        };
        yield terminal;
      })(),
    );
    const states: string[] = [];
    h.adapter.onQueuedFollowUpState((change) => states.push(change.state));
    const notices: string[] = [];
    jest.mocked(h.ports.publish).mockImplementation(async (_id, stream) => {
      try {
        for await (const event of stream) {
          if (event.eventType === 'text_delta') notices.push(event.delta);
        }
      } catch (error) {
        if (!isCodexChatAdapterError(error) || !error.webviewReported)
          throw error;
      }
    });
    const stream = await h.adapter.startChatSession({ tabId });
    const iterator = stream[Symbol.asyncIterator]();
    await iterator.next();
    const clientMessageId = 'too-large';
    const images = [{ data: 'AA==', mediaType: 'image/png' }];
    await h.adapter.sendMessageToSession(id, 'next', {
      clientMessageId,
      queueIntent: 'next-turn',
      images,
    });
    const refusal = new CodexTurnTooLargeError('images', 24 * 1024 * 1024);
    h.context.steer.mockRejectedValueOnce(refusal);
    expect(await h.adapter.steerQueuedFollowUp(id, clientMessageId)).toEqual({
      ok: false,
      code: 'TURN_TOO_LARGE',
    });
    expect(h.adapter.listQueuedFollowUps(id)).toEqual([
      expect.objectContaining({ clientMessageId, content: 'next', images }),
    ]);
    expect(states).toEqual(['queued']);
    h.context.startTurn.mockRejectedValueOnce(refusal);
    await iterator.return?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.context.startTurn).toHaveBeenCalledTimes(2);
    expect(notices).toEqual([refusal.message]);
    expect(states).toContain('failed');
    expect(states).not.toContain('delivered');
    expect(h.adapter.isSessionActive(id)).toBe(true);
    await h.adapter.dispose();
  });

  it('removes a steered item when the successful receipt has a different turn ID', async () => {
    const h = setup();
    const release = deferred<void>();
    h.context.events.mockImplementation(() =>
      (async function* () {
        yield {
          ...identity,
          turnId: 'turn',
          sequence: 1,
          type: 'textDelta' as const,
          itemId: 'item',
          delta: 'working',
        };
        await release.promise;
        yield terminal;
      })(),
    );
    const states: string[] = [];
    h.adapter.onQueuedFollowUpState((change) => states.push(change.state));
    const stream = await h.adapter.startChatSession({ tabId });
    const iterator = stream[Symbol.asyncIterator]();
    await iterator.next();
    await h.adapter.sendMessageToSession(id, 'steer me', {
      clientMessageId: 'steer-1',
      queueIntent: 'next-turn',
    });
    h.context.steer.mockResolvedValueOnce({
      threadId: id,
      turnId: 'other',
      revision: 2,
    });
    expect(await h.adapter.steerQueuedFollowUp(id, 'steer-1')).toEqual({
      ok: true,
    });
    expect(h.adapter.listQueuedFollowUps(id)).toEqual([]);
    expect(states).toEqual(['queued', 'steered']);
    expect(h.ports.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Steer turn ID mismatch'),
      expect.objectContaining({
        expectedTurnId: 'turn',
        receiptTurnId: 'other',
      }),
    );
    expect(h.context.startTurn).toHaveBeenCalledTimes(1);
    release.resolve();
    await iterator.return?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.context.startTurn).toHaveBeenCalledTimes(1);
    expect(h.context.steer).toHaveBeenCalledTimes(1);
    expect(h.context.steer).toHaveBeenCalledWith(
      expect.objectContaining({
        clientUserMessageId: 'steer-1',
        text: 'steer me',
      }),
      'turn',
    );
    await h.adapter.dispose();
  });

  it('logs a failed steer and keeps the follow-up queued for the next turn', async () => {
    const h = setup();
    const release = deferred<void>();
    h.context.events.mockImplementation(() =>
      (async function* () {
        yield {
          ...identity,
          turnId: 'turn',
          sequence: 1,
          type: 'textDelta' as const,
          itemId: 'item',
          delta: 'working',
        };
        await release.promise;
        yield terminal;
      })(),
    );
    const stream = await h.adapter.startChatSession({ tabId });
    const iterator = stream[Symbol.asyncIterator]();
    await iterator.next();
    await h.adapter.sendMessageToSession(id, 'steer me', {
      clientMessageId: 'steer-throws',
      queueIntent: 'next-turn',
    });
    // A definite server refusal keeps the follow-up queued for the next turn.
    h.context.steer.mockRejectedValueOnce(
      new CodexRequestRejectedError(
        'turn/steer',
        -32600,
        'codexTurnNoLongerActive',
      ),
    );
    expect(await h.adapter.steerQueuedFollowUp(id, 'steer-throws')).toEqual({
      ok: false,
      code: 'TURN_CHANGED',
    });
    expect(h.adapter.listQueuedFollowUps(id)).toEqual([
      expect.objectContaining({ clientMessageId: 'steer-throws' }),
    ]);
    // The complete frame can exceed the cap even with a small prompt.
    h.context.steer.mockRejectedValueOnce(
      new CodexTurnTooLargeError('frame', 24 * 1024 * 1024),
    );
    expect(await h.adapter.steerQueuedFollowUp(id, 'steer-throws')).toEqual({
      ok: false,
      code: 'TURN_TOO_LARGE',
    });
    expect(h.adapter.listQueuedFollowUps(id)).toEqual([
      expect.objectContaining({
        clientMessageId: 'steer-throws',
        content: 'steer me',
      }),
    ]);
    // An uncertain outcome (transport/timeout) consumes it: never sent twice.
    const failure = new Error('steer transport lost');
    h.context.steer.mockRejectedValueOnce(failure);
    expect(await h.adapter.steerQueuedFollowUp(id, 'steer-throws')).toEqual({
      ok: false,
      code: 'DELIVERY_UNCERTAIN',
    });
    expect(h.ports.logger.warn).toHaveBeenCalledWith(
      '[CodexChatAdapter] Steer outcome uncertain; consuming follow-up to prevent duplicate delivery.',
      failure,
    );
    expect(h.adapter.listQueuedFollowUps(id)).toEqual([]);
    release.resolve();
    await iterator.return?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.context.startTurn).toHaveBeenCalledTimes(1);
    await h.adapter.dispose();
  });

  it('admits a fresh thread before staging or persisting and releases on close', async () => {
    const h = setup();
    const order: string[] = [];
    const release = jest.fn();
    h.open.mockImplementation(async () => {
      order.push('openContext');
      return h.context;
    });
    h.ports.driver.admit = jest.fn(async () => {
      order.push('admit');
      return { release };
    });
    h.lifecycle.opened.mockImplementation(() => {
      order.push('stage');
    });
    h.ports.metadata.save = jest.fn(async () => {
      order.push('persist');
    });
    await h.adapter.startChatSession({ tabId });
    expect(order).toEqual(['openContext', 'admit', 'stage', 'persist']);
    await h.adapter.closeSession(id);
    await h.adapter.closeSession(id);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('releases the native lease once when sink disposal throws synchronously', async () => {
    const h = setup();
    const release = jest.fn();
    h.ports.driver.admit = jest.fn(async () => ({ release }));
    await h.adapter.startChatSession({ tabId });
    const disposeSink = jest
      .spyOn(CodexChatApprovalSink.prototype, 'dispose')
      .mockImplementation(() => {
        throw new Error('sink disposal failed');
      });
    try {
      await expect(h.adapter.closeSession(id)).rejects.toThrow();
      expect(release).toHaveBeenCalledTimes(1);
      expect(h.dispose).toHaveBeenCalledTimes(1);
      await h.adapter.closeSession(id);
      expect(release).toHaveBeenCalledTimes(1);
    } finally {
      disposeSink.mockRestore();
    }
  });

  it('removes resolved profile defaults when resuming for skill lookup', async () => {
    const h = setup();
    const prepared = {
      profile: { ...profile, effort: 'medium' },
      resume: identity,
    };
    jest.spyOn(h.ports, 'profile').mockResolvedValue(prepared);
    await h.adapter.resumeSessionForSkillLookup(id, {
      tabId,
      model: 'requested',
      effort: 'high',
    });
    expect(h.open).toHaveBeenCalledWith(
      expect.objectContaining({ model: undefined, effort: undefined }),
      expect.objectContaining({ threadId: id }),
      undefined,
      undefined,
      { preserveTurnSettings: true },
    );
    expect(h.lifecycle.opened.mock.calls[0]?.[1]).toBe(prepared);
    await h.adapter.closeSession(id);
  });

  it('passes the prepared thread limits to the native open', async () => {
    const h = setup();
    const threadLimits = { autoCompactTokens: 127_500, nativeSubagents: false };
    jest
      .spyOn(h.ports, 'profile')
      .mockResolvedValue({ profile, resume: identity, threadLimits });
    await h.adapter.resumeSession(id, { tabId });
    expect(h.open).toHaveBeenCalledWith(
      profile,
      expect.objectContaining({ threadId: id }),
      undefined,
      undefined,
      { preserveTurnSettings: false, threadLimits },
    );
    await h.adapter.closeSession(id);
  });

  it('admits a resume before opening the native context', async () => {
    const h = setup();
    const order: string[] = [];
    h.ports.driver.admit = jest.fn(async () => {
      order.push('admit');
      return { release: jest.fn() };
    });
    h.open.mockImplementation(async () => {
      order.push('openContext');
      return h.context;
    });
    await h.adapter.resumeSession(id, { tabId });
    expect(order.slice(0, 2)).toEqual(['admit', 'openContext']);
    await h.adapter.closeSession(id);
  });

  describe('restored child limit', () => {
    it('restores the stored limit before the resume is admitted and before a turn starts', async () => {
      const h = setup();
      const order: string[] = [];
      const release = jest.fn();
      h.ports.restoreChildLimit = jest.fn(async () => {
        order.push('restore');
        return { release, level: 'ask' as const };
      });
      h.ports.driver.admit = jest.fn(async () => {
        order.push('admit');
        return { release: jest.fn() };
      });
      h.context.startTurn.mockImplementation(async (...args: unknown[]) => {
        order.push('turn');
        return undefined as never;
      });
      await h.adapter.resumeSession(id, { tabId });
      expect(h.ports.restoreChildLimit).toHaveBeenCalledWith(
        id,
        tabId,
        undefined,
      );
      expect(order[0]).toBe('restore');
      expect(order.indexOf('restore')).toBeLessThan(order.indexOf('admit'));
      if (order.includes('turn')) {
        expect(order.indexOf('restore')).toBeLessThan(order.indexOf('turn'));
      }
      await h.adapter.closeSession(id);
    });

    it('refuses the resume with a clear message when the limit cannot be restored', async () => {
      const h = setup();
      h.ports.restoreChildLimit = jest.fn(async () => {
        throw new Error('store unavailable');
      });
      h.ports.driver.admit = jest.fn(async () => ({ release: jest.fn() }));
      await expect(h.adapter.resumeSession(id, { tabId })).rejects.toThrow(
        /limited child session.*not restored/i,
      );
      expect(h.ports.driver.admit).not.toHaveBeenCalled();
      expect(h.open).not.toHaveBeenCalled();
      expect(h.context.startTurn).not.toHaveBeenCalled();
    });

    it('keeps the limit until the session closes', async () => {
      const h = setup();
      const release = jest.fn();
      h.ports.restoreChildLimit = jest.fn(async () => ({
        release,
        level: 'ask' as const,
      }));
      await h.adapter.resumeSession(id, { tabId });
      expect(release).not.toHaveBeenCalled();
      await h.adapter.closeSession(id);
      expect(release).toHaveBeenCalledTimes(1);
    });

    it('gives the limit back when the open fails after the restore', async () => {
      const h = setup();
      const release = jest.fn();
      h.ports.restoreChildLimit = jest.fn(async () => ({
        release,
        level: 'ask' as const,
      }));
      h.ports.driver.admit = jest.fn(async () => {
        throw new Error('locked');
      });
      await expect(h.adapter.resumeSession(id, { tabId })).rejects.toThrow(
        'locked',
      );
      expect(release).toHaveBeenCalledTimes(1);
    });

    it('restores the limit before the profile is built and runs the resume at the stored level', async () => {
      const h = setup();
      const profile = h.ports.profile as jest.Mock;
      let profileCallsAtRestore = -1;
      h.ports.restoreChildLimit = jest.fn(async () => {
        profileCallsAtRestore = profile.mock.calls.length;
        return { release: jest.fn(), level: 'plan' as const };
      });
      await h.adapter.resumeSession(id, { tabId });
      expect(profileCallsAtRestore).toBe(0);
      expect(profile.mock.calls[0]?.[0]).toEqual(
        expect.objectContaining({ permissionLevel: 'plan' }),
      );
      await h.adapter.closeSession(id);
    });

    function childHarness(
      row: { childLimit?: unknown; workingDirectory: string },
      parent: { level?: ChildSessionLevel },
      registry = new UnattendedSessionPolicyRegistry(),
    ) {
      const h = setup();
      const store = { get: jest.fn(async () => row) };
      registry.setParentLevelResolver((routingId) =>
        routingId === 'parent-tab' ? parent.level : undefined,
      );
      h.ports.restoreChildLimit = jest.fn((sessionId, tab, callerLevel) =>
        restoreChildLimit({
          store,
          registry,
          sessionId,
          routingId: tab ?? sessionId,
          callerLevel,
        }),
      );
      h.ports.persistChildUserLevel = jest.fn(async (_sessionId, level) => {
        if (row.childLimit)
          row.childLimit = { ...(row.childLimit as object), userLevel: level };
      });
      return { ...h, store, registry };
    }

    const childRow = (level: string) => ({
      workingDirectory: '/work/tree',
      childLimit: {
        version: 1,
        level,
        writableRoot: '/work/tree',
        parentRoutingId: 'parent-tab',
        childLabel: 'child',
        bashAllowlist: ['git status'],
        denyWindowMs: 0,
      },
    });

    it.each([
      ['plan', 'yolo', 'plan'],
      ['auto-edit', 'ask', 'ask'],
      ['yolo', 'plan', 'plan'],
    ] as const)(
      'clamps caller %s / %s to %s through the shared resolver',
      async (parentLevel, callerLevel, expected) => {
        const h = childHarness(childRow('ask'), { level: parentLevel });
        await h.adapter.resumeSession(id, {
          tabId,
          permissionLevel: callerLevel,
        });
        expect(h.ports.restoreChildLimit).toHaveBeenCalledWith(
          id,
          tabId,
          callerLevel,
        );
        expect(h.ports.profile).toHaveBeenCalledWith(
          expect.objectContaining({ permissionLevel: expected }),
          id,
        );
        expect(h.registry.get(tabId)?.limitedByChild).toBe(true);
        await h.adapter.closeSession(id);
      },
    );

    it.each([
      ['ask', 'yolo'],
      ['yolo', 'plan'],
    ] as const)(
      'follows a parent changed from %s to %s after Stop',
      async (initial, changed) => {
        const parent: { level: ChildSessionLevel } = { level: initial };
        const h = childHarness(
          childRow(initial === 'yolo' ? 'unlimited' : initial),
          parent,
        );
        await h.adapter.resumeSession(id, { tabId });
        expect(h.ports.profile).toHaveBeenLastCalledWith(
          expect.objectContaining({ permissionLevel: initial }),
          id,
        );
        await h.adapter.closeSession(id);
        parent.level = changed;
        h.ports.createScope = setup().ports.createScope;
        await h.adapter.resumeSession(id, { tabId });
        expect(h.ports.profile).toHaveBeenLastCalledWith(
          expect.objectContaining({ permissionLevel: changed }),
          id,
        );
        if (changed === 'yolo') {
          expect(h.registry.get(tabId)).toBeUndefined();
          expect(
            await (h.ports.restoreChildLimit as jest.Mock).mock.results.at(-1)
              ?.value,
          ).toEqual({ release: undefined, level: 'yolo' });
          expect(h.ports.presentation.present).not.toHaveBeenCalled();
        } else {
          expect(h.registry.get(tabId)).toMatchObject({
            limitedByChild: true,
            writableRoot: '/work/tree',
            bashAllowlist: ['git status'],
          });
        }
        await h.adapter.closeSession(id);
      },
    );

    it.each([false, true])(
      'persists user changes in both directions over Stop (restart=%s)',
      async (restart) => {
        for (const [parentLevel, userLevel] of [
          ['plan', 'yolo'],
          ['yolo', 'plan'],
        ] as const) {
          const row = childRow('ask');
          const parent = { level: parentLevel };
          const first = childHarness(row, parent);
          await first.adapter.resumeSession(id, { tabId });
          await first.adapter.setSessionPermissionLevel(id, userLevel);
          expect(first.ports.persistChildUserLevel).toHaveBeenCalledWith(
            id,
            userLevel,
          );
          expect(first.store.get).toHaveBeenCalledWith(id);
          expect(first.ports.persistChildUserLevel).not.toHaveBeenCalledWith(
            tabId,
            userLevel,
          );
          await first.adapter.closeSession(id);
          const resumed = restart ? childHarness(row, parent) : first;
          if (!restart) resumed.ports.createScope = setup().ports.createScope;
          expect(resumed.registry.get(tabId)).toBeUndefined();
          await resumed.adapter.resumeSession(id, { tabId });
          expect(resumed.ports.profile).toHaveBeenLastCalledWith(
            expect.objectContaining({ permissionLevel: userLevel }),
            id,
          );
          expect(resumed.registry.get(tabId)?.limitedByChild).toBe(
            userLevel === 'plan' ? true : undefined,
          );
          await resumed.adapter.closeSession(id);
        }
      },
    );

    it.each(['ask', 'auto-edit', 'plan', 'unlimited'])(
      'uses the stored %s level when the parent is unreadable after restart',
      async (level) => {
        const h = childHarness(childRow(level), {});
        await h.adapter.resumeSession(id, { tabId });
        expect(h.ports.profile).toHaveBeenCalledWith(
          expect.objectContaining({
            permissionLevel: level === 'unlimited' ? 'yolo' : level,
          }),
          id,
        );
        expect(h.registry.get(tabId)?.limitedByChild).toBe(
          level === 'unlimited' ? undefined : true,
        );
        await h.adapter.closeSession(id);
      },
    );

    it('limits a damaged record to ask even with a yolo parent and caller', async () => {
      const h = childHarness(
        { childLimit: { version: 99 }, workingDirectory: '/work/tree' },
        { level: 'yolo' },
      );
      await h.adapter.resumeSession(id, { tabId, permissionLevel: 'yolo' });
      expect(h.ports.profile).toHaveBeenCalledWith(
        expect.objectContaining({ permissionLevel: 'ask' }),
        id,
      );
      expect(h.registry.get(tabId)).toMatchObject({
        limitedByChild: true,
        writableRoot: '/work/tree',
        bashAllowlist: [],
      });
      await h.adapter.closeSession(id);
    });

    it('keeps the caller level for a session without a child record', async () => {
      const h = childHarness(
        { workingDirectory: '/work/tree' },
        { level: 'plan' },
      );
      await h.adapter.resumeSession(id, { tabId, permissionLevel: 'yolo' });
      expect(h.ports.profile).toHaveBeenCalledWith(
        expect.objectContaining({ permissionLevel: 'yolo' }),
        id,
      );
      expect(h.registry.get(tabId)).toBeUndefined();
      await h.adapter.closeSession(id);
    });

    it('logs a failed user-level write without failing the native change', async () => {
      const h = childHarness(childRow('ask'), { level: 'ask' });
      const error = new Error('write unavailable');
      h.ports.persistChildUserLevel = jest.fn(async () => {
        throw error;
      });
      await h.adapter.resumeSession(id, { tabId });
      await expect(
        h.adapter.setSessionPermissionLevel(id, 'yolo'),
      ).resolves.toBeUndefined();
      expect(h.context.updateNextTurn).toHaveBeenCalledWith({
        permissionLevel: 'yolo',
      });
      expect(h.ports.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('child'),
        error,
      );
      await h.adapter.closeSession(id);
    });

    it.each(['rollback', 'parent-follow', 'live-only'] as const)(
      'applies a %s change and persists no user level',
      async (source) => {
        const h = childHarness(childRow('ask'), { level: 'ask' });
        await h.adapter.resumeSession(id, { tabId });
        await h.adapter.setSessionPermissionLevel(id, 'plan', source);
        expect(h.context.updateNextTurn).toHaveBeenCalledWith({
          permissionLevel: 'plan',
        });
        expect(h.ports.persistChildUserLevel).not.toHaveBeenCalled();
        await h.adapter.closeSession(id);
      },
    );

    it.each(['user', 'rollback', 'live-only', 'parent-follow'] as const)(
      'reports a %s change once, after the native change',
      async (source) => {
        const h = childHarness(childRow('ask'), { level: 'ask' });
        const notify = jest.fn();
        h.ports.notifyLevelChange = notify;
        await h.adapter.resumeSession(id, { tabId });
        expect(notify).not.toHaveBeenCalled();
        await h.adapter.setSessionPermissionLevel(id, 'plan', source);
        expect(notify.mock.calls).toEqual([[id, 'plan', source]]);
        expect(
          h.context.updateNextTurn.mock.invocationCallOrder.at(-1),
        ).toBeLessThan(notify.mock.invocationCallOrder[0]);
        await h.adapter.closeSession(id);
      },
    );

    it('reports a user change by default and nothing for a failed or refused change', async () => {
      const h = childHarness(childRow('ask'), { level: 'ask' });
      const notify = jest.fn();
      h.ports.notifyLevelChange = notify;
      await h.adapter.resumeSession(id, { tabId });
      h.context.updateNextTurn.mockRejectedValueOnce(new Error('closed'));
      await expect(
        h.adapter.setSessionPermissionLevel(id, 'yolo'),
      ).rejects.toThrow();
      await expect(
        h.adapter.setSessionPermissionLevel(id, 'bypassPermissions'),
      ).rejects.toThrow();
      expect(notify).not.toHaveBeenCalled();
      expect(h.adapter.configuredPermissionLevel(id)).toBe('ask');
      await h.adapter.setSessionPermissionLevel(id, 'plan');
      expect(h.adapter.configuredPermissionLevel(id)).toBe('plan');
      expect(notify.mock.calls).toEqual([[id, 'plan', 'user']]);
      await h.adapter.closeSession(id);
    });

    it('does not persist a user level when the native change fails', async () => {
      const h = childHarness(childRow('ask'), { level: 'ask' });
      await h.adapter.resumeSession(id, { tabId });
      h.context.updateNextTurn.mockRejectedValueOnce(new Error('closed'));
      await expect(
        h.adapter.setSessionPermissionLevel(id, 'yolo'),
      ).rejects.toThrow();
      expect(h.ports.persistChildUserLevel).not.toHaveBeenCalled();
      await h.adapter.closeSession(id);
    });

    it.each(['default', 'acceptEdits', 'bypassPermissions'] as const)(
      'still refuses the SDK alias %s and stores nothing',
      async (alias) => {
        const h = childHarness(childRow('ask'), { level: 'ask' });
        await h.adapter.resumeSession(id, { tabId });
        await expect(
          h.adapter.setSessionPermissionLevel(id, alias),
        ).rejects.toMatchObject({
          code: 'unsupported',
        });
        expect(h.ports.persistChildUserLevel).not.toHaveBeenCalled();
        await h.adapter.closeSession(id);
      },
    );

    it('does not read a limit for a new session', async () => {
      const h = setup();
      h.ports.restoreChildLimit = jest.fn(async () => undefined);
      await h.adapter.startChatSession({ tabId });
      expect(h.ports.restoreChildLimit).not.toHaveBeenCalled();
      await h.adapter.closeSession(id);
    });
  });

  it('releases the resume lease on stop while billing is still pending', async () => {
    const h = setup();
    const release = jest.fn();
    h.ports.driver.admit = jest.fn(async () => ({ release }));
    let billingStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      billingStarted = resolve;
    });
    h.ports.resolveBilling = jest.fn(() => {
      billingStarted();
      return new Promise<never>(() => undefined);
    });
    const cancelled = expect(
      h.adapter.resumeSession(id, { tabId, prompt: 'cancel me' }),
    ).rejects.toMatchObject({ code: 'cancelled' });
    await started;
    await h.adapter.interruptSession(id, 'user-stop');
    await cancelled;
    // The host sees the open's signal aborted, so it can tell shutdown from failure.
    expect(h.ports.resolveBilling).toHaveBeenCalledWith(
      h.context,
      expect.anything(),
      expect.objectContaining({ aborted: true }),
    );
    expect(release).toHaveBeenCalledTimes(1);
    expect(h.context.close).toHaveBeenCalledTimes(1);
    expect(h.dispose).toHaveBeenCalledTimes(1);
    expect(h.context.startTurn).not.toHaveBeenCalled();

    h.ports.resolveBilling = setup().ports.resolveBilling;
    // The test scope was disposed on cancellation. Give the retry a fresh scope.
    h.ports.createScope = setup().ports.createScope;
    await h.adapter.resumeSession(id, { tabId });
    expect(h.ports.driver.admit).toHaveBeenCalledTimes(2);
    await h.adapter.closeSession(id);
  });

  it('rethrows an admission refusal unchanged and skips native context creation', async () => {
    const h = setup();
    const refusal = new Error('locked');
    h.ports.driver.admit = jest.fn(async () => {
      throw refusal;
    });
    await expect(h.adapter.resumeSession(id, { tabId })).rejects.toBe(refusal);
    expect(h.open).not.toHaveBeenCalled();
    expect(h.ports.metadata.save).not.toHaveBeenCalled();
  });

  it('releases an admitted lease when metadata persistence fails before publication', async () => {
    const h = setup();
    const release = jest.fn();
    h.ports.driver.admit = jest.fn(async () => ({ release }));
    h.ports.metadata.save = jest.fn(async () => {
      throw new Error('save failed');
    });
    await expect(h.adapter.startChatSession({ tabId })).rejects.toBeInstanceOf(
      CodexChatAdapterError,
    );
    expect(h.context.close).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
    await h.adapter.closeSession(id);
    expect(release).toHaveBeenCalledTimes(1);
  });
  it('does not persist usage after a checkpoint read fails', async () => {
    const h = setup();
    const persistUsage = jest.fn(async () => undefined);
    const stats = jest.fn();
    h.adapter.setResultStatsCallback(stats);
    h.ports.metadata.readUsage = jest
      .fn()
      .mockRejectedValue(new Error('read failed'));
    h.ports.metadata.persistUsage = persistUsage;

    const stream = await h.adapter.resumeSession(id, { tabId });
    for await (const event of stream) void event;

    expect(h.ports.metadata.readUsage).toHaveBeenCalledWith(id);
    expect(stats).toHaveBeenCalledTimes(1);
    expect(persistUsage).not.toHaveBeenCalled();
    expect(h.ports.logger.error).toHaveBeenCalledWith(
      '[CodexChatAdapter] Native usage checkpoint read failed.',
      expect.any(Error),
    );
    h.adapter.dispose();
  });

  it('persists usage when the checkpoint read succeeds', async () => {
    const h = setup();
    const persistUsage = jest.fn(async () => undefined);
    h.ports.metadata.readUsage = jest.fn(async () => ({
      checkpoint: undefined,
      messageCount: 0,
    }));
    h.ports.metadata.persistUsage = persistUsage;

    const stream = await h.adapter.resumeSession(id, { tabId });
    for await (const event of stream) void event;

    expect(persistUsage).toHaveBeenCalledWith(
      id,
      expect.objectContaining({ sessionId: id }),
      expect.objectContaining({ completedMs: expect.any(Number) }),
      { billingMode: 'subscription' },
    );
    h.adapter.dispose();
  });

  it('keeps each open session’s admitted reference across ownerless billing checks', async () => {
    const h = setup();
    const otherId = SessionId.from('33333333-3333-4333-8333-333333333333');
    const other = {
      ...identity,
      threadId: otherId,
      contextId: 'other',
      normalizedHome: '/other',
    };
    const ambient = 'ambient:0123456789abcdef';
    h.ports.profile = async (_config, resumeId) =>
      resumeId === id
        ? { profile, resume: identity, usageRef: 'profile-a' }
        : {
            profile: { ...profile, ...other },
            resume: other,
            usageRef: ambient,
          };
    const persistUsage = jest.fn(async () => undefined);
    h.ports.metadata.readUsage = async () => ({
      checkpoint: undefined,
      messageCount: 0,
    });
    h.ports.metadata.persistUsage = persistUsage;

    const first = await h.adapter.resumeSession(id, { tabId });
    h.open.mockResolvedValueOnce({
      ...h.context,
      identity: other,
      startTurn: jest.fn<
        ReturnType<CodexContext['startTurn']>,
        Parameters<CodexContext['startTurn']>
      >(async () => ({ threadId: otherId, turnId: 'turn', revision: 1 })),
      events: jest.fn<
        ReturnType<CodexContext['events']>,
        Parameters<CodexContext['events']>
      >(async function* () {
        yield { ...terminal, ...other };
      }),
    });
    const second = await h.adapter.resumeSession(otherId, { tabId: otherId });
    await Promise.all(
      [first, second].map(async (stream) => {
        for await (const event of stream) void event;
      }),
    );

    for (const [sessionId, accountRef] of [
      [id, 'profile-a'],
      [otherId, ambient],
    ]) {
      expect(persistUsage).toHaveBeenCalledWith(
        sessionId,
        expect.objectContaining({ sessionId }),
        expect.anything(),
        { billingMode: 'subscription', accountRef },
      );
    }
    h.adapter.dispose();
  });

  it.each(['api-key', 'unknown'] as const)(
    'refuses static %s billing without live admission',
    async (billingMode) => {
      const h = setup();
      h.ports.profile = jest.fn(async () => ({ profile, billingMode }));
      h.ports.resolveBilling = undefined;
      await expect(h.adapter.startChatSession({ tabId })).rejects.toMatchObject(
        { code: 'unavailable' },
      );
      expect(h.ports.metadata.save).not.toHaveBeenCalled();
      expect(h.context.startTurn).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['openai-codex', 'api-key'],
    ['codex-api', 'subscription'],
    ['codex-api', 'unknown'],
  ] as const)(
    'refuses %s on live %s before publishing',
    async (providerId, billingMode) => {
      const h = setup();
      const api = providerId === 'codex-api';
      Object.assign(h.context, {
        identity: {
          ...identity,
          providerId,
          ...(api && { apiTransport: 'env-key' }),
        },
      });
      h.ports.profile = jest.fn(async () =>
        api ? { profile: apiProfile, apiLaunch } : { profile },
      );
      h.ports.resolveBilling = jest.fn(async () => ({ billingMode }));
      await expect(h.adapter.startChatSession({ tabId })).rejects.toMatchObject(
        { code: 'unavailable' },
      );
      expect(h.context.close).toHaveBeenCalled();
      expect(h.ports.metadata.save).not.toHaveBeenCalled();
      expect(h.context.startTurn).not.toHaveBeenCalled();
    },
  );

  it.each([
    [profile, 'codex-api', 'env-key'],
    [apiProfile, 'openai-codex', undefined],
    [apiProfile, 'codex-api', undefined],
    [profile, 'openai-codex', 'env-key'],
  ] as const)(
    'refuses a displaced or legacy resume before spawn %#',
    async (selected, providerId, apiTransport) => {
      const h = setup();
      const releasePtahCredential = jest.fn();
      h.ports.profile = jest.fn(async () => ({
        profile: selected,
        resume: { ...identity, providerId, apiTransport },
        releasePtahCredential,
        ...(selected === apiProfile && { apiLaunch }),
      }));
      await expect(
        h.adapter.resumeSession(id, { tabId }),
      ).rejects.toMatchObject({
        code: 'identity-mismatch',
        message:
          'This thread was created under a different Codex provider or legacy login. Start a new thread to continue.',
      });
      expect(releasePtahCredential).toHaveBeenCalledTimes(1);
      expect(h.open).not.toHaveBeenCalled();
      expect(h.context.startTurn).not.toHaveBeenCalled();
    },
  );

  it('refuses API chat without host MCP isolation before opening a process', async () => {
    const h = setup();
    h.ports.profile = jest.fn(async () => ({
      profile: { ...apiProfile, disabledUserMcpServers: undefined },
      apiLaunch,
    }));
    await expect(h.adapter.startChatSession({ tabId })).rejects.toMatchObject({
      code: 'unavailable',
    });
    expect(h.open).not.toHaveBeenCalled();
  });

  it.each(['payer', 'home', 'generation', 'refusal'])(
    'blocks a changed %s at lazy submission',
    async (change) => {
      const h = setup();
      const stream = await h.adapter.startChatSession({ tabId });
      const sentinel = 'sentinel-admission-error';
      if (change === 'refusal')
        h.ports.resolveBilling = jest
          .fn()
          .mockRejectedValue(new Error(sentinel));
      if (change === 'payer')
        h.ports.resolveBilling = jest
          .fn()
          .mockResolvedValue({ billingMode: 'api-key' });
      if (change === 'home')
        Object.assign(h.context, {
          identity: { ...identity, normalizedHome: '/other' },
        });
      if (change === 'generation')
        Object.assign(h.context, {
          identity: { ...identity, processGeneration: 2 },
        });
      const consume = async () => {
        for await (const event of stream)
          expect(JSON.stringify(event)).not.toContain(sentinel);
      };
      await expect(consume()).rejects.toMatchObject({ code: 'unavailable' });
      expect(h.context.startTurn).not.toHaveBeenCalled();
      expect(h.context.close).toHaveBeenCalled();
      expect(
        jest.mocked(h.ports.logger.error).mock.calls.flat().map(String).join(),
      ).not.toContain(sentinel);
    },
  );

  it('preserves the final approval check for a host with native admission', async () => {
    const h = setup();
    const native = { ...profile, admitChatDispatch: async () => true };
    const guarded = h.adapter['guardDispatch'](h.context, identity, native);
    let current = true;
    const input = {
      text: 'fixture',
      checkBeforeDispatch: () => {
        if (!current) throw new Error('changed');
      },
    };
    await guarded.startTurn(input);
    const forwarded = h.context.startTurn.mock.calls[0][0] as typeof input;
    expect(forwarded.checkBeforeDispatch).not.toThrow();
    current = false;
    expect(forwarded.checkBeforeDispatch).toThrow();
    await guarded.steer(input, 'turn');
    await guarded.compact();
    expect(h.ports.resolveBilling).not.toHaveBeenCalled();
    await h.adapter.dispose();
  });

  it.each(['model', 'permission', 'generation'] as const)(
    'refuses the first guarded turn when %s changes during its final payer check',
    async (key) => {
      const h = setup();
      const entered = deferred<void>();
      const release = deferred<void>();
      const approved = {
        model: 'fixture',
        permission: 'ask',
        generation: 'current',
      };
      const live = { ...approved };
      h.ports.resolveBilling = jest
        .fn()
        .mockResolvedValueOnce({ billingMode: 'subscription' })
        .mockImplementationOnce(async () => {
          entered.resolve();
          await release.promise;
          return { billingMode: 'subscription' };
        });
      const start = h.adapter.startChatSession({
        tabId,
        checkBeforeDispatch: () => {
          if (approved[key] !== live[key]) throw new Error('Approval changed');
        },
      });
      await entered.promise;
      live[key] = 'changed';
      release.resolve();
      await expect(start).rejects.toMatchObject({ code: 'approval-changed' });
      expect(h.adapter.resolveLiveSessionId(tabId)).toBeUndefined();
      expect(h.adapter.resolveLiveSessionId(id)).toBeUndefined();
      const lease = await jest.mocked(h.ports.driver.admit).mock.results[0]
        .value;
      expect(lease.release).toHaveBeenCalledTimes(1);
      expect(h.context.startTurn).not.toHaveBeenCalled();
      expect(h.context.close).toHaveBeenCalled();
      // The rejected first turn must not leave a busy tab or driver claim.
      const scope = container.createChildContainer();
      scope.register(CODEX_RUNTIME_TOKENS.Runtime, {
        useValue: { open: h.open },
      });
      h.ports.createScope = () => ({
        container: scope,
        dispose: async () => scope.dispose(),
      });
      h.ports.resolveBilling = jest.fn(async () => ({
        billingMode: 'subscription' as const,
      }));
      const retry = await h.adapter.startChatSession({ tabId });
      for await (const event of retry) void event;
      expect(h.context.startTurn).toHaveBeenCalledTimes(1);
      await h.adapter.dispose();
    },
  );

  it.each(['model', 'permission', 'generation'] as const)(
    'rejects a guarded idle send when %s changes during payer verification',
    async (key) => {
      const h = setup();
      const first = await h.adapter.startChatSession({ tabId });
      for await (const event of first) void event;
      h.context.startTurn.mockClear();
      const entered = deferred<void>();
      const release = deferred<void>();
      const approved = {
        model: 'fixture',
        permission: 'ask',
        generation: 'current',
      };
      const live = { ...approved };
      h.ports.resolveBilling = jest.fn(async () => {
        entered.resolve();
        await release.promise;
        return { billingMode: 'subscription' as const };
      });
      const send = h.adapter.sendMessageToSession(id, 'instruction', {
        admission: 'require-idle',
        origin: { kind: 'peer', from: 'parent' },
        checkBeforeDispatch: () => {
          if (approved[key] !== live[key]) throw new Error('Approval changed');
        },
      });
      await entered.promise;
      live[key] = 'changed';
      release.resolve();
      await expect(send).rejects.toMatchObject({
        code: 'approval-changed',
        cause: new Error('Approval changed'),
      });
      expect(h.context.startTurn).not.toHaveBeenCalled();
      await h.adapter.dispose();
    },
  );

  it('persists usage with the API-key owner resolved at open (issue #1583)', async () => {
    const h = setup();
    const persistUsage = jest.fn(async () => undefined);
    const ownerKey = 'openai-codex#unknown:0123456789abcdef';
    const apiIdentity = {
      ...identity,
      providerId: 'codex-api',
      apiTransport: 'env-key' as const,
    };
    Object.assign(h.context, { identity: apiIdentity });
    h.ports.profile = jest.fn(async () => ({
      profile: apiProfile,
      apiLaunch,
      resume: apiIdentity,
      threadLimits: { autoCompactTokens: 127_500 },
    }));
    h.ports.resolveBilling = jest.fn(async () => ({
      billingMode: 'api-key' as const,
      ownerKey,
    }));
    h.ports.metadata.readUsage = jest.fn(async () => ({
      checkpoint: undefined,
      messageCount: 0,
    }));
    h.ports.metadata.persistUsage = persistUsage;

    const stream = await h.adapter.resumeSession(id, { tabId });
    for await (const event of stream) void event;

    expect(h.open).toHaveBeenCalledWith(
      apiProfile,
      apiIdentity,
      undefined,
      apiLaunch.selection,
      expect.objectContaining({
        apiCredential: apiLaunch.apiCredential,
        threadLimits: { autoCompactTokens: 127_500 },
      }),
    );
    expect(apiLaunch.apiCredential.materializeEnv).not.toHaveBeenCalled();
    expect(persistUsage).toHaveBeenCalledWith(
      id,
      expect.objectContaining({ sessionId: id }),
      expect.anything(),
      { billingMode: 'api-key', ownerKey },
    );
    h.adapter.dispose();
  });

  it('resolves the runtime token directly when the host omits runtime resolution', async () => {
    const h = setup();
    try {
      await h.adapter.startChatSession({ tabId });
      expect(h.open).toHaveBeenCalledTimes(1);
    } finally {
      h.adapter.dispose();
    }
  });

  it('prefers the host runtime port over the runtime token', async () => {
    const resolveRuntime = jest.fn(
      (scope: DependencyContainer, _consumer: 'chat' | 'gateway') =>
        scope.resolve<CodexRuntime>(CODEX_RUNTIME_TOKENS.Runtime),
    );
    const h = setup(resolveRuntime);
    try {
      await h.adapter.startChatSession({ tabId });
      expect(resolveRuntime).toHaveBeenCalledWith(expect.anything(), 'chat');
      expect(h.open).toHaveBeenCalledTimes(1);
    } finally {
      h.adapter.dispose();
    }
  });

  it('maps the typed resume profile error to the adapter code', async () => {
    const h = setup();
    const cause = new CodexResumeProfileChangedError();
    h.open.mockRejectedValueOnce(cause);

    await expect(h.adapter.resumeSession(id, { tabId })).rejects.toMatchObject({
      code: 'resume-profile-changed',
      cause,
    });
  });

  describe('desktop grant spawn refusal', () => {
    const refusal = Object.assign(new Error('A desktop grant is active.'), {
      code: 'DESKTOP_GRANT_ACTIVE',
    });
    let unbind: () => void;
    beforeEach(() => {
      unbind = bindCodexSpawnGate(() => {
        throw refusal;
      });
    });
    afterEach(() => unbind());

    it.each(['start', 'resume'] as const)(
      'passes a refusal of the %s open unchanged',
      async (kind) => {
        const h = setup();
        h.open.mockImplementationOnce(async () => {
          assertCodexSpawnAllowed();
          return h.context;
        });
        const opened =
          kind === 'start'
            ? h.adapter.startChatSession({ tabId })
            : h.adapter.resumeSession(id, { tabId });
        await expect(opened).rejects.toBe(refusal);
        expect(h.context.startTurn).not.toHaveBeenCalled();
        expect(h.dispose).toHaveBeenCalledTimes(1);
      },
    );

    it('passes a refusal of the billing check unchanged', async () => {
      const h = setup();
      h.ports.resolveBilling = jest.fn(async () => {
        assertCodexSpawnAllowed();
        return { billingMode: 'subscription' as const };
      });
      await expect(h.adapter.resumeSession(id, { tabId })).rejects.toBe(
        refusal,
      );
      expect(h.context.startTurn).not.toHaveBeenCalled();
      expect(h.context.close).toHaveBeenCalledTimes(1);
    });

    it('passes a refusal of the lazy dispatch check unchanged and keeps the session', async () => {
      const h = setup();
      const stream = await h.adapter.startChatSession({ tabId });
      h.ports.resolveBilling = jest.fn(async () => {
        assertCodexSpawnAllowed();
        return { billingMode: 'subscription' as const };
      });
      const notices: string[] = [];
      const consume = async () => {
        for await (const event of stream)
          if (event.eventType === 'text_delta') notices.push(event.delta);
      };
      await expect(consume()).rejects.toBe(refusal);
      expect(h.context.startTurn).not.toHaveBeenCalled();
      // Nothing ran, so the session stays open and no runtime failure is logged.
      expect(h.context.close).not.toHaveBeenCalled();
      expect(notices.join('')).toContain(refusal.message);
      expect(
        jest.mocked(h.ports.logger.error).mock.calls.flat().map(String).join(),
      ).not.toContain('runtime-failed: turn');
    });

    it('passes a refusal through safe() unchanged', async () => {
      const h = setup();
      await h.adapter.startChatSession({ tabId });
      h.context.listModels.mockImplementationOnce(async () => {
        assertCodexSpawnAllowed();
        return [];
      });
      await expect(h.adapter.listSessionModels(id)).rejects.toBe(refusal);
      await h.adapter.closeSession(id);
    });

    /** A running turn, so a steer goes to the live turn. */
    async function busySession() {
      const h = setup();
      const release = deferred<void>();
      h.context.events.mockImplementation(() =>
        (async function* () {
          yield {
            ...identity,
            turnId: 'turn',
            sequence: 1,
            type: 'textDelta' as const,
            itemId: 'item',
            delta: 'working',
          };
          await release.promise;
          yield terminal;
        })(),
      );
      const stream = await h.adapter.startChatSession({ tabId });
      const iterator = stream[Symbol.asyncIterator]();
      await iterator.next();
      const finish = async () => {
        release.resolve();
        await iterator.return?.();
        await new Promise<void>((resolve) => setImmediate(resolve));
        await h.adapter.dispose();
      };
      return { h, finish };
    }

    it('keeps a refused queued follow-up queued and never marks it delivered', async () => {
      const { h, finish } = await busySession();
      await h.adapter.sendMessageToSession(id, 'steer me', {
        clientMessageId: 'steer-refused',
        queueIntent: 'next-turn',
      });
      h.context.steer.mockImplementationOnce(async () => {
        assertCodexSpawnAllowed();
        throw new Error('unreachable');
      });
      await expect(
        h.adapter.steerQueuedFollowUp(id, 'steer-refused'),
      ).rejects.toBe(refusal);
      expect(h.adapter.listQueuedFollowUps(id)).toEqual([
        expect.objectContaining({
          clientMessageId: 'steer-refused',
          content: 'steer me',
        }),
      ]);
      expect(h.ports.logger.warn).not.toHaveBeenCalledWith(
        expect.stringContaining('Steer outcome uncertain'),
        expect.anything(),
      );
      await finish();
    });

    it('passes a refusal of an answer delivery unchanged', async () => {
      const h = setup();
      let answerHandler:
        ((answer: CodexUserInputAnswer) => Promise<void>) | undefined;
      h.setUserInputAnswerHandler.mockImplementation((handler) => {
        answerHandler = handler;
      });
      const release = deferred<void>();
      h.context.events.mockImplementationOnce(() =>
        (async function* () {
          yield {
            ...identity,
            turnId: 'turn',
            sequence: 1,
            type: 'textDelta' as const,
            itemId: 'item',
            delta: 'waiting',
          };
          await release.promise;
          yield terminal;
        })(),
      );
      h.context.steer.mockImplementationOnce(async () => {
        assertCodexSpawnAllowed();
        throw new Error('unreachable');
      });
      const stream = await h.adapter.startChatSession({ tabId });
      const iterator = stream[Symbol.asyncIterator]();
      await iterator.next();
      await expect(
        answerHandler?.({
          threadId: id,
          turnId: 'turn',
          itemId: 'q-refused',
          text: 'answer',
        }),
      ).rejects.toBe(refusal);
      expect(
        jest.mocked(h.ports.logger.error).mock.calls.flat().map(String).join(),
      ).not.toContain('runtime-failed: steer');
      release.resolve();
      while (!(await iterator.next()).done) {
        /* Drain the terminal event. */
      }
      await h.adapter.closeSession(id);
    });
  });

  it('sends the first chat message as a native skill input', async () => {
    const h = setup();
    const skill = {
      type: 'skill',
      name: 'orchestration',
      path: '/skills/orchestration/SKILL.md',
    } as const;
    h.resolveSkillCommand.mockResolvedValueOnce(skill);
    const prompt = '/orchestration plan this task';
    const stream = await h.adapter.startChatSession({ tabId, prompt });
    for await (const event of stream) void event;
    expect(h.resolveSkillCommand).toHaveBeenCalledWith(prompt);
    expect(h.context.startTurn).toHaveBeenCalledWith(
      expect.objectContaining({ text: prompt, skill }),
    );
    await h.adapter.dispose();
  });

  it('forwards a trailing reminder block unchanged', async () => {
    const h = setup();
    const prompt = 'more\n\n<system-reminder>\nSpeak.\n</system-reminder>';
    const stream = await h.adapter.startChatSession({ tabId, prompt });
    for await (const event of stream) void event;
    expect(h.context.startTurn).toHaveBeenCalledWith(
      expect.objectContaining({ text: prompt }),
    );
    await h.adapter.dispose();
  });

  it('applies turn preparation only after a follow-up skill is resolved', async () => {
    const h = setup();
    await h.adapter.startChatSession({ tabId });
    const command = '/orchestration';
    const skill = {
      type: 'skill',
      name: 'orchestration',
      path: '/skills/orchestration/SKILL.md',
    } as const;
    const beforeSend = jest.fn(async () => {
      expect(h.resolveSkillCommand).toHaveBeenLastCalledWith(command);
      expect(h.context.startTurn).not.toHaveBeenCalled();
    });

    await expect(
      h.adapter.invokeSkillCommand(id, command, undefined, beforeSend),
    ).resolves.toBe(false);
    expect(beforeSend).not.toHaveBeenCalled();

    h.resolveSkillCommand.mockResolvedValueOnce(skill);
    await expect(
      h.adapter.invokeSkillCommand(id, command, undefined, beforeSend),
    ).resolves.toBe(true);
    expect(beforeSend).toHaveBeenCalledTimes(1);
    expect(h.context.startTurn).toHaveBeenCalledWith(
      expect.objectContaining({ skill }),
    );
    await h.adapter.dispose();
  });

  it('refuses a first-message built-in even if a skill has the same name', async () => {
    const h = setup();
    h.resolveSkillCommand.mockResolvedValue({
      type: 'skill',
      name: 'review',
      path: '/skills/review/SKILL.md',
    });
    await expect(
      h.adapter.startChatSession({ tabId, prompt: '/REVIEW' }),
    ).rejects.toMatchObject({
      code: 'unsupported-command',
      command: 'REVIEW',
    });
    expect(h.resolveSkillCommand).not.toHaveBeenCalled();
    expect(h.context.startTurn).not.toHaveBeenCalled();
    await h.adapter.dispose();
  });

  it('passes files and images when resuming an already open thread', async () => {
    const h = setup();
    await h.adapter.startChatSession({ tabId });

    const stream = await h.adapter.resumeSession(id, {
      prompt: '',
      files: ['src/main.ts'],
      images: [{ data: 'aGVsbG8=', mediaType: 'image/png' }],
    });
    for await (const event of stream) void event;

    expect(h.context.startTurn).toHaveBeenCalledTimes(1);
    expect(h.context.startTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        text: '',
        attachments: [
          { type: 'file', path: 'src/main.ts' },
          { type: 'image', data: 'aGVsbG8=', mediaType: 'image/png' },
        ],
      }),
    );
    await h.adapter.dispose();
  });
  it('accepts additional peer origin fields like the Claude adapter', async () => {
    const h = setup();
    const first = await h.adapter.startChatSession({ tabId });
    for await (const event of first) void event;
    const origin = {
      kind: 'peer' as const,
      from: 'ptah-agent:lane-a',
      name: 'Codex lane',
      sentAt: '2026-10-31T00:00:00.000Z',
    };

    await h.adapter.sendMessageToSession(id, 'peer message', { origin });

    expect(h.context.startTurn).toHaveBeenLastCalledWith(
      expect.objectContaining({
        text: 'peer message',
        attachments: [],
      }),
    );
    await h.adapter.dispose();
  });

  it.each(['failed', 'interrupted'] as const)(
    'does not count a %s native turn',
    async (status) => {
      const h = setup();
      h.context.events.mockImplementation(() =>
        (async function* () {
          yield { ...terminal, status };
        })(),
      );
      const stream = await h.adapter.startChatSession({
        tabId,
        prompt: 'hello',
      });
      const iterator = stream[Symbol.asyncIterator]();
      if (status === 'failed') {
        expect((await iterator.next()).value).toMatchObject({
          eventType: 'message_start',
          role: 'assistant',
          source: 'complete',
        });
        expect((await iterator.next()).value).toMatchObject({
          eventType: 'text_delta',
          delta: 'Codex reported a runtime error.',
        });
      }
      expect((await iterator.next()).value).toMatchObject({
        eventType: 'turn_state',
        phase: status === 'failed' ? 'failed' : 'idle',
      });
      await expect(iterator.next()).rejects.toMatchObject({
        code: status === 'failed' ? 'runtime-failed' : 'cancelled',
      });
      expect(h.ports.metadata.completedTurn).not.toHaveBeenCalled();
      await h.adapter.dispose();
    },
  );

  it('accepts a follow-up client id, echoes it once and consumes it without forwarding it', async () => {
    const h = setup();
    const events: FlatStreamEventUnion[] = [];
    let finishPublish: () => void = () => undefined;
    const published = new Promise<void>((resolve) => {
      finishPublish = resolve;
    });
    jest.mocked(h.ports.publish).mockImplementation(async (_id, stream) => {
      try {
        for await (const event of stream) events.push(event);
      } finally {
        finishPublish();
      }
    });
    const first = await h.adapter.startChatSession({ tabId });
    for await (const event of first) void event;
    await h.adapter.sendMessageToSession(id, 'follow-up', {
      clientMessageId: 'prompt-2',
      files: [],
      images: [],
    });
    await published;
    expect(
      events.filter(
        (event) => event.eventType === 'message_start' && event.role === 'user',
      ),
    ).toEqual([
      expect.objectContaining({ clientMessageId: 'prompt-2', sessionId: id }),
    ]);
    expect(
      events.filter(
        (event) =>
          event.eventType === 'turn_state' && event.consumedClientMessageId,
      ),
    ).toEqual([
      expect.objectContaining({
        consumedClientMessageId: 'prompt-2',
        phase: 'idle',
      }),
    ]);
    expect(h.context.startTurn).toHaveBeenLastCalledWith(
      expect.objectContaining({
        text: 'follow-up',
        attachments: [],
      }),
    );
    expect(
      jest.mocked(h.context.startTurn).mock.lastCall?.[0],
    ).not.toHaveProperty('clientMessageId');
    await h.adapter.dispose();
  });

  it('renders a delivered lane message as a peer message in native Codex chat', async () => {
    const h = setup();
    const events: FlatStreamEventUnion[] = [];
    let finishPublish: () => void = () => undefined;
    const published = new Promise<void>((resolve) => {
      finishPublish = resolve;
    });
    jest.mocked(h.ports.publish).mockImplementation(async (_id, stream) => {
      try {
        for await (const event of stream) events.push(event);
      } finally {
        finishPublish();
      }
    });
    const first = await h.adapter.startChatSession({ tabId });
    for await (const event of first) void event;
    const message = '<agent-lane-completed>Delivered</agent-lane-completed>';
    await h.adapter.sendMessageToSession(id, message, {
      origin: { kind: 'peer', from: 'ptah-agent:lane-a', name: 'Codex lane' },
    });
    await published;
    expect(events.slice(0, 3)).toEqual([
      expect.objectContaining({
        eventType: 'message_start',
        role: 'user',
        sessionId: id,
        inboundPeer: { label: 'Codex lane' },
      }),
      expect.objectContaining({ eventType: 'text_delta', delta: message }),
      expect.objectContaining({ eventType: 'message_complete' }),
    ]);
    expect(h.context.startTurn).toHaveBeenLastCalledWith(
      expect.objectContaining({
        text: message,
        attachments: [],
      }),
    );
    await h.adapter.dispose();
  });
  it('queues a peer message during an active turn and renders its peer row on the next turn', async () => {
    const h = setup();
    const release = deferred<void>();
    const events: FlatStreamEventUnion[] = [];
    let subscriptions = 0;
    h.context.events.mockImplementation(() => {
      subscriptions++;
      return (async function* () {
        if (subscriptions === 1) {
          yield {
            ...identity,
            turnId: 'turn',
            sequence: 1,
            type: 'textDelta' as const,
            itemId: 'item',
            delta: 'working',
          };
          await release.promise;
        }
        yield terminal;
      })();
    });
    jest.mocked(h.ports.publish).mockImplementation(async (_id, stream) => {
      for await (const event of stream) events.push(event);
    });
    const stream = await h.adapter.startChatSession({ tabId, prompt: 'first' });
    const iterator = stream[Symbol.asyncIterator]();
    await iterator.next();
    const send = h.adapter.sendMessageToSession(id, 'completion', {
      origin: { kind: 'peer', from: 'ptah-agent:lane-a', name: 'Codex lane' },
    });
    expect(h.context.startTurn).toHaveBeenCalledTimes(1);
    release.resolve();
    while (!(await iterator.next()).done) {
      /* Drain the active turn. */
    }
    await send;
    await waitFor(() => h.context.startTurn.mock.calls.length === 2);
    await waitFor(() =>
      events.some((event) => event.eventType === 'message_start'),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        eventType: 'message_start',
        source: 'complete',
        role: 'user',
        inboundPeer: { label: 'Codex lane' },
      }),
    );
    expect(h.context.startTurn.mock.calls[1]?.[0]).toMatchObject({
      text: 'completion',
    });
    await h.adapter.dispose();
  });

  it('starts two queued peer messages in FIFO order', async () => {
    const h = setup();
    const release = deferred<void>();
    let subscriptions = 0;
    h.context.events.mockImplementation(() => {
      subscriptions++;
      return (async function* () {
        if (subscriptions === 1) {
          yield {
            ...identity,
            turnId: 'turn',
            sequence: 1,
            type: 'textDelta' as const,
            itemId: 'item',
            delta: 'working',
          };
          await release.promise;
        }
        yield terminal;
      })();
    });
    const stream = await h.adapter.startChatSession({ tabId });
    const iterator = stream[Symbol.asyncIterator]();
    await iterator.next();
    const first = h.adapter.sendMessageToSession(id, 'report', {
      origin: { kind: 'peer', from: 'ptah-agent:lane-a', name: 'Codex lane' },
    });
    const second = h.adapter.sendMessageToSession(id, 'completion', {
      origin: { kind: 'peer', from: 'ptah-agent:lane-a', name: 'Codex lane' },
    });
    release.resolve();
    while (!(await iterator.next()).done) {
      /* Drain the active turn. */
    }
    await Promise.all([first, second]);
    await waitFor(() => h.context.startTurn.mock.calls.length === 3);
    expect(h.context.startTurn.mock.calls.map(([input]) => input.text)).toEqual(
      ['', 'report', 'completion'],
    );
    await h.adapter.dispose();
  });

  it('refuses require-idle peers while a turn runs or another peer is queued', async () => {
    const h = setup();
    const release = deferred<void>();
    h.context.events.mockImplementation(() =>
      (async function* () {
        yield {
          ...identity,
          turnId: 'turn',
          sequence: 1,
          type: 'textDelta' as const,
          itemId: 'item',
          delta: 'working',
        };
        await release.promise;
        yield terminal;
      })(),
    );
    const stream = await h.adapter.startChatSession({ tabId });
    const iterator = stream[Symbol.asyncIterator]();
    await iterator.next();
    const origin = { kind: 'peer' as const, from: 'ptah-agent:lane-a' };
    const runningRefusal = h.adapter.sendMessageToSession(id, 'idle-only', {
      origin,
      admission: 'require-idle',
    });
    await expect(runningRefusal).rejects.toBeInstanceOf(
      SessionAdmissionRefusedError,
    );
    await expect(runningRefusal).rejects.toMatchObject({ reason: 'busy' });
    const queued = h.adapter.sendMessageToSession(id, 'queued', { origin });
    const queuedRefusal = h.adapter.sendMessageToSession(
      id,
      'idle-only-again',
      {
        origin,
        admission: 'require-idle',
      },
    );
    await expect(queuedRefusal).rejects.toBeInstanceOf(
      SessionAdmissionRefusedError,
    );
    await expect(queuedRefusal).rejects.toMatchObject({ reason: 'busy' });
    expect(h.context.startTurn).toHaveBeenCalledTimes(1);
    release.resolve();
    while (!(await iterator.next()).done) {
      /* Drain the active turn. */
    }
    await queued;
    expect(h.context.startTurn.mock.calls.map(([input]) => input.text)).toEqual(
      ['', 'queued'],
    );
    await h.adapter.dispose();
  });

  it('refuses require-idle peers when an idle session already has a peer turn reserved', async () => {
    const h = setup();
    const stream = await h.adapter.startChatSession({ tabId });
    for await (const event of stream) void event;
    const origin = { kind: 'peer' as const, from: 'ptah-agent:lane-a' };
    const reserved = h.adapter.sendMessageToSession(id, 'reserved', { origin });
    const refusal = h.adapter.sendMessageToSession(id, 'idle-only', {
      origin,
      admission: 'require-idle',
    });
    await expect(refusal).rejects.toBeInstanceOf(SessionAdmissionRefusedError);
    await expect(refusal).rejects.toMatchObject({ reason: 'busy' });
    await reserved;
    expect(h.context.startTurn.mock.calls.map(([input]) => input.text)).toEqual(
      ['', 'reserved'],
    );
    await h.adapter.dispose();
  });

  it('refuses require-idle messages for a closed session with session-ended', async () => {
    const h = setup();
    const stream = await h.adapter.startChatSession({ tabId });
    for await (const event of stream) void event;
    await h.adapter.closeSession(id);
    const origin = { kind: 'peer' as const, from: 'ptah-agent:lane-a' };
    const peerSend = h.adapter.sendMessageToSession(id, 'late', {
      origin,
      admission: 'require-idle',
    });
    await expect(peerSend).rejects.toBeInstanceOf(SessionAdmissionRefusedError);
    await expect(peerSend).rejects.toMatchObject({ reason: 'session-ended' });
    const directSend = h.adapter.sendMessageToSession(id, 'late', {
      admission: 'require-idle',
    });
    await expect(directSend).rejects.toBeInstanceOf(
      SessionAdmissionRefusedError,
    );
    await expect(directSend).rejects.toMatchObject({ reason: 'session-ended' });
  });

  it('refuses a require-idle peer while a session is closing', async () => {
    const h = setup();
    const stream = await h.adapter.startChatSession({ tabId });
    for await (const event of stream) void event;
    const release = deferred<void>();
    h.context.close.mockImplementation(async () => release.promise);
    const closing = h.adapter.closeSession(id);
    const send = h.adapter.sendMessageToSession(id, 'late', {
      origin: { kind: 'peer', from: 'ptah-agent:lane-a' },
      admission: 'require-idle',
    });
    await expect(send).rejects.toBeInstanceOf(SessionAdmissionRefusedError);
    await expect(send).rejects.toMatchObject({ reason: 'session-ended' });
    release.resolve();
    await closing;
  });

  it('refuses a require-idle non-peer while a turn runs', async () => {
    const h = setup();
    const release = deferred<void>();
    h.context.events.mockImplementation(() =>
      (async function* () {
        yield {
          ...identity,
          turnId: 'turn',
          sequence: 1,
          type: 'textDelta' as const,
          itemId: 'item',
          delta: 'working',
        };
        await release.promise;
        yield terminal;
      })(),
    );
    const stream = await h.adapter.startChatSession({ tabId });
    const iterator = stream[Symbol.asyncIterator]();
    await iterator.next();
    const send = h.adapter.sendMessageToSession(id, 'idle-only', {
      admission: 'require-idle',
    });
    await expect(send).rejects.toBeInstanceOf(SessionAdmissionRefusedError);
    await expect(send).rejects.toMatchObject({ reason: 'busy' });
    release.resolve();
    while (!(await iterator.next()).done) {
      /* Drain the active turn. */
    }
    await h.adapter.dispose();
  });

  it('rejects and logs a queued peer message when its session closes', async () => {
    const h = setup();
    const release = deferred<void>();
    h.context.events.mockImplementation(() =>
      (async function* () {
        yield {
          ...identity,
          turnId: 'turn',
          sequence: 1,
          type: 'textDelta' as const,
          itemId: 'item',
          delta: 'working',
        };
        await release.promise;
        yield terminal;
      })(),
    );
    const stream = await h.adapter.startChatSession({ tabId });
    const iterator = stream[Symbol.asyncIterator]();
    await iterator.next();
    const send = h.adapter.sendMessageToSession(id, 'completion', {
      origin: { kind: 'peer', from: 'ptah-agent:lane-a' },
    });
    const rejected = expect(send).rejects.toMatchObject({
      code: 'unavailable',
      operation: 'peerMessage',
    });
    await h.adapter.closeSession(id);
    await rejected;
    expect(h.ports.logger.error).toHaveBeenCalledWith(
      '[CodexChatAdapter] Queued peer message rejected: session unavailable.',
      expect.objectContaining({ code: 'unavailable' }),
    );
    release.resolve();
    await iterator.return?.();
  });

  it('refuses a peer message with a coded error when the queue is full', async () => {
    const h = setup();
    const release = deferred<void>();
    h.context.events.mockImplementation(() =>
      (async function* () {
        yield {
          ...identity,
          turnId: 'turn',
          sequence: 1,
          type: 'textDelta' as const,
          itemId: 'item',
          delta: 'working',
        };
        await release.promise;
        yield terminal;
      })(),
    );
    const stream = await h.adapter.startChatSession({ tabId });
    const iterator = stream[Symbol.asyncIterator]();
    await iterator.next();
    const sends = Array.from({ length: 32 }, (_, index) =>
      h.adapter.sendMessageToSession(id, `peer-${index}`, {
        origin: { kind: 'peer', from: 'ptah-agent:lane-a' },
      }),
    );
    const outcomes = Promise.allSettled(sends);
    await expect(
      h.adapter.sendMessageToSession(id, 'overflow', {
        origin: { kind: 'peer', from: 'ptah-agent:lane-a' },
      }),
    ).rejects.toMatchObject({ code: 'busy', operation: 'peerQueueFull' });
    const idleOnly = h.adapter.sendMessageToSession(id, 'overflow-idle-only', {
      origin: { kind: 'peer', from: 'ptah-agent:lane-a' },
      admission: 'require-idle',
    });
    await expect(idleOnly).rejects.toBeInstanceOf(SessionAdmissionRefusedError);
    await expect(idleOnly).rejects.toMatchObject({ reason: 'busy' });
    await h.adapter.closeSession(id);
    expect(
      (await outcomes).every(
        (outcome) =>
          outcome.status === 'rejected' &&
          outcome.reason instanceof CodexChatAdapterError &&
          outcome.reason.code === 'unavailable',
      ),
    ).toBe(true);
    release.resolve();
    await iterator.return?.();
  });
  it('admits a live follow-up before its native event stream ends', async () => {
    const h = setup();
    const first = await h.adapter.startChatSession({ tabId });
    for await (const event of first) void event;
    const release = deferred<void>();
    let publisherFinished = false;
    let finishPublish: () => void = () => undefined;
    const published = new Promise<void>((resolve) => {
      finishPublish = resolve;
    });
    h.context.events.mockImplementation(() =>
      (async function* () {
        await release.promise;
        yield terminal;
      })(),
    );
    jest.mocked(h.ports.publish).mockImplementation(async (_id, stream) => {
      try {
        for await (const event of stream) void event;
      } finally {
        publisherFinished = true;
        finishPublish();
      }
    });

    const send = h.adapter.sendMessageToSession(id, 'follow-up');
    const tick = new Promise<'held'>((resolve) =>
      setImmediate(() => resolve('held')),
    );
    const outcome = await Promise.race([
      send.then(
        () => 'admitted' as const,
        () => 'rejected' as const,
      ),
      tick,
    ]);
    try {
      expect(h.context.startTurn).toHaveBeenCalledTimes(2);
      expect(publisherFinished).toBe(false);
      expect(h.adapter.canSendFollowUp(id)).toBe(false);
    } finally {
      release.resolve();
      await published;
      await send.catch(() => undefined);
      await tick;
      await h.adapter.dispose();
    }
    expect(outcome).toBe('admitted');
  });

  it('settles a turn/start refusal after the broadcaster publishes its notice', async () => {
    const h = setup();
    const first = await h.adapter.startChatSession({ tabId });
    for await (const event of first) void event;
    h.context.startTurn.mockRejectedValueOnce(new Error('admission refused'));
    const notices: string[] = [];
    jest.mocked(h.ports.publish).mockImplementation(async (_id, stream) => {
      try {
        for await (const event of stream) {
          if (event.eventType === 'text_delta') notices.push(event.delta);
        }
      } catch {
        // The host broadcaster already published the failure notice.
      }
    });

    await expect(
      h.adapter.sendMessageToSession(id, 'follow-up'),
    ).resolves.toBeUndefined();
    expect(notices).toEqual(['Codex reported a runtime error.']);
    await h.adapter.dispose();
  });

  it('shows why a too-large turn is refused and keeps the session open', async () => {
    const h = setup();
    const first = await h.adapter.startChatSession({ tabId });
    for await (const event of first) void event;
    h.context.startTurn.mockRejectedValueOnce(
      new CodexTurnTooLargeError('images', 24 * 1024 * 1024),
    );
    const notices: string[] = [];
    const messageIds: string[] = [];
    const deltaIds: string[] = [];
    jest.mocked(h.ports.publish).mockImplementation(async (_id, stream) => {
      try {
        for await (const event of stream) {
          if (event.eventType === 'text_delta') {
            notices.push(event.delta);
            deltaIds.push(event.messageId);
          }
          if (event.eventType === 'message_start')
            messageIds.push(event.messageId);
        }
      } catch {
        // The host broadcaster already published the notice.
      }
    });

    await expect(
      h.adapter.sendMessageToSession(id, 'follow-up'),
    ).resolves.toBeUndefined();
    expect(notices).toEqual([
      expect.stringContaining('attached images are too large'),
    ]);
    expect(h.adapter.isSessionActive(id)).toBe(true);
    // A second refusal in the same session is a new message, not the first again.
    h.context.startTurn.mockRejectedValueOnce(
      new CodexTurnTooLargeError('images', 24 * 1024 * 1024),
    );
    await h.adapter.sendMessageToSession(id, 'follow-up');
    expect(messageIds).toHaveLength(2);
    expect(new Set(messageIds).size).toBe(2);
    expect(deltaIds).toEqual(messageIds);
    // A restored transcript may already contain the previous host's first refusal.
    expect(messageIds).not.toContain(`codex-error:${id}:start-1`);
    for (const messageId of messageIds) {
      expect(messageId).toMatch(
        /:start-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    }
    await h.adapter.dispose();
  });

  it('rejects a too-large peer message that the broadcaster already reported', async () => {
    const h = setup();
    const first = await h.adapter.startChatSession({ tabId });
    for await (const event of first) void event;
    const refusal = new CodexTurnTooLargeError('images', 24 * 1024 * 1024);
    h.context.startTurn.mockRejectedValueOnce(refusal);
    jest.mocked(h.ports.publish).mockImplementation(async (_id, stream) => {
      try {
        for await (const event of stream) void event;
      } catch {
        // The host broadcaster already published the notice.
      }
    });

    // The peer got no turn, so its sender must not read this as delivered.
    await expect(
      h.adapter.sendMessageToSession(id, 'peer text', {
        origin: { kind: 'peer', from: 'ptah-agent:lane-a', name: 'Codex lane' },
      }),
    ).rejects.toThrow();
    expect(h.adapter.isSessionActive(id)).toBe(true);
    await h.adapter.dispose();
  });

  it('logs a publisher rejection after admission without rejecting the send', async () => {
    const h = setup();
    const first = await h.adapter.startChatSession({ tabId });
    for await (const event of first) void event;
    const release = deferred<void>();
    let finishPublish: () => void = () => undefined;
    const published = new Promise<void>((resolve) => {
      finishPublish = resolve;
    });
    h.context.events.mockImplementation(() =>
      (async function* () {
        await release.promise;
        yield {
          ...identity,
          turnId: 'turn',
          sequence: 1,
          type: 'textDelta' as const,
          itemId: 'item',
          delta: 'partial',
        };
        throw new Error('stream lost');
      })(),
    );
    jest.mocked(h.ports.publish).mockImplementation(async (_id, stream) => {
      try {
        for await (const event of stream) void event;
      } finally {
        finishPublish();
      }
    });

    const send = h.adapter.sendMessageToSession(id, 'follow-up');
    const tick = new Promise<'held'>((resolve) =>
      setImmediate(() => resolve('held')),
    );
    const outcome = await Promise.race([
      send.then(
        () => 'admitted' as const,
        () => 'rejected' as const,
      ),
      tick,
    ]);
    try {
      expect(outcome).toBe('admitted');
    } finally {
      release.resolve();
      await published;
      await Promise.resolve();
      await send.catch(() => undefined);
      await tick;
      await h.adapter.dispose();
      expect(h.ports.logger.error).toHaveBeenCalledWith(
        '[CodexChatAdapter] Follow-up publisher failed after admission.',
        expect.any(Error),
      );
    }
  });

  it('accepts Claude-compatible unused follow-up options', async () => {
    const h = setup();
    const first = await h.adapter.startChatSession({ tabId });
    for await (const event of first) void event;
    await h.adapter.sendMessageToSession(id, 'text', { model: 'gpt' });
    expect(h.context.startTurn).toHaveBeenLastCalledWith(
      expect.objectContaining({
        text: 'text',
        attachments: [],
      }),
    );
    await h.adapter.dispose();
  });

  it('logs an invalid client message id through failure before starting a turn', async () => {
    const h = setup();
    await expect(
      h.adapter.sendMessageToSession(id, 'text', { clientMessageId: '' }),
    ).rejects.toMatchObject({
      code: 'runtime-failed',
      operation: 'messageOptions',
    });
    expect(h.ports.logger.error).toHaveBeenCalledWith(
      '[CodexChatAdapter] runtime-failed: messageOptions.',
      expect.any(Error),
    );
    expect(h.context.startTurn).not.toHaveBeenCalled();
    await h.adapter.dispose();
  });

  it('still presents the turn result when the message-count write fails', async () => {
    const h = setup();
    const completedTurn = jest.fn(async (_id: SessionId): Promise<void> => {
      throw new Error('disk full');
    });
    h.ports.metadata.completedTurn = completedTurn;
    const stream = await h.adapter.startChatSession({ tabId, prompt: 'hello' });
    const output: string[] = [];
    for await (const event of stream) output.push(event.eventType);
    expect(completedTurn).toHaveBeenCalledTimes(1);
    expect(h.callbacks.result).toHaveBeenCalledTimes(1);
    expect(output).toContain('message_complete');
    expect(h.ports.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('message-count-write-failed'),
      { error: 'disk full' },
    );
    await h.adapter.dispose();
  });

  it('does not count a native session opened without a turn', async () => {
    const h = setup();
    await h.adapter.startChatSession({ tabId });
    expect(h.ports.metadata.completedTurn).not.toHaveBeenCalled();
    await h.adapter.dispose();
  });

  it('awaits explicit native close before a cleared tab can start fresh', async () => {
    const h = setup();
    await h.adapter.startChatSession({ tabId });
    let finishClose: (() => void) | undefined;
    const closing = new Promise<void>((resolve) => {
      finishClose = resolve;
    });
    h.context.close.mockReturnValue(closing);
    let settled = false;
    const close = h.adapter.closeSession(id).then(() => {
      settled = true;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.context.close).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);
    expect(h.adapter.isSessionActive(id)).toBe(false);
    finishClose?.();
    await close;
    expect(settled).toBe(true);
    expect(h.lifecycle.closed).toHaveBeenCalledWith(id);
  });

  it('awaits result presentation before emitting message_complete or ending the generator', async () => {
    const h = setup();
    let release: (() => void) | undefined;
    let entered: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.callbacks.result.mockImplementation(() => {
      entered?.();
      return gate;
    });
    const stream = await h.adapter.startChatSession({ tabId, prompt: 'hello' });
    const output: string[] = [];
    let ended = false;
    const drain = (async () => {
      for await (const event of stream) output.push(event.eventType);
      ended = true;
    })();
    await started;
    expect(output).not.toContain('message_complete');
    expect(ended).toBe(false);
    release?.();
    await drain;
    expect(output).toContain('message_complete');
    expect(ended).toBe(true);
    await h.adapter.dispose();
  });

  it('opens through the DS1 gate, persists native identity and emits one terminal result', async () => {
    const registry = new SessionIdResolvedCallbackRegistry(mockLogger());
    const onResolved = jest.fn();
    registry.register(onResolved);
    const { adapter, context, ports, callbacks, lifecycle } = setup(
      undefined,
      registry,
    );
    const resolved = jest.fn();
    const stats = jest.fn();
    adapter.setSessionIdResolvedCallback(resolved);
    adapter.setResultStatsCallback(stats);
    const stream = await adapter.startChatSession({
      tabId,
      prompt: 'hello',
    });
    const output = [];
    for await (const event of stream) output.push(event);
    expect(context.events.mock.invocationCallOrder[0]).toBeLessThan(
      context.startTurn.mock.invocationCallOrder[0],
    );
    expect(ports.metadata.save).toHaveBeenCalledWith(id, identity, undefined);
    expect(lifecycle.opened.mock.invocationCallOrder[0]).toBeLessThan(
      jest.mocked(ports.metadata.save).mock.invocationCallOrder[0],
    );
    expect(resolved).toHaveBeenCalledWith(tabId, id);
    expect(onResolved).toHaveBeenCalledWith(
      expect.objectContaining({
        tabId,
        realSessionId: id,
        isNewSession: true,
        timestamp: expect.any(Number),
      }),
    );
    expect(output.map((event) => event.eventType)).toEqual([
      'turn_state',
      'message_start',
      'message_complete',
      'turn_state',
    ]);
    expect(callbacks.result).toHaveBeenCalledTimes(1);
    expect(ports.metadata.completedTurn).toHaveBeenCalledTimes(1);
    expect(ports.metadata.completedTurn).toHaveBeenCalledWith(id);
    // Callbacks are bound to the native turn id from the turn/start receipt.
    expect(ports.callbacks).toHaveBeenCalledWith(
      id,
      expect.objectContaining({
        contextId: identity.contextId,
        processGeneration: identity.processGeneration,
        threadId: identity.threadId,
        turnId: 'turn',
      }),
      'subscription',
    );
    // A terminal without usage publishes unpriced, partial lifetime stats.
    expect(stats).toHaveBeenCalledTimes(1);
    expect(stats).toHaveBeenCalledWith(
      expect.objectContaining({
        turnCost: null,
        sessionStats: expect.objectContaining({ coverage: 'partial' }),
      }),
    );
    expect(lifecycle.opened).toHaveBeenCalledWith(
      id,
      expect.objectContaining({ profile }),
    );
    expect(lifecycle.closed).not.toHaveBeenCalled();
    await adapter.interruptSession(id);
    adapter.endSession(id);
    adapter.endSession(id);
    expect(lifecycle.closed).toHaveBeenCalledTimes(1);
    expect(lifecycle.closed).toHaveBeenCalledWith(id);
  });

  it('does not label a terminal without model or usage evidence as a missing rate', async () => {
    const h = setup();
    const stats = jest.fn();
    h.adapter.setResultStatsCallback(stats);
    const stream = await h.adapter.startChatSession({ tabId, prompt: 'hello' });
    for await (const event of stream) void event;

    expect(stats).toHaveBeenCalledWith(
      expect.objectContaining({
        turnCost: null,
        sessionStats: expect.not.objectContaining({
          costUnavailableReason: 'rate-missing',
        }),
      }),
    );
    await h.adapter.reset();
  });

  it('passes a start tab name to metadata when it is the only title', async () => {
    const { adapter, ports } = setup();
    await adapter.startChatSession({ tabId, name: 'Tab title' });
    expect(ports.metadata.save).toHaveBeenCalledWith(id, identity, 'Tab title');
  });

  it('falls through a blank session title to the start tab name', async () => {
    const { adapter, ports } = setup();
    await adapter.startChatSession({
      tabId,
      sessionTitle: '   ',
      sessionName: ' \t ',
      name: 'Tab title',
    });
    expect(ports.metadata.save).toHaveBeenCalledWith(id, identity, 'Tab title');
  });

  it('falls through a blank session title to the session name', async () => {
    const { adapter, ports } = setup();
    await adapter.startChatSession({
      tabId,
      sessionTitle: ' \t ',
      sessionName: 'Session name',
      name: 'Tab title',
    });
    expect(ports.metadata.save).toHaveBeenCalledWith(
      id,
      identity,
      'Session name',
    );
  });

  it('prefers a nonblank session title over session name and tab name', async () => {
    const { adapter, ports } = setup();
    await adapter.startChatSession({
      tabId,
      sessionTitle: 'Explicit title',
      sessionName: 'Session name',
      name: 'Tab title',
    });
    expect(ports.metadata.save).toHaveBeenCalledWith(
      id,
      identity,
      'Explicit title',
    );
  });

  it('passes the available title during resume', async () => {
    const { adapter, ports } = setup();
    await adapter.resumeSession(id, {
      tabId,
      sessionTitle: '  ',
      sessionName: 'Resumed title',
    });
    expect(ports.metadata.save).toHaveBeenCalledWith(
      id,
      identity,
      'Resumed title',
    );
  });

  it('opens a chat session without a legacy gate', async () => {
    const { adapter, open, dispose, lifecycle } = setup();
    await expect(adapter.startChatSession({ tabId })).resolves.toBeDefined();
    expect(open).toHaveBeenCalledTimes(1);
    expect(lifecycle.opened).toHaveBeenCalledWith(id, expect.anything());
    expect(lifecycle.closed).not.toHaveBeenCalled();
    await adapter.reset();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('opens a gateway start with read auto-accept disabled and presents read approvals', async () => {
    const { adapter, ports, open, sink } = setup();
    jest
      .mocked(ports.profile)
      .mockImplementation(async (_config, resumeId) => ({
        profile: { ...profile, consumer: 'gateway' },
        ...(resumeId ? { resume: identity } : {}),
      }));
    await adapter.startChatSession({ tabId, consumer: 'gateway' });
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ consumer: 'gateway' }),
      undefined,
      undefined,
    );
    const pending = sink().request(
      {
        ...identity,
        turnId: 'turn',
        requestId: 1,
        kind: 'command',
        message: 'Run?',
        details: { command: 'Get-Content README.md', cwd: 'C:\\repo' },
      },
      new AbortController().signal,
    );
    expect(ports.presentation.present).toHaveBeenCalledTimes(1);
    await adapter.closeSession(id);
    await expect(pending).resolves.toBe('decline');
  });

  it('reopens a gateway resume through the gateway runtime', async () => {
    const { adapter, ports, open } = setup();
    jest
      .mocked(ports.profile)
      .mockImplementation(async (_config, resumeId) => ({
        profile: { ...profile, consumer: 'gateway' },
        ...(resumeId ? { resume: identity } : {}),
      }));
    await adapter.resumeSession(id, { tabId, consumer: 'gateway' });
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenLastCalledWith(
      expect.objectContaining({ consumer: 'gateway' }),
      identity,
      undefined,
    );
    await adapter.closeSession(id);
  });

  it.each([
    ['gateway', 'chat'],
    ['chat', 'gateway'],
  ] as const)(
    'rejects %s config with a %s profile',
    async (consumer, profileConsumer) => {
      const { adapter, ports, open } = setup();
      jest.mocked(ports.profile).mockResolvedValue({
        profile: { ...profile, consumer: profileConsumer },
      });
      await expect(
        adapter.startChatSession({ tabId, consumer }),
      ).rejects.toMatchObject({
        code: 'identity-mismatch',
      });
      expect(open).not.toHaveBeenCalled();
    },
  );
  it('retains native open and cleanup errors without changing the coded message', async () => {
    const { adapter, open, dispose, ports } = setup();
    const error = new Error('secret token');
    const cleanupError = new Error('secret cleanup');
    open.mockRejectedValue(error);
    dispose.mockRejectedValue(cleanupError);
    await expect(adapter.startChatSession({ tabId })).rejects.toMatchObject({
      message: 'Codex chat open: runtime-failed',
      code: 'runtime-failed',
      cause: error,
    });
    expect(ports.logger.error).toHaveBeenCalledWith(
      '[CodexChatAdapter] runtime-failed: open.',
      error,
    );
    expect(jest.mocked(ports.logger.error).mock.calls[0]?.[1]).toBe(error);
    expect(ports.logger.error).toHaveBeenCalledWith(
      '[CodexChatAdapter] runtime-failed: scope cleanup.',
      cleanupError,
    );
  });
  it.each(['start', 'resume'] as const)(
    'does not persist identity when lifecycle staging throws during %s',
    async (operation) => {
      const { adapter, ports, lifecycle, context, dispose } = setup();
      const error = new Error('record failed');
      const contextError = new Error('context close failed');
      const lifecycleError = new Error('lifecycle cleanup failed');
      lifecycle.opened.mockImplementation(() => {
        throw error;
      });
      lifecycle.closed.mockImplementation(() => {
        throw lifecycleError;
      });
      context.close.mockRejectedValue(contextError);
      const opening =
        operation === 'start'
          ? adapter.startChatSession({ tabId })
          : adapter.resumeSession(id, { tabId });
      await expect(opening).rejects.toMatchObject({
        message: 'Codex chat open: runtime-failed',
        cause: error,
      });
      expect(ports.metadata.save).not.toHaveBeenCalled();
      expect(context.startTurn).not.toHaveBeenCalled();
      expect(adapter.owns(id)).toBe(false);
      expect(lifecycle.closed).toHaveBeenCalledWith(id);
      expect(context.close).toHaveBeenCalledTimes(1);
      expect(dispose).toHaveBeenCalledTimes(1);
      expect(ports.logger.error).toHaveBeenCalledWith(
        '[CodexChatAdapter] runtime-failed: open.',
        error,
      );
      expect(ports.logger.error).toHaveBeenCalledWith(
        '[CodexChatAdapter] runtime-failed: lifecycle cleanup.',
        lifecycleError,
      );
      expect(ports.logger.error).toHaveBeenCalledWith(
        '[CodexChatAdapter] runtime-failed: context cleanup.',
        contextError,
      );
    },
  );
  it('stages lifecycle before persistence and releases it when persistence fails', async () => {
    const { adapter, ports, lifecycle, context, dispose } = setup();
    const error = new Error('metadata failed');
    ports.metadata.save = jest.fn(async () => {
      expect(lifecycle.opened).toHaveBeenCalledWith(
        id,
        expect.objectContaining({ profile }),
      );
      expect(adapter.owns(id)).toBe(false);
      throw error;
    });
    await expect(adapter.startChatSession({ tabId })).rejects.toMatchObject({
      message: 'Codex chat open: runtime-failed',
      cause: error,
    });
    expect(lifecycle.closed).toHaveBeenCalledTimes(1);
    expect(lifecycle.closed).toHaveBeenCalledWith(id);
    expect(context.close).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(adapter.owns(id)).toBe(false);
  });
  it('normalizes a non-Error failure for logging and retains the original cause', async () => {
    const { adapter, open, ports } = setup();
    open.mockRejectedValue('native failure');
    await expect(adapter.startChatSession({ tabId })).rejects.toMatchObject({
      message: 'Codex chat open: runtime-failed',
      cause: 'native failure',
    });
    expect(ports.logger.error).toHaveBeenCalledWith(
      '[CodexChatAdapter] runtime-failed: open.',
      new Error('native failure'),
    );
  });
  it('resumes native identity, supports settings and compaction without SDK aliases', async () => {
    const { adapter, open, context } = setup();
    const stream = await adapter.resumeSession(id, { prompt: 'continue' });
    for await (const event of stream) void event;
    expect(open).toHaveBeenCalledWith(profile, identity, undefined);
    await adapter.setSessionPermissionLevel(id, 'yolo');
    await adapter.setSessionModel(id, 'next');
    expect(context.updateNextTurn).toHaveBeenCalledWith({ model: 'next' });
    await adapter.setSessionModel(id, 'haiku');
    expect(context.updateNextTurn).toHaveBeenLastCalledWith({
      model: 'gpt-6-luna',
    });
    await adapter.setSessionEffort(id, undefined);
    expect(context.updateNextTurn).toHaveBeenCalledWith({
      permissionLevel: 'yolo',
    });
    expect(context.updateNextTurn).toHaveBeenCalledWith({ effort: undefined });
    await adapter.executeSlashCommand(id, '/compact', {});
    expect(context.compact).toHaveBeenCalledTimes(1);
    await expect(
      adapter.setSessionPermissionLevel(id, 'bypassPermissions'),
    ).rejects.toMatchObject({ code: 'unsupported' });
    await adapter.interruptSession(id);
  });
  it('exposes only the live native session permission to host-owned parent lookup', async () => {
    const { adapter, context } = setup();
    expect(adapter.getPermissionLevel(id)).toBeUndefined();
    const stream = await adapter.startChatSession({ tabId });
    for await (const event of stream) void event;
    expect(adapter.getPermissionLevel(id)).toBe(context.turnPermissionLevel);
    Object.defineProperty(context, 'turnPermissionLevel', { value: 'plan' });
    expect(adapter.getPermissionLevel(id)).toBe('plan');
    await adapter.reset();
    expect(adapter.getPermissionLevel(id)).toBeUndefined();
  });
  it('resolves an MCP caller id to the live native session only', async () => {
    const { adapter } = setup();
    expect(adapter.resolveLiveSessionId(tabId)).toBeUndefined();
    const stream = await adapter.startChatSession({ tabId });
    for await (const event of stream) void event;
    expect(adapter.resolveLiveSessionId(tabId)).toBe(id);
    expect(adapter.resolveLiveSessionId(id)).toBe(id);
    expect(adapter.resolveLiveSessionId('other-tab')).toBeUndefined();
    expect(adapter.resolveLiveSessionId('')).toBeUndefined();
    await adapter.reset();
    expect(adapter.resolveLiveSessionId(tabId)).toBeUndefined();
    expect(adapter.resolveLiveSessionId(id)).toBeUndefined();
  });
  it('types a closed context as unavailable while preserving a real permission failure', async () => {
    const h = setup();
    const stream = await h.adapter.startChatSession({ tabId });
    for await (const event of stream) void event;
    h.context.updateNextTurn.mockRejectedValueOnce(
      new CodexContextStateError('closed'),
    );
    await expect(
      h.adapter.setSessionPermissionLevel(id, 'auto-edit'),
    ).rejects.toMatchObject({ code: 'unavailable', operation: 'permission' });
    h.context.updateNextTurn.mockRejectedValueOnce(
      new CodexContextStateError('opening'),
    );
    await expect(
      h.adapter.setSessionPermissionLevel(id, 'auto-edit'),
    ).rejects.toMatchObject({
      code: 'runtime-failed',
      operation: 'permission',
    });
    h.context.updateNextTurn.mockRejectedValueOnce(
      new Error('Codex context is not ready'),
    );
    await expect(
      h.adapter.setSessionPermissionLevel(id, 'auto-edit'),
    ).rejects.toMatchObject({
      code: 'runtime-failed',
      operation: 'permission',
    });
    h.context.updateNextTurn.mockRejectedValueOnce(new Error('disk failed'));
    await expect(
      h.adapter.setSessionPermissionLevel(id, 'auto-edit'),
    ).rejects.toMatchObject({
      code: 'runtime-failed',
      operation: 'permission',
    });
    await h.adapter.dispose();
  });

  it('passes resolved MCP secrets only to runtime.open on start and resume', async () => {
    // Closing the started session disposes its scope, so the resume must open
    // from a fresh container: chain one setup per createScope call, as the
    // losing-context test below does for two opens on one adapter.
    const first = setup();
    const second = setup();
    first.ports.createScope = jest
      .fn()
      .mockImplementationOnce(first.ports.createScope)
      .mockImplementationOnce(second.ports.createScope);
    const secrets = new Map([['ref:auth', 'Bearer sk-SECRET-123']]);
    first.ports.profile = jest.fn(async (_config, resumeId) => ({
      profile,
      ...(resumeId ? { resume: identity } : {}),
      secrets,
    }));
    const start = await first.adapter.startChatSession({
      tabId,
      prompt: 'hello',
    });
    for await (const event of start) void event;
    expect(first.open).toHaveBeenCalledTimes(1);
    expect(first.open).toHaveBeenCalledWith(profile, undefined, secrets);
    await first.adapter.reset();
    const resumed = await first.adapter.resumeSession(id, {
      prompt: 'continue',
    });
    for await (const event of resumed) void event;
    expect(first.open).toHaveBeenCalledTimes(1);
    expect(second.open).toHaveBeenCalledTimes(1);
    expect(second.open).toHaveBeenCalledWith(profile, identity, secrets);
    // The tracked session and the metadata save never see the secrets map:
    // a turn through the session carries only its input, a save only identity.
    await first.adapter.sendMessageToSession(id, 'follow-up');
    await waitFor(() => first.adapter.canSendFollowUp(id));
    expect(second.context.startTurn).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: 'follow-up', attachments: [] }),
    );
    expect(jest.mocked(first.ports.metadata.save).mock.calls).toEqual([
      [id, identity, undefined],
      [id, identity, undefined],
    ]);
    await first.adapter.reset();
  });

  it('does not retain open-only MCP secrets in the tracked session', async () => {
    const h = setup();
    const secrets = new Map([['ref:auth', 'Bearer secret']]);
    h.ports.profile = jest.fn(async () => ({ profile, secrets }));

    const stream = await h.adapter.startChatSession({ tabId, prompt: 'hello' });
    for await (const event of stream) void event;

    expect(h.context.startTurn).toHaveBeenCalledTimes(1);
    expect(h.adapter['sessions'].get(id)).not.toHaveProperty('secrets');
    await h.adapter.reset();
  });

  it('fails unsupported methods visibly', async () => {
    const { adapter } = setup();
    for (const action of [
      () => adapter.verifyInstallation(),
      () => adapter.getSupportedModels(),
      () => adapter.getApiModels(),
      () => adapter.getDefaultModel(),
      () => adapter.executeSlashCommand(id, '/unknown', {}),
    ])
      await expect(action()).rejects.toBeInstanceOf(CodexChatAdapterError);
    for (const action of [
      () => adapter.setLiveStatsCallback(),
      () => adapter.setWorktreeCreatedCallback(),
      () => adapter.setWorktreeRemovedCallback(),
    ])
      expect(action).toThrow(CodexChatAdapterError);
  });
  it('retires the session after a missing terminal error', async () => {
    const { adapter, context, dispose } = setup();
    context.events.mockImplementation(() =>
      (async function* () {
        yield {
          ...identity,
          turnId: 'turn',
          sequence: 1,
          type: 'textDelta' as const,
          itemId: 'item',
          delta: 'hello',
        };
      })(),
    );
    const stream = await adapter.startChatSession({ tabId });
    const output: FlatStreamEventUnion[] = [];
    await expect(
      (async () => {
        for await (const event of stream) output.push(event);
      })(),
    ).rejects.toMatchObject({ code: 'runtime-failed' });
    expect(output.filter((event) => event.eventType === 'text_delta')).toEqual([
      expect.objectContaining({ delta: 'hello' }),
      expect.objectContaining({ delta: 'Codex reported a runtime error.' }),
    ]);
    expect(output.at(-1)).toMatchObject({
      eventType: 'turn_state',
      phase: 'failed',
    });
    expect(context.close).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(adapter.isSessionActive(id)).toBe(false);
    await expect(adapter.interruptSession(id)).resolves.toBeUndefined();
  });
  it('binds approval ownership to the context and releases it on end', async () => {
    const { adapter, ports, sink } = setup();
    await adapter.startChatSession({ tabId });
    const request = {
      ...identity,
      turnId: 'turn',
      requestId: 1,
      kind: 'command' as const,
      message: 'Run?',
      details: {},
    };
    const pending = sink().request(request, new AbortController().signal);
    expect(ports.presentation.present).toHaveBeenCalledWith(
      id,
      request,
      expect.any(Array),
    );
    const token = adapter.getSessionToken(id);
    if (!token) throw new Error('Expected a token for the active session');
    expect(await adapter.endSessionIfTokenMatches(id, 'stale')).toBe(false);
    // A stream exit never ends the native thread; the explicit end does.
    expect(await adapter.endSessionIfTokenMatches(id, token)).toBe(false);
    expect(adapter.isSessionActive(id)).toBe(true);
    await adapter.reset();
    await expect(pending).resolves.toBe('decline');
    expect(
      ports.approvals.respond(
        { sessionId: id, threadId: id, requestId: '1' },
        {
          kind: 'codex',
          response: { ...request, sessionId: id, decision: 'accept' },
        },
      ),
    ).toBe(false);
    const release = ports.approvals.register(
      { sessionId: id, threadId: id, requestId: '1' },
      { kind: 'claude' },
    );
    release();
    await expect(
      sink().request(
        { ...request, requestId: 2 },
        new AbortController().signal,
      ),
    ).resolves.toBe('decline');
  });
  it('keeps the active turn permission level in the sink until the next turn', async () => {
    const { adapter, ports, sink, context } = setup();
    const cwd = process.platform === 'win32' ? 'C:\\repo' : '/repo';
    jest
      .mocked(ports.profile)
      .mockResolvedValue({ profile: { ...profile, cwd } });
    await adapter.startChatSession({ tabId });
    const request = {
      ...identity,
      turnId: 'turn',
      requestId: 31,
      kind: 'command' as const,
      message: 'Read?',
      details: {
        command:
          process.platform === 'win32'
            ? 'Get-Content README.md'
            : 'cat README.md',
        cwd,
      },
    };
    await expect(
      sink().request(request, new AbortController().signal),
    ).resolves.toBe('accept');
    expect(ports.presentation.present).not.toHaveBeenCalled();
    // A mid-turn change resolves and is stored for later. The sink reads the
    // turn snapshot, which stays 'ask' until the runtime advances it.
    await expect(
      adapter.setSessionPermissionLevel(id, 'plan'),
    ).resolves.toBeUndefined();
    expect(context.updateNextTurn).toHaveBeenCalledWith({
      permissionLevel: 'plan',
    });
    expect(context.turnPermissionLevel).toBe('ask');
    await expect(
      sink().request(
        { ...request, requestId: 32 },
        new AbortController().signal,
      ),
    ).resolves.toBe('accept');
    expect(ports.presentation.present).not.toHaveBeenCalled();
    Object.defineProperty(context, 'turnPermissionLevel', { value: 'plan' });
    const pending = sink().request(
      { ...request, requestId: 33 },
      new AbortController().signal,
    );
    expect(ports.presentation.present).toHaveBeenCalledTimes(1);
    await adapter.reset();
    await expect(pending).resolves.toBe('decline');
  });
  it('holds approval beyond sixty seconds and releases on cancellation', async () => {
    jest.useFakeTimers();
    const { adapter, ports, sink } = setup();
    try {
      await adapter.startChatSession({ tabId });
      const request = {
        ...identity,
        turnId: 'turn',
        requestId: 7,
        kind: 'command' as const,
        message: 'Run?',
        details: {},
      };
      const pending = sink().request(request, new AbortController().signal);
      jest.advanceTimersByTime(60_000);
      expect(ports.presentation.dismiss).not.toHaveBeenCalled();
      ports.approvals.cancelPrompt(
        { sessionId: id, threadId: id, requestId: '7' },
        'turn-ended',
      );
      await expect(pending).resolves.toBe('cancel');
      const release = ports.approvals.register(
        { sessionId: id, threadId: id, requestId: '7' },
        { kind: 'claude' },
      );
      release();
      expect(ports.presentation.cancelPrompt).toHaveBeenCalledWith({
        sessionId: id,
        requestId: '7',
        reason: 'turn-ended',
      });
      expect(ports.presentation.cancelPrompt).toHaveBeenCalledTimes(1);
      await adapter.interruptSession(id);
    } finally {
      jest.useRealTimers();
    }
  });
  it('does not publish a session whose open was invalidated by reset', async () => {
    const { adapter, open, context, ports } = setup();
    let release!: (value: typeof context) => void;
    open.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const pending = adapter.startChatSession({ tabId });
    // profile resolution yields before runtime.open.
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await adapter.reset();
    release(context);
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
    expect(adapter.isSessionActive(id)).toBe(false);
    expect(ports.metadata.save).not.toHaveBeenCalled();
    expect(context.close).toHaveBeenCalledTimes(1);
  });
  it('cancels a pending open when its tab is ended', async () => {
    const { adapter, open, context, ports } = setup();
    let release!: (value: typeof context) => void;
    open.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const pending = adapter.startChatSession({ tabId });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    adapter.endSession(tabId);
    release(context);
    await expect(pending).rejects.toBeInstanceOf(CodexChatAdapterError);
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
    expect(ports.logger.error).not.toHaveBeenCalled();
    expect(ports.metadata.save).not.toHaveBeenCalled();
    expect(context.close).toHaveBeenCalledTimes(1);
  });
  it('accepts renderer-shaped live resume options and sends the prompt without reapplying settings', async () => {
    const { adapter, ports, context } = setup();
    const stream = await adapter.startChatSession({ tabId });
    for await (const event of stream) void event;
    const config = {
      projectPath: '/workspace',
      model: 'other',
      mcpServerRunning: true,
      enhancedPromptsContent: 'instructions',
      tabId,
      effort: 'high' as const,
      workflowsDisabled: false,
      prompt: 'second send',
      ptahUiFence: true,
      thinking: { type: 'enabled' as const, budgetTokens: 1024 },
      outputStyleName: 'concise',
      systemPrompt: 'session instructions',
      permissionLevel: 'yolo' as const,
    };
    const resumed = await adapter.resumeSession(id, config);
    for await (const event of resumed) void event;
    expect(ports.checkOptions).toHaveBeenCalledWith(config);
    expect(context.startTurn).toHaveBeenCalledTimes(2);
    expect(context.startTurn).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: 'second send' }),
    );
    expect(ports.profile).toHaveBeenCalledTimes(1);
    expect(context.updateNextTurn).not.toHaveBeenCalled();
    expect(ports.logger.info).toHaveBeenCalledTimes(1);
    expect(ports.logger.info).toHaveBeenCalledWith(
      'Codex chat: changed session options are not applied to the open thread.',
      {
        code: 'codex-active-resume-options-not-applied',
        keys: ['model', 'effort', 'permissionLevel'],
      },
    );
    await adapter.interruptSession(id);
  });
  it.each([false, true])(
    'does not log unchanged or omitted active resume settings (updated=%s)',
    async (updated) => {
      const { adapter, ports, context } = setup();
      const stream = await adapter.startChatSession({ tabId });
      for await (const event of stream) void event;
      if (updated) {
        await adapter.setSessionModel(id, 'next-model');
        await adapter.setSessionEffort(id, 'high');
        await adapter.setSessionPermissionLevel(id, 'yolo');
      }
      const config = updated
        ? {
            model: 'next-model',
            effort: 'high' as const,
            permissionLevel: 'yolo' as const,
          }
        : { model: profile.model, permissionLevel: profile.permissionLevel };
      for (const options of [config, {}]) {
        const resumed = await adapter.resumeSession(id, {
          ...options,
          prompt: 'continue',
        });
        for await (const event of resumed) void event;
      }
      expect(ports.logger.info).not.toHaveBeenCalled();
      expect(context.startTurn).toHaveBeenCalledTimes(3);
      await adapter.interruptSession(id);
    },
  );
  it.each([
    { key: 'temperature', options: { temperature: 0.5 } },
    { key: 'mcpToolProfile', options: { mcpToolProfile: 'apps' as const } },
  ])(
    'propagates the host coded option error for $key before a live turn starts',
    async ({ key, options }) => {
      const { adapter, ports, context } = setup();
      const stream = await adapter.startChatSession({ tabId });
      for await (const event of stream) void event;
      // The host owns the concrete error class; this port fake checks identity preservation.
      const error = Object.assign(new Error(`Unsupported option: ${key}`), {
        code: 'unsupported-option',
        key,
      });
      jest.mocked(ports.checkOptions).mockImplementation(() => {
        throw error;
      });
      const config = { prompt: 'rejected', ...options };
      await expect(adapter.resumeSession(id, config)).rejects.toBe(error);
      expect(ports.checkOptions).toHaveBeenCalledWith(config);
      expect(context.startTurn).toHaveBeenCalledTimes(1);
      await adapter.interruptSession(id);
    },
  );
  it('emits only reported usage, with unknown cost, once per turn', async () => {
    const { adapter, context } = setup();
    const stats = jest.fn();
    adapter.setResultStatsCallback(stats);
    context.events.mockImplementation(() =>
      (async function* () {
        yield {
          ...terminal,
          usage: {
            inputTokens: 12,
            outputTokens: 5,
            cachedInputTokens: 3,
            cacheWriteInputTokens: 2,
            reasoningOutputTokens: 4,
          },
        };
        yield terminal;
      })(),
    );
    const stream = await adapter.startChatSession({ tabId });
    for await (const event of stream) void event;
    expect(stats).toHaveBeenCalledTimes(1);
    expect(stats).toHaveBeenCalledWith(
      expect.objectContaining({
        turnCost: null,
        tokens: { input: 9, output: 5, cacheRead: 3, cacheCreation: 2 },
      }),
    );
    await adapter.interruptSession(id);
  });
  it('blocks overlapping turns and follow-ups after a failed interrupt', async () => {
    const { adapter, context, ports } = setup();
    context.events.mockImplementation(() =>
      (async function* () {
        yield {
          ...identity,
          turnId: 'turn',
          sequence: 1,
          type: 'textDelta' as const,
          itemId: 'item',
          delta: 'hello',
        };
        yield terminal;
      })(),
    );
    const stream = await adapter.startChatSession({ tabId });
    const iterator = stream[Symbol.asyncIterator]();
    await iterator.next();
    expect(adapter.canSendFollowUp(id)).toBe(false);
    context.interrupt.mockRejectedValue(new Error('secret'));
    await expect(adapter.interruptCurrentTurn(id)).rejects.toMatchObject({
      code: 'runtime-failed',
    });
    await expect(
      adapter.sendMessageToSession(id, 'next'),
    ).rejects.toBeInstanceOf(CodexChatAdapterError);
    while (!(await iterator.next()).done) {
      /* Finish the interrupted turn. */
    }
    expect(adapter.canSendFollowUp(id)).toBe(true);
    const release = deferred<void>();
    context.events.mockImplementation(() =>
      (async function* () {
        await release.promise;
        yield terminal;
      })(),
    );
    let finishPublish: () => void = () => undefined;
    const published = new Promise<void>((resolve) => {
      finishPublish = resolve;
    });
    // Capture the implementation, not the mock: mockImplementation replaces
    // what the same jest.fn would call, so calling the mock would recurse.
    const originalPublish = jest.mocked(ports.publish).getMockImplementation();
    jest.mocked(ports.publish).mockImplementation(async (...args) => {
      try {
        await originalPublish?.(...args);
      } finally {
        finishPublish();
      }
    });
    try {
      await expect(
        adapter.sendMessageToSession(id, 'next'),
      ).resolves.toBeUndefined();
      await expect(adapter.interruptSession(id)).rejects.toMatchObject({
        code: 'runtime-failed',
      });
      expect(adapter.isSessionActive(id)).toBe(false);
    } finally {
      release.resolve();
      await published;
    }
  });
  it('closes an idle session on a parent-stop interrupt (D13)', async () => {
    const { adapter, context } = setup();
    const stream = await adapter.startChatSession({ tabId });
    for await (const event of stream) void event;
    expect(adapter.isSessionActive(id)).toBe(true);

    await adapter.interruptSession(id, 'parent-stop');

    expect(adapter.isSessionActive(id)).toBe(false);
    expect(context.close).toHaveBeenCalledTimes(1);
  });
  it('keeps an idle session open on a soft interrupt without a stop cause', async () => {
    const { adapter, context } = setup();
    const stream = await adapter.startChatSession({ tabId });
    for await (const event of stream) void event;

    await adapter.interruptSession(id);

    expect(adapter.isSessionActive(id)).toBe(true);
    expect(context.close).not.toHaveBeenCalled();
    adapter.endSession(id);
  });
  it('closes a busy session whose interrupt was accepted on a parent-stop (D13)', async () => {
    const { adapter, context } = setup();
    context.events.mockImplementation(() =>
      (async function* () {
        yield {
          ...identity,
          turnId: 'turn',
          sequence: 1,
          type: 'textDelta' as const,
          itemId: 'item',
          delta: 'hello',
        };
        yield terminal;
      })(),
    );
    const stream = await adapter.startChatSession({ tabId });
    const iterator = stream[Symbol.asyncIterator]();
    await iterator.next();
    context.interrupt.mockResolvedValue(true);

    await adapter.interruptSession(id, 'parent-stop');

    expect(context.interrupt).toHaveBeenCalled();
    expect(adapter.isSessionActive(id)).toBe(false);
    expect(context.close).toHaveBeenCalledTimes(1);
  });
  it('closes session after accepted interrupt with parent-stop cause', async () => {
    const { adapter, context, lifecycle } = setup();
    context.events.mockImplementation(() =>
      (async function* () {
        yield {
          ...identity,
          turnId: 'turn',
          sequence: 1,
          type: 'textDelta' as const,
          itemId: 'item',
          delta: 'hello',
        };
        yield terminal;
      })(),
    );
    const stream = await adapter.startChatSession({ tabId });
    const iterator = stream[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first.done).toBe(false);
    context.interrupt.mockResolvedValue(true);

    await adapter.interruptSession(id, 'parent-stop');
    // The stream settles with the cancelled turn error once the hard stop lands.
    await expect(
      (async () => {
        for (let r = await iterator.next(); !r.done; r = await iterator.next());
      })(),
    ).rejects.toThrow('cancelled');

    expect(lifecycle.closed).toHaveBeenCalledTimes(1);
    expect(lifecycle.closed).toHaveBeenCalledWith(id);
    expect(adapter.isSessionActive(id)).toBe(false);
  });
  it('closes session on user-stop cause', async () => {
    const { adapter, context } = setup();
    context.events.mockImplementation(() =>
      (async function* () {
        yield {
          ...identity,
          turnId: 'turn',
          sequence: 1,
          type: 'textDelta' as const,
          itemId: 'item',
          delta: 'hello',
        };
        yield terminal;
      })(),
    );
    const stream = await adapter.startChatSession({ tabId });
    const iterator = stream[Symbol.asyncIterator]();
    await iterator.next();
    context.interrupt.mockResolvedValue(true);

    await adapter.interruptSession(id, 'user-stop');

    expect(adapter.isSessionActive(id)).toBe(false);
    expect(context.close).toHaveBeenCalledTimes(1);
  });
  it('keeps the thread when a matching token arrives after a completed turn stream', async () => {
    const { adapter, context, dispose, lifecycle } = setup();
    const stream = await adapter.startChatSession({ tabId });
    for await (const event of stream) void event;
    await adapter.sendMessageToSession(id, 'follow-up');
    await waitFor(() => adapter.canSendFollowUp(id));
    const token = adapter.getSessionToken(id);
    if (!token) throw new Error('Expected a token for the active session');

    expect(await adapter.endSessionIfTokenMatches(id, token)).toBe(false);
    expect(adapter.isSessionActive(id)).toBe(true);
    expect(adapter.canSendFollowUp(id)).toBe(true);
    // The stable token native-session-controls compares stays the same.
    expect(adapter.getSessionToken(id)).toBe(token);
    expect(context.close).not.toHaveBeenCalled();
    expect(lifecycle.closed).not.toHaveBeenCalled();

    await adapter.sendMessageToSession(id, 'third');
    await waitFor(() => adapter.canSendFollowUp(id));
    expect(context.startTurn).toHaveBeenCalledTimes(3);

    adapter.endSession(id);
    await waitFor(() => dispose.mock.calls.length > 0);
    expect(context.close).toHaveBeenCalledTimes(1);
    expect(lifecycle.closed).toHaveBeenCalledWith(id);
    expect(adapter.isSessionActive(id)).toBe(false);
  });
  it('leaves a mid-turn detach to the turn stream, which closes without a terminal', async () => {
    const { adapter, context } = setup();
    let finish: () => void = () => undefined;
    const ended = new Promise<void>((resolve) => {
      finish = resolve;
    });
    context.events.mockImplementation(() =>
      (async function* () {
        yield {
          ...identity,
          turnId: 'turn',
          sequence: 1,
          type: 'textDelta' as const,
          itemId: 'item',
          delta: 'hello',
        };
        await ended;
      })(),
    );
    const stream = await adapter.startChatSession({ tabId });
    const iterator = stream[Symbol.asyncIterator]();
    await iterator.next();
    await iterator.return?.(undefined);
    const token = adapter.getSessionToken(id);
    if (!token) throw new Error('Expected a token for the active session');

    expect(await adapter.endSessionIfTokenMatches(id, token)).toBe(false);
    await waitFor(() => context.interrupt.mock.calls.length > 0);
    expect(context.interrupt).toHaveBeenCalledWith('turn');
    expect(adapter.canSendFollowUp(id)).toBe(false);
    expect(context.close).not.toHaveBeenCalled();

    finish();
    await waitFor(() => context.close.mock.calls.length > 0);
    expect(adapter.isSessionActive(id)).toBe(false);
  });
});

async function waitFor(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('Timed out waiting for the condition');
}

it.each(['unconsumed', 'returned', 'publish-failure'] as const)(
  'does not latch busy for %s streams',
  async (mode) => {
    const { adapter, ports, context } = setup();
    const stream = await adapter.startChatSession({ tabId });
    if (mode === 'returned') await stream[Symbol.asyncIterator]().return?.();
    if (mode === 'publish-failure') {
      ports.publish = jest.fn(async () => {
        throw new Error('publish failed');
      });
      await expect(
        adapter.sendMessageToSession(id, 'fail'),
      ).rejects.toMatchObject({ code: 'runtime-failed' });
    }
    const retry = await adapter.resumeSession(id, {
      prompt: 'retry',
      model: undefined,
    });
    for await (const event of retry) void event;
    expect(context.startTurn).toHaveBeenCalledTimes(1);
    await adapter.interruptSession(id);
  },
);
it('settles and retires a session after a start-turn rejection', async () => {
  const { adapter, context, ports } = setup();
  const error = new Error('temporary');
  context.startTurn.mockRejectedValueOnce(error);
  const stream = await adapter.startChatSession({ tabId });
  const iterator = stream[Symbol.asyncIterator]();
  expect((await iterator.next()).value).toMatchObject({
    eventType: 'message_start',
    role: 'assistant',
    source: 'complete',
  });
  expect((await iterator.next()).value).toMatchObject({
    eventType: 'text_delta',
    delta: 'Codex reported a runtime error.',
  });
  expect((await iterator.next()).value).toMatchObject({
    eventType: 'turn_state',
    phase: 'failed',
    sessionId: id,
  });
  await expect(iterator.next()).rejects.toMatchObject({
    code: 'runtime-failed',
    message: 'Codex chat turn: runtime-failed',
    cause: expect.objectContaining({ cause: error }),
    webviewReported: true,
  });
  expect(ports.logger.error).toHaveBeenCalledWith(
    '[CodexChatAdapter] runtime-failed: turn.',
    error,
  );
  expect(context.close).toHaveBeenCalledTimes(1);
  expect(adapter.isSessionActive(id)).toBe(false);
  await expect(adapter.sendMessageToSession(id, 'retry')).rejects.toMatchObject(
    { code: 'unavailable' },
  );
  await expect(adapter.interruptSession(id)).resolves.toBeUndefined();
});
it('retains setting failures as causes and logs the original error', async () => {
  const { adapter, context, ports } = setup();
  await adapter.startChatSession({ tabId });
  const error = new Error('model update failed');
  context.updateNextTurn.mockRejectedValueOnce(error);
  await expect(adapter.setSessionModel(id, 'gpt')).rejects.toMatchObject({
    message: 'Codex chat model: runtime-failed',
    cause: error,
  });
  expect(ports.logger.error).toHaveBeenCalledWith(
    '[CodexChatAdapter] runtime-failed: model.',
    error,
  );
  expect(jest.mocked(ports.logger.error).mock.calls[0]?.[1]).toBe(error);
  await adapter.interruptSession(id);
});
it('logs the original subscription cleanup error after a terminal result', async () => {
  const { adapter, context, ports, callbacks } = setup();
  const error = new Error('subscription cleanup failed');
  // Same contract as a generator whose `finally` throws: after the terminal
  // event, both further reads and `return()` reject with the cleanup error.
  context.events.mockImplementation(() => {
    let delivered = false;
    const iterator: AsyncIterableIterator<typeof terminal> = {
      [Symbol.asyncIterator]: () => iterator,
      next: async () => {
        if (delivered) throw error;
        delivered = true;
        return { done: false, value: terminal };
      },
      return: async () => {
        throw error;
      },
    };
    return iterator;
  });
  const stream = await adapter.startChatSession({ tabId });
  for await (const event of stream) void event;
  expect(callbacks.result).toHaveBeenCalledTimes(1);
  expect(ports.logger.error).toHaveBeenCalledWith(
    '[CodexChatAdapter] runtime-failed: event subscription cleanup.',
    error,
  );
  expect(jest.mocked(ports.logger.error).mock.calls[0]?.[1]).toBe(error);
  await adapter.interruptSession(id);
});
it('clears a rejected interrupt when the turn ends', async () => {
  const { adapter, context } = setup();
  const stream = await adapter.startChatSession({ tabId });
  const iterator = stream[Symbol.asyncIterator]();
  await iterator.next();
  context.interrupt.mockResolvedValue(false);
  expect(await adapter.interruptCurrentTurn(id)).toBe(false);
  while (!(await iterator.next()).done) {
    /* Drain the terminal event. */
  }
  expect(await adapter.interruptCurrentTurn(id)).toBe(false);
  await adapter.sendMessageToSession(id, 'retry');
  await adapter.interruptSession(id);
});
it('queries the session context model list and rejects closed sessions', async () => {
  const { adapter, context } = setup();
  expect(adapter.getHealth().status).toBe('available');
  await adapter.startChatSession({ tabId });
  await expect(adapter.listSessionModels(id)).resolves.toEqual([
    { value: 'gpt', displayName: 'GPT' },
  ]);
  expect(context.listModels).toHaveBeenCalledTimes(1);
  await adapter.reset();
  await expect(adapter.listSessionModels(id)).rejects.toMatchObject({
    code: 'unavailable',
  });
});
it.each([7, 0, undefined])(
  'reports only last-request compaction tokens (%s)',
  async (lastRequestTotalTokens) => {
    const { adapter, context, ports } = setup();
    const published: FlatStreamEventUnion[] = [];
    ports.publish = jest.fn(async (_id, stream) => {
      for await (const event of stream) published.push(event);
    });
    context.events.mockImplementation(() =>
      (async function* () {
        yield {
          ...identity,
          turnId: 'turn',
          sequence: 1,
          type: 'usage' as const,
          usage: {
            inputTokens: 10,
            outputTokens: 3,
            cachedInputTokens: 4,
            totalTokens: 13,
            lastRequestTotalTokens,
          },
        };
        yield terminal;
      })(),
    );
    const callback = jest.fn();
    adapter.setCompactionStartCallback(callback);
    const stream = await adapter.startChatSession({ tabId });
    for await (const event of stream) void event;
    await adapter.executeSlashCommand(id, '/compact', {});
    if (lastRequestTotalTokens === undefined) {
      expect(callback).not.toHaveBeenCalled();
      expect(ports.logger.debug).toHaveBeenCalledWith(
        '[CodexChatAdapter] Compaction start skipped: native last-request usage unavailable.',
      );
    } else {
      expect(callback).toHaveBeenCalledTimes(1);
      expect(callback).toHaveBeenCalledWith({
        sessionId: id,
        trigger: 'manual',
        timestamp: expect.any(Number),
        preTokens: lastRequestTotalTokens,
        tabId,
      });
    }
    expect(published).toEqual([
      expect.objectContaining({
        eventType: 'compaction_complete',
        trigger: 'manual',
      }),
    ]);
    await adapter.interruptSession(id);
  },
);

it.each([
  { phase: 'completed', preTokens: 7 },
  { phase: 'completed', preTokens: 0 },
  { phase: 'completed', preTokens: undefined },
  { phase: 'failed', preTokens: 37 },
  { phase: 'stream-ended', preTokens: 37 },
] as const)(
  'deduplicates automatic starts with native usage and forwards $phase ($preTokens)',
  async ({ phase, preTokens }) => {
    const { adapter, context, callbacks, ports } = setup();
    const debug = jest.spyOn(ports.logger, 'debug');
    const start = jest.fn();
    adapter.setCompactionStartCallback(start);
    context.events.mockImplementation(() =>
      (async function* (): AsyncGenerator<CodexRuntimeEvent> {
        const base = { ...identity, turnId: 'turn' };
        yield {
          ...base,
          sequence: 1,
          type: 'usage',
          usage: { lastRequestTotalTokens: preTokens },
        };
        yield { ...base, sequence: 2, type: 'compaction', phase: 'started' };
        yield { ...base, sequence: 3, type: 'compaction', phase: 'started' };
        if (phase !== 'stream-ended') {
          yield { ...base, sequence: 4, type: 'compaction', phase };
          yield { ...terminal, sequence: 5 };
        }
      })(),
    );
    const stream = await adapter.startChatSession({ tabId });
    const consume = async () => {
      for await (const event of stream) void event;
    };
    if (phase === 'stream-ended') await expect(consume()).rejects.toThrow();
    else await consume();
    if (preTokens === undefined) {
      expect(start).not.toHaveBeenCalled();
      expect(
        debug.mock.calls.filter(
          ([message]) =>
            message ===
            '[CodexChatAdapter] Compaction start skipped: native last-request usage unavailable.',
        ),
      ).toHaveLength(1);
    } else {
      expect(start).toHaveBeenCalledTimes(1);
      expect(start).toHaveBeenCalledWith({
        sessionId: id,
        timestamp: expect.any(Number),
        trigger: 'auto',
        preTokens,
        tabId,
      });
    }
    expect(callbacks.compaction).toHaveBeenCalledTimes(1);
    expect(callbacks.compaction).toHaveBeenCalledWith(
      phase === 'stream-ended' ? 'failed' : phase,
    );
    await adapter.interruptSession(id);
  },
);

it.each([false, true])(
  'coalesces manual compaction and publishes a boundary only on success (failure: %s)',
  async (fails) => {
    const { adapter, context, ports, callbacks } = setup();
    const start = jest.fn();
    const published: FlatStreamEventUnion[] = [];
    adapter.setCompactionStartCallback(start);
    ports.publish = jest.fn(async (_id, stream) => {
      for await (const event of stream) published.push(event);
    });
    await adapter.startChatSession({ tabId });
    const completion = deferred<void>();
    context.compact.mockImplementation(async () => {
      await completion.promise;
      if (fails) throw new Error('Native compaction failed');
    });
    const first = adapter.executeSlashCommand(id, '/compact', {});
    const second = adapter.executeSlashCommand(id, '/compact', {});
    const outcome = Promise.all([first, second]);
    completion.resolve();
    if (fails)
      await expect(outcome).rejects.toMatchObject({ code: 'runtime-failed' });
    else await outcome;
    expect(start).not.toHaveBeenCalled();
    expect(context.compact).toHaveBeenCalledTimes(1);
    if (fails) {
      expect(published).toEqual([]);
      expect(callbacks.error).toHaveBeenCalledTimes(1);
      expect(callbacks.error).toHaveBeenCalledWith(
        'Codex context compaction failed.',
      );
    } else {
      expect(callbacks.error).not.toHaveBeenCalled();
      expect(published).toEqual([
        expect.objectContaining({
          eventType: 'compaction_complete',
          trigger: 'manual',
        }),
      ]);
    }
    await adapter.interruptSession(id);
  },
);

it('narrows adapter errors by instance, not by a lookalike code or name', () => {
  const error: unknown = new CodexChatAdapterError('busy', 'turn');
  expect(isCodexChatAdapterError(error)).toBe(true);
  if (!isCodexChatAdapterError(error))
    throw new Error('Expected adapter error');
  const code: CodexChatAdapterErrorCode = error.code;
  expect(code).toBe('busy');
  for (const value of [
    null,
    undefined,
    'busy',
    new Error('busy'),
    { name: 'CodexChatAdapterError', code: 'busy', operation: 'turn' },
  ])
    expect(isCodexChatAdapterError(value)).toBe(false);
});

it('does not announce manual compaction when the native context has an active turn', async () => {
  const { adapter, context } = setup();
  const start = jest.fn();
  adapter.setCompactionStartCallback(start);
  const stream = await adapter.startChatSession({ tabId });
  const iterator = stream[Symbol.asyncIterator]();
  await iterator.next();
  await expect(
    adapter.executeSlashCommand(id, '/compact', {}),
  ).rejects.toMatchObject({
    code: 'busy',
    operation: 'compact',
  });
  expect(start).not.toHaveBeenCalled();
  expect(context.compact).not.toHaveBeenCalled();
  while (!(await iterator.next()).done) {
    /* Drain the native turn. */
  }
  await adapter.interruptSession(id);
});

function deferred<T>() {
  let complete: ((value: T) => void) | undefined;
  const promise = new Promise<T>((resolve) => {
    complete = resolve;
  });
  return {
    promise,
    resolve(value: T) {
      if (!complete) throw new Error('Deferred promise has no resolver');
      complete(value);
    },
  };
}

it('rejects overlapping resumes of one thread before creating another scope', async () => {
  const { adapter, ports, open, context, dispose } = setup();
  const entered = deferred<void>();
  const finishSave = deferred<void>();
  ports.metadata.save = jest.fn(async () => {
    entered.resolve();
    await finishSave.promise;
  });
  const first = adapter.resumeSession(id, { tabId });
  await entered.promise;
  await expect(
    adapter.resumeSession(id, {
      tabId: SessionId.from('33333333-3333-4333-8333-333333333333'),
    }),
  ).rejects.toMatchObject({ code: 'busy', operation: 'open' });
  expect(open).toHaveBeenCalledTimes(1);
  expect(context.close).not.toHaveBeenCalled();
  expect(dispose).not.toHaveBeenCalled();
  finishSave.resolve();
  await first;
  expect(adapter.owns(tabId)).toBe(false);
  expect(adapter.owns(id)).toBe(true);
  await adapter.reset();
  expect(context.close).toHaveBeenCalledTimes(1);
  expect(dispose).toHaveBeenCalledTimes(1);
});

it('closes the losing context when another open publishes during metadata save', async () => {
  const first = setup();
  const second = setup();
  first.ports.createScope = jest
    .fn()
    .mockImplementationOnce(first.ports.createScope)
    .mockImplementationOnce(second.ports.createScope);
  const entered = deferred<void>();
  const finishSave = deferred<void>();
  first.ports.metadata.save = jest
    .fn()
    .mockImplementationOnce(async () => {
      entered.resolve();
      await finishSave.promise;
    })
    .mockResolvedValue(undefined);
  const losing = first.adapter.startChatSession({ tabId });
  const rejected = expect(losing).rejects.toMatchObject({
    code: 'busy',
    operation: 'open',
  });
  await entered.promise;
  await first.adapter.startChatSession({
    tabId: SessionId.from('33333333-3333-4333-8333-333333333333'),
  });
  finishSave.resolve();
  await rejected;
  expect(first.context.close).toHaveBeenCalledTimes(1);
  expect(first.dispose).toHaveBeenCalledTimes(1);
  expect(second.context.close).not.toHaveBeenCalled();
  expect(first.lifecycle.closed).not.toHaveBeenCalled();
  expect(first.adapter.owns(id)).toBe(true);
  await first.adapter.reset();
  expect(second.context.close).toHaveBeenCalledTimes(1);
  expect(second.dispose).toHaveBeenCalledTimes(1);
});
it('releases staged lifecycle state when cancellation arrives during metadata save', async () => {
  const { adapter, ports, lifecycle, context, dispose } = setup();
  const entered = deferred<void>();
  const finishSave = deferred<void>();
  ports.metadata.save = jest.fn(async () => {
    entered.resolve();
    await finishSave.promise;
  });
  const opening = adapter.startChatSession({ tabId });
  const rejected = expect(opening).rejects.toMatchObject({ code: 'cancelled' });
  await entered.promise;
  expect(lifecycle.opened).toHaveBeenCalledTimes(1);
  adapter.endSession(tabId);
  finishSave.resolve();
  await rejected;
  expect(lifecycle.closed).toHaveBeenCalledTimes(1);
  expect(lifecycle.closed).toHaveBeenCalledWith(id);
  expect(context.startTurn).not.toHaveBeenCalled();
  expect(context.close).toHaveBeenCalledTimes(1);
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(adapter.owns(id)).toBe(false);
});

it.each(['end', 'interrupt'] as const)(
  'cancels a pending resume by thread id (%s)',
  async (method) => {
    const { adapter, open, context, ports, dispose } = setup();
    const entered = deferred<void>();
    const pending = deferred<jest.Mocked<CodexContext>>();
    open.mockImplementation(async () => {
      entered.resolve();
      return pending.promise;
    });
    const opening = adapter.resumeSession(id, { tabId });
    const rejected = expect(opening).rejects.toMatchObject({
      code: 'cancelled',
    });
    await entered.promise;
    expect(adapter.owns(id)).toBe(true);
    expect(adapter.owns(tabId)).toBe(true);
    if (method === 'end') adapter.endSession(id);
    else await expect(adapter.interruptSession(id)).resolves.toBeUndefined();
    expect(adapter.isSessionActive(id)).toBe(false);
    expect(adapter.isSessionActive(tabId)).toBe(false);
    pending.resolve(context);
    await rejected;
    await expect(opening).rejects.toBeInstanceOf(CodexChatAdapterError);
    expect(ports.logger.error).not.toHaveBeenCalled();
    expect(ports.metadata.save).not.toHaveBeenCalled();
    expect(context.startTurn).not.toHaveBeenCalled();
    expect(context.close).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(adapter.owns(id)).toBe(false);
    expect(adapter.owns(tabId)).toBe(false);
  },
);

it.each(['end', 'interrupt'] as const)(
  'close the tab during a native open (%s)',
  async (method) => {
    const { adapter, open, context, ports, dispose } = setup();
    const pending = deferred<jest.Mocked<CodexContext>>();
    const entered = deferred<void>();
    open.mockImplementation(async () => {
      entered.resolve();
      return pending.promise;
    });
    const resolved = jest.fn();
    adapter.setSessionIdResolvedCallback(resolved);
    const opening = adapter.startChatSession({ tabId });
    const rejected = expect(opening).rejects.toMatchObject({
      code: 'cancelled',
    });
    await entered.promise;
    expect(adapter.owns(tabId)).toBe(true);
    expect(adapter.isSessionActive(tabId)).toBe(true);
    expect(adapter.canSendFollowUp(tabId)).toBe(false);
    if (method === 'end') adapter.endSession(tabId);
    else await adapter.interruptSession(tabId);
    expect(adapter.isSessionActive(tabId)).toBe(false);
    pending.resolve(context);
    await rejected;
    expect(ports.metadata.save).not.toHaveBeenCalled();
    expect(resolved).not.toHaveBeenCalled();
    expect(context.startTurn).not.toHaveBeenCalled();
    expect(context.close).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(adapter.owns(tabId)).toBe(false);
    expect(adapter.owns(id)).toBe(false);
  },
);

it('uses execution slugs and prefers the default catalog entry for duplicate slugs', async () => {
  const { adapter, context, open } = setup();
  context.listModels.mockResolvedValue([
    { id: 'alias', model: 'gpt', displayName: 'Alias', isDefault: false },
    {
      id: 'default-key',
      model: 'gpt',
      displayName: 'Default',
      isDefault: true,
    },
    { id: 'later', model: 'gpt', displayName: 'Later', isDefault: false },
  ]);
  const stream = await adapter.startChatSession({ tabId, model: 'gpt' });
  for await (const event of stream) void event;
  expect(open).toHaveBeenCalledWith(
    expect.objectContaining({ model: 'gpt' }),
    undefined,
    undefined,
  );
  const models = await adapter.listSessionModels(id);
  expect(models).toEqual([{ value: 'gpt', displayName: 'Default' }]);
  await adapter.setSessionModel(id, models[0].value);
  expect(context.updateNextTurn).toHaveBeenCalledWith({ model: 'gpt' });
  await adapter.interruptSession(id);
});

it('applies Stop requested before the startTurn receipt arrives', async () => {
  const { adapter, context } = setup();
  const receipt = deferred<Awaited<ReturnType<CodexContext['startTurn']>>>();
  context.startTurn.mockReturnValue(receipt.promise);
  const stream = await adapter.startChatSession({ tabId });
  const iterator = stream[Symbol.asyncIterator]();
  const next = iterator.next();
  expect(await adapter.interruptCurrentTurn(id)).toBe(true);
  expect(adapter.canSendFollowUp(id)).toBe(false);
  receipt.resolve({ threadId: id, turnId: 'turn', revision: 1 });
  await next;
  expect(context.interrupt).toHaveBeenCalledWith('turn');
  while (!(await iterator.next()).done) {
    /* Drain terminal. */
  }
  expect(adapter.canSendFollowUp(id)).toBe(true);
  await adapter.interruptSession(id);
});

it('keeps an idle native thread after Stop', async () => {
  const { adapter, context, open } = setup();
  const stream = await adapter.startChatSession({ tabId });
  for await (const event of stream) void event;
  await adapter.interruptSession(id);
  expect(context.interrupt).not.toHaveBeenCalled();
  expect(context.close).not.toHaveBeenCalled();
  expect(adapter.canSendFollowUp(id)).toBe(true);
  await adapter.sendMessageToSession(id, 'still here');
  expect(open).toHaveBeenCalledTimes(1);
});

it('cancels an approval on Stop and keeps the thread for a send and compact', async () => {
  const { adapter, context, sink, ports, open } = setup();
  const stopped = deferred<void>();
  context.events.mockImplementation(() =>
    (async function* () {
      yield {
        ...identity,
        turnId: 'turn',
        sequence: 1,
        type: 'textDelta' as const,
        itemId: 'item',
        delta: 'hello',
      };
      await stopped.promise;
      yield terminal;
    })(),
  );
  context.interrupt.mockImplementation(async () => {
    stopped.resolve();
    return true;
  });
  const stream = await adapter.startChatSession({ tabId });
  const iterator = stream[Symbol.asyncIterator]();
  await iterator.next();
  const request = {
    ...identity,
    turnId: 'turn',
    requestId: 7,
    kind: 'command' as const,
    message: 'Run?',
    details: {},
  };
  const approval = sink().request(request, new AbortController().signal);
  await adapter.interruptSession(id);
  await expect(approval).resolves.toBe('cancel');
  expect(ports.presentation.cancelPrompt).toHaveBeenCalledTimes(1);
  await expect(
    (async () => {
      while (!(await iterator.next()).done) {
        /* Drain. */
      }
    })(),
  ).rejects.toMatchObject({ code: 'cancelled' });
  expect(context.close).not.toHaveBeenCalled();
  expect(adapter.canSendFollowUp(id)).toBe(true);
  context.events.mockImplementation(() =>
    (async function* () {
      yield terminal;
    })(),
  );
  await adapter.sendMessageToSession(id, 'next');
  await waitFor(() => adapter.canSendFollowUp(id));
  await adapter.executeSlashCommand(id, '/compact', {});
  expect(context.compact).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledTimes(1);
});

it('preserves the runtime refusal when a stored thread changes execution profile', async () => {
  const { adapter, open } = setup();
  const refusal = new CodexResumeProfileChangedError();
  open.mockRejectedValue(refusal);
  await expect(adapter.resumeSession(id, { tabId })).rejects.toMatchObject({
    code: 'resume-profile-changed',
    cause: refusal,
  });
});

it.each(['rejected', 'missing-terminal'] as const)(
  'closes after a %s interrupt and resumes the stored thread',
  async (mode) => {
    const first = setup();
    const second = setup();
    const { adapter, context, open } = first;
    first.ports.createScope = jest
      .fn()
      .mockImplementationOnce(first.ports.createScope)
      .mockImplementationOnce(second.ports.createScope);
    const stopped = deferred<void>();
    context.events.mockImplementation(() =>
      (async function* () {
        yield {
          ...identity,
          turnId: 'turn',
          sequence: 1,
          type: 'textDelta' as const,
          itemId: 'item',
          delta: 'hello',
        };
        await stopped.promise;
      })(),
    );
    context.interrupt.mockImplementation(async () => {
      stopped.resolve();
      if (mode === 'rejected') throw new Error('interrupt failed');
      return true;
    });
    const stream = await adapter.startChatSession({ tabId });
    const iterator = stream[Symbol.asyncIterator]();
    await iterator.next();
    if (mode === 'rejected')
      await expect(adapter.interruptSession(id)).rejects.toMatchObject({
        code: 'runtime-failed',
      });
    else await adapter.interruptSession(id);
    await expect(
      (async () => {
        while (!(await iterator.next()).done) {
          /* Drain. */
        }
      })(),
    ).rejects.toMatchObject({ code: 'cancelled' });
    expect(context.close).toHaveBeenCalledTimes(1);
    expect(adapter.isSessionActive(id)).toBe(false);
    const resumed = await adapter.resumeSession(id, { prompt: 'next' });
    for await (const event of resumed) void event;
    expect(open).toHaveBeenCalledTimes(1);
    expect(second.open).toHaveBeenCalledWith(profile, identity, undefined);
    await adapter.executeSlashCommand(id, '/compact', {});
    expect(second.context.compact).toHaveBeenCalledTimes(1);
  },
);

it('keeps busy after consumer return until the interrupted turn terminal', async () => {
  const { adapter, context, callbacks } = setup();
  const finished = deferred<void>();
  const delivered = deferred<void>();
  callbacks.result.mockImplementation(() => delivered.resolve());
  context.events.mockImplementation(() =>
    (async function* () {
      yield {
        ...identity,
        turnId: 'turn',
        sequence: 1,
        type: 'textDelta' as const,
        itemId: 'item',
        delta: 'hello',
      };
      await finished.promise;
      yield terminal;
    })(),
  );
  const stream = await adapter.startChatSession({ tabId });
  const iterator = stream[Symbol.asyncIterator]();
  await iterator.next();
  await iterator.return?.();
  expect(adapter.canSendFollowUp(id)).toBe(false);
  await expect(
    adapter.sendMessageToSession(id, 'too soon'),
  ).rejects.toMatchObject({ code: 'busy' });
  finished.resolve();
  await delivered.promise;
  // Cleanup completes after the result callback and iterator return.
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(adapter.canSendFollowUp(id)).toBe(true);
  expect(context.interrupt).toHaveBeenCalledTimes(1);
  await adapter.interruptSession(id);
});

it('refuses live stats without exact resumed session history', () => {
  const { adapter } = setup();
  expect(() => adapter.setLiveStatsCallback()).toThrow(
    'Codex chat liveStats: unsupported',
  );
});

it.each(['end', 'interrupt'] as const)(
  'cancel during save (%s)',
  async (method) => {
    const { adapter, context, ports, dispose } = setup();
    const entered = deferred<void>();
    const finishSave = deferred<void>();
    const saved = jest.fn();
    const save = jest.fn(async () => {
      entered.resolve();
      await finishSave.promise;
      saved(id, identity);
    });
    ports.metadata.save = save;
    const resolved = jest.fn();
    adapter.setSessionIdResolvedCallback(resolved);
    const opening = adapter.startChatSession({ tabId });
    const rejected = expect(opening).rejects.toMatchObject({
      code: 'cancelled',
    });
    await entered.promise;
    expect(adapter.owns(tabId)).toBe(true);
    if (method === 'end') adapter.endSession(tabId);
    else await adapter.interruptSession(tabId);
    expect(saved).not.toHaveBeenCalled();
    expect(context.close).not.toHaveBeenCalled();
    expect(adapter.canSendFollowUp(tabId)).toBe(false);
    finishSave.resolve();
    await rejected;
    expect(save).toHaveBeenCalledTimes(1);
    expect(saved).toHaveBeenCalledWith(id, identity);
    expect(resolved).not.toHaveBeenCalled();
    expect(ports.publish).not.toHaveBeenCalled();
    expect(context.startTurn).not.toHaveBeenCalled();
    expect(context.close).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(adapter.owns(tabId)).toBe(false);
    expect(adapter.owns(id)).toBe(false);
    expect(adapter.isSessionActive(tabId)).toBe(false);
    expect(adapter.isSessionActive(id)).toBe(false);
    expect(adapter.canSendFollowUp(id)).toBe(false);
  },
);

it('starts a follow-up turn and publishes its stream when an async question is answered after turn completion', async () => {
  const { adapter, context, ports, setUserInputAnswerHandler } = setup();
  let answerHandler:
    ((answer: CodexUserInputAnswer) => Promise<void>) | undefined;
  setUserInputAnswerHandler.mockImplementation((handler) => {
    answerHandler = handler;
  });
  let turnCount = 0;
  context.startTurn.mockImplementation(async () => ({
    threadId: id,
    turnId: `turn-${++turnCount}`,
    revision: turnCount,
  }));
  context.events
    .mockImplementationOnce(() =>
      (async function* () {
        yield {
          ...identity,
          turnId: 'turn-1',
          sequence: 1,
          type: 'userInputAsync' as const,
          itemId: 'q-1',
          presentation: 'card' as const,
          text: 'Choose one',
          questions: [{ title: 'Proceed?', options: ['Yes', 'No'] }],
        };
        yield {
          ...terminal,
          turnId: 'turn-1',
        };
      })(),
    )
    .mockImplementationOnce(() =>
      (async function* () {
        yield {
          ...identity,
          turnId: 'turn-2',
          sequence: 3,
          type: 'textDelta' as const,
          itemId: 'msg-2',
          delta: 'Continuing with Yes.',
        };
        yield {
          ...identity,
          turnId: 'turn-2',
          sequence: 4,
          type: 'textFinal' as const,
          itemId: 'msg-2',
          text: 'Continuing with Yes.',
        };
        yield {
          ...terminal,
          turnId: 'turn-2',
          sequence: 5,
        };
      })(),
    )
    .mockImplementationOnce(() =>
      (async function* () {
        yield {
          ...terminal,
          turnId: 'turn-3',
          sequence: 6,
        };
      })(),
    );

  const publishedEvents: FlatStreamEventUnion[] = [];
  ports.publish = jest.fn(async (_sessionId, stream) => {
    for await (const event of stream) {
      publishedEvents.push(event);
    }
  });

  const initialStream = await adapter.startChatSession({
    tabId,
    prompt: 'Deploy',
  });
  for await (const event of initialStream) {
    void event;
  }

  expect(adapter.isSessionActive(id)).toBe(true);
  expect(adapter.canSendFollowUp(id)).toBe(true);
  expect(answerHandler).toBeDefined();

  const answerText =
    'User has answered your questions: "Proceed?"="Yes". You can now continue with the user\'s answers in mind.';
  await answerHandler?.({
    threadId: id,
    turnId: 'turn-1',
    itemId: 'q-1',
    text: answerText,
  });
  await waitFor(() => adapter.canSendFollowUp(id));

  expect(context.steer).not.toHaveBeenCalled();
  expect(context.startTurn).toHaveBeenCalledTimes(2);
  expect(context.startTurn).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({
      text: answerText,
      preservePendingUserInput: true,
    }),
  );
  expect(ports.publish).toHaveBeenCalledTimes(1);
  expect(ports.publish).toHaveBeenCalledWith(id, expect.anything());
  expect(publishedEvents).toContainEqual(
    expect.objectContaining({
      eventType: 'text_delta',
      delta: 'Continuing with Yes.',
    }),
  );
  expect(publishedEvents).toContainEqual(
    expect.objectContaining({
      eventType: 'message_complete',
      stopReason: 'completed',
    }),
  );
  expect(adapter.isSessionActive(id)).toBe(true);
  expect(adapter.getSessionToken(id)).not.toBeNull();
  await expect(
    adapter.endSessionIfTokenMatches(id, adapter.getSessionToken(id) ?? ''),
  ).resolves.toBe(false);
  expect(adapter.isSessionActive(id)).toBe(true);

  await adapter.sendMessageToSession(id, 'Follow-up after answer');
  await waitFor(() => adapter.canSendFollowUp(id));
  expect(context.startTurn).toHaveBeenCalledTimes(3);
  expect(context.startTurn).toHaveBeenNthCalledWith(
    3,
    expect.objectContaining({ text: 'Follow-up after answer' }),
  );
  expect(context.startTurn.mock.calls[2]?.[0]).not.toHaveProperty(
    'preservePendingUserInput',
  );
  expect(ports.publish).toHaveBeenCalledTimes(2);
  expect(adapter.isSessionActive(id)).toBe(true);

  await adapter.closeSession(id);
});

it('steers the active turn when an async question is answered before the turn finishes and cancels pending questions on idle Stop', async () => {
  const {
    adapter,
    context,
    setUserInputAnswerHandler,
    cancelPendingUserInput,
  } = setup();
  let answerHandler:
    ((answer: CodexUserInputAnswer) => Promise<void>) | undefined;
  setUserInputAnswerHandler.mockImplementation((handler) => {
    answerHandler = handler;
  });
  const finishTurn = deferred<void>();
  context.events.mockImplementationOnce(() =>
    (async function* () {
      yield {
        ...identity,
        turnId: 'turn',
        sequence: 1,
        type: 'textDelta' as const,
        itemId: 'item',
        delta: 'waiting',
      };
      await finishTurn.promise;
      yield terminal;
    })(),
  );

  const stream = await adapter.startChatSession({ tabId });
  const iterator = stream[Symbol.asyncIterator]();
  await iterator.next();

  await answerHandler?.({
    threadId: id,
    turnId: 'turn',
    itemId: 'q-live',
    text: 'Answered while live',
  });
  expect(context.steer).toHaveBeenCalledWith(
    { text: 'Answered while live' },
    'turn',
  );

  finishTurn.resolve();
  while (!(await iterator.next()).done) {
    /* Drain terminal. */
  }

  await adapter.interruptSession(id);
  expect(cancelPendingUserInput).toHaveBeenCalledTimes(1);
  expect(adapter.isSessionActive(id)).toBe(true);

  await adapter.closeSession(id);
});

it('publishes a visible notice when delivery of an async answer fails', async () => {
  const { adapter, context, ports, setUserInputAnswerHandler } = setup();
  let answerHandler:
    ((answer: CodexUserInputAnswer) => Promise<void>) | undefined;
  setUserInputAnswerHandler.mockImplementation((handler) => {
    answerHandler = handler;
  });
  const finishTurn = deferred<void>();
  context.events.mockImplementationOnce(() =>
    (async function* () {
      yield {
        ...identity,
        turnId: 'turn',
        sequence: 1,
        type: 'textDelta' as const,
        itemId: 'item',
        delta: 'waiting',
      };
      await finishTurn.promise;
      yield terminal;
    })(),
  );
  context.steer.mockRejectedValueOnce(new Error('steer failed'));

  const stream = await adapter.startChatSession({ tabId });
  const iterator = stream[Symbol.asyncIterator]();
  await iterator.next();

  await expect(
    answerHandler?.({
      threadId: id,
      turnId: 'turn',
      itemId: 'q-fail',
      text: 'lost answer',
    }),
  ).rejects.toBeDefined();
  expect(ports.publishNotice).toHaveBeenCalledWith(
    id,
    expect.arrayContaining([
      expect.objectContaining({ eventType: 'message_complete' }),
      expect.objectContaining({
        eventType: 'text_delta',
        delta: expect.stringContaining('could not be delivered'),
      }),
    ]),
  );
  expect(adapter.canSendFollowUp(id)).toBe(false);
  expect(ports.publish).not.toHaveBeenCalled();

  finishTurn.resolve();
  while (!(await iterator.next()).done) {
    /* Drain terminal. */
  }
  await adapter.closeSession(id);
});

it('shows the failure notice and starts no new turn when Codex refuses a steer for a live turn', async () => {
  const { adapter, context, ports, setUserInputAnswerHandler } = setup();
  let answerHandler:
    ((answer: CodexUserInputAnswer) => Promise<void>) | undefined;
  setUserInputAnswerHandler.mockImplementation((handler) => {
    answerHandler = handler;
  });
  const finishTurn = deferred<void>();
  context.events.mockImplementationOnce(() =>
    (async function* () {
      yield {
        ...identity,
        turnId: 'turn',
        sequence: 1,
        type: 'textDelta' as const,
        itemId: 'item',
        delta: 'waiting',
      };
      await finishTurn.promise;
      yield terminal;
    })(),
  );
  context.steer.mockRejectedValueOnce(
    new CodexRequestRejectedError('turn/steer', -32600, 'codexRequestRejected'),
  );

  const stream = await adapter.startChatSession({ tabId });
  const iterator = stream[Symbol.asyncIterator]();
  await iterator.next();

  await expect(
    answerHandler?.({
      threadId: id,
      turnId: 'turn',
      itemId: 'q-refused',
      text: 'refused answer',
    }),
  ).rejects.toBeDefined();

  finishTurn.resolve();
  while (!(await iterator.next()).done) {
    /* Drain terminal. */
  }
  expect(ports.publishNotice).toHaveBeenCalledWith(
    id,
    expect.arrayContaining([
      expect.objectContaining({
        eventType: 'text_delta',
        delta: expect.stringContaining('could not be delivered'),
      }),
    ]),
  );
  expect(context.startTurn).toHaveBeenCalledTimes(1);
  await adapter.closeSession(id);
});

it('discards a queued async answer when the user stops the turn before delivery', async () => {
  const { adapter, context, ports, setUserInputAnswerHandler } = setup();
  let answerHandler:
    ((answer: CodexUserInputAnswer) => Promise<void>) | undefined;
  setUserInputAnswerHandler.mockImplementation((handler) => {
    answerHandler = handler;
  });
  const finishTurn = deferred<void>();
  context.events.mockImplementationOnce(() =>
    (async function* () {
      yield {
        ...identity,
        turnId: 'turn',
        sequence: 1,
        type: 'textDelta' as const,
        itemId: 'item',
        delta: 'waiting',
      };
      await finishTurn.promise;
      yield terminal;
    })(),
  );
  // The turn ended on the server side, so the answer waits for a new turn.
  context.steer.mockRejectedValueOnce(
    new CodexRequestRejectedError(
      'turn/steer',
      -32600,
      'codexTurnNoLongerActive',
    ),
  );

  const stream = await adapter.startChatSession({ tabId });
  const iterator = stream[Symbol.asyncIterator]();
  await iterator.next();

  const delivery = answerHandler?.({
    threadId: id,
    turnId: 'turn',
    itemId: 'q-stopped',
    text: 'answer before Stop',
  });
  await waitFor(() => context.steer.mock.calls.length === 1);
  await adapter.interruptSession(id);

  finishTurn.resolve();
  // The stopped turn ends its stream as cancelled.
  await expect(
    (async () => {
      while (!(await iterator.next()).done) {
        /* Drain terminal. */
      }
    })(),
  ).rejects.toThrow('cancelled');
  await delivery;

  expect(context.startTurn).toHaveBeenCalledTimes(1);
  expect(ports.publish).not.toHaveBeenCalled();
  expect(ports.logger.warn).toHaveBeenCalledWith(
    'Codex answer was discarded because the user stopped the turn.',
    { code: 'codex-user-input-cancelled' },
  );
  await adapter.closeSession(id);
});

it('does not start an answer turn when Stop arrives before stream admission', async () => {
  const { adapter, context, ports, setUserInputAnswerHandler } = setup();
  let answerHandler:
    ((answer: CodexUserInputAnswer) => Promise<void>) | undefined;
  setUserInputAnswerHandler.mockImplementation((handler) => {
    answerHandler = handler;
  });
  const initialStream = await adapter.startChatSession({ tabId });
  for await (const event of initialStream) void event;
  ports.publish = jest.fn(async (_sessionId, stream) => {
    await adapter.interruptSession(id);
    for await (const event of stream) void event;
  });

  await answerHandler?.({
    threadId: id,
    turnId: 'turn',
    itemId: 'q-race',
    text: 'answer before delayed admission',
  });

  expect(context.startTurn).toHaveBeenCalledTimes(1);
  await adapter.closeSession(id);
});

it('holds page questions for the lifetime of a questionCards: "page" session and releases on close', async () => {
  const release = jest.fn();
  const holdPageQuestions = jest.fn(() => release);
  const { adapter, ports } = setup();
  Object.assign(ports, { holdPageQuestions });

  const stream = await adapter.startChatSession({
    tabId,
    questionCards: 'page',
    prompt: 'hello',
  });
  for await (const event of stream) void event;

  expect(holdPageQuestions).toHaveBeenCalledTimes(1);
  expect(holdPageQuestions).toHaveBeenCalledWith(tabId);
  expect(release).not.toHaveBeenCalled();

  await adapter.closeSession(id);
  expect(release).toHaveBeenCalledTimes(1);
});

it('releases the page-question hold when opening a session fails', async () => {
  const release = jest.fn();
  const holdPageQuestions = jest.fn(() => release);
  const { adapter, ports, open } = setup();
  Object.assign(ports, { holdPageQuestions });
  open.mockRejectedValueOnce(new Error('open failed'));

  await expect(
    adapter.startChatSession({ tabId, questionCards: 'page', prompt: 'hello' }),
  ).rejects.toThrow();

  expect(holdPageQuestions).toHaveBeenCalledWith(tabId);
  expect(release).toHaveBeenCalledTimes(1);
});

it('does not hold page questions when questionCards is absent', async () => {
  const holdPageQuestions = jest.fn(() => jest.fn());
  const { adapter, ports } = setup();
  Object.assign(ports, { holdPageQuestions });

  const stream = await adapter.startChatSession({ tabId, prompt: 'hello' });
  for await (const event of stream) void event;

  expect(holdPageQuestions).not.toHaveBeenCalled();
  await adapter.closeSession(id);
});

it('persists page-question mode and re-acquires the hold on metadata-only resume through the real permission handler', async () => {
  const storage = createMockStateStorage();
  const logger = mockLogger();
  const store = new SessionMetadataStore(storage, logger);
  const sent: Array<{ type: string; payload: unknown }> = [];
  const subagentRegistry = {
    getToolCallIdByAgentId: jest.fn(() => null),
    get: jest.fn(() => undefined),
  };
  const webviewManager = {
    sendMessage: jest.fn(
      async (_view: string, type: string, payload: unknown) => {
        sent.push({ type, payload });
        return true;
      },
    ),
  };
  const permissionHandler = new SdkPermissionHandler(
    logger,
    subagentRegistry as unknown as ConstructorParameters<
      typeof SdkPermissionHandler
    >[1],
    webviewManager as unknown as ConstructorParameters<
      typeof SdkPermissionHandler
    >[2],
  );
  const { adapter, ports } = setup();
  Object.assign(ports, {
    metadata: {
      ...createCodexChatMetadataPort(store, store),
      completedTurn: jest.fn(async () => undefined),
    },
    holdPageQuestions: (tab: string) =>
      permissionHandler.holdPageQuestions(tab),
  });

  try {
    const startStream = await adapter.startChatSession({
      tabId,
      questionCards: 'page',
      prompt: 'start wizard',
    });
    for await (const event of startStream) void event;

    expect(sessionQuestionCards(await store.get(id))).toBe('page');
    const permissionTabId = TabId.from(tabId);
    const ask = () =>
      permissionHandler.createCallback(id, undefined, permissionTabId)(
        'AskUserQuestion',
        {
          questions: [
            {
              question: 'Continue?',
              header: 'Step',
              options: [{ label: 'Yes' }],
            },
          ],
        },
        {
          signal: new AbortController().signal,
          toolUseID: 'tool-q',
          requestId: 'tool-q',
        },
      );

    await expect(ask()).resolves.toEqual({
      behavior: 'deny',
      message: PAGE_QUESTION_DENY_MESSAGE,
      interrupt: false,
    });
    expect(sent).toEqual([]);

    await adapter.closeSession(id);
    const openAskAc = new AbortController();
    const whileClosed = permissionHandler.createCallback(
      id,
      undefined,
      permissionTabId,
    )(
      'AskUserQuestion',
      {
        questions: [
          {
            question: 'Continue?',
            header: 'Step',
            options: [{ label: 'Yes' }],
          },
        ],
      },
      {
        signal: openAskAc.signal,
        toolUseID: 'tool-q-closed',
        requestId: 'tool-q-closed',
      },
    );
    await Promise.resolve();
    expect(
      sent.filter((m) => m.type === MESSAGE_TYPES.ASK_USER_QUESTION_REQUEST),
    ).toHaveLength(1);
    openAskAc.abort();
    await whileClosed;

    sent.length = 0;
    ports.createScope = setup().ports.createScope;
    const resumedStream = await adapter.resumeSession(id, {
      tabId,
      prompt: 'recover without flag',
    });
    for await (const event of resumedStream) void event;

    await expect(ask()).resolves.toEqual({
      behavior: 'deny',
      message: PAGE_QUESTION_DENY_MESSAGE,
      interrupt: false,
    });
    expect(sent).toEqual([]);

    await adapter.closeSession(id);
  } finally {
    await flushSessionMetadataStores();
  }
});

it('keeps question cards on a cards resume of a stored page session without rewriting the store', async () => {
  const store = new SessionMetadataStore(
    createMockStateStorage(),
    mockLogger(),
  );
  const release = jest.fn();
  const holdPageQuestions = jest.fn(() => release);
  const { adapter, ports } = setup();
  Object.assign(ports, {
    metadata: {
      ...createCodexChatMetadataPort(store, store),
      completedTurn: jest.fn(async () => undefined),
    },
    holdPageQuestions,
  });
  const drain = async (stream: AsyncIterable<unknown>) => {
    for await (const event of stream) void event;
  };

  try {
    await drain(
      await adapter.startChatSession({
        tabId,
        questionCards: 'page',
        prompt: 'start',
      }),
    );
    await adapter.closeSession(id);
    expect(holdPageQuestions).toHaveBeenCalledTimes(1);

    ports.createScope = setup().ports.createScope;
    await drain(
      await adapter.resumeSession(id, {
        tabId,
        questionCards: 'cards',
        prompt: 'remote',
      }),
    );
    expect(holdPageQuestions).toHaveBeenCalledTimes(1);
    expect(sessionQuestionCards(await store.get(id))).toBe('page');
    await adapter.closeSession(id);

    ports.createScope = setup().ports.createScope;
    await drain(await adapter.resumeSession(id, { tabId, prompt: 'desktop' }));
    expect(holdPageQuestions).toHaveBeenCalledTimes(2);
    await adapter.closeSession(id);
  } finally {
    await flushSessionMetadataStores();
  }
});

it.each(['send', 'resume'] as const)(
  'moves the page-question hold of an open thread with each %s',
  async (path) => {
    const release = jest.fn();
    const holdPageQuestions = jest.fn(() => release);
    const { adapter, ports } = setup();
    Object.assign(ports, { holdPageQuestions });
    const turn = async (questionCards?: 'page' | 'cards') => {
      if (path === 'send') {
        await adapter.sendMessageToSession(id, 'next', {
          ...(questionCards && { questionCards }),
        });
        await new Promise((resolve) => setImmediate(resolve));
      } else {
        const stream = await adapter.resumeSession(id, {
          tabId,
          prompt: 'next',
          ...(questionCards && { questionCards }),
        });
        for await (const event of stream) void event;
      }
    };

    const start = await adapter.startChatSession({
      tabId,
      questionCards: 'page',
      prompt: 'one',
    });
    for await (const event of start) void event;

    await turn();
    expect(release).not.toHaveBeenCalled();
    await turn('cards');
    expect(release).toHaveBeenCalledTimes(1);
    expect(holdPageQuestions).toHaveBeenCalledTimes(1);
    await turn('page');
    expect(holdPageQuestions).toHaveBeenCalledTimes(2);
    expect(release).toHaveBeenCalledTimes(1);

    await adapter.closeSession(id);
    expect(release).toHaveBeenCalledTimes(2);
  },
);

it('rejects a live resume with mismatched tab binding before acquiring a page-question hold', async () => {
  const otherTab = SessionId.from('33333333-3333-4333-8333-333333333333');
  const release = jest.fn();
  const holdPageQuestions = jest.fn(() => release);
  const { adapter, ports, context } = setup();
  Object.assign(ports, { holdPageQuestions });

  const stream = await adapter.startChatSession({ tabId, prompt: 'ordinary' });
  for await (const event of stream) void event;

  await expect(
    adapter.resumeSession(id, {
      tabId: otherTab,
      questionCards: 'page',
      prompt: 'hijack',
    }),
  ).rejects.toMatchObject({ code: 'identity-mismatch' });

  expect(holdPageQuestions).not.toHaveBeenCalled();
  expect(release).not.toHaveBeenCalled();
  expect(context.startTurn).toHaveBeenCalledTimes(1);

  await adapter.closeSession(id);
});

it('rejects a busy live resume before acquiring a page-question hold', async () => {
  const otherTab = SessionId.from('33333333-3333-4333-8333-333333333333');
  const release = jest.fn();
  const holdPageQuestions = jest.fn(() => release);
  const { adapter, ports, context } = setup();
  Object.assign(ports, { holdPageQuestions });
  const finishTurn = deferred<void>();
  context.events.mockImplementationOnce(() =>
    (async function* () {
      await finishTurn.promise;
      yield terminal;
    })(),
  );

  const stream = await adapter.startChatSession({ tabId, prompt: 'busy' });
  const iterator = stream[Symbol.asyncIterator]();
  const firstNext = iterator.next();
  await Promise.resolve();

  await expect(
    adapter.resumeSession(id, {
      tabId,
      questionCards: 'page',
      prompt: 'same-tab-while-busy',
    }),
  ).rejects.toMatchObject({ code: 'busy', operation: 'turn' });
  await expect(
    adapter.resumeSession(id, {
      tabId: otherTab,
      questionCards: 'page',
      prompt: 'other-tab-while-busy',
    }),
  ).rejects.toMatchObject({ code: 'identity-mismatch' });

  expect(holdPageQuestions).not.toHaveBeenCalled();
  finishTurn.resolve();
  await firstNext;
  while (!(await iterator.next()).done) {
    /* drain */
  }
  await adapter.closeSession(id);
});

it('unwinds a newly acquired page-question hold if a closed resume fails after hold acquisition', async () => {
  const release = jest.fn();
  const holdPageQuestions = jest.fn(() => release);
  const { adapter, ports } = setup();
  Object.assign(ports, { holdPageQuestions });
  ports.metadata.save = jest
    .fn()
    .mockRejectedValueOnce(new Error('save failed'));

  await expect(
    adapter.resumeSession(id, {
      tabId,
      questionCards: 'page',
      prompt: 'resume',
    }),
  ).rejects.toMatchObject({ code: 'runtime-failed' });

  expect(holdPageQuestions).toHaveBeenCalledTimes(1);
  expect(release).toHaveBeenCalledTimes(1);
});

it('does not acquire a hold when closed-session resume admission is refused', async () => {
  const holdPageQuestions = jest.fn(() => jest.fn());
  const { adapter, ports } = setup();
  Object.assign(ports, { holdPageQuestions });
  ports.driver.admit = jest.fn(async () => {
    throw new CodexChatAdapterError('busy', 'admit');
  });

  await expect(
    adapter.resumeSession(id, {
      tabId,
      questionCards: 'page',
      prompt: 'resume',
    }),
  ).rejects.toMatchObject({ code: 'busy' });

  expect(holdPageQuestions).not.toHaveBeenCalled();
});

it('reuses the page-question hold across repeated same-tab live resumes without double counting', async () => {
  const release = jest.fn();
  const holdPageQuestions = jest.fn(() => release);
  const { adapter, ports } = setup();
  Object.assign(ports, { holdPageQuestions });

  const start = await adapter.startChatSession({
    tabId,
    questionCards: 'page',
    prompt: 'one',
  });
  for await (const event of start) void event;

  const second = await adapter.resumeSession(id, {
    tabId,
    questionCards: 'page',
    prompt: 'two',
  });
  for await (const event of second) void event;

  const third = await adapter.resumeSession(id, {
    tabId,
    questionCards: 'page',
    prompt: 'three',
  });
  for await (const event of third) void event;

  expect(holdPageQuestions).toHaveBeenCalledTimes(1);
  expect(release).not.toHaveBeenCalled();

  await adapter.closeSession(id);
  expect(release).toHaveBeenCalledTimes(1);
});

it('does not skip hold release or runtime teardown when sessions.closed throws synchronously', async () => {
  const release = jest.fn();
  const holdPageQuestions = jest.fn(() => release);
  const leaseRelease = jest.fn();
  const hookError = new Error('closed hook failed');
  const { adapter, ports, lifecycle, context, dispose } = setup();
  Object.assign(ports, {
    holdPageQuestions,
    driver: { admit: jest.fn(async () => ({ release: leaseRelease })) },
  });
  lifecycle.closed.mockImplementation(() => {
    throw hookError;
  });

  const stream = await adapter.startChatSession({
    tabId,
    questionCards: 'page',
    prompt: 'hello',
  });
  for await (const event of stream) void event;

  await expect(adapter.closeSession(id)).resolves.toBeUndefined();
  await expect(adapter.closeSession(id)).resolves.toBeUndefined();

  expect(lifecycle.closed).toHaveBeenCalledTimes(1);
  expect(release).toHaveBeenCalledTimes(1);
  expect(context.close).toHaveBeenCalledTimes(1);
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(leaseRelease).toHaveBeenCalledTimes(1);
  expect(ports.logger.error).toHaveBeenCalledWith(
    '[CodexChatAdapter] runtime-failed: lifecycle cleanup.',
    hookError,
  );
});

it('releases page-question holds exactly once on reset, dispose, endSession, and live resume', async () => {
  // 1. reset()
  {
    const release = jest.fn();
    const { adapter, ports } = setup();
    Object.assign(ports, { holdPageQuestions: jest.fn(() => release) });
    const stream = await adapter.startChatSession({
      tabId,
      questionCards: 'page',
      prompt: 'reset-case',
    });
    for await (const event of stream) void event;
    await adapter.reset();
    await adapter.reset();
    expect(release).toHaveBeenCalledTimes(1);
  }

  // 2. dispose()
  {
    const release = jest.fn();
    const { adapter, ports, context } = setup();
    Object.assign(ports, { holdPageQuestions: jest.fn(() => release) });
    const stream = await adapter.startChatSession({
      tabId,
      questionCards: 'page',
      prompt: 'dispose-case',
    });
    for await (const event of stream) void event;
    adapter.dispose();
    await Promise.resolve();
    expect(release).toHaveBeenCalledTimes(1);
    expect(context.close).toHaveBeenCalledTimes(1);
  }

  // 3. endSession()
  {
    const release = jest.fn();
    const { adapter, ports, context } = setup();
    Object.assign(ports, { holdPageQuestions: jest.fn(() => release) });
    const stream = await adapter.startChatSession({
      tabId,
      questionCards: 'page',
      prompt: 'end-case',
    });
    for await (const event of stream) void event;
    adapter.endSession(id);
    adapter.endSession(id);
    await Promise.resolve();
    expect(release).toHaveBeenCalledTimes(1);
    expect(context.close).toHaveBeenCalledTimes(1);
  }

  // 4. ordinary session upgraded via live resume with holds, repeated resume, then close
  {
    const release = jest.fn();
    const holdPageQuestions = jest.fn(() => release);
    const { adapter, ports } = setup();
    Object.assign(ports, { holdPageQuestions });
    const first = await adapter.startChatSession({ tabId, prompt: 'plain' });
    for await (const event of first) void event;
    expect(holdPageQuestions).not.toHaveBeenCalled();

    const upgraded = await adapter.resumeSession(id, {
      tabId,
      questionCards: 'page',
      prompt: 'upgrade',
    });
    for await (const event of upgraded) void event;
    const repeated = await adapter.resumeSession(id, {
      tabId,
      questionCards: 'page',
      prompt: 'repeat',
    });
    for await (const event of repeated) void event;
    expect(holdPageQuestions).toHaveBeenCalledTimes(1);

    await adapter.closeSession(id);
    expect(release).toHaveBeenCalledTimes(1);
  }
});

it('rejects an unreadable question mode and releases the open context and lease without a hold', async () => {
  const { adapter, ports, context, dispose, lifecycle } = setup();
  const release = jest.fn();
  const holdPageQuestions = jest.fn(() => jest.fn());
  ports.driver.admit = jest.fn(async () => ({ release }));
  ports.metadata.readQuestionCards = jest.fn(async () => {
    throw new Error('question mode unavailable');
  });
  Object.assign(ports, { holdPageQuestions });

  await expect(adapter.resumeSession(id, { tabId })).rejects.toMatchObject({
    code: 'runtime-failed',
  });
  expect(ports.metadata.readQuestionCards).toHaveBeenCalledWith(id);
  expect(holdPageQuestions).not.toHaveBeenCalled();
  expect(context.startTurn).not.toHaveBeenCalled();
  expect(context.close).toHaveBeenCalledTimes(1);
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(release).toHaveBeenCalledTimes(1);
  expect(lifecycle.opened).not.toHaveBeenCalled();
  expect(adapter.owns(id)).toBe(false);
});

it('rejects a live resume with a different consumer before acquiring a hold', async () => {
  const { adapter, ports, context } = setup();
  const holdPageQuestions = jest.fn(() => jest.fn());
  Object.assign(ports, { holdPageQuestions });
  const stream = await adapter.startChatSession({ tabId, prompt: 'ordinary' });
  for await (const event of stream) void event;

  await expect(
    adapter.resumeSession(id, {
      tabId,
      consumer: 'gateway',
      questionCards: 'page',
      prompt: 'resume',
    }),
  ).rejects.toMatchObject({ code: 'identity-mismatch' });
  expect(holdPageQuestions).not.toHaveBeenCalled();
  expect(context.startTurn).toHaveBeenCalledTimes(1);
  await adapter.closeSession(id);
});

it('unwinds a live-resume hold when re-entrant close makes the turn throw', async () => {
  const { adapter, ports } = setup();
  const stream = await adapter.startChatSession({ tabId, prompt: 'ordinary' });
  for await (const event of stream) void event;
  const release = jest.fn();
  const holdPageQuestions = jest.fn(() => {
    adapter.endSession(id);
    return release;
  });
  Object.assign(ports, { holdPageQuestions });

  await expect(
    adapter.resumeSession(id, {
      tabId,
      questionCards: 'page',
      prompt: 'outer',
    }),
  ).rejects.toMatchObject({ code: 'unavailable' });
  expect(holdPageQuestions).toHaveBeenCalledTimes(1);
  expect(release).toHaveBeenCalledTimes(1);
  await adapter.closeSession(id);
  expect(release).toHaveBeenCalledTimes(1);
});

describe('CodexChatAdapter held peer messages', () => {
  const origin = {
    kind: 'peer' as const,
    from: 'ptah-session:parent',
    name: 'parent session',
  };

  async function runningTurn() {
    const h = setup();
    const release = deferred<void>();
    let subscriptions = 0;
    h.context.events.mockImplementation(() => {
      const first = ++subscriptions === 1;
      return (async function* () {
        if (first) {
          yield {
            ...identity,
            turnId: 'turn',
            sequence: 1,
            type: 'textDelta' as const,
            itemId: 'item',
            delta: 'working',
          };
          await release.promise;
        }
        yield terminal;
      })();
    });
    const stream = await h.adapter.startChatSession({ tabId });
    const iterator = stream[Symbol.asyncIterator]();
    await iterator.next();
    const finish = async () => {
      release.resolve();
      while (!(await iterator.next()).done) {
        /* Drain the running turn. */
      }
    };
    return { ...h, finish };
  }

  it('reports a held peer message once and delivers it after the turn', async () => {
    const h = await runningTurn();
    const onQueued = jest.fn();
    const held = h.adapter.sendMessageToSession(id, 'first', {
      origin,
      onQueued,
    });
    expect(onQueued).toHaveBeenCalledTimes(1);
    expect(h.context.startTurn).toHaveBeenCalledTimes(1);
    expect(h.context.steer).not.toHaveBeenCalled();
    await h.finish();
    await held;
    expect(h.context.startTurn).toHaveBeenCalledTimes(2);
    expect(onQueued).toHaveBeenCalledTimes(1);
    await h.adapter.dispose();
  });

  it('does not report a peer message that starts at once', async () => {
    const h = await runningTurn();
    await h.finish();
    const onQueued = jest.fn();
    await h.adapter.sendMessageToSession(id, 'late', { origin, onQueued });
    expect(onQueued).not.toHaveBeenCalled();
    await h.adapter.dispose();
  });
});
