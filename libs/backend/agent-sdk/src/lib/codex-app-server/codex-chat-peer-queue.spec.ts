import 'reflect-metadata';
import { Logger } from '@ptah-extension/vscode-core';
import {
  assertCodexSpawnAllowed,
  bindCodexSpawnGate,
} from '@ptah-extension/codex-runtime';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { CodexChatAdapterError } from './codex-chat-adapter-error';
import { CodexChatPeerQueue } from './codex-chat-peer-queue';
import { SessionAdmissionRefusedError } from '../errors/session-admission-refused.error';

function setup() {
  const logger: Logger = Object.assign(
    Object.create(Logger.prototype),
    createMockLogger(),
  );
  const session = { busy: false, blocked: false, abort: new AbortController() };
  return { queue: new CodexChatPeerQueue(logger), session };
}

describe('CodexChatPeerQueue', () => {
  it('settles an immediately started follow-up only after admission', async () => {
    const { queue, session } = setup();
    let admit!: () => void;
    const run = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          admit = resolve;
        }),
    );
    const states: string[] = [];
    const receipt = queue.enqueueFollowUp(
      session,
      'thread',
      { clientMessageId: 'now', content: 'text' },
      run,
      (state) => states.push(state),
    );
    expect(receipt.accepted).toBe(true);
    expect(queue.listFollowUps(session)).toEqual([]);
    await Promise.resolve();
    expect(run).toHaveBeenCalledTimes(1);
    expect(states).toEqual([]);
    admit();
    await expect(receipt.admitted).resolves.toBeUndefined();
    expect(states).toEqual(['delivered']);
  });

  it('rejects an immediately started follow-up when admission fails', async () => {
    const { queue, session } = setup();
    const receipt = queue.enqueueFollowUp(
      session,
      'thread',
      { clientMessageId: 'now', content: 'text' },
      async () => {
        throw new CodexChatAdapterError('unavailable', 'followUp');
      },
      () => undefined,
    );
    await expect(receipt.admitted).rejects.toMatchObject({
      code: 'unavailable',
    });
  });
  it('rejects an ID reused with changed content or after withdrawal', () => {
    const { queue, session } = setup();
    session.busy = true;
    const add = (content: string) =>
      queue.enqueueFollowUp(
        session,
        'thread',
        { clientMessageId: 'same', content },
        async () => undefined,
        () => undefined,
      );
    expect(add('first').accepted).toBe(true);
    expect(add('first').accepted).toBe(false);
    expect(() => add('changed')).toThrow('FOLLOW_UP_ID_CONFLICT');
    expect(queue.withdrawFollowUp(session, 'same')).toBe(true);
    expect(() => add('first')).toThrow('FOLLOW_UP_ID_CONFLICT');
  });

  it('consumes an uncertain steer and never starts it as a later turn', async () => {
    const { queue, session } = setup();
    session.busy = true;
    const run = jest.fn(async () => undefined);
    const states: string[] = [];
    queue.enqueueFollowUp(
      session,
      'thread',
      { clientMessageId: 'one', content: 'text' },
      run,
      (state) => states.push(state),
    );
    expect(
      await queue.steerFollowUp(session, 'one', async () => ({
        ok: false,
        code: 'DELIVERY_UNCERTAIN',
      })),
    ).toEqual({ ok: false, code: 'DELIVERY_UNCERTAIN' });
    session.busy = false;
    queue.onIdle(session);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(run).not.toHaveBeenCalled();
    expect(states).toEqual(['delivered']);
  });
  it('holds busy follow-ups in FIFO order and reports delivery on admission', async () => {
    const { queue, session } = setup();
    session.busy = true;
    const states: string[] = [];
    const started: string[] = [];
    const add = (id: string) =>
      queue.enqueueFollowUp(
        session,
        'thread',
        { clientMessageId: id, content: id },
        async () => {
          started.push(id);
          session.busy = true;
        },
        (state) => states.push(`${id}:${state}`),
      );
    expect(add('one').accepted).toBe(true);
    expect(add('two').accepted).toBe(true);
    expect(add('one').accepted).toBe(false);
    expect(
      queue.listFollowUps(session).map((item) => item.clientMessageId),
    ).toEqual(['one', 'two']);
    expect(started).toEqual([]);
    session.busy = false;
    queue.onIdle(session);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(started).toEqual(['one']);
    expect(states).toEqual(['one:delivered']);
    session.busy = false;
    queue.onIdle(session);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(started).toEqual(['one', 'two']);
    expect(states).toEqual(['one:delivered', 'two:delivered']);
  });

  it('withdraws only held items and fails them on close', async () => {
    const { queue, session } = setup();
    session.busy = true;
    const states: string[] = [];
    const add = (id: string) =>
      queue.enqueueFollowUp(
        session,
        'thread',
        { clientMessageId: id, content: id },
        async () => {
          session.busy = true;
        },
        (state) => states.push(`${id}:${state}`),
      );
    add('one');
    add('two');
    add('three');
    expect(queue.withdrawFollowUp(session, 'two')).toBe(true);
    session.busy = false;
    queue.onIdle(session);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(queue.withdrawFollowUp(session, 'one')).toBe(false);
    queue.rejectPending(session);
    expect(states).toEqual(['two:withdrawn', 'one:delivered', 'three:failed']);
  });

  it('keeps a steered item in position when the turn changes', async () => {
    const { queue, session } = setup();
    session.busy = true;
    const states: string[] = [];
    for (const id of ['one', 'two'])
      queue.enqueueFollowUp(
        session,
        'thread',
        { clientMessageId: id, content: id },
        async () => undefined,
        (state) => states.push(`${id}:${state}`),
      );
    expect(
      await queue.steerFollowUp(session, 'one', async () => ({
        ok: false,
        code: 'TURN_CHANGED',
      })),
    ).toEqual({ ok: false, code: 'TURN_CHANGED' });
    expect(
      queue.listFollowUps(session).map((item) => item.clientMessageId),
    ).toEqual(['one', 'two']);
    expect(
      await queue.steerFollowUp(session, 'one', async () => ({ ok: true })),
    ).toEqual({ ok: true });
    expect(
      queue.listFollowUps(session).map((item) => item.clientMessageId),
    ).toEqual(['two']);
    expect(states).toEqual(['one:steered']);
  });
  it('refuses a reserved require-idle peer when the session ends before admission', async () => {
    const { queue, session } = setup();
    const run = jest.fn(async () => undefined);
    const send = queue.send(session, run, 'session-1');
    session.abort.abort();
    queue.rejectPending(session);
    await expect(send).rejects.toBeInstanceOf(SessionAdmissionRefusedError);
    await expect(send).rejects.toMatchObject({ reason: 'session-ended' });
    await Promise.resolve();
    expect(run).not.toHaveBeenCalled();
  });

  it('refuses a require-idle peer when another turn wins the start race', async () => {
    const { queue, session } = setup();
    const send = queue.send(
      session,
      async () => {
        throw new CodexChatAdapterError('busy', 'turn');
      },
      'session-1',
    );
    session.busy = true;
    await expect(send).rejects.toBeInstanceOf(SessionAdmissionRefusedError);
    await expect(send).rejects.toMatchObject({ reason: 'busy' });
    expect(queue.hasPending(session)).toBe(true);
    session.busy = false;
    queue.onIdle(session);
    expect(queue.hasPending(session)).toBe(false);
  });

  it('keeps a peer at the head when another turn wins the start race', async () => {
    const { queue, session } = setup();
    const started: string[] = [];
    let headAttempts = 0;
    const head = queue.send(session, async () => {
      started.push('head');
      headAttempts++;
      if (session.busy) throw new CodexChatAdapterError('busy', 'turn');
      session.busy = true;
    });
    const tail = queue.send(session, async () => {
      started.push('tail');
      session.busy = true;
    });

    session.busy = true; // A non-queue turn claims the latch before head.run().
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(started).toEqual(['head']);
    expect(queue.hasPending(session)).toBe(true);

    session.busy = false;
    queue.onIdle(session);
    await head;
    expect(started).toEqual(['head', 'head']);
    expect(headAttempts).toBe(2);
    expect(session.busy).toBe(true);

    session.busy = false;
    queue.onIdle(session);
    await tail;
    expect(started).toEqual(['head', 'head', 'tail']);
    session.busy = false;
    queue.onIdle(session);
    expect(queue.hasPending(session)).toBe(false);
  });

  it('does not advance the next peer from a stale idle notification after a retry', async () => {
    const { queue, session } = setup();
    let attempts = 0;
    const started: string[] = [];
    const head = queue.send(session, async () => {
      attempts++;
      started.push('head');
      if (attempts === 1) {
        session.busy = false;
        queue.onIdle(session); // The competing turn releases before busy is reported.
        throw new CodexChatAdapterError('busy', 'turn');
      }
      session.busy = true;
    });
    const tail = queue.send(session, async () => {
      started.push('tail');
      session.busy = true;
    });
    session.busy = true;

    await head;
    expect(started).toEqual(['head', 'head']);
    expect(session.busy).toBe(true);
    session.busy = false;
    queue.onIdle(session);
    await tail;
    expect(started).toEqual(['head', 'head', 'tail']);
    session.busy = false;
    queue.onIdle(session);
  });

  it('preserves peers queued before and during a recoverable Stop', async () => {
    const { queue, session } = setup();
    const started: string[] = [];
    session.busy = true;
    const beforeStop = queue.send(session, async () => {
      started.push('before');
      session.busy = true;
    });
    session.blocked = true;
    const duringStop = queue.send(session, async () => {
      started.push('during');
      session.busy = true;
    });
    expect(started).toEqual([]);

    session.busy = false;
    session.blocked = false;
    queue.onIdle(session);
    await beforeStop;
    expect(started).toEqual(['before']);
    session.busy = false;
    queue.onIdle(session);
    await duringStop;
    expect(started).toEqual(['before', 'during']);
    session.busy = false;
    queue.onIdle(session);
    expect(queue.hasPending(session)).toBe(false);
  });

  it('reports no pending input for an empty queue', () => {
    const { queue, session } = setup();
    expect(queue.pendingCount(session)).toBe(0);
  });

  it('counts waiting follow-ups and peers until the queue drains', async () => {
    const { queue, session } = setup();
    session.busy = true;
    const run = async () => {
      session.busy = true;
    };
    const followUp = queue.enqueueFollowUp(
      session,
      'thread',
      { clientMessageId: 'one', content: 'one' },
      run,
      () => undefined,
    );
    const peer = queue.send(session, run);
    expect(queue.pendingCount(session)).toBe(2);

    session.busy = false;
    queue.onIdle(session);
    await followUp.admitted;
    expect(queue.pendingCount(session)).toBe(1);

    session.busy = false;
    queue.onIdle(session);
    await peer;
    expect(queue.pendingCount(session)).toBe(0);

    session.busy = false;
    queue.onIdle(session);
    expect(queue.pendingCount(session)).toBe(0);
    expect(queue.hasPending(session)).toBe(false);
  });

  it('counts a started entry only until its turn is admitted', async () => {
    const { queue, session } = setup();
    let admit!: () => void;
    const send = queue.send(session, () => {
      session.busy = true;
      return new Promise<void>((resolve) => {
        admit = resolve;
      });
    });
    await Promise.resolve();
    expect(session.busy).toBe(true);
    expect(queue.pendingCount(session)).toBe(1);

    admit();
    await send;
    // The admitted entry is still active: it is the running turn.
    expect(queue.hasPending(session)).toBe(true);
    expect(queue.pendingCount(session)).toBe(0);
  });

  it('reports a held peer once, at the send, when a turn runs', async () => {
    const { queue, session } = setup();
    session.busy = true;
    const onQueued = jest.fn();
    const run = jest.fn(async () => undefined);
    const send = queue.send(session, run, undefined, onQueued);
    expect(onQueued).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();

    session.busy = false;
    queue.onIdle(session);
    await send;
    expect(run).toHaveBeenCalledTimes(1);
    expect(onQueued).toHaveBeenCalledTimes(1);
  });

  it('does not report a peer that starts at once, but reports the one behind it', async () => {
    const { queue, session } = setup();
    const firstQueued = jest.fn();
    const secondQueued = jest.fn();
    const first = queue.send(
      session,
      async () => undefined,
      undefined,
      firstQueued,
    );
    const second = queue.send(
      session,
      async () => undefined,
      undefined,
      secondQueued,
    );
    expect(firstQueued).not.toHaveBeenCalled();
    expect(secondQueued).toHaveBeenCalledTimes(1);
    await Promise.all([first, second]);
    expect(firstQueued).not.toHaveBeenCalled();
  });

  it('reports a started peer that another turn sends back to the queue', async () => {
    const { queue, session } = setup();
    const onQueued = jest.fn();
    const run = jest.fn(async () => undefined);
    run.mockImplementationOnce(async () => {
      session.busy = true;
      throw new CodexChatAdapterError('busy', 'turn');
    });
    const send = queue.send(session, run, undefined, onQueued);
    expect(onQueued).not.toHaveBeenCalled();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(onQueued).toHaveBeenCalledTimes(1);

    session.busy = false;
    queue.onIdle(session);
    await send;
    expect(run).toHaveBeenCalledTimes(2);
    expect(onQueued).toHaveBeenCalledTimes(1);
  });

  it('runs two peers held behind a busy turn in the order sent', async () => {
    const { queue, session } = setup();
    session.busy = true;
    const started: string[] = [];
    const send = (name: string) =>
      queue.send(session, async () => {
        started.push(name);
        session.busy = true;
      });
    const first = send('first');
    const second = send('second');
    expect(started).toEqual([]);

    session.busy = false;
    queue.onIdle(session);
    await first;
    expect(started).toEqual(['first']);

    session.busy = false;
    queue.onIdle(session);
    await second;
    expect(started).toEqual(['first', 'second']);
  });

  it('keeps a held peer when its onQueued callback throws', async () => {
    const { queue, session } = setup();
    session.busy = true;
    const onQueued = jest.fn(() => {
      throw new Error('callback failed');
    });
    const run = jest.fn(async () => undefined);
    const send = queue.send(session, run, undefined, onQueued);
    expect(onQueued).toHaveBeenCalledTimes(1);
    expect(queue.pendingCount(session)).toBe(1);

    session.busy = false;
    queue.onIdle(session);
    await expect(send).resolves.toBeUndefined();
    expect(run).toHaveBeenCalledTimes(1);
  });
  describe('a held follow-up whose turn start fails', () => {
    const refusal = new Error('Codex is off in desktop control');
    let unbind: () => void;
    beforeEach(() => {
      unbind = bindCodexSpawnGate(() => {
        throw refusal;
      });
    });
    afterEach(() => unbind());

    function hold(run: () => Promise<void>) {
      const { queue, session } = setup();
      session.busy = true;
      const states: string[] = [];
      const receipt = queue.enqueueFollowUp(
        session,
        'thread',
        { clientMessageId: 'held', content: 'text' },
        run,
        (state) => states.push(state),
      );
      expect(receipt.accepted).toBe(true);
      session.busy = false;
      queue.onIdle(session);
      return { receipt, states };
    }

    it('rejects with the original spawn refusal and marks the follow-up failed', async () => {
      const { receipt, states } = hold(async () => {
        assertCodexSpawnAllowed();
      });
      await expect(receipt.admitted).rejects.toBe(refusal);
      expect(states).toEqual(['failed']);
    });

    it('still wraps any other error as runtime-failed', async () => {
      const cause = new Error('process exited');
      const { receipt, states } = hold(async () => {
        throw cause;
      });
      const error: unknown = await receipt.admitted?.then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(CodexChatAdapterError);
      expect(error).toMatchObject({
        code: 'runtime-failed',
        operation: 'peerMessage',
      });
      expect((error as CodexChatAdapterError).cause).toBe(cause);
      expect(states).toEqual(['failed']);
    });
  });
});
