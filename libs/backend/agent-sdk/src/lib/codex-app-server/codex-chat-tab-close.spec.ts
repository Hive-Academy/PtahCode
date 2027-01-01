import 'reflect-metadata';
import { SessionId, type SessionEndCause } from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { SessionTurnStateRegistry } from '../helpers/session-turn-state.registry';
import {
  CodexChatAdapter,
  type CodexChatAdapterPorts,
} from './codex-chat-adapter';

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

/** Only the ports that one open, one turn and one close use. */
function setup() {
  const context = {
    identity,
    turnPermissionLevel: 'ask',
    events: jest.fn(async function* (): AsyncGenerator<unknown> {
      yield {
        ...identity,
        turnId: 'turn',
        sequence: 2,
        type: 'terminal',
        status: 'completed',
      };
    }),
    startTurn: jest.fn(async () => ({
      threadId: id,
      turnId: 'turn',
      revision: 1,
    })),
    interrupt: jest.fn(async () => true),
    updateNextTurn: jest.fn(),
    compact: jest.fn(),
    steer: jest.fn(),
    listModels: jest.fn(),
    close: jest.fn(async () => undefined),
  };
  const ports = {
    driver: { admit: async () => ({ release: jest.fn() }) },
    checkOptions: jest.fn(),
    logger: createMockLogger(),
    resolveBilling: async () => ({ billingMode: 'subscription' }),
    profile: async (_config: unknown, resumeId?: SessionId) => ({
      ...(resumeId ? { resume: identity } : {}),
      profile: {
        ...identity,
        consumer: 'chat',
        cwd: '/workspace/worktree',
        model: 'gpt',
        permissionLevel: 'ask',
        instructionSources: [],
        mcpServers: [],
        attachments: [],
      },
    }),
    createScope: () => ({ container: {}, dispose: jest.fn() }),
    resolveRuntime: () => ({ open: async () => context }),
    metadata: { save: jest.fn(), completedTurn: jest.fn() },
    approvals: { register: jest.fn(), unregister: jest.fn() },
    callbacks: () => ({
      result: jest.fn(),
      live: jest.fn(),
      content: jest.fn(),
      error: jest.fn(),
    }),
    publish: jest.fn(),
  } as unknown as CodexChatAdapterPorts;
  const notifyAll = jest.fn();
  const turns = { emitTurnEnded: jest.fn(), emitTurnFailed: jest.fn() };
  const adapter = new CodexChatAdapter(
    ports,
    new SessionTurnStateRegistry(),
    undefined,
    turns,
    { notifyAll },
  );
  return { adapter, context, notifyAll, ports, turns };
}

async function idleSession() {
  const h = setup();
  for await (const event of await h.adapter.startChatSession({ tabId }))
    void event;
  expect(h.adapter.isSessionActive(id)).toBe(true);
  return h;
}

const ended = {
  sessionId: id,
  workspaceRoot: '/workspace/worktree',
  cause: 'tab-close',
};

