import 'reflect-metadata';
import { Logger } from '@ptah-extension/vscode-core';
import { createMockLogger } from '@ptah-extension/shared/testing';
import type {
  ProviderApprovalSink,
  ProviderModelInfo,
  ProviderSession,
  ProviderSessionCapabilities,
  ProviderSessionEvent,
  ProviderSessionEventBody,
  ProviderSessionPermission,
  ProviderTurnInput,
} from '@ptah-extension/provider-session-contracts';
import {
  SessionId,
  type AppliedSettings,
  type FlatStreamEventUnion,
  type ProviderSessionSeed,
} from '@ptah-extension/shared';
import { SessionApprovalRouter } from '../codex-app-server/session-approval-router';
import { SessionTurnStateRegistry } from '../helpers/session-turn-state.registry';
import { ProviderSessionChatAdapter } from './provider-session-chat-adapter';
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
  readonly prompt = jest.fn(async (input: ProviderTurnInput) => {
    void input;
    this.currentTurn = `turn-${++this.turns}`;
    return { turnId: this.currentTurn };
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

function setup() {
  const logger: Logger = Object.assign(
    Object.create(Logger.prototype),
    createMockLogger(),
  );
  const lives: FakeProviderSession[] = [];
  const approvals = new SessionApprovalRouter(
    { handleResponse: jest.fn() },
    jest.fn(),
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
    identity: { save: jest.fn(async () => undefined) },
    presentation: { present: jest.fn(), cancelPrompt: jest.fn() },
    publish: jest.fn(async (_id, stream) => {
      for await (const event of stream) void event;
    }),
    publishNotice: jest.fn(async () => undefined),
  };
  const adapter = new ProviderSessionChatAdapter(
    {
      ...ports,
      logger,
      approvals,
      realpath: async (path: string) => path,
    },
    new SessionTurnStateRegistry(),
  );
  const resolved = jest.fn<void, [string | undefined, string]>();
  adapter.setSessionIdResolvedCallback(resolved);
  return { adapter, lives, resolved };
}

/** Start a session whose first turn is still running. */
async function startRunning() {
  const h = setup();
  const stream = await h.adapter.startChatSession({
    tabId: 'tab',
    prompt: 'first',
  });
  const events = collect(stream);
  const live = h.lives[0];
  await promptedTurn(live);
  const id = SessionId.from(h.resolved.mock.calls[0][1]);
  const finishTurn = () =>
    live.emit({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
  return { ...h, id, live, events, finishTurn };
}

describe('ProviderSessionChatAdapter queuedInputCount', () => {
  it('returns 0 for an unknown session', () => {
    const unknown = SessionId.from('11111111-1111-4111-8111-111111111111');
    expect(setup().adapter.queuedInputCount(unknown)).toBe(0);
  });

  it('counts held follow-ups until the queue drains', async () => {
    const h = await startRunning();
    expect(h.adapter.queuedInputCount(h.id)).toBe(0);
    for (const clientMessageId of ['a', 'b'])
      await h.adapter.sendMessageToSession(h.id, clientMessageId, {
        clientMessageId,
        queueIntent: 'next-turn',
      });
    expect(h.adapter.queuedInputCount(h.id)).toBe(2);

    h.finishTurn();
    await h.events;
    await promptedTurn(h.live, 2);
    expect(h.adapter.queuedInputCount(h.id)).toBe(1);

    h.finishTurn();
    await promptedTurn(h.live, 3);
    expect(h.adapter.queuedInputCount(h.id)).toBe(0);
    await h.adapter.dispose();
  });

  it('counts a held peer message that the follow-up list omits', async () => {
    const h = await startRunning();
    const peer = h.adapter.sendMessageToSession(h.id, 'report', {
      origin: { kind: 'peer', from: 'other-session', name: 'Peer' },
    });
    await flush();
    expect(h.adapter.listQueuedFollowUps(h.id)).toEqual([]);
    expect(h.adapter.queuedInputCount(h.id)).toBe(1);

    h.finishTurn();
    await h.events;
    await promptedTurn(h.live, 2);
    await peer;
    expect(h.adapter.queuedInputCount(h.id)).toBe(0);
    await h.adapter.dispose();
  });

  it('counts every held peer message', async () => {
    const h = await startRunning();
    const peers = ['one', 'two'].map((text) =>
      h.adapter.sendMessageToSession(h.id, text, {
        origin: { kind: 'peer', from: 'other-session', name: 'Peer' },
      }),
    );
    // The adapter rejects the held peers when it closes; the test ends there.
    for (const peer of peers) peer.catch(() => undefined);
    await flush();
    expect(h.adapter.listQueuedFollowUps(h.id)).toEqual([]);
    expect(h.adapter.queuedInputCount(h.id)).toBe(2);
    await h.adapter.dispose();
  });

  it('counts follow-ups and peer messages in one queue', async () => {
    const h = await startRunning();
    await h.adapter.sendMessageToSession(h.id, 'follow-up', {
      clientMessageId: 'follow-up',
      queueIntent: 'next-turn',
    });
    const peer = h.adapter.sendMessageToSession(h.id, 'report', {
      origin: { kind: 'peer', from: 'other-session', name: 'Peer' },
    });
    peer.catch(() => undefined);
    await flush();
    expect(h.adapter.listQueuedFollowUps(h.id)).toHaveLength(1);
    expect(h.adapter.queuedInputCount(h.id)).toBe(2);
    await h.adapter.dispose();
  });
});
