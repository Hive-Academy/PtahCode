import 'reflect-metadata';
import { restoreChildLimit } from '../permission/restore-child-limit';
import { UnattendedSessionPolicyRegistry } from '../permission/unattended-session-policy.registry';
import { resolve } from 'node:path';
import type { ZodError } from 'zod';
import { Logger, RpcUserError } from '@ptah-extension/vscode-core';
import {
  createMockSessionRecordRepository,
  createMockStateStorage,
} from '@ptah-extension/platform-core/testing';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { SessionMetadataStore } from '../session-metadata-store';
import type {
  ProviderApprovalSink,
  ProviderModelInfo,
  ProviderSession,
  ProviderSessionCapabilities,
  ProviderSessionEvent,
  ProviderSessionEventBody,
  ProviderSessionPermission,
  ProviderTurnReceipt,
  ProviderTurnInput,
} from '@ptah-extension/provider-session-contracts';
import {
  customAcpProviderId,
  MAX_IMAGE_SIZE_BYTES,
  resetPricingMapForTesting,
  SessionId,
  updatePricingMap,
  type AppliedSettings,
  type FlatStreamEventUnion,
  type LiveStatsCallback,
  type ProviderSessionSeed,
  type QueuedFollowUpStateChange,
  type ResultStatsPayload,
} from '@ptah-extension/shared';
import { SessionApprovalRouter } from '../codex-app-server/session-approval-router';
import { SessionTurnStateRegistry } from '../helpers/session-turn-state.registry';
import { SessionAdmissionRefusedError } from '../errors/session-admission-refused.error';
import {
  ProviderSessionChatAdapter,
  type ProviderSessionChatAdapterDependencies,
} from './provider-session-chat-adapter';
import type { SessionUsageSink } from '../session-stats/session-usage-sink';
import {
  ProviderSessionChatAdapterError,
  type ProviderSessionChatAdapterErrorCode,
} from './provider-session-chat-adapter-error';
import type {
  ProviderSessionAcquireRequest,
  ProviderSessionChatPorts,
} from './provider-session-chat-ports';

const applied: AppliedSettings = { timing: 'nextTurn', revision: 1 };
const seed: ProviderSessionSeed = {
  providerId: 'antigravity-cli',
  profile: 'antigravity',
  consumer: 'chat',
  workspacePath: 'C:\\Repo',
  workspaceId: 'c:\\repo',
  model: 'gemini-pro',
};

/** A runtime error as the ACP runtime rejects with it. */
class FakeRuntimeError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

/** One subscriber's event queue; ends on abort or when the process "exits". */
class EventQueue implements AsyncIterator<ProviderSessionEvent> {
  private readonly buffered: ProviderSessionEvent[] = [];
  private waiting?: (result: IteratorResult<ProviderSessionEvent>) => void;
  private ended = false;

  push(event: ProviderSessionEvent): void {
    if (this.ended) return;
    if (this.waiting) {
      const resolve = this.waiting;
      this.waiting = undefined;
      resolve({ done: false, value: event });
    } else this.buffered.push(event);
  }
  end(): void {
    this.ended = true;
    this.waiting?.({ done: true, value: undefined });
    this.waiting = undefined;
  }
  next(): Promise<IteratorResult<ProviderSessionEvent>> {
    const event = this.buffered.shift();
    if (event) return Promise.resolve({ done: false, value: event });
    if (this.ended) return Promise.resolve({ done: true, value: undefined });
    return new Promise((resolve) => (this.waiting = resolve));
  }
  async return(): Promise<IteratorResult<ProviderSessionEvent>> {
    this.end();
    return { done: true, value: undefined };
  }
}

/** A fake runtime session: the test drives its events by hand. */
class FakeProviderSession implements ProviderSession {
  readonly restoredContext = false;
  readonly replay: readonly ProviderSessionEvent[] = [];
  readonly queues = new Set<EventQueue>();
  caps: ProviderSessionCapabilities = {
    steer: false,
    interrupt: true,
    setModel: true,
    setMode: true,
    images: false,
    resume: true,
    load: true,
    modes: [],
  };
  sequence = 0;
  turns = 0;
  currentTurn?: string;
  readonly prompt = jest.fn(
    async (input: ProviderTurnInput): Promise<ProviderTurnReceipt> => {
      this.currentTurn = `turn-${++this.turns}`;
      return {
        turnId: this.currentTurn,
        slashCommandKind: input.preparedSlash?.kind,
      };
    },
  );
  prepareSlashTurn: NonNullable<ProviderSession['prepareSlashTurn']> = async (
    input,
  ) => ({
    kind: input.text === '/compact' ? 'native-compact' : 'native',
    resolvedSnapshotVersion: 0,
    dispatchText: input.text,
  });
  steer?: jest.Mock;
  readonly interrupt = jest.fn(async (turnId: string) => {
    this.emit(
      { type: 'terminal', status: 'interrupted', disposition: 'reusable' },
      turnId,
    );
    return true;
  });
  readonly setModel = jest.fn(async (_model: string) => applied);
  readonly setEffort = jest.fn(async (_effort: string | undefined) => applied);
  readonly setPermission = jest.fn(async (_permission: string) => applied);
  readonly getPermission = jest.fn<ProviderSessionPermission | undefined, []>(
    () => undefined,
  );
  readonly listModels = jest.fn(
    async (): Promise<readonly ProviderModelInfo[]> => [
      { id: 'gemini-pro', name: 'Gemini Pro', isDefault: true },
      { id: 'gemini-flash' },
    ],
  );
  readonly close = jest.fn(async () => undefined);

  constructor(
    readonly nativeSessionId: string,
    readonly processGeneration: number,
    readonly approvals: ProviderApprovalSink,
  ) {}