describe('Codex chat tab close', () => {
  it('ends an idle session and announces the end once', async () => {
    const { adapter, context, notifyAll } = await idleSession();

    await adapter.interruptSession(id, 'tab-close');
    await adapter.interruptSession(id, 'tab-close');

    expect(adapter.isSessionActive(id)).toBe(false);
    expect(context.close).toHaveBeenCalledTimes(1);
    expect(notifyAll.mock.calls).toEqual([[ended]]);
  });

  async function busySession() {
    const h = setup();
    h.context.events.mockImplementation(async function* () {
      yield {
        ...identity,
        turnId: 'turn',
        sequence: 1,
        type: 'textDelta',
        itemId: 'item',
        delta: 'hello',
      };
      await new Promise<void>(() => undefined);
    });
    const stream = await h.adapter.startChatSession({ tabId });
    await stream[Symbol.asyncIterator]().next();
    expect(h.adapter.canSendFollowUp(id)).toBe(false);
    return h;
  }

  it('interrupts the turn of a busy session and then ends the session', async () => {
    const h = await busySession();

    await h.adapter.interruptSession(id, 'tab-close');

    expect(h.context.interrupt).toHaveBeenCalledWith('turn');
    expect(h.context.close).toHaveBeenCalledTimes(1);
    expect(h.adapter.isSessionActive(id)).toBe(false);
    expect(h.notifyAll.mock.calls).toEqual([[ended]]);
  });

  it('ends a busy session whose soft stop is still pending', async () => {
    const h = await busySession();
    h.context.interrupt.mockImplementation(
      () => new Promise<boolean>(() => undefined),
    );
    void h.adapter.interruptSession(id, 'internal-abort');

    await h.adapter.interruptSession(id, 'tab-close');

    expect(h.adapter.isSessionActive(id)).toBe(false);
    expect(h.notifyAll.mock.calls).toEqual([[ended]]);
  });

  it('announces the end once when the close itself fails', async () => {
    const h = await busySession();
    h.context.close.mockRejectedValue(new Error('pipe broken'));

    await expect(
      h.adapter.interruptSession(id, 'tab-close'),
    ).rejects.toMatchObject({ code: 'runtime-failed' });

    expect(h.adapter.isSessionActive(id)).toBe(false);
    expect(h.notifyAll.mock.calls).toEqual([[ended]]);
  });

  it.each<SessionEndCause | undefined>([undefined, 'internal-abort'])(
    'keeps an idle session live for the cause %s',
    async (cause) => {
      const { adapter, context, notifyAll } = await idleSession();

      await adapter.interruptSession(id, cause);

      expect(adapter.isSessionActive(id)).toBe(true);
      expect(context.close).not.toHaveBeenCalled();
      expect(notifyAll).not.toHaveBeenCalled();
      await adapter.closeSession(id);
    },
  );

  it('does not announce a stop that is not a tab close', async () => {
    const { adapter, notifyAll } = await idleSession();

    await adapter.interruptSession(id, 'user-stop');

    expect(adapter.isSessionActive(id)).toBe(false);
    expect(notifyAll).not.toHaveBeenCalled();
  });

  it('sends no late end event to a session that resumed during the close', async () => {
    const h = await idleSession();
    let closed!: () => void;
    h.context.close.mockReturnValueOnce(
      new Promise<undefined>((resolve) => {
        closed = () => resolve(undefined);
      }),
    );
    const closing = h.adapter.interruptSession(id, 'tab-close');
    expect(h.notifyAll.mock.calls).toEqual([[ended]]);

    await h.adapter.resumeSession(id, { tabId });
    closed();
    await closing;

    expect(h.adapter.isSessionActive(id)).toBe(true);
    expect(h.notifyAll).toHaveBeenCalledTimes(1);
    await h.adapter.closeSession(id);
  });

  it.each([
    ['session', id],
    ['tab', tabId],
  ])(
    'ends a session by its %s id while its first turn waits for admission',
    async (_name, key) => {
      const h = setup();
      // A closed App Server context rejects the request that still waits.
      let drop!: (error: Error) => void;
      h.context.startTurn.mockReturnValueOnce(
        new Promise((_resolve, reject) => {
          drop = reject;
        }),
      );
      h.context.close.mockImplementation(async () => {
        drop(new Error('closed'));
        return undefined;
      });
      const opened = h.adapter.startChatSession({
        tabId,
        prompt: 'go',
        checkBeforeDispatch: () => undefined,
      });
      const outcome = opened.then(
        () => 'opened',
        () => 'refused',
      );
      while (!h.context.startTurn.mock.calls.length)
        await new Promise((resolve) => setImmediate(resolve));

      await h.adapter.interruptSession(key, 'tab-close');

      expect(h.adapter.isSessionActive(id)).toBe(false);
      expect(h.context.close).toHaveBeenCalled();
      expect(h.notifyAll.mock.calls).toEqual([[ended]]);
      await expect(outcome).resolves.toBe('refused');
    },
  );

  it('ends a busy session when the interrupt is refused', async () => {
    const h = await busySession();
    h.context.interrupt.mockResolvedValue(false);

    await h.adapter.interruptSession(id, 'tab-close');

    expect(h.adapter.isSessionActive(id)).toBe(false);
    expect(h.notifyAll.mock.calls).toEqual([[ended]]);
  });

  it('keeps a session that resumed before the closed open failed', async () => {
    const h = setup();
    const closed = jest.fn();
    Object.assign(h.ports, { sessions: { opened: jest.fn(), closed } });
    let drop!: (error: Error) => void;
    h.context.startTurn.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        drop = reject;
      }),
    );
    let release!: () => void;
    h.context.close.mockReturnValueOnce(
      new Promise<undefined>((resolve) => {
        release = () => resolve(undefined);
      }),
    );
    const outcome = h.adapter
      .startChatSession({
        tabId,
        prompt: 'go',
        checkBeforeDispatch: () => undefined,
      })
      .then(
        () => 'opened',
        () => 'refused',
      );
    while (!h.context.startTurn.mock.calls.length)
      await new Promise((resolve) => setImmediate(resolve));
    const closing = h.adapter.interruptSession(tabId, 'tab-close');
    while (!h.notifyAll.mock.calls.length)
      await new Promise((resolve) => setImmediate(resolve));
    await h.adapter.resumeSession(id, {
      tabId: SessionId.from('33333333-3333-4333-8333-333333333333'),
    });

    drop(new Error('closed'));
    release();
    await closing;
    await expect(outcome).resolves.toBe('refused');

    expect(h.adapter.isSessionActive(id)).toBe(true);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(h.notifyAll.mock.calls).toEqual([[ended]]);
    await h.adapter.closeSession(id);
  });

  it('ends a session whose turn finishes on its own during the interrupt', async () => {
    const h = await busySession();
    h.context.interrupt.mockImplementation(async () => {
      Object.assign(
        (
          h.adapter as unknown as { sessions: Map<string, { busy: boolean }> }
        ).sessions.get(id) ?? {},
        { busy: false },
      );
      return false;
    });

    await h.adapter.interruptSession(id, 'tab-close');

    expect(h.adapter.isSessionActive(id)).toBe(false);
    expect(h.notifyAll.mock.calls).toEqual([[ended]]);
  });

  it('reports a closed tab as inactive while its first turn still waits', async () => {
    const h = setup();
    let drop!: (error: Error) => void;
    h.context.startTurn.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        drop = reject;
      }),
    );
    const outcome = h.adapter
      .startChatSession({
        tabId,
        prompt: 'go',
        checkBeforeDispatch: () => undefined,
      })
      .then(
        () => 'opened',
        () => 'refused',
      );
    while (!h.context.startTurn.mock.calls.length)
      await new Promise((resolve) => setImmediate(resolve));
    expect(h.adapter.isSessionActive(tabId)).toBe(true);

    await h.adapter.interruptSession(tabId, 'tab-close');

    expect(h.adapter.isSessionActive(tabId)).toBe(false);
    expect(h.adapter.isSessionActive(id)).toBe(false);
    drop(new Error('closed'));
    await expect(outcome).resolves.toBe('refused');
  });

  /** A busy session whose interrupt waits; a failed terminal closes it first. */
  async function closedByTerminal() {
    const h = setup();
    let fail!: () => void;
    const failed = new Promise<void>((resolve) => {
      fail = resolve;
    });
    h.context.events.mockImplementation(async function* () {
      yield {
        ...identity,
        turnId: 'turn',
        sequence: 1,
        type: 'textDelta',
        itemId: 'item',
        delta: 'hello',
      };
      await failed;
      yield {
        ...identity,
        turnId: 'turn',
        sequence: 2,
        type: 'terminal',
        status: 'failed',
      };
    });
    const events = (await h.adapter.startChatSession({ tabId }))[
      Symbol.asyncIterator
    ]();
    await events.next();
    let answer!: (accepted: boolean) => void;
    h.context.interrupt.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        }),
    );
    const closing = h.adapter.interruptSession(id, 'tab-close');
    fail();
    await expect(
      (async () => {
        while (!(await events.next()).done);
      })(),
    ).rejects.toMatchObject({ code: 'cancelled' });
    expect(h.adapter.isSessionActive(id)).toBe(false);
    return { ...h, closing, answer };
  }

  it('announces the end once when a failed terminal closes the session first', async () => {
    const h = await closedByTerminal();

    h.answer(true);
    await h.closing;

    expect(h.context.close).toHaveBeenCalledTimes(1);
    expect(h.notifyAll.mock.calls).toEqual([[ended]]);
  });

  it('announces no end for a session that resumed after the failed terminal', async () => {
    const h = await closedByTerminal();
    await h.adapter.resumeSession(id, { tabId });

    h.answer(true);
    await h.closing;

    expect(h.adapter.isSessionActive(id)).toBe(true);
    expect(h.notifyAll).not.toHaveBeenCalled();
    await h.adapter.closeSession(id);
  });

  it('announces no end while a resume after the failed terminal still opens', async () => {
    const h = await closedByTerminal();
    let admit!: () => void;
    Object.assign(h.ports.driver, {
      admit: () =>
        new Promise((resolve) => {
          admit = () => resolve({ release: jest.fn() });
        }),
    });
    const resumed = h.adapter.resumeSession(id, { tabId });
    while (!admit) await new Promise((resolve) => setImmediate(resolve));

    h.answer(true);
    await h.closing;
    admit();
    await resumed;

    expect(h.adapter.isSessionActive(id)).toBe(true);
    expect(h.notifyAll).not.toHaveBeenCalled();
    await h.adapter.closeSession(id);
  });

  it('announces the end once for two tab closes of one busy session', async () => {
    const h = await busySession();
    let answer!: (accepted: boolean) => void;
    h.context.interrupt.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        }),
    );
    const first = h.adapter.interruptSession(id, 'tab-close');
    await h.adapter.interruptSession(id, 'tab-close');
    answer(true);
    await first;

    expect(h.notifyAll.mock.calls).toEqual([[ended]]);
  });

  describe('while another view still shows the session', () => {
    const shared = { stillDisplayed: true };

    it('keeps an idle session, and ends it once on the last close', async () => {
      const h = await idleSession();

      await h.adapter.interruptSession(id, 'tab-close', shared);

      expect(h.adapter.canSendFollowUp(id)).toBe(true);
      expect(h.context.close).not.toHaveBeenCalled();
      expect(h.notifyAll).not.toHaveBeenCalled();

      await h.adapter.interruptSession(id, 'tab-close', {
        stillDisplayed: false,
      });
      expect(h.adapter.isSessionActive(id)).toBe(false);
      expect(h.notifyAll.mock.calls).toEqual([[ended]]);
    });

    it('interrupts a busy session and keeps it, and ends it once on the last close', async () => {
      const h = await busySession();

      await h.adapter.interruptSession(id, 'tab-close', shared);

      expect(h.context.interrupt).toHaveBeenCalledWith('turn');
      expect(h.adapter.isSessionActive(id)).toBe(true);
      expect(h.context.close).not.toHaveBeenCalled();
      expect(h.notifyAll).not.toHaveBeenCalled();

      await h.adapter.interruptSession(id, 'tab-close');
      expect(h.adapter.isSessionActive(id)).toBe(false);
      expect(h.notifyAll.mock.calls).toEqual([[ended]]);
    });
  });

  it('reports the first turn as ended when a user stop closes the session', async () => {
    const h = setup();
    let stop!: () => void;
    const stopped = new Promise<void>((resolve) => {
      stop = resolve;
    });
    h.context.events.mockImplementation(async function* () {
      yield {
        ...identity,
        turnId: 'turn',
        sequence: 1,
        type: 'textDelta',
        itemId: 'item',
        delta: 'hello',
      };
      await stopped;
    });
    h.context.close.mockImplementation(async () => {
      stop();
      return undefined;
    });
    const events = (await h.adapter.startChatSession({ tabId }))[
      Symbol.asyncIterator
    ]();
    await events.next();
    const drained = (async () => {
      while (!(await events.next()).done);
    })().catch(() => undefined);

    await h.adapter.interruptSession(id, 'user-stop');
    await drained;

    // The child registry counts this turn, so the closed tab is not offered.
    expect(h.turns.emitTurnEnded).toHaveBeenCalledTimes(1);
    expect(h.notifyAll).not.toHaveBeenCalled();
  });
});