  capabilities(): ProviderSessionCapabilities {
    return this.caps;
  }
  events(signal: AbortSignal): AsyncIterable<ProviderSessionEvent> {
    const queue = new EventQueue();
    this.queues.add(queue);
    signal.addEventListener('abort', () => queue.end(), { once: true });
    return { [Symbol.asyncIterator]: () => queue };
  }
  isTurnRunning(): boolean {
    return this.currentTurn !== undefined;
  }
  getPid(): number | undefined {
    return 4242;
  }
  emit(body: ProviderSessionEventBody, turnId = this.currentTurn): void {
    const event = {
      contextId: 'ctx',
      processGeneration: this.processGeneration,
      sessionId: this.nativeSessionId,
      ...(turnId && body.type !== 'sessionUsage' ? { turnId } : {}),
      sequence: ++this.sequence,
      ...body,
    } as ProviderSessionEvent;
    if (body.type === 'terminal') this.currentTurn = undefined;
    for (const queue of this.queues) queue.push(event);
  }
  /** The process exited: every subscription ends without a terminal. */
  exit(): void {
    for (const queue of this.queues) queue.end();
  }
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

async function collect(
  stream: AsyncIterable<FlatStreamEventUnion>,
): Promise<FlatStreamEventUnion[]> {
  const events: FlatStreamEventUnion[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

/** Wait until the fake has a subscriber and a prompted turn, then return it. */
async function promptedTurn(
  live: FakeProviderSession,
  turns = 1,
): Promise<void> {
  for (let i = 0; i < 50 && live.turns < turns; i++) await flush();
  expect(live.turns).toBe(turns);
}

function setup(
  extra: Pick<
    ProviderSessionChatAdapterDependencies,
    | 'manualCompactAdmission'
    | 'usageSink'
    | 'pricing'
    | 'readSavedPermissionLevel'
    | 'restoreChildLimit'
    | 'setChildUserLevel'
    | 'notifyLevelChange'
    | 'backgroundUse'
    | 'customAcpBackgroundUse'
  > = {},
  configureLive?: (live: FakeProviderSession) => void,
) {
  const logger: Logger = Object.assign(
    Object.create(Logger.prototype),
    createMockLogger(),
  );
  const lives: FakeProviderSession[] = [];
  const published: FlatStreamEventUnion[] = [];
  const cancelled = jest.fn();
  const approvals = new SessionApprovalRouter(
    { handleResponse: jest.fn() },
    cancelled,
  );
  let generation = 0;
  /** Like the host pool: one live process per chat session until released. */
  const pool = new Map<SessionId, FakeProviderSession>();
  const acquire = jest.fn(
    async (request: ProviderSessionAcquireRequest, _signal: AbortSignal) => {
      const existing = pool.get(request.sessionId);
      if (existing) return existing;
      const live = new FakeProviderSession(
        request.resume?.nativeSessionId ?? 'native-1',
        ++generation,
        request.approvals,
      );
      configureLive?.(live);
      lives.push(live);
      pool.set(request.sessionId, live);
      return live;
    },
  );
  const ports: ProviderSessionChatPorts = {
    info: {
      id: 'provider-session',
      name: 'Antigravity',
      vendor: 'Google',
      version: '1',
      description: 'Provider session',
      capabilities: {
        streaming: true,
        fileAttachments: false,
        contextManagement: false,
        sessionPersistence: true,
        multiTurn: true,
        codeGeneration: true,
        imageAnalysis: false,
        functionCalling: true,
      },
    },
    prepare: jest.fn(async (_config, sessionId?: SessionId) => ({
      seed,
      ...(sessionId ? { resume: { nativeSessionId: 'native-stored' } } : {}),
    })),
    acquire,
    release: jest.fn(async (id: SessionId) => {
      pool.delete(id);
    }),
    releaseAll: jest.fn(async () => {
      pool.clear();
    }),
    holds: (id, live) => pool.get(id) === live,
    identity: {
      save: jest.fn(async () => undefined),
      recordActivity: jest.fn(async () => undefined),
    },
    presentation: { present: jest.fn(), cancelPrompt: jest.fn() },
    setTabId: jest.fn(),
    publish: jest.fn(async (_id, stream) => {
      for await (const event of stream) published.push(event);
    }),
    publishNotice: jest.fn(async () => undefined),
  };
  const turnState = new SessionTurnStateRegistry();
  /** Lexical by default; a spec maps a link target or marks a path missing. */
  const links = new Map<string, string>();
  const missing = new Set<string>();
  const realpath = jest.fn(async (path: string) => {
    if (missing.has(path))
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return links.get(path) ?? path;
  });
  const sessionEnds = { notifyAll: jest.fn() };
  const adapter = new ProviderSessionChatAdapter(
    { ...ports, logger, approvals, realpath, ...extra },
    turnState,
    undefined,
    sessionEnds,
  );
  const resolved = jest.fn();
  adapter.setSessionIdResolvedCallback(resolved);
  const stats = jest.fn<void, [ResultStatsPayload]>();
  adapter.setResultStatsCallback(stats);
  const followUps: QueuedFollowUpStateChange[] = [];
  adapter.onQueuedFollowUpState((change) => followUps.push(change));
  return {
    adapter,
    ports,
    acquire,
    pool,
    lives,
    published,
    approvals,
    cancelled,
    sessionEnds,
    resolved,
    stats,
    followUps,
    logger,
    links,
    missing,
    realpath,
  };
}

type Harness = ReturnType<typeof setup>;

/** Start a session and run its first turn to completion. */
async function startCompleted(h: Harness) {
  // The chat service adds clientMessageId beside the typed start config.
  const config = {
    tabId: 'tab-1',
    prompt: 'hello',
    clientMessageId: 'client-1',
  };
  const stream = await h.adapter.startChatSession(config);
  const events = collect(stream);
  const live = h.lives[0];
  await promptedTurn(live);
  live.emit({ type: 'textDelta', itemId: 'a', delta: 'hi' });
  live.emit({ type: 'terminal', status: 'completed', disposition: 'reusable' });
  const id = h.resolved.mock.calls[0][1] as SessionId;
  return { id, live, events: await events };
}

async function expectCode(
  promise: Promise<unknown>,
  code: ProviderSessionChatAdapterErrorCode,
): Promise<ProviderSessionChatAdapterError> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ProviderSessionChatAdapterError);
  expect((error as ProviderSessionChatAdapterError).code).toBe(code);
  return error as ProviderSessionChatAdapterError;
}

describe('ProviderSessionChatAdapter', () => {
  it('dispatches ACP start, continue and resume with a host snapshot callback', async () => {
    const h = setup();
    const checkBeforeDispatch = jest.fn(() => {
      expect(h.acquire).toHaveBeenCalled();
      expect(h.resolved).toHaveBeenCalled();
      // The hook runs after open, but before the first possible MCP call.
      expect(h.lives[0].prompt).toHaveBeenCalledTimes(
        checkBeforeDispatch.mock.calls.length - 1,
      );
    });
    const stream = await h.adapter.startChatSession({
      tabId: 'tab',
      prompt: 'first',
      checkBeforeDispatch,
    });
    const id = h.resolved.mock.calls[0][1] as SessionId;
    expect(id).not.toBe('tab');
    const live = h.lives[0];
    const first = collect(stream);
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await first;
    await h.adapter.sendMessageToSession(id, 'second', { checkBeforeDispatch });
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await flush();
    const resumed = collect(
      await h.adapter.resumeSession(id, {
        prompt: 'third',
        checkBeforeDispatch,
      }),
    );
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await resumed;
    expect(checkBeforeDispatch).toHaveBeenCalledTimes(3);
    await h.adapter.dispose();
  });

  it('records activity at the end of every turn, also a failed one', async () => {
    const h = setup();
    const record = h.ports.identity.recordActivity as jest.Mock;
    const { id, live } = await startCompleted(h);
    expect(record.mock.calls).toEqual([[id]]);

    // A write that fails is logged and does not change the turn.
    record.mockRejectedValueOnce(new Error('db'));
    await h.adapter.sendMessageToSession(id, 'second');
    live.emit({
      type: 'terminal',
      status: 'failed',
      disposition: 'reusable',
    });
    await flush();
    expect(record.mock.calls).toEqual([[id], [id]]);
    expect(h.logger.warn).toHaveBeenCalledWith(
      '[ProviderSessionChatAdapter] Chat activity was not recorded.',
      { error: 'db' },
    );
    expect(h.adapter.canSendFollowUp(id)).toBe(true);
    await h.adapter.dispose();
  });

  it('does not record activity for a refused request and still drains the queue', async () => {
    const h = setup();
    const record = h.ports.identity.recordActivity as jest.Mock;
    const { id, live } = await startCompleted(h);
    await h.adapter.sendMessageToSession(id, 'running');
    live.caps = { ...live.caps, images: true };
    await h.adapter.sendMessageToSession(id, 'unsupported image', {
      images: [{ data: 'aGVsbG8=', mediaType: 'image/png' }],
      clientMessageId: 'refused-image',
      queueIntent: 'next-turn',
    });
    await h.adapter.sendMessageToSession(id, 'next valid request', {
      clientMessageId: 'valid-next',
      queueIntent: 'next-turn',
    });
    // Capabilities can change before a held request reaches dispatch.
    live.caps = { ...live.caps, images: false };
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await promptedTurn(live, 3);
    expect(live.prompt).toHaveBeenLastCalledWith({
      text: 'next valid request',
      clientMessageId: 'valid-next',
    });
    expect(h.adapter.listQueuedFollowUps(id)).toEqual([]);
    expect(record.mock.calls).toEqual([[id], [id]]);
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await flush();
    expect(record.mock.calls).toEqual([[id], [id], [id]]);
    await h.adapter.dispose();
  });

  it('does not record activity for a manual compaction and still drains the queue', async () => {
    const h = setup();
    const record = h.ports.identity.recordActivity as jest.Mock;
    const { id, live } = await startCompleted(h);
    const config = { prompt: '/compact', userTypedSlash: true as const };
    const compact = collect(await h.adapter.resumeSession(id, config));
    await promptedTurn(live, 2);
    expect(live.prompt).toHaveBeenLastCalledWith(
      expect.objectContaining({
        preparedSlash: expect.objectContaining({ kind: 'native-compact' }),
      }),
    );
    await h.adapter.sendMessageToSession(id, 'after compact', {
      clientMessageId: 'after',
      queueIntent: 'next-turn',
    });
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await compact;
    await promptedTurn(live, 3);
    expect(live.prompt).toHaveBeenLastCalledWith({
      text: 'after compact',
      clientMessageId: 'after',
    });
    expect(record.mock.calls).toEqual([[id]]);
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await flush();
    expect(record.mock.calls).toEqual([[id], [id]]);
    await h.adapter.dispose();
  });

  it('never runs the ACP snapshot callback on open, busy or attachment refusal', async () => {
    const h = setup();
    const checkBeforeDispatch = jest.fn();
    h.acquire.mockRejectedValueOnce(new Error('open refused'));
    await expect(
      h.adapter.startChatSession({
        tabId: 'failed',
        prompt: 'first',
        checkBeforeDispatch,
      }),
    ).rejects.toThrow();
    expect(checkBeforeDispatch).not.toHaveBeenCalled();
    const { id, live } = await startCompleted(h);
    await expect(
      h.adapter.sendMessageToSession(id, 'image', {
        images: [{ data: 'aGVsbG8=', mediaType: 'image/png' }],
        checkBeforeDispatch,
      }),
    ).rejects.toThrow();
    expect(checkBeforeDispatch).not.toHaveBeenCalled();
    await h.adapter.sendMessageToSession(id, 'busy');
    await expect(
      h.adapter.sendMessageToSession(id, 'refused', { checkBeforeDispatch }),
    ).rejects.toThrow();
    await expect(
      h.adapter.resumeSession(id, { prompt: 'refused', checkBeforeDispatch }),
    ).rejects.toThrow();
    expect(checkBeforeDispatch).not.toHaveBeenCalled();
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await flush();
    await h.adapter.dispose();
  });

  it('refuses a changed route during acquire and keeps the Pi session usable', async () => {
    const h = setup();
    jest.mocked(h.ports.prepare).mockResolvedValue({
      seed: { ...seed, profile: 'pi', providerId: 'ptah-pi' },
    });
    const acquire = h.acquire.getMockImplementation()!;
    let allowed = true;
    let model = 'first';
    let permission: ProviderSessionPermission = 'ask';
    h.acquire.mockImplementation(async (request, signal) => {
      const live = await acquire(request, signal);
      Object.assign(live, {
        guardedPrompt: (input: ProviderTurnInput, check: () => void) => {
          check();
          return live.prompt(input);
        },
        effectiveRoute: () => ({
          target: 'ptah-pi',
          model,
          network: 'allow',
          permission,
        }),
      });
      allowed = false;
      return live;
    });
    const checkBeforeDispatch = () => {
      if (!allowed) throw Error('route changed');
    };
    await expect(
      h.adapter.startChatSession({
        tabId: 'tab',
        prompt: 'first',
        checkBeforeDispatch,
      }),
    ).rejects.toThrow();
    const id = h.resolved.mock.calls[0][1] as SessionId;
    const live = h.lives[0];
    expect(h.adapter.effectiveRoute(id)).toEqual({
      target: 'ptah-pi',
      model,
      network: 'allow',
      permission,
    });
    model = 'next';
    permission = 'plan';
    expect(h.adapter.effectiveRoute(id)).toMatchObject({ model, permission });
    expect(h.adapter.findLiveChatSessions(id)).toMatchObject([{ model }]);
    await expect(
      h.adapter.sendMessageToSession(id, 'again', { checkBeforeDispatch }),
    ).rejects.toThrow();
    expect(live.prompt).not.toHaveBeenCalled();
    expect(h.published).toEqual([]);
    await h.adapter.sendMessageToSession(id, 'accepted', {
      checkBeforeDispatch: () => undefined,
    });
    await expect(
      h.adapter.sendMessageToSession(id, 'busy', {
        checkBeforeDispatch,
        queueIntent: 'next-turn',
        clientMessageId: 'held',
      }),
    ).rejects.toBeInstanceOf(SessionAdmissionRefusedError);
    expect(live.prompt).toHaveBeenCalledTimes(1);
    expect(h.adapter.listQueuedFollowUps(id)).toEqual([]);
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await flush();
    await h.adapter.closeSession(id);
    expect(h.adapter.effectiveRoute(id)).toBeUndefined();
  });
  it.each([true, false])(
    'interrupts compact and leaves the next prompt alone, early Stop %s',
    async (early) => {
      const h = setup();
      jest.mocked(h.ports.prepare).mockResolvedValueOnce({
        seed: { ...seed, profile: 'pi', providerId: 'ptah-pi' },
      });
      const { id, live } = await startCompleted(h);
      let stop!: () => void;
      const interrupted = new Promise<void>((resolve) => {
        stop = resolve;
      });
      live.interrupt.mockImplementationOnce(async () => {
        stop();
        return true;
      });
      Object.assign(live, {
        async compact(hooks: { admitted(turnId: string): void }) {
          hooks.admitted('summary');
          await interrupted;
          throw new Error('stopped');
        },
      });
      const pending = expect(
        h.adapter.executeSlashCommand(id, '/compact', { tabId: 'tab' }),
      ).rejects.toThrow();
      if (!early) await flush();
      await h.adapter.interruptSession(id);
      await pending;
      expect(live.interrupt).toHaveBeenCalledWith('summary');
      expect(h.ports.publishNotice).toHaveBeenLastCalledWith(
        id,
        expect.arrayContaining([
          expect.objectContaining({ delta: 'Compaction stopped.' }),
        ]),
      );
      const events = collect(
        await h.adapter.resumeSession(id, { prompt: 'next' }),
      );
      await promptedTurn(live, 2);
      live.emit({
        type: 'terminal',
        status: 'completed',
        disposition: 'reusable',
      });
      await events;
      expect(live.interrupt).toHaveBeenCalledTimes(1);
    },
  );
  it('stays busy after the reply while a command of the turn still runs', async () => {
    // The provider switch asks `canSendFollowUp`, so it must refuse here.
    const h = setup();
    const { id, live } = await startCompleted(h);
    const events = collect(
      await h.adapter.resumeSession(id, { prompt: 'run the tests' }),
    );
    await promptedTurn(live, 2);
    live.emit({
      type: 'backgroundActivity',
      active: true,
      tasks: [
        {
          taskId: 'sh-1',
          taskType: 'local_bash',
          description: 'npm test',
          command: 'npm test',
        },
      ],
    });
    await flush();
    expect(h.adapter.canSendFollowUp(id)).toBe(false);
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await events;
    expect(h.adapter.canSendFollowUp(id)).toBe(true);
  });

  it('publishes a start before compact and a boundary only on success', async () => {
    const h = setup();
    jest.mocked(h.ports.prepare).mockResolvedValueOnce({
      seed: { ...seed, profile: 'pi', providerId: 'ptah-pi' },
    });
    const { id, live } = await startCompleted(h);
    const compact = jest.fn(
      async (
        hooks: NonNullable<
          Parameters<NonNullable<ProviderSession['compact']>>[0]
        >,
      ) => {
        expect(h.ports.publishNotice).toHaveBeenCalledTimes(1);
        expect(h.adapter.canSendFollowUp(id)).toBe(false);
        hooks.admitted('summary');
        await hooks.usage('summary', {
          inputTokens: 7,
          outputTokens: 3,
          billingBasis: 'local',
        });
      },
    );
    Object.assign(live, { compact });
    await h.adapter.executeSlashCommand(id, '/compact', { tabId: 'tab' });
    expect(compact).toHaveBeenCalledTimes(1);
    expect(h.stats).toHaveBeenCalledTimes(1);
    expect(h.stats.mock.calls[0][0].sessionStats).toMatchObject({
      turnCount: 1,
      tokenCount: 10,
    });
    expect(h.ports.publishNotice).toHaveBeenLastCalledWith(id, [
      expect.objectContaining({
        eventType: 'compaction_complete',
        trigger: 'manual',
      }),
    ]);
    jest.mocked(h.ports.publishNotice).mockClear();
    compact.mockRejectedValueOnce(new Error('failed'));
    await expect(
      h.adapter.executeSlashCommand(id, '/compact', { tabId: 'tab' }),
    ).rejects.toBeInstanceOf(ProviderSessionChatAdapterError);
    expect(h.ports.publishNotice).toHaveBeenLastCalledWith(
      id,
      expect.arrayContaining([
        expect.objectContaining({ delta: 'Compaction failed.' }),
      ]),
    );
    expect(h.adapter.canSendFollowUp(id)).toBe(true);
  });

  it('refuses compact when the live session lacks the optional control', async () => {
    const h = setup();
    const { id } = await startCompleted(h);
    h.acquire.mockClear();
    await expectCode(
      h.adapter.executeSlashCommand(id, '/compact', { tabId: 'tab' }),
      'unsupported-option',
    );
    expect(h.acquire).not.toHaveBeenCalled();
    expect(h.ports.publishNotice).not.toHaveBeenCalled();
  });

  it('starts a session, saves its identity before the prompt and streams the turn', async () => {
    const h = setup();
    const order: string[] = [];
    (h.ports.identity.save as jest.Mock).mockImplementation(async () => {
      order.push('save');
    });
    const { id, live, events } = await startCompleted(h);
    order.push(...live.prompt.mock.calls.map(() => 'prompt'));

    expect(SessionId.validate(id)).toBe(true);
    expect(h.resolved).toHaveBeenCalledWith('tab-1', id);
    // The open, then the turn: every turn goes through the pool, which
    // returns its live entry (one process).
    expect(h.acquire).toHaveBeenCalledTimes(2);
    expect(h.lives).toHaveLength(1);
    expect(h.ports.identity.save).toHaveBeenCalledTimes(1);
    expect(h.acquire.mock.calls[0][0]).toMatchObject({
      sessionId: id,
      tabId: 'tab-1',
      seed,
    });
    expect(h.acquire.mock.calls[0][0].resume).toBeUndefined();
    expect(order).toEqual(['save', 'prompt']);
    expect(h.ports.identity.save).toHaveBeenCalledWith(
      id,
      {
        execution: {
          version: 1,
          runtime: 'provider-session',
          sessionId: id,
          providerId: 'antigravity-cli',
          workspaceId: 'C:\\Repo',
          providerSession: { profile: 'antigravity' },
        },
        thread: { nativeSessionId: 'native-1', processGeneration: 1 },
      },
      undefined,
      undefined,
    );
    expect(live.prompt).toHaveBeenCalledWith({
      text: 'hello',
      clientMessageId: 'client-1',
    });
    expect(events.every((event) => event.sessionId === id)).toBe(true);
    expect(events.map((event) => event.eventType)).toEqual([
      'message_start', // user echo
      'turn_state', // generating
      'message_start',
      'text_delta',
      'message_complete',
      'turn_state', // settled
    ]);
    expect(events[0]).toMatchObject({
      role: 'user',
      clientMessageId: 'client-1',
    });
    expect(events[5]).toMatchObject({ consumedClientMessageId: 'client-1' });
    expect(h.adapter.owns(id)).toBe(true);
    expect(h.adapter.canSendFollowUp(id)).toBe(true);
  });

  it('applies the prepared model to the process a history read adopted on resume after a restart', async () => {
    // Live test: after a restart the history read opened agy with `session/load`
    // and no model; the follow-up ran on agy's default. The resume's prepared
    // seed carries the saved model, and the attach sets it on that process.
    const h = setup();
    (h.ports.prepare as jest.Mock).mockImplementationOnce(async () => ({
      seed: { ...seed, model: 'gemini-4-hydrogen-low' },
      resume: { nativeSessionId: 'native-stored' },
    }));
    const id = SessionId.create();
    await collect(await h.adapter.resumeSession(id, { tabId: 'tab-r' }));
    expect(h.acquire.mock.calls[0][0].seed.model).toBe('gemini-4-hydrogen-low');
    expect(h.lives[0].setModel).toHaveBeenCalledWith('gemini-4-hydrogen-low');
  });

  it('applies the prepared saved permission to the process a history read adopted on resume', async () => {
    // Live test: the history read opened agy in Full Auto; the user then
    // turned Full Auto off, and the follow-up kept auto-approving tools.
    const h = setup();
    (h.ports.prepare as jest.Mock).mockImplementationOnce(async () => ({
      seed,
      resume: { nativeSessionId: 'native-stored' },
      permission: 'ask',
    }));
    const id = SessionId.create();
    await collect(await h.adapter.resumeSession(id, { tabId: 'tab-r' }));
    expect(h.lives[0].setPermission).toHaveBeenCalledWith('ask');
    expect(h.adapter.getPermissionLevel(id)).toBe('ask');
  });

  it('prefers an explicit permissionLevel over the prepared saved permission', async () => {
    const h = setup();
    (h.ports.prepare as jest.Mock).mockImplementationOnce(async () => ({
      seed,
      resume: { nativeSessionId: 'native-stored' },
      permission: 'ask',
    }));
    const id = SessionId.create();
    await collect(
      await h.adapter.resumeSession(id, {
        tabId: 'tab-r',
        permissionLevel: 'yolo',
      }),
    );
    expect(h.lives[0].setPermission).toHaveBeenCalledTimes(1);
    expect(h.lives[0].setPermission).toHaveBeenCalledWith('yolo');
  });

  it('resumes the stored native session and fails a mismatched attach as resume-failed', async () => {
    const h = setup();
    const id = SessionId.create();
    await collect(await h.adapter.resumeSession(id, { tabId: 'tab-r' }));
    expect(h.acquire.mock.calls[0][0].resume).toEqual({
      nativeSessionId: 'native-stored',
      onFailure: 'error',
    });
    expect(h.adapter.owns(id)).toBe(true);

    const other = setup();
    other.acquire.mockImplementationOnce(async (request) => {
      const live = new FakeProviderSession('native-new', 1, request.approvals);
      other.lives.push(live);
      return live;
    });
    const otherId = SessionId.create();
    await expectCode(
      other.adapter.resumeSession(otherId, { tabId: 'tab-x', prompt: 'hi' }),
      'resume-failed',
    );
    expect(other.ports.release).toHaveBeenCalledWith(otherId, 'tab-closed');
    expect(other.ports.identity.save).not.toHaveBeenCalled();
    expect(other.adapter.owns(otherId)).toBe(false);
  });

  it('maps a runtime resume failure to ProviderSessionChatAdapterError', async () => {
    const h = setup();
    h.acquire.mockRejectedValueOnce(
      new FakeRuntimeError('could not resume native-stored', 'resume-failed'),
    );
    const id = SessionId.create();
    await expectCode(
      h.adapter.resumeSession(id, { tabId: 'tab', prompt: 'hi' }),
      'resume-failed',
    );
    expect(h.ports.release).not.toHaveBeenCalled();
    expect(h.adapter.owns(id)).toBe(false);
  });

  it('maps auth-required with the provider and the sign-in hint', async () => {
    const h = setup();
    h.acquire.mockRejectedValueOnce(
      new FakeRuntimeError('Run agy login, then try again.', 'auth-required'),
    );
    const error = await expectCode(
      h.adapter.startChatSession({ tabId: 'tab', prompt: 'hi' }),
      'auth-required',
    );
    expect(error.providerId).toBe('antigravity-cli');
    expect(error.signInHint).toBe('Run agy login, then try again.');
  });

  it('refuses a resume whose session has no stored native id', async () => {
    const h = setup();
    (h.ports.prepare as jest.Mock).mockResolvedValueOnce({ seed });
    await expectCode(
      h.adapter.resumeSession(SessionId.create(), {
        tabId: 'tab',
        prompt: 'hi',
      }),
      'resume-failed',
    );
    expect(h.acquire).not.toHaveBeenCalled();
  });

  it('routes an approval round trip through the router and the host presentation', async () => {
    const h = setup();
    const stream = await h.adapter.startChatSession({
      tabId: 'tab',
      prompt: 'edit',
    });
    const events = collect(stream);
    const live = h.lives[0];
    await promptedTurn(live);
    const id = h.resolved.mock.calls[0][1] as SessionId;
    const controller = new AbortController();
    const decision = live.approvals.request(
      { requestId: 'req-1', title: 'Edit file', kind: 'edit' },
      controller.signal,
    );
    expect(h.ports.presentation.present).toHaveBeenCalledTimes(1);
    const prompt = (h.ports.presentation.present as jest.Mock).mock.calls[0][0];
    expect(prompt).toMatchObject({
      sessionId: id,
      threadId: 'native-1',
      request: { requestId: 'req-1' },
    });
    const address = { sessionId: id, threadId: 'native-1', requestId: 'req-1' };
    // A reply for another process context is refused.
    expect(
      h.approvals.respond(address, {
        kind: 'provider-session',
        response: { ...address, contextId: 'stale', decision: 'accept' },
      }),
    ).toBe(false);
    expect(
      h.approvals.respond(address, {
        kind: 'provider-session',
        response: {
          ...address,
          contextId: prompt.contextId,
          decision: 'accept',
        },
      }),
    ).toBe(true);
    await expect(decision).resolves.toBe('accept');
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await events;
  });

  it('cancels an open approval when the turn ends, never authorizing it', async () => {
    const h = setup();
    const stream = await h.adapter.startChatSession({
      tabId: 'tab',
      prompt: 'edit',
    });
    const events = collect(stream);
    const live = h.lives[0];
    await promptedTurn(live);
    const decision = live.approvals.request(
      { requestId: 'req-2', title: 'Run command' },
      new AbortController().signal,
    );
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await events;
    await expect(decision).resolves.toBe('cancel');
    expect(h.cancelled).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: 'req-2', reason: 'turn-ended' }),
    );
  });

  it('interrupts the running turn and keeps the process', async () => {
    const h = setup();
    const stream = await h.adapter.startChatSession({
      tabId: 'tab',
      prompt: 'long',
    });
    const events = collect(stream);
    const live = h.lives[0];
    await promptedTurn(live);
    const id = h.resolved.mock.calls[0][1] as SessionId;
    await h.adapter.interruptSession(id, 'user-stop');
    const out = await events;
    expect(live.interrupt).toHaveBeenCalledWith('turn-1');
    expect(out.at(-1)).toMatchObject({ eventType: 'turn_state' });
    expect(h.ports.release).not.toHaveBeenCalled();
    expect(h.adapter.isSessionActive(id)).toBe(true);
  });

  it('releases the session when an interrupt is refused', async () => {
    const h = setup();
    const stream = await h.adapter.startChatSession({
      tabId: 'tab',
      prompt: 'long',
    });
    const events = collect(stream);
    const live = h.lives[0];
    await promptedTurn(live);
    live.interrupt.mockImplementationOnce(async () => false);
    const id = h.resolved.mock.calls[0][1] as SessionId;
    await h.adapter.interruptSession(id, 'user-stop');
    expect(h.ports.release).toHaveBeenCalledWith(id, 'broken');
    expect(h.adapter.owns(id)).toBe(false);
    live.exit();
    await events;
  });

  it('keeps the previous tab on prompt refusal and binds an idle live resume', async () => {
    const h = setup();
    const { id, live } = await startCompleted(h);
    live.prompt.mockRejectedValueOnce(new Error('refused'));
    await expect(
      h.adapter.sendMessageToSession(id, 'test', { tabId: 'other' }),
    ).rejects.toBeInstanceOf(ProviderSessionChatAdapterError);
    // An approval raised while the process starts goes to the sending tab.
    expect(h.ports.acquire).toHaveBeenLastCalledWith(
      expect.objectContaining({ tabId: 'other' }),
      expect.anything(),
    );
    expect(h.ports.setTabId).toHaveBeenCalledTimes(1);
    expect(h.ports.setTabId).toHaveBeenCalledWith(id, 'tab-1');
    expect(h.adapter.resolveLiveSessionId('tab-1')).toBe(id);
    await h.adapter.resumeSession(id, { tabId: 'other' });
    expect(h.ports.setTabId).toHaveBeenCalledWith(id, 'other');
    expect(h.adapter.resolveLiveSessionId('other')).toBe(id);
    expect(h.adapter.findLiveChatSessions('tab-1')).toEqual([]);
    const stream = await h.adapter.resumeSession(id, {
      tabId: 'tab-1',
      prompt: 'test',
    });
    expect(h.adapter.resolveLiveSessionId('other')).toBe(id);
    const events = collect(stream);
    await promptedTurn(live, 2);
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await events;
    expect(h.ports.setTabId).toHaveBeenLastCalledWith(id, 'tab-1');
  });

  it('queues a follow-up sent during a running turn and delivers it next', async () => {
    const h = setup();
    const stream = await h.adapter.startChatSession({
      tabId: 'tab',
      prompt: 'first',
    });
    const events = collect(stream);
    const live = h.lives[0];
    await promptedTurn(live);
    const id = h.resolved.mock.calls[0][1] as SessionId;
    const second = 'more\n\n<system-reminder>\nSpeak.\n</system-reminder>';
    await h.adapter.sendMessageToSession(id, second, {
      tabId: 'next',
      clientMessageId: 'client-2',
      queueIntent: 'next-turn',
    });
    h.adapter.activateSessionTab(id, 'next');
    expect(h.adapter.resolveLiveSessionId('tab')).toBe(id);
    expect(h.ports.setTabId).not.toHaveBeenCalled();
    expect(h.followUps).toEqual([
      { sessionId: id, clientMessageId: 'client-2', state: 'queued' },
    ]);
    expect(h.adapter.listQueuedFollowUps(id)).toEqual([
      { clientMessageId: 'client-2', content: second },
    ]);
    // A plain send while busy is refused instead of overlapping turns.
    await expectCode(h.adapter.sendMessageToSession(id, 'third'), 'busy');
    await expect(
      h.adapter.sendMessageToSession(id, 'peer', { admission: 'require-idle' }),
    ).rejects.toBeInstanceOf(SessionAdmissionRefusedError);

    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await events;
    await promptedTurn(live, 2);
    expect(live.prompt).toHaveBeenLastCalledWith({
      text: second,
      clientMessageId: 'client-2',
    });
    await flush();
    expect(h.ports.publish).toHaveBeenCalledTimes(1);
    expect(h.ports.publish).toHaveBeenCalledWith(id, expect.anything(), 'next');
    expect(h.ports.setTabId).toHaveBeenCalledWith(id, 'next');
    expect(h.adapter.resolveLiveSessionId('tab')).toBeUndefined();
    expect(h.followUps.at(-1)).toEqual({
      sessionId: id,
      clientMessageId: 'client-2',
      state: 'delivered',
    });
    expect(h.adapter.listQueuedFollowUps(id)).toEqual([]);
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    for (let i = 0; i < 10; i++) await flush();
    expect(h.published.some((event) => event.eventType === 'turn_state')).toBe(
      true,
    );
    expect(h.adapter.canSendFollowUp(id)).toBe(true);
  });

  it('withdraws a queued follow-up and steers only when the provider can steer', async () => {
    const h = setup();
    const stream = await h.adapter.startChatSession({
      tabId: 'tab',
      prompt: 'first',
    });
    const events = collect(stream);
    const live = h.lives[0];
    await promptedTurn(live);
    const id = h.resolved.mock.calls[0][1] as SessionId;
    for (const clientMessageId of ['a', 'b'])
      await h.adapter.sendMessageToSession(id, clientMessageId, {
        tabId: 'other',
        clientMessageId,
        queueIntent: 'next-turn',
      });
    await expect(h.adapter.steerQueuedFollowUp(id, 'a')).resolves.toEqual({
      ok: false,
      code: 'UNSUPPORTED',
    });
    live.caps = { ...live.caps, steer: true };
    live.steer = jest.fn(async () => ({ turnId: 'turn-1' }));
    await expect(h.adapter.steerQueuedFollowUp(id, 'a')).resolves.toEqual({
      ok: true,
    });
    expect(live.steer).toHaveBeenCalledWith(
      { text: 'a', clientMessageId: 'a' },
      'turn-1',
      expect.any(Function),
    );
    expect(h.adapter.resolveLiveSessionId('tab')).toBe(id);
    expect(h.ports.setTabId).not.toHaveBeenCalled();
    await expect(h.adapter.withdrawQueuedFollowUp(id, 'b')).resolves.toBe(true);
    expect(h.followUps.map((change) => change.state)).toEqual([
      'queued',
      'queued',
      'steered',
      'withdrawn',
    ]);
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await events;
    expect(live.prompt).toHaveBeenCalledTimes(1);
  });

  it('publishes one notice on a broken turn and re-acquires on the next send', async () => {
    const h = setup();
    const stream = await h.adapter.startChatSession({
      tabId: 'tab',
      prompt: 'first',
    });
    const events = collect(stream);
    const first = h.lives[0];
    await promptedTurn(first);
    const id = h.resolved.mock.calls[0][1] as SessionId;
    first.emit({
      type: 'terminal',
      status: 'failed',
      disposition: 'broken',
      error: { code: 'process-exited', message: 'agy exited' },
    });
    const out = await events;
    expect(out.some((event) => event.eventType === 'message_complete')).toBe(
      true,
    );
    expect(h.ports.release).toHaveBeenCalledWith(id, 'broken');
    expect(h.ports.publishNotice).toHaveBeenCalledTimes(1);
    expect(h.adapter.owns(id)).toBe(true);

    await h.adapter.sendMessageToSession(id, 'again');
    expect(h.acquire).toHaveBeenCalledTimes(3);
    expect(h.acquire.mock.calls[2][0].resume).toEqual({
      nativeSessionId: 'native-1',
      onFailure: 'error',
    });
    expect(h.ports.identity.save).toHaveBeenLastCalledWith(
      id,
      expect.objectContaining({
        thread: { nativeSessionId: 'native-1', processGeneration: 2 },
      }),
      undefined,
      undefined,
    );
    const second = h.lives[1];
    expect(second.prompt).toHaveBeenCalledWith({ text: 'again' });
    second.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    for (let i = 0; i < 10; i++) await flush();
    expect(h.ports.publishNotice).toHaveBeenCalledTimes(1);
  });

  it('treats an event stream that ends without a terminal as a broken process', async () => {
    const h = setup();
    const stream = await h.adapter.startChatSession({
      tabId: 'tab',
      prompt: 'first',
    });
    const events = collect(stream);
    const live = h.lives[0];
    await promptedTurn(live);
    live.exit();
    const out = await events;
    expect(out.at(-1)).toMatchObject({ eventType: 'turn_state' });
    expect(h.ports.publishNotice).toHaveBeenCalledTimes(1);
    expect(h.ports.release).toHaveBeenCalledWith(expect.any(String), 'broken');
  });

  it('reports usage to the result stats callback once per turn', async () => {
    const h = setup();
    const stream = await h.adapter.startChatSession({
      tabId: 'tab',
      prompt: 'hi',
    });
    const events = collect(stream);
    const live = h.lives[0];
    await promptedTurn(live);
    const id = h.resolved.mock.calls[0][1] as SessionId;
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
      usage: {
        model: 'gemini-pro',
        inputTokens: 120,
        outputTokens: 30,
        cacheReadTokens: 10,
        contextTokens: 4000,
        costUsd: 0.002,
      },
    });
    await events;
    expect(h.stats).toHaveBeenCalledTimes(1);
    expect(h.stats.mock.calls[0][0]).toMatchObject({
      sessionId: id,
      turnCost: 0.002,
      tokens: { input: 120, output: 30, cacheRead: 10 },
      modelUsage: [
        {
          model: 'gemini-pro',
          inputTokens: 120,
          outputTokens: 30,
          costUSD: 0.002,
          cacheReadInputTokens: 10,
          lastTurnContextTokens: 4000,
        },
      ],
    });
  });

  it('applies live controls to the session and keeps them across a re-acquire', async () => {
    const h = setup();
    const { id, live } = await startCompleted(h);
    await h.adapter.setSessionModel(id, 'gemini-flash');
    await h.adapter.setSessionEffort(id, 'high');
    await h.adapter.setSessionPermissionLevel(id, 'auto-edit');
    expect(live.setModel).toHaveBeenCalledWith('gemini-flash');
    expect(live.setEffort).toHaveBeenCalledWith('high');
    expect(live.setPermission).toHaveBeenCalledWith('auto-edit');
    await expectCode(
      h.adapter.setSessionPermissionLevel(id, 'bypassPermissions'),
      'unsupported-option',
    );
    await expect(h.adapter.listSessionModels(id)).resolves.toEqual([
      { value: 'gemini-pro', displayName: 'Gemini Pro' },
      { value: 'gemini-flash', displayName: 'gemini-flash' },
    ]);

    live.caps = { ...live.caps, setModel: false };
    await expectCode(h.adapter.setSessionModel(id, 'x'), 'unsupported-option');
  });

  it.each([
    { scenario: 'the default changed' },
    { scenario: 'the read failed', readFailed: true },
    {
      scenario: 'the read failed after eviction',
      readFailed: true,
      evicted: true,
    },
    { scenario: 'the tab made an explicit choice', explicit: true },
  ])(
    'uses the correct permission before prompting a retained session when $scenario',
    async ({ readFailed, evicted, explicit }) => {
      const readSavedPermissionLevel = jest.fn(
        (): ProviderSessionPermission => {
          if (readFailed) throw new Error('Settings unavailable');
          return 'ask';
        },
      );
      const h = setup({ readSavedPermissionLevel });
      jest.mocked(h.ports.prepare).mockResolvedValueOnce({
        seed,
        permission: 'yolo',
      });
      const { id, live } = await startCompleted(h);
      expect(h.adapter.getPermissionLevel(id)).toBe('yolo');
      if (explicit) await h.adapter.setSessionPermissionLevel(id, 'yolo');
      live.setPermission.mockClear();

      await h.adapter.interruptSession(id, 'stream-exit');
      if (evicted) h.pool.delete(id);
      const stream = await h.adapter.resumeSession(id, { prompt: 'continue' });
      const events = collect(stream);
      await flush();
      const resumed = h.lives[h.lives.length - 1];
      await promptedTurn(resumed, evicted ? 1 : 2);
      resumed.emit({
        type: 'terminal',
        status: 'completed',
        disposition: 'reusable',
      });
      await events;

      expect(h.ports.prepare).toHaveBeenCalledTimes(1);
      expect(h.adapter.getPermissionLevel(id)).toBe(explicit ? 'yolo' : 'ask');
      if (evicted) {
        expect(resumed).not.toBe(live);
        expect(h.acquire.mock.lastCall?.[0].permission).toBe('ask');
      }
      if (explicit) {
        expect(readSavedPermissionLevel).not.toHaveBeenCalled();
        expect(resumed.setPermission).not.toHaveBeenCalled();
      } else {
        expect(readSavedPermissionLevel).toHaveBeenCalledWith(
          seed.workspacePath,
        );
        expect(resumed.setPermission).toHaveBeenCalledWith('ask');
        expect(resumed.setPermission.mock.invocationCallOrder[0]).toBeLessThan(
          resumed.prompt.mock.invocationCallOrder[evicted ? 0 : 1],
        );
      }
    },
  );

  it.each(['/review', '/etc is full'])(
    'applies a lowered saved level before the typed Antigravity command %j',
    async (prompt) => {
      const h = setup({ readSavedPermissionLevel: () => 'ask' });
      jest.mocked(h.ports.prepare).mockResolvedValueOnce({
        seed,
        permission: 'yolo',
      });
      const { id, live } = await startCompleted(h);
      expect(h.adapter.getPermissionLevel(id)).toBe('yolo');
      live.setPermission.mockClear();
      await h.adapter.interruptSession(id, 'stream-exit');
      const prepared = jest.spyOn(live, 'prepareSlashTurn');

      const config = { tabId: 'tab-1', prompt, userTypedSlash: true as const };
      const events = collect(await h.adapter.resumeSession(id, config));
      await promptedTurn(live, 2);
      live.emit({
        type: 'terminal',
        status: 'completed',
        disposition: 'reusable',
      });
      await events;

      expect(h.adapter.getPermissionLevel(id)).toBe('ask');
      expect(live.setPermission).toHaveBeenCalledWith('ask');
      const applied = live.setPermission.mock.invocationCallOrder[0];
      expect(applied).toBeLessThan(prepared.mock.invocationCallOrder[0]);
      expect(applied).toBeLessThan(live.prompt.mock.invocationCallOrder[1]);
    },
  );

  it.each([
    { result: 'prompts after applying the new level', rejectPermission: false },
    {
      result: 'fails closed if permission is rejected',
      rejectPermission: true,
    },
  ])(
    'replaces a process that exited before permission refresh and $result',
    async ({ rejectPermission }) => {
      const h = setup({ readSavedPermissionLevel: () => 'ask' });
      jest.mocked(h.ports.prepare).mockResolvedValueOnce({
        seed,
        permission: 'yolo',
      });
      const { id, live } = await startCompleted(h);
      live.setPermission.mockRejectedValue(
        Object.assign(new Error('Provider exited'), { code: 'process-exited' }),
      );
      const replacement = new FakeProviderSession(
        live.nativeSessionId,
        2,
        live.approvals,
      );
      if (rejectPermission)
        replacement.setPermission.mockRejectedValue(
          new Error('Permission refused'),
        );
      h.acquire.mockImplementationOnce(async (request) => {
        expect(h.pool.has(request.sessionId)).toBe(false);
        h.pool.set(request.sessionId, replacement);
        return replacement;
      });

      const stream = await h.adapter.resumeSession(id, { prompt: 'continue' });
      const events = collect(stream);
      if (rejectPermission) {
        await expectCode(events, 'runtime-failed');
        expect(replacement.prompt).not.toHaveBeenCalled();
      } else {
        await promptedTurn(replacement);
        expect(
          replacement.setPermission.mock.invocationCallOrder[0],
        ).toBeLessThan(replacement.prompt.mock.invocationCallOrder[0]);
        replacement.emit({
          type: 'terminal',
          status: 'completed',
          disposition: 'reusable',
        });
        await events;
      }
      expect(live.prompt).toHaveBeenCalledTimes(1);
      expect(live.setPermission).toHaveBeenLastCalledWith('ask');
      expect(h.ports.release).toHaveBeenCalledWith(id, 'broken');
      expect(h.acquire.mock.lastCall?.[0].permission).toBe('ask');
      expect(replacement.setPermission).toHaveBeenCalledWith('ask');
      expect(h.adapter.getPermissionLevel(id)).toBe('ask');
    },
  );

  it('reuses the pooled process after an inherited permission refresh fails', async () => {
    const h = setup({ readSavedPermissionLevel: () => 'ask' });
    jest.mocked(h.ports.prepare).mockResolvedValueOnce({
      seed,
      permission: 'yolo',
    });
    const { id, live } = await startCompleted(h);
    live.prompt.mockClear();
    live.setPermission.mockClear();
    live.setPermission.mockRejectedValueOnce(new Error('Permission refused'));
    const decision = live.approvals.request(
      { requestId: 'refresh-approval', title: 'Edit file' },
      new AbortController().signal,
    );

    const failed = await h.adapter.resumeSession(id, { prompt: 'continue' });
    await expectCode(collect(failed), 'runtime-failed');
    expect(live.setPermission).toHaveBeenNthCalledWith(1, 'ask');
    expect(live.prompt).not.toHaveBeenCalled();
    expect(h.ports.release).not.toHaveBeenCalled();
    expect(h.cancelled).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: 'refresh-approval',
        reason: 'superseded',
      }),
    );
    await expect(decision).resolves.toBe('cancel');

    let finishPermission!: () => void;
    const applying = new Promise<void>((resolve) => {
      finishPermission = resolve;
    });
    live.setPermission.mockImplementationOnce(async () => {
      await applying;
      return applied;
    });
    const retry = await h.adapter.resumeSession(id, { prompt: 'retry' });
    const events = collect(retry);
    await flush();
    expect(h.pool.get(id)).toBe(live);
    expect(live.setPermission).toHaveBeenNthCalledWith(2, 'ask');
    expect(live.prompt).not.toHaveBeenCalled();
    finishPermission();

    await promptedTurn(live, 2);
    expect(live.prompt).toHaveBeenCalledWith({ text: 'retry' });
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await events;
  });

  it('applies a permission toggle queued during replacement attach before prompting', async () => {
    const h = setup({ readSavedPermissionLevel: () => 'yolo' });
    const { id, live } = await startCompleted(h);
    h.pool.delete(id);
    const replacement = new FakeProviderSession(
      live.nativeSessionId,
      2,
      live.approvals,
    );
    let finishAttach!: () => void;
    const attaching = new Promise<void>((resolve) => (finishAttach = resolve));
    let finishToggle!: () => void;
    const toggling = new Promise<void>((resolve) => (finishToggle = resolve));
    replacement.setPermission.mockImplementation(async (permission) => {
      await (permission === 'yolo' ? attaching : toggling);
      replacement.getPermission.mockReturnValue(
        permission === 'yolo' ? 'yolo' : 'ask',
      );
      return applied;
    });
    h.acquire.mockImplementationOnce(async (request) => {
      h.pool.set(request.sessionId, replacement);
      return replacement;
    });

    const stream = await h.adapter.resumeSession(id, { prompt: 'continue' });
    const events = collect(stream);
    await flush();
    expect(replacement.setPermission).toHaveBeenNthCalledWith(1, 'yolo');
    const toggle = h.adapter.setSessionPermissionLevel(id, 'ask');
    finishAttach();
    await flush();
    expect(replacement.setPermission).toHaveBeenNthCalledWith(2, 'ask');
    expect(replacement.prompt).not.toHaveBeenCalled();

    finishToggle();
    await toggle;
    await promptedTurn(replacement);
    expect(replacement.getPermission()).toBe('ask');
    expect(h.adapter.getPermissionLevel(id)).toBe('ask');
    replacement.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await events;
  });

  describe('permission change on an idle chat', () => {
    async function idleYolo() {
      const h = setup();
      const { id, live } = await startCompleted(h);
      await h.adapter.setSessionPermissionLevel(id, 'yolo');
      live.setPermission.mockClear();
      return { h, id, live };
    }
    /** Hold the next change until the spec answers it. */
    function holdChange(live: FakeProviderSession) {
      let accept!: () => void;
      let refuse!: (error: Error) => void;
      const answer = new Promise<void>((resolve, reject) => {
        accept = resolve;
        refuse = reject;
      });
      live.setPermission.mockImplementationOnce(async () => {
        await answer;
        return applied;
      });
      return { accept, refuse };
    }
    const refusalNotice = expect.arrayContaining([
      expect.objectContaining({
        delta: expect.stringContaining('permission level was not applied'),
      }),
    ]);

    it('holds a message until a pending lower level is applied', async () => {
      const { h, id, live } = await idleYolo();
      const change = holdChange(live);
      const lower = h.adapter.setSessionPermissionLevel(id, 'ask');
      const send = h.adapter.sendMessageToSession(id, 'next');
      await flush();
      expect(live.prompt).toHaveBeenCalledTimes(1);
      change.accept();
      await Promise.all([lower, send]);
      expect(live.prompt).toHaveBeenCalledTimes(2);
      expect(h.adapter.getPermissionLevel(id)).toBe('ask');
    });

    it('holds a message when the level is lowered while its files resolve', async () => {
      const { h, id, live } = await idleYolo();
      let finishPath!: () => void;
      const resolving = new Promise<void>((resolve) => (finishPath = resolve));
      h.realpath.mockImplementationOnce(async (path) => {
        await resolving;
        return path;
      });
      const send = h.adapter.sendMessageToSession(id, 'next', {
        files: [`${seed.workspacePath}/a.ts`],
      });
      await flush();
      expect(h.realpath).toHaveBeenCalled();
      const change = holdChange(live);
      const lower = h.adapter.setSessionPermissionLevel(id, 'ask');
      finishPath();
      await flush();
      expect(live.prompt).toHaveBeenCalledTimes(1);
      change.accept();
      await Promise.all([lower, send]);
      expect(live.prompt).toHaveBeenCalledTimes(2);
    });

    it('refuses the waiting message with a notice when the lower level fails', async () => {
      const { h, id, live } = await idleYolo();
      const change = holdChange(live);
      const lower = expect(
        h.adapter.setSessionPermissionLevel(id, 'ask'),
      ).rejects.toThrow();
      const send = expectCode(
        h.adapter.sendMessageToSession(id, 'next'),
        'runtime-failed',
      );
      await flush();
      change.refuse(new Error('refused'));
      await Promise.all([lower, send]);
      expect(live.prompt).toHaveBeenCalledTimes(1);
      expect(h.ports.publishNotice).toHaveBeenCalledWith(id, refusalNotice);
    });

    it.each([{ replaced: false }, { replaced: true }])(
      'refuses one message after a failed lower level, then works (process replaced: $replaced)',
      async ({ replaced }) => {
        const { h, id, live } = await idleYolo();
        live.setPermission.mockRejectedValueOnce(new Error('refused'));
        await expect(
          h.adapter.setSessionPermissionLevel(id, 'ask'),
        ).rejects.toThrow();
        if (replaced) h.pool.delete(id);
        await expectCode(
          h.adapter.sendMessageToSession(id, 'next'),
          'runtime-failed',
        );
        const current = h.lives[h.lives.length - 1];
        const before = replaced ? 0 : 1;
        expect(current.prompt).toHaveBeenCalledTimes(before);
        expect(h.ports.publishNotice).toHaveBeenCalledTimes(1);
        expect(h.ports.publishNotice).toHaveBeenCalledWith(id, refusalNotice);

        await h.adapter.sendMessageToSession(id, 'again');
        expect(current.prompt).toHaveBeenCalledTimes(before + 1);
      },
    );

    it('starts the message at the last of several requested levels', async () => {
      const { h, id, live } = await idleYolo();
      const change = holdChange(live);
      const first = expect(
        h.adapter.setSessionPermissionLevel(id, 'ask'),
      ).rejects.toThrow();
      const last = holdChange(live);
      const second = h.adapter.setSessionPermissionLevel(id, 'auto-edit');
      const send = h.adapter.sendMessageToSession(id, 'next');
      change.refuse(new Error('refused'));
      await first;
      await flush();
      expect(live.prompt).toHaveBeenCalledTimes(1);
      last.accept();
      await Promise.all([second, send]);
      expect(live.prompt).toHaveBeenCalledTimes(2);
      expect(h.adapter.getPermissionLevel(id)).toBe('auto-edit');
      expect(h.ports.publishNotice).not.toHaveBeenCalled();
    });

    it('does not hold or refuse a message for a higher level', async () => {
      const h = setup();
      const { id, live } = await startCompleted(h);
      await h.adapter.setSessionPermissionLevel(id, 'ask');
      const change = holdChange(live);
      const raise = expect(
        h.adapter.setSessionPermissionLevel(id, 'yolo'),
      ).rejects.toThrow();
      await h.adapter.sendMessageToSession(id, 'next');
      expect(live.prompt).toHaveBeenCalledTimes(2);
      live.emit({
        type: 'terminal',
        status: 'completed',
        disposition: 'reusable',
      });
      change.refuse(new Error('refused'));
      await raise;
      await flush();
      await h.adapter.sendMessageToSession(id, 'again');
      expect(live.prompt).toHaveBeenCalledTimes(3);
    });

    it('cancels the waiting message when the chat closes', async () => {
      const { h, id, live } = await idleYolo();
      const change = holdChange(live);
      const lower = h.adapter.setSessionPermissionLevel(id, 'ask');
      const send = expectCode(
        h.adapter.sendMessageToSession(id, 'next'),
        'cancelled',
      );
      await flush();
      await h.adapter.closeSession(id);
      change.accept();
      await Promise.all([lower, send]);
      expect(live.prompt).toHaveBeenCalledTimes(1);
    });
  });

  it('does not start the waiting turn after a refused permission change', async () => {
    const h = setup({ readSavedPermissionLevel: () => 'yolo' });
    jest.mocked(h.ports.prepare).mockResolvedValue({
      seed: { ...seed, profile: 'pi', providerId: 'ptah-pi' },
    });
    const { id, live } = await startCompleted(h);
    h.pool.delete(id);
    const replacement = new FakeProviderSession(
      live.nativeSessionId,
      2,
      live.approvals,
    );
    replacement.caps = { ...replacement.caps, setEffort: true };
    let finishAttach!: () => void;
    const attaching = new Promise<void>((resolve) => (finishAttach = resolve));
    replacement.setPermission.mockImplementation(async (permission) => {
      if (permission !== 'yolo') throw new Error('refused');
      await attaching;
      return applied;
    });
    h.acquire.mockImplementationOnce(async (request) => {
      h.pool.set(request.sessionId, replacement);
      return replacement;
    });

    const events = h.adapter
      .resumeSession(id, { prompt: 'continue' })
      .then((stream) => collect(stream));
    const outcome = expect(events).rejects.toThrow();
    await flush();
    await h.adapter.sendMessageToSession(id, 'later', {
      clientMessageId: 'held',
      queueIntent: 'next-turn',
    });
    const toggle = expect(
      h.adapter.setSessionPermissionLevel(id, 'ask'),
    ).rejects.toThrow();
    // A later change that works must not hide the refusal.
    const effort = h.adapter.setSessionEffort(id, 'high');
    finishAttach();
    await Promise.all([toggle, effort, outcome]);
    expect(replacement.setEffort).toHaveBeenCalledWith('high');
    // The held message must not start by itself in the old mode either.
    await flush();
    expect(replacement.prompt).not.toHaveBeenCalled();
    expect(h.followUps.at(-1)).toMatchObject({
      clientMessageId: 'held',
      state: 'failed',
    });
    expect(h.adapter.listQueuedFollowUps(id)).toEqual([]);
  });

  it.each([
    { config: { permissionLevel: 'yolo' as const }, expected: 'yolo' },
    { config: {}, expected: 'ask' },
  ])(
    'passes $expected on first acquisition and applies it on open',
    async ({ config, expected }) => {
      const h = setup();
      jest.mocked(h.ports.prepare).mockResolvedValueOnce({
        seed,
        permission: 'ask',
      });
      await collect(
        await h.adapter.startChatSession({ tabId: 'tab', ...config }),
      );
      const id = h.resolved.mock.calls[0][1] as SessionId;

      expect(h.acquire.mock.calls[0][0].permission).toBe(expected);
      expect(h.lives[0].setPermission).toHaveBeenCalledTimes(1);
      expect(h.lives[0].setPermission).toHaveBeenCalledWith(expected);
      expect(h.adapter.getPermissionLevel(id)).toBe(expected);
    },
  );

  it('skips setPermission on open when permissionLevel is omitted and reads the live default', async () => {
    const h = setup();
    const { id, live } = await startCompleted(h);

    expect(live.setPermission).not.toHaveBeenCalled();
    expect(h.adapter.getPermissionLevel(id)).toBeUndefined();

    live.getPermission.mockReturnValue('ask');
    expect(h.adapter.getPermissionLevel(id)).toBe('ask');
  });

  it('updates getPermissionLevel via setSessionPermissionLevel and returns undefined for invalid or unknown session ids', async () => {
    const h = setup();
    const { id, live } = await startCompleted(h);
    live.getPermission.mockReturnValue('ask');
    expect(h.adapter.getPermissionLevel(id)).toBe('ask');

    await h.adapter.setSessionPermissionLevel(id, 'auto-edit');
    expect(h.adapter.getPermissionLevel(id)).toBe('auto-edit');

    await h.adapter.setSessionPermissionLevel(id, 'yolo');
    expect(h.adapter.getPermissionLevel(id)).toBe('yolo');

    expect(
      h.adapter.getPermissionLevel('not-a-valid-session-id'),
    ).toBeUndefined();
    expect(h.adapter.getPermissionLevel(SessionId.create())).toBeUndefined();
  });

  it('sends images and file references with the prompt when the provider takes images', async () => {
    const h = setup();
    h.acquire.mockImplementationOnce(async (request) => {
      const live = new FakeProviderSession('native-1', 1, request.approvals);
      live.caps = { ...live.caps, images: true };
      h.lives.push(live);
      h.pool.set(request.sessionId, live);
      return live;
    });
    const stream = await h.adapter.startChatSession({
      tabId: 'tab',
      prompt: 'look',
      images: [{ data: 'AAAA', mediaType: 'image/png' }],
      files: ['src/a.ts'],
    });
    const events = collect(stream);
    const live = h.lives[0];
    await promptedTurn(live);
    expect(live.prompt).toHaveBeenCalledWith({
      text: 'look',
      images: [{ mimeType: 'image/png', data: 'AAAA' }],
      files: [
        {
          path: resolve(seed.workspacePath, 'src/a.ts'),
          name: 'a.ts',
        },
      ],
    });
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await events;

    // A follow-up with only an image is a turn, not an empty send.
    const id = h.resolved.mock.calls[0][1] as SessionId;
    await h.adapter.sendMessageToSession(id, '', {
      images: [{ data: 'BBBB', mediaType: 'image/jpeg' }],
    });
    expect(live.prompt).toHaveBeenLastCalledWith({
      text: '',
      images: [{ mimeType: 'image/jpeg', data: 'BBBB' }],
    });
  });

  it('refuses images for a provider without image input before anything is sent', async () => {
    const h = setup();
    // The capability is unknown before the first acquire: refused at the prompt.
    const stream = await h.adapter.startChatSession({
      tabId: 'tab',
      prompt: 'look',
      images: [{ data: 'AAAA', mediaType: 'image/png' }],
    });
    const failure = await collect(stream).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(failure).toBeInstanceOf(ProviderSessionChatAdapterError);
    expect((failure as ProviderSessionChatAdapterError).option).toBe('images');
    expect(h.lives[0].prompt).not.toHaveBeenCalled();

    // Once the process is known, refused at the send, before any queueing.
    const id = h.resolved.mock.calls[0][1] as SessionId;
    const error = await expectCode(
      h.adapter.sendMessageToSession(id, 'look', {
        images: [{ data: 'AAAA', mediaType: 'image/png' }],
      }),
      'unsupported-option',
    );
    expect(error.option).toBe('images');
    expect(h.lives[0].prompt).not.toHaveBeenCalled();
    // Files are resource links (ACP baseline) and need no capability.
    await h.adapter.sendMessageToSession(id, 'read', { files: ['a.ts'] });
    expect(h.lives[0].prompt).toHaveBeenCalledWith(
      expect.objectContaining({
        files: [expect.objectContaining({ name: 'a.ts' })],
      }),
    );
  });

  it('refuses a malformed image instead of sending it', async () => {
    const h = setup();
    const error = await expectCode(
      h.adapter.startChatSession({
        tabId: 'tab',
        prompt: 'look',
        images: [{ data: '', mediaType: 'text/plain' }],
      }),
      'unsupported-option',
    );
    expect(error.option).toBe('images');
    expect(h.acquire).not.toHaveBeenCalled();
  });

  it('re-attaches to the process the pool opened after closing the cached one (S-1, M-4)', async () => {
    const h = setup();
    const { id, live: first } = await startCompleted(h);
    // The pool closed the process on its own (idle close, eviction, history
    // reopen); the adapter was not told.
    h.pool.delete(id);
    // A setting waits for the next acquire instead of reaching a dead process.
    await h.adapter.setSessionModel(id, 'gemini-flash');
    expect(first.setModel).not.toHaveBeenCalled();

    await h.adapter.sendMessageToSession(id, 'again');
    const second = h.lives[1];
    expect(second).toBeDefined();
    await promptedTurn(second);
    expect(first.prompt).toHaveBeenCalledTimes(1);
    expect(second.prompt).toHaveBeenCalledWith({ text: 'again' });
    expect(h.acquire.mock.calls.at(-1)?.[0].resume).toEqual({
      nativeSessionId: 'native-1',
      onFailure: 'error',
    });
    expect(h.ports.identity.save).toHaveBeenLastCalledWith(
      id,
      expect.objectContaining({
        thread: { nativeSessionId: 'native-1', processGeneration: 2 },
      }),
      undefined,
      undefined,
    );
    // An adopted (history-loaded) process gets the session's model.
    expect(second.setModel).toHaveBeenCalledWith('gemini-flash');
    expect(h.ports.release).not.toHaveBeenCalled();
    second.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
  });

  it('acquires through the pool before every turn so it counts as activity (S-2)', async () => {
    const h = setup();
    const { id, live } = await startCompleted(h);
    const before = h.acquire.mock.calls.length;
    await h.adapter.sendMessageToSession(id, 'again');
    await promptedTurn(live, 2);
    expect(h.acquire.mock.calls.length).toBe(before + 1);
    expect(h.lives).toHaveLength(1);
    // The same process is not attached again.
    expect(h.ports.identity.save).toHaveBeenCalledTimes(1);
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
  });

  it('withdraws an open approval card while the session is still owned (M-1)', async () => {
    const h = setup();
    const stream = await h.adapter.startChatSession({
      tabId: 'tab',
      prompt: 'edit',
    });
    const events = collect(stream);
    const live = h.lives[0];
    await promptedTurn(live);
    const id = h.resolved.mock.calls[0][1] as SessionId;
    const ownedAtCancel: boolean[] = [];
    // register.ts routes the cancellation to the provider-session host by owns().
    h.cancelled.mockImplementation(() =>
      ownedAtCancel.push(h.adapter.owns(id)),
    );
    const decision = live.approvals.request(
      { requestId: 'req-9', title: 'Edit file' },
      new AbortController().signal,
    );
    h.adapter.endSession(id);
    await expect(decision).resolves.toBe('cancel');
    expect(h.cancelled).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: 'req-9', reason: 'disposed' }),
    );
    expect(ownedAtCancel[0]).toBe(true);
    expect(h.adapter.owns(id)).toBe(false);
    live.exit();
    await events;
  });

  it('keeps the session when a Stop races the end of the turn (M-3)', async () => {
    const h = setup();
    const stream = await h.adapter.startChatSession({
      tabId: 'tab',
      prompt: 'long',
    });
    const events = collect(stream);
    const live = h.lives[0];
    await promptedTurn(live);
    const id = h.resolved.mock.calls[0][1] as SessionId;
    // The turn ended before the interrupt arrived: the provider answers false.
    live.interrupt.mockImplementationOnce(async (turnId: string) => {
      live.emit(
        { type: 'terminal', status: 'completed', disposition: 'reusable' },
        turnId,
      );
      return false;
    });
    await h.adapter.interruptSession(id, 'user-stop');
    await events;
    expect(h.ports.release).not.toHaveBeenCalled();
    expect(h.adapter.owns(id)).toBe(true);
  });

  it.each([
    ['refused', false],
    ['applied', true],
  ])(
    'holds a steer until a pending permission change is %s',
    async (_name, ok) => {
      const h = setup();
      const stream = await h.adapter.startChatSession({
        tabId: 'tab',
        prompt: 'first',
      });
      const events = collect(stream);
      const live = h.lives[0];
      await promptedTurn(live);
      const id = h.resolved.mock.calls[0][1] as SessionId;
      await h.adapter.sendMessageToSession(id, 'next', {
        clientMessageId: 'c2',
        queueIntent: 'next-turn',
      });
      live.caps = { ...live.caps, steer: true };
      live.steer = jest.fn(async () => ({ turnId: 'turn-1' }));
      let answer!: () => void;
      live.setPermission.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            answer = () =>
              ok ? resolve(applied) : reject(new Error('refused'));
          }),
      );
      const toggle = h.adapter.setSessionPermissionLevel(id, 'ask').then(
        () => true,
        () => false,
      );
      await flush();
      const steering = h.adapter.steerQueuedFollowUp(id, 'c2');
      await flush();
      expect(live.steer).not.toHaveBeenCalled();
      answer();
      await expect(toggle).resolves.toBe(ok);
      await expect(steering).resolves.toEqual(
        ok ? { ok: true } : { ok: false, code: 'TURN_CHANGED' },
      );
      expect(live.steer).toHaveBeenCalledTimes(ok ? 1 : 0);
      expect(h.followUps.at(-1)).toMatchObject({
        clientMessageId: 'c2',
        state: ok ? 'steered' : 'failed',
      });
      h.adapter.endSession(id);
      live.exit();
      await events;
    },
  );

  it.each([
    ['with an earlier message', true],
    ['without another message', false],
  ])(
    'keeps a later steer queued after a refused lower level %s',
    async (_name, earlier) => {
      const h = setup();
      const events = collect(
        await h.adapter.startChatSession({
          tabId: 'tab',
          prompt: 'first',
          permissionLevel: 'yolo',
        }),
      );
      const live = h.lives[0];
      await promptedTurn(live);
      const id = h.resolved.mock.calls[0][1] as SessionId;
      live.caps = { ...live.caps, steer: true };
      live.steer = jest.fn(async () => ({ turnId: 'turn-1' }));
      const queue = (clientMessageId: string) =>
        h.adapter.sendMessageToSession(id, clientMessageId, {
          clientMessageId,
          queueIntent: 'next-turn',
        });
      if (earlier) await queue('c2');
      live.setPermission.mockRejectedValueOnce(new Error('refused'));
      await expect(
        h.adapter.setSessionPermissionLevel(id, 'ask'),
      ).rejects.toThrow();

      await queue('c3');
      await expect(h.adapter.steerQueuedFollowUp(id, 'c3')).resolves.toEqual({
        ok: false,
        code: 'TURN_CHANGED',
      });
      expect(live.steer).not.toHaveBeenCalled();
      expect(h.adapter.listQueuedFollowUps(id)).toMatchObject([
        { clientMessageId: 'c3' },
      ]);

      // A lower level that applies lets the message join the turn.
      await h.adapter.setSessionPermissionLevel(id, 'ask');
      await expect(h.adapter.steerQueuedFollowUp(id, 'c3')).resolves.toEqual({
        ok: true,
      });
      h.adapter.endSession(id);
      live.exit();
      await events;
    },
  );

  it('keeps the page question mode of a chat and stores it with the identity', async () => {
    const h = setup();
    const stream = await h.adapter.startChatSession({
      tabId: 'tab',
      questionCards: 'page',
    });
    await collect(stream);
    const id = h.resolved.mock.calls[0][1] as SessionId;
    expect(h.adapter.asksOnPage(id)).toBe(true);
    expect(jest.mocked(h.ports.identity.save).mock.calls[0][3]).toBe('page');
    await h.adapter.resumeSession(id);
    expect(h.adapter.asksOnPage(id)).toBe(true);
    await h.adapter.resumeSession(id, { questionCards: 'cards' });
    expect(h.adapter.asksOnPage(id)).toBe(false);
    h.adapter.endSession(id);
    expect(h.adapter.asksOnPage(id)).toBe(false);
  });

  it.each(['stop', 'close', 'withdraw'])(
    'sends no steer after a %s during a permission wait',
    async (action) => {
      const h = setup();
      const events = collect(
        await h.adapter.startChatSession({ tabId: 'tab', prompt: 'first' }),
      );
      const live = h.lives[0];
      await promptedTurn(live);
      const id = h.resolved.mock.calls[0][1] as SessionId;
      await h.adapter.sendMessageToSession(id, 'next', {
        clientMessageId: 'c2',
        queueIntent: 'next-turn',
      });
      live.caps = { ...live.caps, steer: true };
      live.steer = jest.fn(async () => ({ turnId: 'turn-1' }));
      let answer!: () => void;
      live.setPermission.mockImplementationOnce(
        () => new Promise((resolve) => (answer = () => resolve(applied))),
      );
      const toggle = h.adapter.setSessionPermissionLevel(id, 'ask');
      await flush();
      const steering = h.adapter.steerQueuedFollowUp(id, 'c2');
      await flush();
      if (action === 'stop') await h.adapter.interruptSession(id, 'user-stop');
      else if (action === 'close') h.adapter.endSession(id);
      else await h.adapter.withdrawQueuedFollowUp(id, 'c2');
      await expect(steering).resolves.toMatchObject({ ok: false });
      answer();
      await toggle.catch(() => undefined);
      expect(live.steer).not.toHaveBeenCalled();
      expect(live.prompt).toHaveBeenCalledTimes(1);
      expect(
        h.followUps.filter(
          (f) => f.clientMessageId === 'c2' && f.state !== 'queued',
        ),
      ).toHaveLength(1);
      h.adapter.endSession(id);
      live.exit();
      await events;
    },
  );

  it('fails a follow-up whose steer is refused after the session closed (M-5)', async () => {
    const h = setup();
    const stream = await h.adapter.startChatSession({
      tabId: 'tab',
      prompt: 'first',
    });
    const events = collect(stream);
    const live = h.lives[0];
    await promptedTurn(live);
    const id = h.resolved.mock.calls[0][1] as SessionId;
    await h.adapter.sendMessageToSession(id, 'next', {
      clientMessageId: 'c2',
      queueIntent: 'next-turn',
    });
    live.caps = { ...live.caps, steer: true };
    let refuse!: (error: Error) => void;
    live.steer = jest.fn(
      () => new Promise((_resolve, reject) => (refuse = reject)),
    );
    const steering = h.adapter.steerQueuedFollowUp(id, 'c2');
    await flush();
    h.adapter.endSession(id);
    refuse(new Error('turn gone'));
    await expect(steering).resolves.toEqual({
      ok: false,
      code: 'TURN_CHANGED',
    });
    expect(h.followUps.at(-1)).toEqual({
      sessionId: id,
      clientMessageId: 'c2',
      state: 'failed',
      reason: 'The session ended.',
    });
    live.exit();
    await events;
  });

  it('re-queues a refused steer into the live queue and delivers it when idle (M-5)', async () => {
    const h = setup();
    const stream = await h.adapter.startChatSession({
      tabId: 'tab',
      prompt: 'first',
    });
    const events = collect(stream);
    const live = h.lives[0];
    await promptedTurn(live);
    const id = h.resolved.mock.calls[0][1] as SessionId;
    await h.adapter.sendMessageToSession(id, 'next', {
      clientMessageId: 'c2',
      queueIntent: 'next-turn',
    });
    live.caps = { ...live.caps, steer: true };
    let refuse!: (error: Error) => void;
    live.steer = jest.fn(
      () => new Promise((_resolve, reject) => (refuse = reject)),
    );
    const steering = h.adapter.steerQueuedFollowUp(id, 'c2');
    await flush();
    // The turn ends (and drains an empty queue) while the steer is in flight.
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await events;
    refuse(new Error('turn gone'));
    await expect(steering).resolves.toEqual({
      ok: false,
      code: 'TURN_CHANGED',
    });
    await promptedTurn(live, 2);
    expect(live.prompt).toHaveBeenLastCalledWith({
      text: 'next',
      clientMessageId: 'c2',
    });
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
  });

  it('releases the session on endSession with reason tab-closed', async () => {
    const h = setup();
    const { id } = await startCompleted(h);
    h.adapter.endSession(id);
    await flush();
    expect(h.ports.release).toHaveBeenCalledWith(id, 'tab-closed');
    expect(h.adapter.owns(id)).toBe(false);
    await expectCode(h.adapter.sendMessageToSession(id, 'late'), 'unavailable');
  });

  describe('tab close', () => {
    const ended = (id: SessionId) => ({
      sessionId: id,
      workspaceRoot: seed.workspacePath,
      cause: 'tab-close',
    });

    async function busy() {
      const h = setup();
      const stream = await h.adapter.startChatSession({
        tabId: 'tab',
        prompt: 'long',
      });
      const events = collect(stream).catch(() => undefined);
      const live = h.lives[0];
      await promptedTurn(live);
      const id = h.resolved.mock.calls[0][1] as SessionId;
      return { h, id, live, events };
    }

    it('ends an idle session and announces the end once', async () => {
      const h = setup();
      const { id } = await startCompleted(h);

      await h.adapter.interruptSession(id, 'tab-close');
      await h.adapter.interruptSession(id, 'tab-close');

      expect(h.adapter.isSessionActive(id)).toBe(false);
      expect(h.ports.release).toHaveBeenCalledWith(id, 'tab-closed');
      expect(h.sessionEnds.notifyAll.mock.calls).toEqual([[ended(id)]]);
    });

    it.each([
      ['accepted', async () => true],
      ['refused', async () => false],
    ])(
      'ends a busy session when the interrupt is %s',
      async (_name, interrupt) => {
        const { h, id, live, events } = await busy();
        live.interrupt.mockImplementationOnce(interrupt);

        await h.adapter.interruptSession(id, 'tab-close');

        expect(live.interrupt).toHaveBeenCalledWith('turn-1');
        expect(h.adapter.isSessionActive(id)).toBe(false);
        expect(h.ports.release).toHaveBeenCalledWith(id, 'tab-closed');
        expect(h.sessionEnds.notifyAll.mock.calls).toEqual([[ended(id)]]);
        live.exit();
        await events;
      },
    );

    it('ends a busy session when the interrupt fails', async () => {
      const { h, id, live, events } = await busy();
      live.interrupt.mockRejectedValueOnce(new Error('pipe broken'));

      await expect(
        h.adapter.interruptSession(id, 'tab-close'),
      ).rejects.toThrow();

      expect(h.adapter.isSessionActive(id)).toBe(false);
      expect(h.sessionEnds.notifyAll.mock.calls).toEqual([[ended(id)]]);
      live.exit();
      await events;
    });

    it('announces the end once when the process exits during the interrupt', async () => {
      const { h, id, live, events } = await busy();
      let answer!: (accepted: boolean) => void;
      live.interrupt.mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            answer = resolve;
          }),
      );

      const closing = h.adapter.interruptSession(id, 'tab-close');
      live.exit();
      await events;
      expect(h.ports.release).toHaveBeenCalledWith(id, 'broken');
      answer(false);
      await closing;

      expect(h.adapter.isSessionActive(id)).toBe(false);
      expect(h.sessionEnds.notifyAll.mock.calls).toEqual([[ended(id)]]);
    });

    it.each(['pi', 'antigravity'] as const)(
      'keeps a %s session that another view still shows, and ends it on the last close',
      async (profile) => {
        const h = setup();
        (h.ports.prepare as jest.Mock).mockResolvedValue({
          seed: { ...seed, profile },
        });
        const stream = await h.adapter.startChatSession({
          tabId: 'tab',
          prompt: 'long',
        });
        const events = collect(stream).catch(() => undefined);
        const live = h.lives[0];
        await promptedTurn(live);
        const id = h.resolved.mock.calls[0][1] as SessionId;

        await h.adapter.interruptSession(id, 'tab-close', {
          stillDisplayed: true,
        });
        await events;

        expect(live.interrupt).toHaveBeenCalledWith('turn-1');
        expect(h.adapter.canSendFollowUp(id)).toBe(true);
        expect(h.ports.release).not.toHaveBeenCalled();
        expect(h.sessionEnds.notifyAll).not.toHaveBeenCalled();

        await h.adapter.interruptSession(id, 'tab-close');
        expect(h.adapter.isSessionActive(id)).toBe(false);
        expect(h.ports.release).toHaveBeenCalledTimes(1);
        expect(h.ports.release).toHaveBeenCalledWith(id, 'tab-closed');
        expect(h.sessionEnds.notifyAll).toHaveBeenCalledTimes(
          profile === 'pi' ? 0 : 1,
        );
      },
    );

    it('leaves the announcement to the Pi host', async () => {
      const h = setup();
      (h.ports.prepare as jest.Mock).mockResolvedValue({
        seed: { ...seed, profile: 'pi', providerId: 'ptah-pi' },
      });
      const { id } = await startCompleted(h);

      await h.adapter.interruptSession(id, 'tab-close');

      expect(h.adapter.isSessionActive(id)).toBe(false);
      expect(h.ports.release).toHaveBeenCalledWith(id, 'tab-closed');
      expect(h.sessionEnds.notifyAll).not.toHaveBeenCalled();
    });

    it.each(['user-stop', 'internal-abort'] as const)(
      'keeps an idle session for the cause %s',
      async (cause) => {
        const h = setup();
        const { id } = await startCompleted(h);

        await h.adapter.interruptSession(id, cause);

        expect(h.adapter.isSessionActive(id)).toBe(true);
        expect(h.sessionEnds.notifyAll).not.toHaveBeenCalled();
      },
    );
  });

  it('gives a history-only process back when its tab closes (no adapter record)', async () => {
    const h = setup();
    const id = SessionId.create();
    h.adapter.endSession(id);
    await flush();
    expect(h.ports.release).toHaveBeenCalledWith(id, 'tab-closed');

    const other = SessionId.create();
    await h.adapter.interruptSession(other, 'user-stop');
    expect(h.ports.release).not.toHaveBeenCalledWith(other, expect.anything());
    await h.adapter.interruptSession(other, 'tab-close');
    expect(h.ports.release).toHaveBeenCalledWith(other, 'tab-closed');
  });

  it('fails queued follow-ups when the session closes', async () => {
    const h = setup();
    const stream = await h.adapter.startChatSession({
      tabId: 'tab',
      prompt: 'first',
    });
    const events = collect(stream);
    const live = h.lives[0];
    await promptedTurn(live);
    const id = h.resolved.mock.calls[0][1] as SessionId;
    await h.adapter.sendMessageToSession(id, 'second', {
      clientMessageId: 'client-2',
      queueIntent: 'next-turn',
    });
    await h.adapter.closeSession(id);
    expect(h.followUps.at(-1)).toMatchObject({ state: 'failed' });
    live.exit();
    await events;
    expect(live.prompt).toHaveBeenCalledTimes(1);
  });

  it('releases every session on dispose', async () => {
    const h = setup();
    await startCompleted(h);
    h.adapter.dispose();
    await flush();
    expect(h.ports.releaseAll).toHaveBeenCalledTimes(1);
    expect(h.adapter.getHealth().status).toBe('disabled');
    await expectCode(
      h.adapter.startChatSession({ tabId: 'tab-2', prompt: 'hi' }),
      'unavailable',
    );
  });

  it('cancels an open abandoned by endSession before it publishes', async () => {
    const h = setup();
    let finish!: () => void;
    h.acquire.mockImplementationOnce(
      (request) =>
        new Promise((resolve) => {
          finish = () => {
            const live = new FakeProviderSession(
              'native-1',
              1,
              request.approvals,
            );
            h.lives.push(live);
            resolve(live);
          };
        }),
    );
    const tabId = SessionId.create();
    const opening = h.adapter.startChatSession({ tabId, prompt: 'hi' });
    await flush();
    expect(h.adapter.owns(tabId)).toBe(true);
    h.adapter.endSession(tabId);
    finish();
    await expectCode(opening, 'cancelled');
    expect(h.ports.release).toHaveBeenCalledWith(
      expect.any(String),
      'tab-closed',
    );
    expect(h.ports.identity.save).not.toHaveBeenCalled();
  });

  describe('turn attachments (N-1, N-2) and open options', () => {
    const outside = resolve(seed.workspacePath, '..', 'secret.txt');

    it.each([
      ['an absolute path outside the workspace', outside],
      ['a relative path that leaves it', '../secret.txt'],
      ['a NUL byte', 'src/a\0.ts'],
    ])(
      'refuses a file reference with %s before the prompt',
      async (_label, file) => {
        const h = setup();
        const { id, live } = await startCompleted(h);
        const error = await expectCode(
          h.adapter.sendMessageToSession(id, 'read', { files: [file] }),
          'unsupported-option',
        );
        expect(error.option).toBe('files');
        expect(live.prompt).toHaveBeenCalledTimes(1);
      },
    );

    it('refuses a missing file and a link that leaves the workspace', async () => {
      const h = setup();
      const { id, live } = await startCompleted(h);
      const gone = resolve(seed.workspacePath, 'gone.ts');
      h.missing.add(gone);
      await expectCode(
        h.adapter.sendMessageToSession(id, 'read', { files: ['gone.ts'] }),
        'unsupported-option',
      );
      const link = resolve(seed.workspacePath, 'link.ts');
      h.links.set(link, outside);
      await expectCode(
        h.adapter.sendMessageToSession(id, 'read', { files: ['link.ts'] }),
        'unsupported-option',
      );
      expect(live.prompt).toHaveBeenCalledTimes(1);
      // A reference inside the workspace still goes out as a resource link;
      // a link inside it goes out as its checked target, so the agent never
      // re-resolves a link swapped after the check.
      const inner = resolve(seed.workspacePath, 'docs/link.md');
      h.links.set(inner, resolve(seed.workspacePath, 'docs/real.md'));
      await h.adapter.sendMessageToSession(id, 'read', {
        files: ['src/a.ts', 'docs/link.md'],
      });
      await promptedTurn(live, 2);
      expect(live.prompt).toHaveBeenLastCalledWith({
        text: 'read',
        files: [
          { path: resolve(seed.workspacePath, 'src/a.ts'), name: 'a.ts' },
          {
            path: resolve(seed.workspacePath, 'docs/real.md'),
            name: 'link.md',
          },
        ],
      });
      live.emit({
        type: 'terminal',
        status: 'completed',
        disposition: 'reusable',
      });
    });

    it('confines a peer session message the same way', async () => {
      const h = setup();
      const { id, live } = await startCompleted(h);
      await expectCode(
        h.adapter.sendMessageToSession(id, 'read this', {
          files: [outside],
          origin: { kind: 'peer', from: 'other-session', name: 'Peer' },
        }),
        'unsupported-option',
      );
      expect(live.prompt).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['not base64', [{ data: 'not base64!', mediaType: 'image/png' }]],
      ['not whole base64 quads', [{ data: 'AAA', mediaType: 'image/png' }]],
      [
        'larger than the attachment cap',
        [
          {
            data: 'A'.repeat(((5 * 1024 * 1024) / 3) * 4 + 4),
            mediaType: 'image/png',
          },
        ],
      ],
      [
        'more than ten images',
        Array.from({ length: 11 }, () => ({
          data: 'AAAA',
          mediaType: 'image/png',
        })),
      ],
    ])(
      'refuses images that are %s before anything spawns',
      async (_label, images) => {
        const h = setup();
        const error = await expectCode(
          h.adapter.startChatSession({ tabId: 'tab', prompt: 'look', images }),
          'unsupported-option',
        );
        expect(error.option).toBe('images');
        expect(h.acquire).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['valid', 'A'.repeat(7_000_000)],
      ['invalid at the last character', 'A'.repeat(6_999_999) + '!'],
    ])(
      'refuses a 7,000,000-character %s image with only the size issue',
      async (_label, data) => {
        const h = setup();
        const error = await expectCode(
          h.adapter.startChatSession({
            tabId: 'tab',
            prompt: 'look',
            images: [{ data, mediaType: 'image/png' }],
          }),
          'unsupported-option',
        );
        expect(error.option).toBe('images');
        expect(
          (error.cause as ZodError).issues.map(({ code, message }) => ({
            code,
            message,
          })),
        ).toEqual([{ code: 'too_big', message: 'image is too large' }]);
        expect(h.acquire).not.toHaveBeenCalled();
      },
    );

    it('sends an image of exactly the attachment cap', async () => {
      const h = setup();
      h.acquire.mockImplementationOnce(async (request) => {
        const live = new FakeProviderSession('native-1', 1, request.approvals);
        live.caps = { ...live.caps, images: true };
        h.lives.push(live);
        h.pool.set(request.sessionId, live);
        return live;
      });
      const data = Buffer.alloc(MAX_IMAGE_SIZE_BYTES).toString('base64');
      const stream = await h.adapter.startChatSession({
        tabId: 'tab',
        prompt: 'look',
        images: [{ data, mediaType: 'image/png' }],
      });
      const events = collect(stream);
      const live = h.lives[0];
      await promptedTurn(live);
      expect(live.prompt).toHaveBeenCalledWith({
        text: 'look',
        images: [{ mimeType: 'image/png', data }],
      });
      live.emit({
        type: 'terminal',
        status: 'completed',
        disposition: 'reusable',
      });
      await events;
    });

    it('reattaches a closed Pi process with its worktree and confines the next turn file there', async () => {
      const h = setup();
      const piCwd = resolve('child');
      const open = { piCwd, ptahMcp: false, userMcp: [] };
      jest.mocked(h.ports.prepare).mockResolvedValue({
        seed: { ...seed, profile: 'pi', providerId: 'ptah-pi' },
        open,
      });
      const { id } = await startCompleted(h);
      expect(h.adapter.findLiveChatSessions(id)).toMatchObject([
        { workspaceRoot: seed.workspacePath, cwd: piCwd },
      ]);
      h.pool.delete(id);
      await h.adapter.sendMessageToSession(id, 'next', { files: ['input.ts'] });
      expect(h.lives).toHaveLength(2);
      expect(h.acquire.mock.calls.at(-1)?.[0]).toMatchObject({
        open,
        resume: { nativeSessionId: 'native-1' },
      });
      expect(h.lives[1].prompt).toHaveBeenCalledWith(
        expect.objectContaining({
          files: [{ name: 'input.ts', path: resolve(piCwd, 'input.ts') }],
        }),
      );
      expect(h.ports.identity.save).toHaveBeenLastCalledWith(
        id,
        expect.objectContaining({
          execution: expect.objectContaining({
            workspaceId: seed.workspacePath,
          }),
          thread: { nativeSessionId: 'native-1', processGeneration: 2, piCwd },
        }),
        undefined,
        undefined,
      );
    });

    it('carries the prepared open options to every acquire', async () => {
      const h = setup();
      const open = { ptahMcp: true, userMcp: [], instructions: 'Be Ptah.' };
      (h.ports.prepare as jest.Mock).mockResolvedValueOnce({ seed, open });
      const { id } = await startCompleted(h);
      await h.adapter.sendMessageToSession(id, 'again');
      const opens = h.acquire.mock.calls.map(([request]) => request.open);
      expect(opens.length).toBeGreaterThan(1);
      for (const carried of opens) expect(carried).toBe(open);
    });

    it('releases for good a session closed while its new process attaches (N-4)', async () => {
      const h = setup();
      const { id } = await startCompleted(h);
      h.pool.delete(id);
      let saved!: () => void;
      (h.ports.identity.save as jest.Mock).mockImplementationOnce(
        () => new Promise<void>((done) => (saved = done)),
      );
      const sending = h.adapter.sendMessageToSession(id, 'again').then(
        () => undefined,
        (reason: unknown) => reason,
      );
      for (let i = 0; i < 50 && !saved; i++) await flush();
      const closing = h.adapter.closeSession(id);
      saved();
      await expect(sending).resolves.toBeInstanceOf(
        ProviderSessionChatAdapterError,
      );
      await closing;
      const reasons = (h.ports.release as jest.Mock).mock.calls.map(
        ([, reason]) => reason,
      );
      expect(reasons).not.toContain('broken');
      expect(reasons).toContain('tab-closed');
    });
  });
});

describe('ProviderSessionChatAdapter durable usage', () => {
  afterEach(() => resetPricingMapForTesting());

  const turnUsage = {
    model: 'gemini-pro',
    inputTokens: 120,
    outputTokens: 30,
    cacheReadTokens: 10,
  };

  type Read = NonNullable<SessionUsageSink['readSessionUsage']>;
  type Record_ = SessionUsageSink['recordUsage'];
  function fakeSink(impl: { record?: Record_; read?: Read } = {}) {
    return {
      recordUsage: jest.fn<ReturnType<Record_>, Parameters<Record_>>(
        impl.record ?? (async () => undefined),
      ),
      resumeSession: jest.fn(async () => undefined),
      readSessionUsage: jest.fn<ReturnType<Read>, Parameters<Read>>(
        impl.read ?? (async () => null),
      ),
    };
  }

  // agy 1.6.4 turn, compact and postcompact captures, stripped of session data.
  const windowSize = 1048576;
  const progress = {
    inputTokens: 22293,
    outputTokens: 579,
    cacheReadTokens: 17664,
    cacheWriteTokens: 0,
  };
  const final = {
    inputTokens: 24537,
    outputTokens: 726,
    cacheReadTokens: 35859,
    cacheWriteTokens: 0,
  };
  function context(
    live: FakeProviderSession,
    contextTokens: number,
    model = 'gemini-pro',
  ) {
    live.emit({
      type: 'sessionUsage',
      usage: { model, contextTokens, contextWindow: windowSize },
    });
  }
  function report(live: FakeProviderSession, usage: typeof final) {
    if (!live.currentTurn) throw new Error('Expected a turn in flight');
    live.emit({
      type: 'usageProgress',
      turnId: live.currentTurn,
      provider: 'Antigravity',
      cumulative: true,
      usage,
    });
  }

  it('replaces agy progress and carries session context through the single billed response', async () => {
    const sink = fakeSink();
    const h = setup({ usageSink: sink });
    const updates = jest.fn<void, Parameters<LiveStatsCallback>>();
    h.adapter.setLiveStatsCallback(updates);
    const events = collect(
      await h.adapter.startChatSession({ tabId: 'tab', prompt: 'hi' }),
    );
    const live = h.lives[0];
    await promptedTurn(live);
    context(live, 20315);
    report(live, progress);
    context(live, 20586);
    report(live, final);
    await flush();
    expect(h.stats).not.toHaveBeenCalled();
    expect(sink.recordUsage).not.toHaveBeenCalled();
    const latest = updates.mock.calls.at(-1)?.[0];
    expect(latest).toMatchObject({
      context: { model: 'gemini-pro', contextTokens: 20586 },
      sessionStats: {
        provisional: true,
        tokenCount: 61122,
        contextSnapshot: { contextWindow: windowSize, contextTokens: 20586 },
      },
    });
    live.emit({
      type: 'usage',
      turnId: 'turn-1',
      provider: 'Antigravity',
      usage: final,
    });
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
      usage: final,
    });
    await events;
    expect(sink.recordUsage).toHaveBeenCalledTimes(1);
    expect(h.stats).toHaveBeenCalledTimes(1);
    const result = h.stats.mock.calls[0][0];
    expect(result).toMatchObject({
      tokens: { input: 24537, output: 726, cacheRead: 35859 },
      modelUsage: [
        {
          contextWindow: windowSize,
          contextCapacity: { source: 'sdk-native', tokens: windowSize },
          lastTurnContextTokens: 20586,
        },
      ],
      sessionStats: { tokenCount: 61122, messageCount: 1 },
    });
    expect(result.sessionStats?.revision).toBeGreaterThan(
      latest?.sessionStats.revision ?? 0,
    );
  });

  it.each(['completed', 'interrupted'] as const)(
    'preserves observed zero and omits unknown cache counts on a %s turn',
    async (status) => {
      const h = setup();
      const events = collect(
        await h.adapter.startChatSession({ tabId: 'tab', prompt: 'hi' }),
      );
      const live = h.lives[0];
      await promptedTurn(live);
      live.emit({ type: 'textDelta', itemId: 'a', delta: 'partial' });
      const usage = { inputTokens: 12, outputTokens: 3, cacheWriteTokens: 0 };
      live.emit({
        type: 'usageProgress',
        provider: 'Antigravity',
        turnId: 'turn-1',
        cumulative: true,
        usage,
      });
      live.emit({
        type: 'terminal',
        status,
        disposition: 'reusable',
        ...(status === 'completed' && { usage }),
      });
      const complete = (await events).find(
        (row) => row.eventType === 'message_complete',
      );
      const expected = { input: 12, output: 3, cacheCreation: 0 };
      expect(complete?.tokenUsage).toStrictEqual(expected);
      expect(h.stats.mock.calls[0][0].tokens).toStrictEqual(expected);
    },
  );

  it('publishes one preview per agy frame and rolls a late frame back to committed totals', async () => {
    const sink = fakeSink();
    const h = setup({ usageSink: sink });
    const updates = jest.fn<void, Parameters<LiveStatsCallback>>();
    h.adapter.setLiveStatsCallback(updates);
    const first = await h.adapter.startChatSession({
      tabId: 'tab',
      prompt: 'hi',
    });
    const live = h.lives[0];
    await usageTurn(first, live, 1);
    const id = h.resolved.mock.calls[0][1] as SessionId;
    const next = collect(await h.adapter.resumeSession(id, { prompt: 'next' }));
    await promptedTurn(live, 2);
    live.emit({
      type: 'usageProgress',
      provider: 'Antigravity',
      turnId: 'turn-2',
      cumulative: true,
      usage: {
        ...final,
        model: 'gemini-pro',
        contextTokens: 20586,
        contextWindow: windowSize,
      },
    });
    context(live, 20586);
    live.emit({ type: 'usage', turnId: 'turn-2', provider: 'Antigravity' });
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await next;
    expect(
      updates.mock.calls.map(([payload]) => payload.sessionStats.tokenCount),
    ).toEqual([160 + 61122, 160]);
    expect(updates.mock.calls[1][0].sessionStats.provisional).toBeUndefined();
    expect(h.stats).toHaveBeenCalledTimes(1);
    expect(sink.recordUsage).toHaveBeenCalledTimes(1);
  });

  it.each(['failed', 'interrupted'] as const)(
    'shows unconfirmed agy usage on %s without billing it to this or another turn',
    async (status) => {
      const sink = fakeSink();
      const h = setup({ usageSink: sink });
      const events = collect(
        await h.adapter.startChatSession({ tabId: 'tab', prompt: 'hi' }),
      );
      const live = h.lives[0];
      await promptedTurn(live);
      live.emit({ type: 'textDelta', itemId: 'a', delta: 'partial' });
      context(live, 20315);
      report(live, progress);
      live.emit({ type: 'terminal', status, disposition: 'reusable' });
      expect(await events).toContainEqual(
        expect.objectContaining({
          eventType: 'message_complete',
          tokenUsage: expect.objectContaining({
            input: 22293,
            output: 579,
            cacheRead: 17664,
          }),
        }),
      );
      expect(h.stats.mock.calls[0][0]).toMatchObject({
        turnCost: null,
        tokens: { input: 22293, output: 579 },
        modelUsage: [{ lastTurnContextTokens: 20315 }],
      });
      expect(sink.recordUsage).not.toHaveBeenCalled();
      const id = h.resolved.mock.calls[0][1] as SessionId;
      await usageTurn(
        await h.adapter.resumeSession(id, { prompt: 'next' }),
        live,
        2,
      );
      expect(h.stats.mock.calls[1][0].sessionStats?.tokens.input).toBe(120);
      expect(sink.recordUsage).toHaveBeenCalledTimes(1);
    },
  );

  it('Stop cancels an unresolved template lookup with no send or interrupt', async () => {
    const h = setup();
    const id = SessionId.create();
    await h.adapter.resumeSession(id, { tabId: 'tab' });
    const live = h.lives[0];
    let started!: (signal: AbortSignal) => void;
    const preparing = new Promise<AbortSignal>((resolve) => {
      started = resolve;
    });
    live.prepareSlashTurn = (_input, signal) =>
      new Promise((_resolve, reject) => {
        started(signal);
        signal.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        });
      });
    const config = {
      tabId: 'tab',
      prompt: '/review',
      userTypedSlash: true as const,
    };
    const result = h.adapter.resumeSession(id, config);
    const signal = await preparing;
    await h.adapter.interruptSession(id, 'user-stop');
    await expect(result).rejects.toMatchObject({ code: 'cancelled' });
    expect(signal.aborted).toBe(true);
    expect(live.prompt).not.toHaveBeenCalled();
    expect(live.interrupt).not.toHaveBeenCalled();
  });

  it('propagates a coalesced compact through cold resume without submitting or echoing', async () => {
    const manualCompactAdmission = {
      requestManualCompact: jest.fn(),
      admitManualCompact: jest.fn(() => ({
        decision: { action: 'coalesced' as const },
      })),
      releaseManualReservation: jest.fn(),
    };
    const h = setup({ manualCompactAdmission });
    const id = SessionId.create();
    const config = {
      tabId: 'tab',
      prompt: '/compact',
      userTypedSlash: true as const,
    };
    const failure = await h.adapter.resumeSession(id, config).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(ProviderSessionChatAdapter.isCompactCoalesced(failure)).toBe(true);
    expect(h.lives[0].prompt).not.toHaveBeenCalled();
    expect(manualCompactAdmission.admitManualCompact).toHaveBeenCalledTimes(1);
    expect(manualCompactAdmission.requestManualCompact).not.toHaveBeenCalled();
  });

  it('runs a cold resume template once without consulting compact admission', async () => {
    const manualCompactAdmission = {
      requestManualCompact: jest.fn(),
      admitManualCompact: jest.fn(() => ({
        decision: { action: 'coalesced' as const },
      })),
      releaseManualReservation: jest.fn(),
    };
    const h = setup({ manualCompactAdmission }, (live) => {
      live.prepareSlashTurn = async () => ({
        kind: 'template',
        resolvedSnapshotVersion: 1,
        dispatchText: 'expanded',
      });
    });
    const id = 'cold' as SessionId;
    const config = {
      tabId: 'tab',
      prompt: '/compact',
      userTypedSlash: true as const,
      clientMessageId: 'u',
    };
    const rows = collect(await h.adapter.resumeSession(id, config));
    const live = h.lives[0];
    await promptedTurn(live);
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    expect(await rows).toContainEqual(
      expect.objectContaining({ role: 'user', clientMessageId: 'u' }),
    );
    expect(live.prompt.mock.calls).toEqual([
      [
        expect.objectContaining({
          text: '/compact',
          preparedSlash: expect.objectContaining({ kind: 'template' }),
        }),
      ],
    ]);
    expect(manualCompactAdmission.admitManualCompact).not.toHaveBeenCalled();
  });

  it('retains prior context across text-only /usage', async () => {
    const h = setup();
    const first = collect(
      await h.adapter.startChatSession({ tabId: 'tab', prompt: 'initial' }),
    );
    const live = h.lives[0];
    await promptedTurn(live);
    context(live, 23504);
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
      usage: turnUsage,
    });
    await first;
    const id = h.resolved.mock.calls[0][1] as SessionId;
    const config = { prompt: '/usage', userTypedSlash: true as const };
    const command = collect(await h.adapter.resumeSession(id, config));
    await promptedTurn(live, 2);
    live.emit({ type: 'textDelta', itemId: 'r', delta: 'remaining' });
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await command;
    const next = collect(
      await h.adapter.resumeSession(id, { prompt: 'after' }),
    );
    await promptedTurn(live, 3);
    context(live, 12955);
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
      usage: turnUsage,
    });
    expect(await next).toContainEqual(
      expect.objectContaining({
        eventType: 'compaction_start',
        trigger: 'auto',
      }),
    );
  });

  it('completes text-only /usage without billing or compaction', async () => {
    const sink = fakeSink();
    const h = setup({ usageSink: sink });
    const config = {
      tabId: 'tab',
      prompt: '/usage',
      userTypedSlash: true as const,
    };
    const rows = collect(await h.adapter.startChatSession(config));
    const live = h.lives[0];
    await promptedTurn(live);
    live.emit({ type: 'textDelta', itemId: 'reply', delta: 'remaining' });
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    const result = await rows;
    expect(JSON.stringify(result)).toContain('remaining');
    expect(result.some((e) => e.eventType.startsWith('compaction_'))).toBe(
      false,
    );
    expect(live.prompt.mock.calls[0][0].userTypedSlash).toBe(true);
    expect(sink.recordUsage).not.toHaveBeenCalled();
  });

  it.each([
    ['/compact', 12955, 'gemini-pro', 'manual'],
    ['/compact', 12955, 'gemini-pro', 'auto'],
    ['hello', 12955, 'gemini-pro', 'auto'],
    ['/compactly', 23000, 'gemini-pro', null],
    ['hello', 15500, 'gemini-pro', null],
    ['hello', 12955, 'gemini-flash', null],
    ['hello', 0, 'gemini-pro', null],
  ] as const)(
    'marks %s then %s on %s exactly once when appropriate',
    async (prompt, used, model, trigger) => {
      const h = setup();
      const events = collect(
        await h.adapter.startChatSession({
          tabId: 'tab',
          prompt,
          ...(trigger === 'manual' && { userTypedSlash: true as const }),
        }),
      );
      const live = h.lives[0];
      await promptedTurn(live);
      context(live, 23504);
      live.emit({
        type: 'terminal',
        status: 'completed',
        disposition: 'reusable',
        usage: turnUsage,
      });
      const first = await events;
      const id = h.resolved.mock.calls[0][1] as SessionId;
      const next = collect(
        await h.adapter.resumeSession(id, { prompt: 'next' }),
      );
      await promptedTurn(live, 2);
      if (trigger === 'manual') context(live, 23504);
      context(live, used, model);
      live.emit({
        type: 'terminal',
        status: 'completed',
        disposition: 'reusable',
        usage: { ...turnUsage, model },
      });
      const second = await next;
      const markers = (rows: FlatStreamEventUnion[]) =>
        rows.filter((row) => row.eventType.startsWith('compaction_'));
      expect(markers(first)).toHaveLength(trigger === 'manual' ? 2 : 0);
      expect(markers([...first, ...second])).toMatchObject(
        trigger
          ? [
              { eventType: 'compaction_start', trigger },
              { eventType: 'compaction_complete', trigger },
            ]
          : [],
      );
    },
  );

  /** Run one turn of an open session to its terminal with usage. */
  async function usageTurn(
    stream: AsyncIterable<FlatStreamEventUnion>,
    live: FakeProviderSession,
    turns: number,
  ) {
    const events = collect(stream);
    await promptedTurn(live, turns);
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
      usage: turnUsage,
    });
    return events;
  }

  it.each(['failed', 'interrupted'] as const)(
    'persists usage on a %s main-chat turn',
    async (status) => {
      const sink = fakeSink();
      const h = setup({ usageSink: sink });
      const stream = await h.adapter.startChatSession({
        tabId: 'tab',
        prompt: 'hi',
      });
      const events = collect(stream);
      const live = h.lives[0];
      await promptedTurn(live, 1);
      live.emit({
        type: 'sessionUsage',
        usage: { contextTokens: 900, contextWindow: 1000 },
      });
      live.emit({
        type: 'terminal',
        status,
        disposition: 'reusable',
        usage: turnUsage,
      });
      await events;
      expect(sink.recordUsage).toHaveBeenCalledTimes(1);
      expect(sink.recordUsage).toHaveBeenCalledWith(
        expect.objectContaining({
          models: [
            expect.objectContaining({
              inputTokens: 120,
              outputTokens: 30,
              cacheReadTokens: 10,
            }),
          ],
        }),
      );
    },
  );

  it('attributes a Pi worktree turn to the provider workspace', async () => {
    const sink = fakeSink();
    const h = setup({ usageSink: sink });
    jest.mocked(h.ports.prepare).mockResolvedValue({
      seed: { ...seed, profile: 'pi', providerId: 'ptah-pi' },
      open: { piCwd: resolve('worktree'), ptahMcp: false, userMcp: [] },
    });
    await usageTurn(
      await h.adapter.startChatSession({ tabId: 'tab', prompt: 'hi' }),
      h.lives[0],
      1,
    );
    expect(sink.recordUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceKey: seed.workspacePath,
        providerId: 'ptah-pi',
      }),
    );
  });

  it('persists one provider-session contribution per completed turn', async () => {
    const sink = fakeSink();
    const h = setup({ usageSink: sink });
    const first = await h.adapter.startChatSession({
      tabId: 'tab',
      prompt: 'hi',
    });
    await usageTurn(first, h.lives[0], 1);
    const id = h.resolved.mock.calls[0][1] as SessionId;
    await usageTurn(
      await h.adapter.resumeSession(id, { prompt: 'again' }),
      h.lives[0],
      2,
    );

    expect(sink.recordUsage).toHaveBeenCalledTimes(2);
    const [one, two] = sink.recordUsage.mock.calls.map(([c]) => c);
    expect(one).toMatchObject({
      sessionId: id,
      nativeThreadId: h.lives[0].nativeSessionId,
      producer: 'provider-session',
      executorType: 'session',
      providerId: 'antigravity-cli',
      eventKey: `${one.runId}#1`,
      workspaceKey: 'C:\\Repo',
      source: 'live',
      models: [
        {
          modelId: 'gemini-pro',
          inputTokens: 120,
          outputTokens: 30,
          cacheReadTokens: 10,
          cacheCreationTokens: 0,
          knownCostMicroUsd: null,
          costAuthority: 'unpriced',
        },
      ],
      totalCostMicroUsd: null,
      totalCostAuthority: 'unpriced',
      pricingVersion: null,
    });
    expect(one.turnId).toEqual(expect.any(String));
    expect(one.coverageEndMs).toBeGreaterThanOrEqual(one.coverageStartMs ?? 0);
    expect(two).toMatchObject({ runId: one.runId, eventKey: `${one.runId}#2` });
    expect(two.revision).toBeGreaterThan(one.revision);
  });

  it.each([
    ['local', 0],
    ['api-key', 0.00018],
  ] as const)(
    'uses the live Pi %s source for turn pricing',
    async (billingBasis, cost) => {
      const model = 'priced-model';
      updatePricingMap({
        [model]: { inputCostPerToken: 1e-6, outputCostPerToken: 2e-6 },
      });
      const h = setup();
      jest.mocked(h.ports.prepare).mockResolvedValueOnce({
        seed: { ...seed, providerId: 'ptah-pi', profile: 'pi', model },
      });
      const events = collect(
        await h.adapter.startChatSession({ tabId: 'tab', prompt: 'hi' }),
      );
      const live = h.lives[0];
      await promptedTurn(live, 1);
      live.emit({
        type: 'terminal',
        status: 'completed',
        disposition: 'reusable',
        usage: { model, billingBasis, inputTokens: 120, outputTokens: 30 },
      });
      await events;
      expect(h.stats.mock.calls[0][0].turnCost).toBeCloseTo(cost, 8);
      expect(h.stats.mock.calls[0][0].sessionStats).toMatchObject({
        piBillingBasis: billingBasis,
        piSetEffort: false,
      });
    },
  );

  it('refuses an unsupported Pi effort change before saving or applying it', async () => {
    const h = setup();
    jest.mocked(h.ports.prepare).mockResolvedValue({
      seed: { ...seed, profile: 'pi', providerId: 'ptah-pi' },
    });
    const { id, live } = await startCompleted(h);
    live.caps = { ...live.caps, setEffort: false };
    await expect(h.adapter.setSessionEffort(id, 'high')).rejects.toThrow(
      /not available/,
    );
    expect(live.setEffort).not.toHaveBeenCalled();
    live.caps = { ...live.caps, setEffort: true };
    await h.adapter.setSessionEffort(id, 'high');
    expect(live.setEffort).toHaveBeenCalledWith('high');
  });
  it('refuses an effort that the model of an idle Pi chat does not have', async () => {
    const h = setup();
    jest.mocked(h.ports.prepare).mockResolvedValue({
      seed: { ...seed, profile: 'pi', providerId: 'ptah-pi' },
    });
    h.acquire.mockImplementationOnce(async (request) => {
      const live = new FakeProviderSession('native-idle', 1, request.approvals);
      live.caps = { ...live.caps, setEffort: false };
      h.lives.push(live);
      h.pool.set(request.sessionId, live);
      return live;
    });
    const { id } = await startCompleted(h);
    h.pool.delete(id);
    await expect(h.adapter.setSessionEffort(id, 'high')).rejects.toThrow(
      /not available/,
    );
    await expect(
      h.adapter.setSessionEffort(id, undefined),
    ).resolves.toBeUndefined();
  });
  it('keeps an effort change of an idle Pi chat for its next process', async () => {
    const h = setup();
    jest.mocked(h.ports.prepare).mockResolvedValue({
      seed: { ...seed, profile: 'pi', providerId: 'ptah-pi' },
    });
    const { id, live } = await startCompleted(h);
    // The pool closed the idle process.
    h.pool.delete(id);
    await h.adapter.setSessionEffort(id, 'high');
    expect(live.setEffort).not.toHaveBeenCalled();
    await h.adapter.sendMessageToSession(id, 'next');
    expect(h.lives[1].setEffort).toHaveBeenCalledWith('high');
  });
  it('clears Pi effort on re-acquire after an idle clear while ordinary resume inherits journal effort', async () => {
    const h = setup();
    let journalEffort: string | undefined = 'high';
    const turnEfforts: Array<string | undefined> = [];
    jest.mocked(h.ports.prepare).mockResolvedValue({
      seed: { ...seed, profile: 'pi', providerId: 'ptah-pi' },
      resume: { nativeSessionId: 'native-journal' },
    });
    h.acquire.mockImplementation(async (request) => {
      const existing = h.pool.get(request.sessionId);
      if (existing) return existing;
      const live = new FakeProviderSession(
        request.resume?.nativeSessionId ?? 'native-journal',
        h.lives.length + 1,
        request.approvals,
      );
      let currentEffort = request.resume ? journalEffort : undefined;
      live.setEffort.mockImplementation(async (effort) => {
        currentEffort = effort;
        return applied;
      });
      live.prompt.mockImplementation(async () => {
        journalEffort = currentEffort;
        turnEfforts.push(currentEffort);
        live.currentTurn = `turn-${++live.turns}`;
        return { turnId: live.currentTurn };
      });
      h.lives.push(live);
      h.pool.set(request.sessionId, live);
      return live;
    });

    const id = SessionId.create();
    const resumed = collect(
      await h.adapter.resumeSession(id, { tabId: 'tab', prompt: 'resumed' }),
    );
    await promptedTurn(h.lives[0]);
    expect(h.lives[0].setEffort).not.toHaveBeenCalled();
    expect(turnEfforts).toEqual(['high']);
    h.lives[0].emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await resumed;

    h.pool.delete(id);
    await h.adapter.setSessionEffort(id, undefined);
    const afterClear = h.adapter.sendMessageToSession(id, 'after clear');
    await promptedTurn(h.lives[1]);
    expect(h.lives[1].setEffort).toHaveBeenCalledWith(undefined);
    expect(turnEfforts).toEqual(['high', undefined]);
    h.lives[1].emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await afterClear;
  });
  it('does not replay an undefined effort on re-acquire for non-Pi providers', async () => {
    const h = setup();
    const { id } = await startCompleted(h);
    await h.adapter.setSessionEffort(id, 'high');
    h.pool.delete(id);
    await h.adapter.setSessionEffort(id, undefined);
    const next = h.adapter.sendMessageToSession(id, 'next');
    await promptedTurn(h.lives[1]);
    expect(h.lives[1].setEffort).not.toHaveBeenCalled();
    h.lives[1].emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await next;
  });
  it('serializes a Pi effort change during replacement attach so it reaches the new process before prompting', async () => {
    const h = setup();
    jest.mocked(h.ports.prepare).mockResolvedValue({
      seed: { ...seed, profile: 'pi', providerId: 'ptah-pi' },
    });
    const firstStream = await h.adapter.startChatSession({
      tabId: 'tab',
      prompt: 'first',
      effort: 'low',
    });
    const firstEvents = collect(firstStream);
    const live = h.lives[0];
    await promptedTurn(live);
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await firstEvents;
    const id = h.resolved.mock.calls[0][1] as SessionId;

    h.pool.delete(id);
    const replacement = new FakeProviderSession(
      live.nativeSessionId,
      2,
      live.approvals,
    );
    replacement.caps = { ...replacement.caps, setEffort: true };
    let pauseFirstEffort!: () => void;
    const firstEffortPaused = new Promise<void>(
      (resolve) => (pauseFirstEffort = resolve),
    );
    let releaseAttach!: () => void;
    const attaching = new Promise<void>((resolve) => (releaseAttach = resolve));
    const appliedEfforts: Array<string | undefined> = [];
    let effortAtPrompt: string | undefined;
    replacement.setEffort.mockImplementation(async (effort) => {
      appliedEfforts.push(effort);
      if (effort === 'low') {
        pauseFirstEffort();
        await attaching;
      }
      return applied;
    });
    replacement.prompt.mockImplementation(async () => {
      effortAtPrompt = appliedEfforts.at(-1);
      replacement.currentTurn = `turn-${++replacement.turns}`;
      return { turnId: replacement.currentTurn };
    });
    h.acquire.mockImplementationOnce(async (request) => {
      h.pool.set(request.sessionId, replacement);
      return replacement;
    });

    const resuming = h.adapter
      .resumeSession(id, { prompt: 'continue' })
      .then((stream) => collect(stream));
    await firstEffortPaused;

    const changing = h.adapter.setSessionEffort(id, 'high');
    await flush();
    expect(replacement.prompt).not.toHaveBeenCalled();

    releaseAttach();
    await changing;
    await promptedTurn(replacement);
    expect(appliedEfforts).toEqual(['low', 'high']);
    expect(effortAtPrompt).toBe('high');
    replacement.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await resuming;
  });
  it('keeps Pi user refusals on send and steer without logging or requeueing', async () => {
    const h = setup();
    jest.mocked(h.ports.prepare).mockResolvedValue({
      seed: { ...seed, profile: 'pi', providerId: 'ptah-pi' },
    });
    const { id, live } = await startCompleted(h);
    const refusal = new RpcUserError(
      '384 KiB each',
      'PROVIDER_SESSION_UNSUPPORTED_OPTION',
    );
    live.prompt.mockRejectedValueOnce(refusal);
    await expect(h.adapter.sendMessageToSession(id, 'fixture')).rejects.toBe(
      refusal,
    );
    live.prompt.mockRejectedValueOnce(refusal);
    await expect(
      h.adapter.resumeSession(id, { prompt: 'fixture' }),
    ).rejects.toBe(refusal);
    const events = collect(
      await h.adapter.resumeSession(id, { prompt: 'fixture' }),
    );
    live.caps = { ...live.caps, steer: true };
    live.steer = jest.fn().mockRejectedValue(refusal);
    await h.adapter.sendMessageToSession(id, 'fixture', {
      queueIntent: 'next-turn',
      clientMessageId: 'a',
    });
    await h.adapter.steerQueuedFollowUp(id, 'a');
    expect(h.followUps.at(-1)).toMatchObject({
      state: 'failed',
      reason: refusal.message,
    });
    expect(h.adapter.listQueuedFollowUps(id)).toHaveLength(0);
    expect(h.logger.error).not.toHaveBeenCalled();
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await events;
  });
  it.each(['pi', 'antigravity', 'copilot', 'kimi'] as const)(
    'uses the newly prepared permission on a closed %s chat resume',
    async (profile) => {
      const h = setup();
      const route = { ...seed, profile };
      jest
        .mocked(h.ports.prepare)
        .mockResolvedValueOnce({ seed: route, permission: 'ask' });
      const { id, live } = await startCompleted(h);
      await h.adapter.closeSession(id);
      jest.mocked(h.ports.prepare).mockResolvedValueOnce({
        seed: route,
        permission: 'yolo',
        resume: { nativeSessionId: live.nativeSessionId },
      });
      const command = { prompt: '/fixture', userTypedSlash: true as const };
      const events = collect(await h.adapter.resumeSession(id, command));
      const resumed = h.lives[1];
      await promptedTurn(resumed);
      expect(resumed.setPermission).toHaveBeenCalledWith('yolo');
      expect(h.adapter.getPermissionLevel(id)).toBe('yolo');
      resumed.emit({
        type: 'terminal',
        status: 'completed',
        disposition: 'reusable',
      });
      await events;
    },
  );

  it('keeps the inherited ask mode for a typed command after the saved default changes', async () => {
    const saved = jest.fn((): ProviderSessionPermission => 'ask');
    const h = setup({ readSavedPermissionLevel: saved });
    jest.mocked(h.ports.prepare).mockResolvedValueOnce({
      seed: { ...seed, profile: 'pi', providerId: 'ptah-pi' },
      permission: 'ask',
    });
    const { id, live } = await startCompleted(h);
    saved.mockReturnValue('yolo');
    const command = { prompt: '/fixture', userTypedSlash: true as const };
    const events = collect(await h.adapter.resumeSession(id, command));
    await promptedTurn(live, 2);
    expect(live.setPermission).not.toHaveBeenCalledWith('yolo');
    expect(h.adapter.getPermissionLevel(id)).toBe('ask');
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await events;
  });

  it('refuses a busy Pi command as busy without queueing it behind the active turn', async () => {
    const h = setup();
    jest.mocked(h.ports.prepare).mockResolvedValueOnce({
      seed: { ...seed, profile: 'pi', providerId: 'ptah-pi' },
    });
    const events = collect(
      await h.adapter.startChatSession({ tabId: 'tab', prompt: 'fixture' }),
    );
    const live = h.lives[0];
    await promptedTurn(live);
    const id = h.resolved.mock.calls[0][1] as SessionId;
    const config = {
      prompt: '/fixture',
      userTypedSlash: true as const,
      clientMessageId: 'cmd',
    };
    await expectCode(h.adapter.resumeSession(id, config), 'busy');
    expect(h.adapter.listQueuedFollowUps(id)).toEqual([]);
    await h.adapter.interruptSession(id, 'user-stop');
    await events;
    await flush();
    expect(live.prompt).toHaveBeenCalledTimes(1);
  });
  it('passes the host slash marker for a Pi user turn and keeps peer input literal', async () => {
    const h = setup();
    jest.mocked(h.ports.prepare).mockResolvedValueOnce({
      seed: { ...seed, profile: 'pi', providerId: 'ptah-pi' },
    });
    const config = {
      tabId: 'tab',
      prompt: '/fixture',
      userTypedSlash: true as const,
      effort: 'high' as const,
    };
    const events = collect(await h.adapter.startChatSession(config));
    const live = h.lives[0];
    await promptedTurn(live);
    expect(live.setEffort).toHaveBeenCalledWith('high');
    expect(live.prompt).toHaveBeenLastCalledWith({
      text: '/fixture',
      userTypedSlash: true,
    });
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await events;
    const id = h.resolved.mock.calls[0][1] as SessionId;
    const peer = h.adapter.sendMessageToSession(id, '/fixture', {
      origin: { kind: 'peer', from: 'peer', name: 'Peer' },
    });
    await promptedTurn(live, 2);
    expect(live.prompt).toHaveBeenLastCalledWith({
      text: '/fixture',
      inboundPeer: { label: 'Peer' },
    });
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await peer;
  });

  it('persists measured Kimi subscription usage at its catalog rate', async () => {
    const model = 'kimi-k2.5';
    updatePricingMap({
      'moonshotai/kimi-k2.5': {
        inputCostPerToken: 1e-6,
        outputCostPerToken: 2e-6,
      },
    });
    const sink = fakeSink();
    const h = setup({ usageSink: sink });
    jest.mocked(h.ports.prepare).mockResolvedValueOnce({
      seed: { ...seed, providerId: 'kimi-cli', profile: 'kimi', model },
    });
    const events = collect(
      await h.adapter.startChatSession({ tabId: 'tab', prompt: 'hi' }),
    );
    const live = h.lives[0];
    await promptedTurn(live, 1);
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
      usage: { model, inputTokens: 120, outputTokens: 30 },
    });
    await events;

    expect(h.stats).toHaveBeenCalledWith(
      expect.objectContaining({
        costBasis: 'covered-by-subscription',
      }),
    );
    expect(sink.recordUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: 'kimi-cli',
        models: [
          expect.objectContaining({
            modelId: model,
            knownCostMicroUsd: 180,
            costAuthority: 'model-priced',
          }),
        ],
      }),
    );
  });

  it('persists a priced turn in micro-USD as model-priced', async () => {
    updatePricingMap({
      'gemini-pro': {
        inputCostPerToken: 1e-6,
        outputCostPerToken: 2e-6,
        cacheReadCostPerToken: 1e-7,
      },
    });
    const sink = fakeSink();
    const h = setup({ usageSink: sink });
    await usageTurn(
      await h.adapter.startChatSession({ tabId: 'tab', prompt: 'hi' }),
      h.lives[0],
      1,
    );
    const [contribution] = sink.recordUsage.mock.calls[0];
    const micro = Math.round((120 * 1e-6 + 30 * 2e-6 + 10 * 1e-7) * 1e6);
    expect(contribution.models[0]).toMatchObject({
      knownCostMicroUsd: micro,
      costAuthority: 'model-priced',
    });
    expect(contribution).toMatchObject({
      totalCostMicroUsd: micro,
      totalCostAuthority: 'model-priced',
    });
  });

  it('keeps the turn when the sink rejects or throws', async () => {
    const rejecting = fakeSink({
      record: async () => {
        throw new Error('disk full');
      },
    });
    const h = setup({ usageSink: rejecting });
    const events = await usageTurn(
      await h.adapter.startChatSession({ tabId: 'tab', prompt: 'hi' }),
      h.lives[0],
      1,
    );
    await flush();
    expect(h.stats).toHaveBeenCalledTimes(1);
    expect(events.some((e) => e.eventType === 'turn_state')).toBe(true);
    expect(h.logger.error).toHaveBeenCalledWith(
      '[ProviderSessionChatAdapter] Usage capture failed',
      expect.any(Error),
    );

    const throwing = fakeSink({
      record: () => {
        throw new Error('closed');
      },
    });
    const t = setup({ usageSink: throwing });
    await usageTurn(
      await t.adapter.startChatSession({ tabId: 'tab', prompt: 'hi' }),
      t.lives[0],
      1,
    );
    expect(t.stats).toHaveBeenCalledTimes(1);
    expect(
      t.adapter.canSendFollowUp(t.resolved.mock.calls[0][1] as SessionId),
    ).toBe(true);
  });

  it('seeds a resumed session with its persisted totals, as partial coverage', async () => {
    const sink = fakeSink({
      read: async () => ({
        events: 2,
        maxRevision: 2,
        durationMs: 500,
        models: [
          {
            modelId: 'gemini-pro',
            inputTokens: 1000,
            outputTokens: 200,
            cacheReadTokens: 50,
            cacheCreationTokens: 0,
            knownCostMicroUsd: null,
            events: 2,
            unpricedEvents: 2,
            costAuthorities: ['unpriced' as const],
          },
        ],
      }),
    });
    const h = setup({ usageSink: sink });
    const id = SessionId.create();
    const stream = await h.adapter.resumeSession(id, {
      tabId: 'tab-r',
      prompt: 'hi',
    });
    await usageTurn(stream, h.lives[0], 1);

    expect(sink.readSessionUsage).toHaveBeenCalledWith(id, 'provider-session');
    expect(sink.resumeSession).toHaveBeenCalledWith(id);
    const stats = h.stats.mock.calls[0][0].sessionStats;
    // A contiguous seed cannot prove no trailing turn was lost: never complete.
    expect(stats).toMatchObject({
      tokens: { input: 1120, output: 230, cacheRead: 60, cacheCreation: 0 },
      messageCount: 3,
      coverage: 'partial',
      totalCost: null,
      costUnavailableReason: 'rate-missing',
    });
    expect(stats?.turnCount).toBeUndefined();
    expect(sink.recordUsage.mock.calls[0][0].revision).toBeGreaterThan(2);
  });

  it('resumes without a seed when the persisted read fails', async () => {
    const sink = fakeSink({
      read: async () => {
        throw new Error('locked');
      },
    });
    const h = setup({ usageSink: sink });
    const id = SessionId.create();
    await usageTurn(
      await h.adapter.resumeSession(id, { tabId: 'tab-r', prompt: 'hi' }),
      h.lives[0],
      1,
    );
    expect(h.stats.mock.calls[0][0].sessionStats).toMatchObject({
      coverage: 'partial',
      tokens: { input: 120 },
    });
  });

  it('keeps the catalog wait out of the turn duration and coverage window', async () => {
    let hydrate!: (value: boolean) => void;
    const ensureHydrated = jest.fn(
      () => new Promise<boolean>((resolve) => (hydrate = resolve)),
    );
    const sink = fakeSink();
    const h = setup({ usageSink: sink, pricing: { ensureHydrated } });
    // Started at construction, so the wait overlaps the first turn.
    expect(ensureHydrated).toHaveBeenCalledTimes(1);
    const events = usageTurn(
      await h.adapter.startChatSession({ tabId: 'tab', prompt: 'hi' }),
      h.lives[0],
      1,
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    const hydratedAt = Date.now();
    hydrate(true);
    await events;
    expect(h.stats.mock.calls[0][0].duration).toBeLessThan(150);
    expect(sink.recordUsage.mock.calls[0][0].coverageEndMs).toBeLessThan(
      hydratedAt,
    );
  });

  it('waits once for the price catalog before pricing the first turn', async () => {
    const ensureHydrated = jest.fn(async () => {
      updatePricingMap({
        'gemini-pro': {
          inputCostPerToken: 1e-6,
          outputCostPerToken: 2e-6,
          cacheReadCostPerToken: 1e-7,
        },
      });
      return true;
    });
    const h = setup({ pricing: { ensureHydrated } });
    const first = await h.adapter.startChatSession({
      tabId: 'tab',
      prompt: 'hi',
    });
    await usageTurn(first, h.lives[0], 1);
    const id = h.resolved.mock.calls[0][1] as SessionId;
    await usageTurn(
      await h.adapter.resumeSession(id, { prompt: 'again' }),
      h.lives[0],
      2,
    );
    expect(h.stats.mock.calls[0][0].turnCost).not.toBeNull();
    expect(ensureHydrated).toHaveBeenCalledTimes(1);
  });
});

describe('ProviderSessionChatAdapter Pi cancellation and queue regressions', () => {
  it('interrupts a cold Pi resume whose Stop arrives before the prompt receipt and leaves the next turn unaffected', async () => {
    const h = setup();
    jest.mocked(h.ports.prepare).mockResolvedValueOnce({
      seed: { ...seed, profile: 'pi', providerId: 'ptah-pi' },
      resume: { nativeSessionId: 'native-journal' },
    });
    let resolvePrompt!: (receipt: { turnId: string }) => void;
    const live = new FakeProviderSession('native-journal', 1, {
      request: jest.fn(),
    });
    live.prompt.mockImplementationOnce(
      () =>
        new Promise<{ turnId: string }>((resolve) => {
          live.currentTurn = `turn-${++live.turns}`;
          resolvePrompt = resolve;
        }),
    );
    h.acquire.mockImplementationOnce(async (request) => {
      h.lives.push(live);
      h.pool.set(request.sessionId, live);
      return live;
    });

    const id = SessionId.create();
    const resuming = h.adapter.resumeSession(id, {
      tabId: 'tab',
      prompt: 'resumed',
    });
    for (let i = 0; i < 50 && live.prompt.mock.calls.length === 0; i++)
      await flush();
    expect(live.prompt).toHaveBeenCalledTimes(1);

    await h.adapter.interruptSession(id, 'user-stop');
    resolvePrompt({ turnId: 'turn-1' });
    const stream = await resuming;
    await flush();
    const interruptedCount = live.interrupt.mock.calls.length;
    if (interruptedCount === 0) {
      live.emit(
        { type: 'terminal', status: 'completed', disposition: 'reusable' },
        'turn-1',
      );
    }
    const events = await collect(stream);
    expect(interruptedCount).toBe(1);
    expect(live.interrupt).toHaveBeenCalledWith('turn-1');
    expect(events.at(-1)).toMatchObject({
      eventType: 'turn_state',
      terminalReason: 'aborted_streaming',
    });

    const next = collect(await h.adapter.resumeSession(id, { prompt: 'next' }));
    await promptedTurn(live, 2);
    expect(live.interrupt).toHaveBeenCalledTimes(1);
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await next;
  });

  it('routes Stop via the opening tab alias to the published session during cold admission handover', async () => {
    const h = setup();
    jest.mocked(h.ports.prepare).mockResolvedValueOnce({
      seed: { ...seed, profile: 'pi', providerId: 'ptah-pi' },
      resume: { nativeSessionId: 'native-journal' },
    });
    let resolvePrompt!: (receipt: { turnId: string }) => void;
    const live = new FakeProviderSession('native-journal', 1, {
      request: jest.fn(),
    });
    live.prompt.mockImplementationOnce(
      () =>
        new Promise<{ turnId: string }>((resolve) => {
          live.currentTurn = `turn-${++live.turns}`;
          resolvePrompt = resolve;
        }),
    );
    h.acquire.mockImplementationOnce(async (request) => {
      h.lives.push(live);
      h.pool.set(request.sessionId, live);
      return live;
    });

    const id = SessionId.create();
    const resuming = h.adapter.resumeSession(id, {
      tabId: 'tab-alias',
      prompt: 'resumed',
    });
    for (let i = 0; i < 50 && live.prompt.mock.calls.length === 0; i++)
      await flush();

    await h.adapter.interruptSession(
      'tab-alias' as unknown as SessionId,
      'user-stop',
    );
    resolvePrompt({ turnId: 'turn-1' });
    const stream = await resuming;
    await flush();
    const interruptedCount = live.interrupt.mock.calls.length;
    if (interruptedCount === 0) {
      live.emit(
        { type: 'terminal', status: 'completed', disposition: 'reusable' },
        'turn-1',
      );
    }
    await collect(stream);
    expect(interruptedCount).toBe(1);
  });

  it('cancels before prompt dispatch when Stop arrives after publish during input preparation', async () => {
    const h = setup();
    jest.mocked(h.ports.prepare).mockResolvedValueOnce({
      seed: { ...seed, profile: 'pi', providerId: 'ptah-pi' },
      resume: { nativeSessionId: 'native-journal' },
    });
    let releaseRealpath!: (value: string) => void;
    const realpath = jest.fn((path: string) => {
      if (realpath.mock.calls.length === 2) {
        return new Promise<string>((resolve) => {
          releaseRealpath = resolve;
        });
      }
      return Promise.resolve(path);
    });
    const custom = new ProviderSessionChatAdapter(
      {
        ...h.ports,
        logger: h.logger,
        approvals: h.approvals,
        realpath,
      },
      new SessionTurnStateRegistry(),
    );
    const id = SessionId.create();
    const resuming = custom.resumeSession(id, {
      tabId: 'tab',
      prompt: 'resumed',
      files: ['file.ts'],
    });
    for (let i = 0; i < 50 && !releaseRealpath; i++) await flush();
    expect(releaseRealpath).toBeDefined();

    await custom.interruptSession(id, 'user-stop');
    releaseRealpath(resolve(seed.workspacePath, 'file.ts'));
    await expectCode(resuming, 'cancelled');
    expect(h.lives[0].prompt).not.toHaveBeenCalled();

    const next = collect(await custom.resumeSession(id, { prompt: 'next' }));
    await promptedTurn(h.lives[0], 1);
    expect(h.lives[0].interrupt).not.toHaveBeenCalled();
    h.lives[0].emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await next;
  });

  it('does not requeue an in-flight steer rejected by Stop with a cancelled error', async () => {
    const h = setup();
    jest.mocked(h.ports.prepare).mockResolvedValueOnce({
      seed: { ...seed, profile: 'pi', providerId: 'ptah-pi' },
    });
    const events = collect(
      await h.adapter.startChatSession({ tabId: 'tab', prompt: 'first' }),
    );
    const live = h.lives[0];
    await promptedTurn(live);
    const id = h.resolved.mock.calls[0][1] as SessionId;
    await h.adapter.sendMessageToSession(id, 'next', {
      clientMessageId: 'c2',
      queueIntent: 'next-turn',
    });

    live.caps = { ...live.caps, steer: true };
    let rejectSteer!: (error: Error) => void;
    live.steer = jest.fn(
      () => new Promise((_resolve, reject) => (rejectSteer = reject)),
    );
    live.interrupt.mockImplementationOnce(async (turnId: string) => {
      rejectSteer(
        Object.assign(new Error('Pi session request failed'), {
          code: 'cancelled',
        }),
      );
      live.emit(
        { type: 'terminal', status: 'interrupted', disposition: 'reusable' },
        turnId,
      );
      return true;
    });

    const steering = h.adapter.steerQueuedFollowUp(id, 'c2');
    await flush();
    await h.adapter.interruptSession(id, 'user-stop');
    await expect(steering).resolves.toEqual({
      ok: false,
      code: 'TURN_CHANGED',
    });
    await events;
    await flush();

    expect(live.prompt).toHaveBeenCalledTimes(1);
    expect(h.adapter.listQueuedFollowUps(id)).toEqual([]);
    expect(
      h.followUps.filter(
        (change) =>
          change.clientMessageId === 'c2' && change.state !== 'queued',
      ),
    ).toHaveLength(1);
  });

  it('does not withdraw a steer that the provider already has and settles it once on Stop', async () => {
    const h = setup();
    jest.mocked(h.ports.prepare).mockResolvedValueOnce({
      seed: { ...seed, profile: 'pi', providerId: 'ptah-pi' },
    });
    const events = collect(
      await h.adapter.startChatSession({ tabId: 'tab', prompt: 'first' }),
    );
    const live = h.lives[0];
    await promptedTurn(live);
    const id = h.resolved.mock.calls[0][1] as SessionId;
    await h.adapter.sendMessageToSession(id, 'next', {
      clientMessageId: 'c2',
      queueIntent: 'next-turn',
    });

    live.caps = { ...live.caps, steer: true };
    let rejectSteer!: (error: Error) => void;
    live.steer = jest.fn(
      () => new Promise((_resolve, reject) => (rejectSteer = reject)),
    );
    live.interrupt.mockImplementationOnce(async (turnId: string) => {
      rejectSteer(
        Object.assign(new Error('Pi session request failed'), {
          code: 'cancelled',
        }),
      );
      live.emit(
        { type: 'terminal', status: 'interrupted', disposition: 'reusable' },
        turnId,
      );
      return true;
    });

    const steering = h.adapter.steerQueuedFollowUp(id, 'c2');
    await flush();
    expect(h.adapter.listQueuedFollowUps(id)).toHaveLength(1);
    await expect(h.adapter.withdrawQueuedFollowUp(id, 'c2')).resolves.toBe(
      false,
    );
    await h.adapter.interruptSession(id, 'user-stop');
    await steering;
    await events;
    await flush();

    expect(live.prompt).toHaveBeenCalledTimes(1);
    expect(h.adapter.listQueuedFollowUps(id)).toEqual([]);
    expect(
      h.followUps.filter(
        (change) =>
          change.clientMessageId === 'c2' && change.state !== 'queued',
      ),
    ).toEqual([
      {
        sessionId: id,
        clientMessageId: 'c2',
        state: 'failed',
        reason: 'The turn was stopped.',
      },
    ]);
  });

  it.each([true, false])(
    'holds a queued message until a permission change is answered (refused: %s)',
    async (refuses) => {
      const h = setup();
      const events = collect(
        await h.adapter.startChatSession({ tabId: 'tab', prompt: 'first' }),
      );
      const live = h.lives[0];
      await promptedTurn(live);
      const id = h.resolved.mock.calls[0][1] as SessionId;
      await h.adapter.sendMessageToSession(id, 'next', {
        clientMessageId: 'c2',
        queueIntent: 'next-turn',
      });
      let answer!: () => void;
      const answered = new Promise<void>((resolve) => (answer = resolve));
      live.setPermission.mockImplementationOnce(async () => {
        await answered;
        if (refuses) throw new Error('refused');
        return applied;
      });
      const change = h.adapter.setSessionPermissionLevel(id, 'ask').then(
        () => 'applied',
        () => 'refused',
      );
      const end = () =>
        live.emit({
          type: 'terminal',
          status: 'completed',
          disposition: 'reusable',
        });
      end();
      await events;
      await flush();
      expect(live.prompt).toHaveBeenCalledTimes(1);
      answer();
      await expect(change).resolves.toBe(refuses ? 'refused' : 'applied');
      if (refuses) {
        await flush();
        expect(live.prompt).toHaveBeenCalledTimes(1);
        expect(h.followUps.at(-1)).toMatchObject({ state: 'failed' });
        // The user saw the error, so a new message can still go.
        const sent = h.adapter.sendMessageToSession(id, 'again');
        await promptedTurn(live, 2);
        await sent;
      } else await promptedTurn(live, 2);
      end();
    },
  );

  describe('a steer that still checks its files', () => {
    async function preparing() {
      const h = setup();
      const events = collect(
        await h.adapter.startChatSession({ tabId: 'tab', prompt: 'first' }),
      );
      const live = h.lives[0];
      await promptedTurn(live);
      const id = h.resolved.mock.calls[0][1] as SessionId;
      await h.adapter.sendMessageToSession(id, 'next', {
        clientMessageId: 'c2',
        queueIntent: 'next-turn',
        files: ['a.ts'],
      });
      live.caps = { ...live.caps, steer: true };
      live.steer = jest.fn(async () => undefined);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      h.realpath.mockImplementationOnce(async (path) => {
        await gate;
        return path;
      });
      const steering = h.adapter.steerQueuedFollowUp(id, 'c2');
      await flush();
      const end = () =>
        live.emit({
          type: 'terminal',
          status: 'completed',
          disposition: 'reusable',
        });
      return { h, id, live, events, steering, release, end };
    }

    it('sends nothing after the user withdrew it', async () => {
      const { h, id, live, events, steering, release, end } = await preparing();
      await expect(h.adapter.withdrawQueuedFollowUp(id, 'c2')).resolves.toBe(
        true,
      );
      release();
      await expect(steering).resolves.toEqual({
        ok: false,
        code: 'NOT_QUEUED',
      });
      expect(live.steer).not.toHaveBeenCalled();
      expect(h.followUps.at(-1)).toMatchObject({ state: 'withdrawn' });
      end();
      await events;
    });

    it('accepts a retry at once after a refused permission change', async () => {
      const { h, id, live, events, steering, release, end } = await preparing();
      live.setPermission.mockRejectedValueOnce(new Error('refused'));
      await expect(
        h.adapter.setSessionPermissionLevel(id, 'ask'),
      ).rejects.toThrow();
      await h.adapter.sendMessageToSession(id, 'next', {
        clientMessageId: 'c2',
        queueIntent: 'next-turn',
      });
      expect(h.followUps.at(-1)).toMatchObject({
        clientMessageId: 'c2',
        state: 'queued',
      });
      release();
      await expect(steering).resolves.toMatchObject({ ok: false });
      expect(live.steer).not.toHaveBeenCalled();
      end();
      await promptedTurn(live, 2);
      end();
      h.adapter.endSession(id);
      live.exit();
      await events;
    });

    it('becomes the next turn when the running turn ends first', async () => {
      const { live, events, steering, release, end } = await preparing();
      end();
      await events;
      release();
      await expect(steering).resolves.toEqual({
        ok: false,
        code: 'TURN_CHANGED',
      });
      expect(live.steer).not.toHaveBeenCalled();
      await promptedTurn(live, 2);
      end();
    });

    it('keeps a later follow-up behind the pending steer slot', async () => {
      const { h, id, live, events, steering, release, end } = await preparing();
      await h.adapter.sendMessageToSession(id, 'after the file', {
        clientMessageId: 'c3',
        queueIntent: 'next-turn',
      });
      end();
      await events;
      await flush();
      expect(live.prompt).toHaveBeenCalledTimes(2);
      release();
      await expect(steering).resolves.toEqual({
        ok: false,
        code: 'TURN_CHANGED',
      });
      await promptedTurn(live, 2);
      expect(live.prompt.mock.calls[1][0]).toMatchObject({ text: 'next' });
      end();
      await promptedTurn(live, 3);
      expect(live.prompt.mock.calls[2][0]).toMatchObject({
        text: 'after the file',
      });
      end();
    });

    it('lets a waiting peer message start after it was withdrawn', async () => {
      const { h, id, live, events, steering, release, end } = await preparing();
      await h.adapter.withdrawQueuedFollowUp(id, 'c2');
      end();
      await events;
      const peer = h.adapter.sendMessageToSession(id, 'from a peer', {
        origin: { kind: 'peer', from: 'peer', name: 'Peer' },
      });
      await flush();
      await h.adapter.withdrawQueuedFollowUp(id, 'c2');
      // It does not wait for the file check of the withdrawn message.
      await promptedTurn(live, 2);
      await peer;
      release();
      await steering;
      expect(live.prompt).toHaveBeenLastCalledWith(
        expect.objectContaining({ text: 'from a peer' }),
      );
      end();
    });
  });
});

describe.each([
  ['antigravity', seed],
  [
    'pi',
    { ...seed, profile: 'pi', providerId: 'ptah-pi' } as ProviderSessionSeed,
  ],
])('provider child permission restoration (%s)', (_profile, childSeed) => {
  const setupChild = (extra: Parameters<typeof setup>[0]) => {
    const h = setup(extra);
    jest.mocked(h.ports.prepare).mockImplementation(async (_config, id) => ({
      seed: childSeed,
      ...(id ? { resume: { nativeSessionId: 'native-stored' } } : {}),
    }));
    return h;
  };

  it.each([
    ['parent raised', 'ask', undefined, 'yolo', undefined, 'yolo'],
    ['parent lowered', 'unlimited', undefined, 'plan', undefined, 'plan'],
    ['user raised', 'ask', 'yolo', 'plan', undefined, 'yolo'],
    ['user lowered', 'unlimited', 'plan', 'yolo', undefined, 'plan'],
    [
      'parent unavailable',
      'auto-edit',
      undefined,
      undefined,
      undefined,
      'auto-edit',
    ],
    ['wider caller', 'ask', undefined, 'ask', 'yolo', 'ask'],
    ['narrower caller', 'unlimited', undefined, 'yolo', 'plan', 'plan'],
  ] as const)(
    '%s after restart and retained resume',
    async (_name, level, userLevel, parent, caller, expected) => {
      const registry = new UnattendedSessionPolicyRegistry();
      registry.setParentLevelResolver(() => parent);
      const record = {
        version: 1,
        level,
        userLevel,
        parentRoutingId: 'parent',
        writableRoot: '/work/tree',
        childLabel: 'child',
        bashAllowlist: [],
        denyWindowMs: 0,
      };
      const restore = jest.fn(
        (
          id: SessionId,
          _tab: string | undefined,
          callerLevel?: ProviderSessionPermission,
        ) =>
          restoreChildLimit({
            store: { get: async () => ({ childLimit: record }) },
            registry,
            sessionId: id,
            routingId: id,
            callerLevel,
          }),
      );
      const h = setupChild({ restoreChildLimit: restore });
      const id = SessionId.create();
      await collect(
        await h.adapter.resumeSession(id, {
          tabId: 'child-tab',
          permissionLevel: caller,
        }),
      );
      expect(h.acquire.mock.calls[0][0].permission).toBe(expected);
      expect(registry.get(id)?.limitedByChild).toBe(
        expected === 'yolo' ? undefined : true,
      );
      expect(restore.mock.invocationCallOrder[0]).toBeLessThan(
        jest.mocked(h.ports.prepare).mock.invocationCallOrder[0],
      );
      await h.adapter.interruptSession(id);
      await collect(
        await h.adapter.resumeSession(id, { permissionLevel: caller }),
      );
      expect(restore).toHaveBeenCalledTimes(2);
      expect(h.lives[0].setPermission).toHaveBeenLastCalledWith(expected);
      await h.adapter.closeSession(id);
      expect(registry.get(id)).toBeUndefined();
    },
  );

  it.each(['plan', 'yolo'] as const)(
    'persists the user choice %s across Stop and resume',
    async (level) => {
      let saved: ProviderSessionPermission = 'ask';
      const persist = jest.fn(
        async (_id: SessionId, value: ProviderSessionPermission) => {
          saved = value;
        },
      );
      const h = setupChild({
        setChildUserLevel: persist,
        restoreChildLimit: async () => ({ level: saved, release: undefined }),
      });
      const id = SessionId.create();
      await collect(await h.adapter.resumeSession(id, { tabId: 'child-tab' }));
      await h.adapter.setSessionPermissionLevel(id, level);
      expect(persist).toHaveBeenCalledWith(id, level);
      await h.adapter.interruptSession(id);
      await collect(await h.adapter.resumeSession(id));
      expect(h.lives[0].setPermission).toHaveBeenLastCalledWith(level);
    },
  );

  it.each(['rollback', 'parent-follow', 'live-only'] as const)(
    'applies a %s change and stores no user level',
    async (source) => {
      const persist = jest.fn().mockResolvedValue(undefined);
      const h = setupChild({ setChildUserLevel: persist });
      const id = SessionId.create();
      await collect(await h.adapter.resumeSession(id, { tabId: 'child-tab' }));
      await h.adapter.setSessionPermissionLevel(id, 'plan', source);
      expect(h.lives[0].setPermission).toHaveBeenLastCalledWith('plan');
      expect(persist).not.toHaveBeenCalled();
    },
  );

  it.each(['user', 'rollback', 'live-only', 'parent-follow'] as const)(
    'reports a %s change once, after the provider change',
    async (source) => {
      const notify = jest.fn();
      const h = setupChild({ notifyLevelChange: notify });
      const id = SessionId.create();
      await collect(await h.adapter.resumeSession(id, { tabId: 'child-tab' }));
      expect(notify).not.toHaveBeenCalled();
      await h.adapter.setSessionPermissionLevel(id, 'plan', source);
      expect(notify.mock.calls).toEqual([[id, 'plan', source]]);
      expect(
        jest.mocked(h.lives[0].setPermission).mock.invocationCallOrder.at(-1),
      ).toBeLessThan(notify.mock.invocationCallOrder[0]);
    },
  );

  it('reports a user change by default and nothing for a failed or refused change', async () => {
    const notify = jest.fn();
    const h = setupChild({ notifyLevelChange: notify });
    const id = SessionId.create();
    await collect(await h.adapter.resumeSession(id, { tabId: 'child-tab' }));
    jest
      .mocked(h.lives[0].setPermission)
      .mockRejectedValueOnce(new Error('refused'));
    await expect(
      h.adapter.setSessionPermissionLevel(id, 'yolo'),
    ).rejects.toThrow();
    await expect(
      h.adapter.setSessionPermissionLevel(id, 'bypassPermissions'),
    ).rejects.toThrow();
    expect(notify).not.toHaveBeenCalled();
    await h.adapter.setSessionPermissionLevel(id, 'plan');
    expect(notify.mock.calls).toEqual([[id, 'plan', 'user']]);
  });

  it('keeps the policy of an open restored child over a second and a third resume', async () => {
    const registry = new UnattendedSessionPolicyRegistry();
    const record = {
      version: 1,
      level: 'ask',
      parentRoutingId: 'parent',
      writableRoot: '/work/tree',
      childLabel: 'child',
      bashAllowlist: [],
      denyWindowMs: 0,
    };
    const h = setupChild({
      restoreChildLimit: (id, tabId) =>
        restoreChildLimit({
          store: { get: async () => ({ childLimit: record }) },
          registry,
          sessionId: id,
          routingId: tabId ?? id,
        }),
    });
    const id = SessionId.create();
    await collect(await h.adapter.resumeSession(id, { tabId: 'child-tab' }));
    const policy = registry.get('child-tab');
    expect(policy?.limitedByChild).toBe(true);

    for (let resume = 0; resume < 2; resume++) {
      await collect(await h.adapter.resumeSession(id));
      expect(registry.get('child-tab')?.limitedByChild).toBe(true);
      expect(registry.get('child-tab')).toBe(policy);
    }

    // The release is kept: closing the session still removes the policy.
    await h.adapter.closeSession(id);
    expect(registry.get('child-tab')).toBeUndefined();
  });

  it('applies the restored level before the next turn after the resume could not apply it', async () => {
    let level: ProviderSessionPermission = 'yolo';
    const h = setupChild({
      restoreChildLimit: async () => ({ level, release: undefined }),
    });
    const id = SessionId.create();
    await collect(await h.adapter.resumeSession(id, { tabId: 'child-tab' }));
    const live = h.lives[0];
    const decision = live.approvals.request(
      { requestId: 'restore-approval', title: 'Edit file' },
      new AbortController().signal,
    );
    level = 'plan';
    live.setPermission.mockClear();
    live.setPermission.mockRejectedValueOnce(new Error('Permission refused'));

    await expect(h.adapter.resumeSession(id)).rejects.toThrow();
    expect(live.setPermission.mock.calls).toEqual([['plan']]);

    const sent = h.adapter.sendMessageToSession(id, 'continue');
    await promptedTurn(live);
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await sent;
    expect(h.lives).toHaveLength(1);
    expect(live.setPermission.mock.calls).toEqual([['plan'], ['plan']]);
    expect(live.setPermission.mock.invocationCallOrder[1]).toBeLessThan(
      live.prompt.mock.invocationCallOrder[0],
    );
    expect(h.cancelled).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: 'restore-approval',
        reason: 'superseded',
      }),
    );
    await expect(decision).resolves.toBe('cancel');
  });

  it.each(['applied', 'stored'] as const)(
    'keeps a lower user level that is not yet %s when a resume reads the old one',
    async (stage) => {
      let settle!: () => void;
      const gate = new Promise<void>((resolve) => (settle = resolve));
      const persist = jest.fn(() =>
        stage === 'stored' ? gate : Promise.resolve(),
      );
      const h = setupChild({
        restoreChildLimit: async () => ({ level: 'yolo', release: undefined }),
        setChildUserLevel: persist,
      });
      const id = SessionId.create();
      await collect(await h.adapter.resumeSession(id, { tabId: 'child-tab' }));
      const live = h.lives[0];
      live.setPermission.mockClear();
      if (stage === 'applied')
        live.setPermission.mockImplementationOnce(async () => {
          await gate;
          return { timing: 'effectiveNow', revision: 1 };
        });

      const change = h.adapter.setSessionPermissionLevel(id, 'plan');
      await flush();
      const resumed = h.adapter.resumeSession(id);
      await flush();
      settle();
      await change;
      await collect(await resumed);

      expect(live.setPermission).toHaveBeenCalled();
      expect(live.setPermission).not.toHaveBeenCalledWith('yolo');
      expect(h.adapter.getPermissionLevel(id)).toBe('plan');
    },
  );

  it('reports a level that the resume could not apply as a permission failure', async () => {
    const h = setupChild({
      restoreChildLimit: async () => ({ level: 'plan', release: undefined }),
    });
    const id = SessionId.create();
    await collect(await h.adapter.resumeSession(id, { tabId: 'child-tab' }));
    h.lives[0].setPermission.mockRejectedValueOnce(
      new Error('Permission refused'),
    );

    await expectCode(h.adapter.resumeSession(id), 'runtime-failed');
  });

  it.each([
    ['closes a busy session', true],
    ['keeps an idle session open', false],
  ] as const)(
    '%s when the resume could not apply the restored level',
    async (_name, busy) => {
      const h = setupChild({
        restoreChildLimit: async () => ({ level: 'plan', release: undefined }),
      });
      const id = SessionId.create();
      await collect(await h.adapter.resumeSession(id, { tabId: 'child-tab' }));
      const live = h.lives[0];
      const sent = busy
        ? h.adapter.sendMessageToSession(id, 'continue')
        : undefined;
      if (busy) await promptedTurn(live);
      live.setPermission.mockRejectedValueOnce(new Error('Permission refused'));

      const failure = await expectCode(
        h.adapter.resumeSession(id),
        'runtime-failed',
      );

      expect(failure.operation).toBe('permission');
      expect(jest.mocked(h.ports.release).mock.calls).toEqual(
        busy ? [[id, 'broken']] : [],
      );
      expect(h.adapter.isSessionActive(id)).toBe(!busy);
      await sent;
    },
  );

  it('refuses before prepare or acquire when restoration fails', async () => {
    const h = setupChild({
      restoreChildLimit: async () => {
        throw new Error('store offline');
      },
    });
    await expect(
      h.adapter.resumeSession(SessionId.create(), { tabId: 'child-tab' }),
    ).rejects.toThrow('restore child permission limit');
    expect(h.ports.prepare).not.toHaveBeenCalled();
    expect(h.acquire).not.toHaveBeenCalled();
  });

  it('fails closed for a damaged child record', async () => {
    const registry = new UnattendedSessionPolicyRegistry();
    const h = setupChild({
      restoreChildLimit: (id) =>
        restoreChildLimit({
          store: {
            get: async () => ({
              childLimit: { version: 99 },
              workingDirectory: '/work/tree',
            }),
          },
          registry,
          sessionId: id,
          routingId: id,
        }),
    });
    const id = SessionId.create();
    await collect(await h.adapter.resumeSession(id, { tabId: 'child-tab' }));
    expect(h.acquire.mock.calls[0][0].permission).toBe('ask');
    expect(registry.get(id)).toMatchObject({
      writableRoot: '/work/tree',
      bashAllowlist: [],
      limitedByChild: true,
    });
  });
});

it('B4a releases a withdrawn serial owner without waiting for file preparation', async () => {
  const h = setup();
  const events = collect(
    await h.adapter.startChatSession({ tabId: 'tab', prompt: 'first' }),
  );
  const live = h.lives[0];
  await promptedTurn(live);
  const id = h.resolved.mock.calls[0][1] as SessionId;
  for (const clientMessageId of ['a', 'b'])
    await h.adapter.sendMessageToSession(id, clientMessageId, {
      clientMessageId,
      queueIntent: 'next-turn',
      files: ['a.ts'],
    });
  live.caps = { ...live.caps, steer: true };
  live.steer = jest.fn(async () => ({ turnId: 'turn-1' }));
  let release!: () => void;
  h.realpath.mockImplementationOnce(async (path) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return path;
  });
  const first = h.adapter.steerQueuedFollowUp(id, 'a');
  const second = h.adapter.steerQueuedFollowUp(id, 'b');
  await flush();
  expect(live.steer).not.toHaveBeenCalled();
  await h.adapter.withdrawQueuedFollowUp(id, 'a');
  await expect(first).resolves.toEqual({ ok: false, code: 'NOT_QUEUED' });
  await expect(second).resolves.toEqual({ ok: true });
  release();
  live.emit({ type: 'terminal', status: 'completed', disposition: 'reusable' });
  await events;
});

it('B4a preserves synchronous acceptance when Stop precedes the receipt continuation', async () => {
  const h = setup();
  const events = collect(
    await h.adapter.startChatSession({ tabId: 'tab', prompt: 'first' }),
  );
  const live = h.lives[0];
  await promptedTurn(live);
  const id = h.resolved.mock.calls[0][1] as SessionId;
  await h.adapter.sendMessageToSession(id, 'next', {
    clientMessageId: 'a',
    queueIntent: 'next-turn',
  });
  live.caps = { ...live.caps, steer: true };
  live.steer = jest.fn(
    async (_input: ProviderTurnInput, _turn: string, accepted?: () => void) => {
      accepted?.();
      h.adapter.endSession(id);
      return { turnId: 'turn-1' };
    },
  );
  await expect(h.adapter.steerQueuedFollowUp(id, 'a')).resolves.toEqual({
    ok: true,
  });
  expect(
    h.followUps
      .filter((change) => change.clientMessageId === 'a')
      .map((change) => change.state),
  ).toEqual(['queued', 'steered']);
  live.exit();
  await events;
});

it.each(['stop', 'close', 'turn-end'] as const)(
  'B4a releases serial and input waiters on %s before file work resolves',
  async (action) => {
    const h = setup();
    const events = collect(
      await h.adapter.startChatSession({ tabId: 'tab', prompt: 'first' }),
    );
    const live = h.lives[0];
    await promptedTurn(live);
    const id = h.resolved.mock.calls[0][1] as SessionId;
    for (const clientMessageId of ['a', 'b'])
      await h.adapter.sendMessageToSession(id, clientMessageId, {
        clientMessageId,
        queueIntent: 'next-turn',
        files: ['a.ts'],
      });
    live.caps = { ...live.caps, steer: true };
    live.steer = jest.fn(async () => ({ turnId: 'turn-1' }));
    let rejectInput!: (reason: Error) => void;
    h.realpath.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectInput = reject;
        }),
    );
    const first = h.adapter.steerQueuedFollowUp(id, 'a');
    const second = h.adapter.steerQueuedFollowUp(id, 'b');
    await flush();
    if (action === 'stop') await h.adapter.interruptSession(id, 'user-stop');
    else if (action === 'close') h.adapter.endSession(id);
    else
      live.emit({
        type: 'terminal',
        status: 'completed',
        disposition: 'reusable',
      });
    await expect(first).resolves.toMatchObject({ ok: false });
    await expect(second).resolves.toMatchObject({ ok: false });
    expect(live.steer).not.toHaveBeenCalled();
    rejectInput(new Error('synthetic abandoned input error'));
    await flush();
    if (action !== 'turn-end')
      for (const clientMessageId of ['a', 'b']) {
        expect(
          h.followUps.filter(
            (change) =>
              change.clientMessageId === clientMessageId &&
              change.state === 'failed',
          ),
        ).toHaveLength(1);
      }
    h.adapter.endSession(id);
    live.exit();
    await events;
  },
);

describe('ProviderSessionChatAdapter peer messages during a turn', () => {
  it('reports once that a peer message is held and sends it with the next turn', async () => {
    const h = setup();
    const events = collect(
      await h.adapter.startChatSession({ tabId: 'tab', prompt: 'first' }),
    );
    const live = h.lives[0];
    await promptedTurn(live);
    await flush();
    const id = h.resolved.mock.calls[0][1] as SessionId;
    live.caps = { ...live.caps, steer: true };
    live.steer = jest.fn(async () => ({ turnId: 'turn-1' }));
    const end = () =>
      live.emit({
        type: 'terminal',
        status: 'completed',
        disposition: 'reusable',
      });
    const onQueued = jest.fn();
    const held = h.adapter.sendMessageToSession(id, 'new facts', {
      origin: {
        kind: 'peer',
        from: 'ptah-session:parent',
        name: 'parent session',
      },
      onQueued,
    });
    expect(onQueued).toHaveBeenCalledTimes(1);
    end();
    await events;
    await promptedTurn(live, 2);
    await held;
    expect(onQueued).toHaveBeenCalledTimes(1);
    expect(live.steer).not.toHaveBeenCalled();
    end();
  });

  const origin = {
    kind: 'peer' as const,
    from: 'ptah-session:parent',
    name: 'parent session',
  };

  it('does not report a peer message to an idle session as held', async () => {
    const h = setup();
    const { id, live } = await startCompleted(h);
    const onQueued = jest.fn();
    await h.adapter.sendMessageToSession(id, 'new facts', { origin, onQueued });
    await promptedTurn(live, 2);
    expect(onQueued).not.toHaveBeenCalled();
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
  });

  it('rejects a held peer message when the session ends after the report', async () => {
    const h = setup();
    const events = collect(
      await h.adapter.startChatSession({ tabId: 'tab', prompt: 'first' }),
    );
    const live = h.lives[0];
    await promptedTurn(live);
    const id = h.resolved.mock.calls[0][1] as SessionId;
    const onQueued = jest.fn();
    const held = expectCode(
      h.adapter.sendMessageToSession(id, 'new facts', { origin, onQueued }),
      'unavailable',
    );
    expect(onQueued).toHaveBeenCalledTimes(1);
    h.adapter.endSession(id);
    await held;
    expect(onQueued).toHaveBeenCalledTimes(1);
    expect(live.turns).toBe(1);
    live.exit();
    await events;
  });

  it('keeps a held peer message when its onQueued callback throws', async () => {
    const h = setup();
    const events = collect(
      await h.adapter.startChatSession({ tabId: 'tab', prompt: 'first' }),
    );
    const live = h.lives[0];
    await promptedTurn(live);
    const id = h.resolved.mock.calls[0][1] as SessionId;
    const end = () =>
      live.emit({
        type: 'terminal',
        status: 'completed',
        disposition: 'reusable',
      });
    const onQueued = jest.fn(() => {
      throw new Error('callback failed');
    });
    const held = h.adapter.sendMessageToSession(id, 'new facts', {
      origin,
      onQueued,
    });
    expect(onQueued).toHaveBeenCalledTimes(1);
    end();
    await events;
    await promptedTurn(live, 2);
    await expect(held).resolves.toBeUndefined();
    end();
  });
});

describe('ProviderSessionChatAdapter injected messages to a custom ACP agent', () => {
  const origins = [
    { kind: 'peer', from: 'ptah-agent:lane', name: 'Lane' },
    { kind: 'channel', server: 'ptah' },
    { kind: 'task-notification' },
    { kind: 'coordinator' },
  ] as const;
  const customSession = async () => {
    const h = setup();
    (h.ports.prepare as jest.Mock).mockResolvedValue({
      seed: {
        ...seed,
        profile: 'custom-acp',
        providerId: customAcpProviderId('my-agent'),
      },
      open: { ptahMcp: false, userMcp: [] },
    });
    return { h, ...(await startCompleted(h)) };
  };

  it.each(origins)(
    'refuses a $kind message, and nothing is sent',
    async (origin) => {
      const { h, id, live } = await customSession();
      const prompts = live.prompt.mock.calls.length;
      await expectCode(
        h.adapter.sendMessageToSession(id, 'lane report', { origin }),
        'unsupported-option',
      );
      expect(live.prompt).toHaveBeenCalledTimes(prompts);
      expect(h.adapter.queuedInputCount(id)).toBe(0);
      await h.adapter.dispose();
    },
  );

  it.each([undefined, { kind: 'human' } as const])(
    'still sends a user message (origin %j)',
    async (origin) => {
      const { h, id, live } = await customSession();
      const sent = h.adapter.sendMessageToSession(id, 'user text', {
        ...(origin ? { origin } : {}),
      });
      await promptedTurn(live, 2);
      await sent;
      expect(live.prompt).toHaveBeenLastCalledWith(
        expect.objectContaining({ text: 'user text' }),
      );
      await h.adapter.dispose();
    },
  );
});

describe('ProviderSessionChatAdapter background-use mark', () => {
  const marker = () => {
    const marked = new Set<string>();
    return {
      markBackgroundUseOff: jest.fn(async (id: string) => {
        marked.add(id);
      }),
      isBackgroundUseOff: jest.fn(async (id: string) => marked.has(id)),
      isKnownBackgroundUseOff: jest.fn((id: string) => marked.has(id)),
      declareCustomSession: jest.fn(),
    };
  };
  const customSeed: ProviderSessionSeed = {
    ...seed,
    profile: 'custom-acp',
    providerId: customAcpProviderId('my-agent'),
  };
  /** Follows the switch; `prepare` and the port read its current value. */
  const customAgent = (
    extra: Parameters<typeof setup>[0],
    initial: 'off' | 'on',
  ) => {
    const agent = { backgroundUse: initial };
    const h = setup({
      customAcpBackgroundUse: () => agent.backgroundUse,
      ...extra,
    });
    (h.ports.prepare as jest.Mock).mockImplementation(
      async (_config: unknown, id?: SessionId) => ({
        seed: customSeed,
        ...(id ? { resume: { nativeSessionId: 'native-stored' } } : {}),
        open: {
          ptahMcp: false,
          userMcp: [],
          ...(agent.backgroundUse === 'off' ? { backgroundUse: 'off' } : {}),
        },
      }),
    );
    return { h, agent };
  };
  const prepareWith = (h: Harness, backgroundUse: 'off' | 'on') =>
    (h.ports.prepare as jest.Mock).mockResolvedValue({
      seed,
      open: { ptahMcp: false, userMcp: [], backgroundUse },
    });

  it('marks a new session before its process opens and its id is announced', async () => {
    const backgroundUse = marker();
    const h = setup({ backgroundUse });
    prepareWith(h, 'off');
    const { id } = await startCompleted(h);
    expect(backgroundUse.markBackgroundUseOff.mock.calls).toEqual([[id]]);
    const [marked] =
      backgroundUse.markBackgroundUseOff.mock.invocationCallOrder;
    expect(marked).toBeLessThan(h.acquire.mock.invocationCallOrder[0]);
    expect(marked).toBeLessThan(h.resolved.mock.invocationCallOrder[0]);
    await h.adapter.dispose();
  });

  it('does not mark a session whose background use is on', async () => {
    const backgroundUse = marker();
    const h = setup({ backgroundUse });
    prepareWith(h, 'on');
    await startCompleted(h);
    expect(backgroundUse.markBackgroundUseOff).not.toHaveBeenCalled();
    await h.adapter.dispose();
  });

  it('refuses to open when the session cannot be marked', async () => {
    const h = setup();
    prepareWith(h, 'off');
    await expectCode(
      h.adapter.startChatSession({ tabId: 'tab-1', prompt: 'hello' }),
      'unavailable',
    );
    expect(h.acquire).not.toHaveBeenCalled();
  });

  it.each([
    ['off', [[expect.any(String)]], []],
    ['on', [], [[expect.any(String), 'on']]],
  ] as const)(
    'records the value of a new custom session (%s)',
    async (value, marks, declared) => {
      const backgroundUse = marker();
      const { h } = customAgent({ backgroundUse }, value);
      await startCompleted(h);
      expect(backgroundUse.markBackgroundUseOff.mock.calls).toEqual(marks);
      expect(backgroundUse.declareCustomSession.mock.calls).toEqual(declared);
      await h.adapter.dispose();
    },
  );

  it('marks a new custom session that was prepared without open options', async () => {
    const backgroundUse = marker();
    const h = setup({ backgroundUse });
    (h.ports.prepare as jest.Mock).mockResolvedValue({ seed: customSeed });
    const { id } = await startCompleted(h);
    expect(backgroundUse.isKnownBackgroundUseOff(id)).toBe(true);
    await h.adapter.dispose();
  });

  it('a resume with the switch off marks a session created with it on, before the attach', async () => {
    const backgroundUse = marker();
    const { h } = customAgent({ backgroundUse }, 'off');
    const id = SessionId.create();
    await collect(await h.adapter.resumeSession(id, { tabId: 'tab-r' }));
    expect(backgroundUse.markBackgroundUseOff.mock.calls).toEqual([[id]]);
    expect(
      backgroundUse.markBackgroundUseOff.mock.invocationCallOrder[0],
    ).toBeLessThan(h.acquire.mock.invocationCallOrder[0]);
    await h.adapter.dispose();
  });

  it('a resume with the switch on leaves the stored mark as it is', async () => {
    const backgroundUse = marker();
    const { h } = customAgent({ backgroundUse }, 'on');
    const open = SessionId.create();
    const marked = SessionId.create();
    await backgroundUse.markBackgroundUseOff(marked);
    backgroundUse.markBackgroundUseOff.mockClear();
    await collect(await h.adapter.resumeSession(open, { tabId: 'tab-1' }));
    expect(backgroundUse.markBackgroundUseOff).not.toHaveBeenCalled();
    await collect(await h.adapter.resumeSession(marked, { tabId: 'tab-2' }));
    expect(backgroundUse.isKnownBackgroundUseOff(marked)).toBe(true);
    expect(backgroundUse.isKnownBackgroundUseOff(open)).toBe(false);
    // Declared without `on`, so a missing record counts as marked.
    expect(backgroundUse.declareCustomSession.mock.calls).toEqual([
      [open],
      [marked],
    ]);
    await h.adapter.dispose();
  });

  it('closes the synchronous gates when the mark can be neither read nor stored', async () => {
    const records = createMockSessionRecordRepository();
    const logger = createMockLogger() as unknown as Logger;
    const backgroundUse = new SessionMetadataStore(
      createMockStateStorage(),
      logger,
      records,
    );
    jest.spyOn(records, 'get').mockRejectedValue(new Error('io'));
    const { h } = customAgent({ backgroundUse }, 'on');
    const id = SessionId.create();
    await collect(await h.adapter.resumeSession(id, { tabId: 'tab-r' }));
    expect(backgroundUse.isKnownBackgroundUseOff(id)).toBe(true);
    expect(h.acquire).toHaveBeenCalledTimes(1);
    await h.adapter.dispose();
  });

  it('refuses a resume when the mark does not hold in this process', async () => {
    const backgroundUse = marker();
    backgroundUse.markBackgroundUseOff.mockRejectedValue(new Error('io'));
    const { h } = customAgent({ backgroundUse }, 'off');
    await expect(
      h.adapter.resumeSession(SessionId.create(), { tabId: 'tab-r' }),
    ).rejects.toThrow();
    expect(h.acquire).not.toHaveBeenCalled();
  });

  it('refuses to resume a custom session without a marker', async () => {
    const { h } = customAgent({}, 'on');
    await expectCode(
      h.adapter.resumeSession(SessionId.create(), { tabId: 'tab-r' }),
      'unavailable',
    );
    expect(h.acquire).not.toHaveBeenCalled();
  });

  it('a reuse or a message after the switch is turned off marks the open session', async () => {
    for (const reuse of [true, false]) {
      const backgroundUse = marker();
      const { h, agent } = customAgent({ backgroundUse }, 'on');
      const { id, live } = await startCompleted(h);
      expect(backgroundUse.isKnownBackgroundUseOff(id)).toBe(false);
      agent.backgroundUse = 'off';
      jest.mocked(h.ports.prepare).mockClear();
      if (reuse) {
        await collect(await h.adapter.resumeSession(id, { tabId: 'tab-1' }));
        expect(live.prompt).toHaveBeenCalledTimes(1);
      } else {
        const sent = h.adapter.sendMessageToSession(id, 'next');
        await promptedTurn(live, 2);
        await sent;
      }
      // The switch is read through its own port; `prepare` does host I/O.
      expect(h.ports.prepare).not.toHaveBeenCalled();
      expect(backgroundUse.markBackgroundUseOff.mock.calls).toEqual([[id]]);

      agent.backgroundUse = 'on';
      await collect(await h.adapter.resumeSession(id, { tabId: 'tab-1' }));
      expect(backgroundUse.isKnownBackgroundUseOff(id)).toBe(true);
      await h.adapter.dispose();
    }
  });

  it('a turn without the switch port keeps the mark and runs', async () => {
    const backgroundUse = marker();
    const { h, agent } = customAgent(
      { backgroundUse, customAcpBackgroundUse: undefined },
      'on',
    );
    const { id, live } = await startCompleted(h);
    agent.backgroundUse = 'off';
    const sent = h.adapter.sendMessageToSession(id, 'next');
    await promptedTurn(live, 2);
    await sent;
    expect(backgroundUse.markBackgroundUseOff).not.toHaveBeenCalled();
    await h.adapter.dispose();
  });

  it('still announces the end of a marked session, so a child settles', async () => {
    const h = setup({ backgroundUse: marker() });
    prepareWith(h, 'off');
    const { id } = await startCompleted(h);
    await h.adapter.interruptSession(id, 'tab-close');
    expect(h.sessionEnds.notifyAll).toHaveBeenCalledTimes(1);
    expect(h.sessionEnds.notifyAll).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: id, cause: 'tab-close' }),
    );
  });
});
