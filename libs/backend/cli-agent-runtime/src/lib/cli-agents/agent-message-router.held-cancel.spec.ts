/**
 * A message that a desktop grant refused goes back to the queue with its
 * envelope at `not-started`, and its redelivery journals `dispatching` again.
 * These specs run the real router, envelope store and coordinator: a cancel
 * that won before the redelivery must suppress the send, and a cancel after
 * the redelivery journaled is refused.
 */
import 'reflect-metadata';

jest.mock('tsyringe', () => ({
  injectable: () => (target: unknown) => target,
  inject: () => () => undefined,
  container: { resolve: jest.fn(), register: jest.fn() },
}));

import { desktopApprovalGuard } from '@ptah-extension/vscode-core';
import {
  AgentMessageRouter,
  type ContinuationDispatcher,
} from './agent-message-router.service';
import type { AgentMessageDispatchJournal } from './messaging/agent-message-dispatch-journal.port';
import {
  harness,
  idOf,
  settleEvents,
} from './messaging/__fixtures__/agent-message-harness';

const user = { kind: 'user' } as const;
const parent = { kind: 'parent' } as const;
const REFUSAL = 'An agent controls the desktop, so Ptah refused this.';

function refusal(): Error {
  return Object.assign(new Error(REFUSAL), {
    errorCode: 'DESKTOP_GRANT_ACTIVE',
  });
}

function setup() {
  const h = harness();
  let grantActive = false;
  const release = desktopApprovalGuard.bindGrantActivity(() => grantActive);
  // `markDispatching` waits on this gate, so a spec can act between the
  // moment the flush takes the entry and the moment it journals.
  let gate: Promise<void> = Promise.resolve();
  let heldWriteFailures = 0;
  const journal: AgentMessageDispatchJournal = {
    markDispatching: async (id) => {
      await gate;
      await h.store.markDispatching(id);
    },
    markHeld: (id, turnSeq) => {
      if (heldWriteFailures > 0) {
        heldWriteFailures -= 1;
        return Promise.reject(new Error('storage failed'));
      }
      return h.store.markHeld(id, turnSeq);
    },
  };
  const router = new AgentMessageRouter(h.logger, h.detection, journal);
  return {
    h,
    router,
    setGrant: (active: boolean) => {
      grantActive = active;
    },
    failNextHeldWrites: (count: number) => {
      heldWriteFailures = count;
    },
    holdGate: () => {
      let open!: () => void;
      gate = new Promise<void>((resolve) => (open = resolve));
      return open;
    },
    dispose: release,
  };
}

/** A queued, journaled message and a dispatcher that records each continue. */
async function queued(s: ReturnType<typeof setup>) {
  const id = idOf(
    await s.h.coordinator.send(
      { agentId: s.h.agentId, message: 'later' },
      parent,
    ),
  );
  const continues: string[] = [];
  const behaviours: Array<(messageId: string) => Promise<void>> = [];
  const dispatcher: ContinuationDispatcher = {
    continueConversation: jest.fn(
      async (_agentId: string, _text: string, messageId?: string) => {
        continues.push(messageId ?? '');
        await behaviours.shift()?.(messageId ?? '');
      },
    ),
  };
  return { id, dispatcher, behaviours, continues };
}

describe('a message that a desktop grant held', () => {
  let s: ReturnType<typeof setup>;
  beforeEach(() => {
    s = setup();
  });
  afterEach(() => s.dispose());

  it('is not sent again when a cancel won before the redelivery journaled', async () => {
    const { id, dispatcher, behaviours } = await queued(s);
    // First delivery: the lane accepts it, then refuses the turn it started.
    behaviours.push(async (messageId) => {
      s.router.holdRefusedTurn(s.h.agentId, s.h.tracked, messageId, 1);
    });
    await s.router.flushPending(s.h.agentId, s.h.tracked, dispatcher);
    await settleEvents();
    expect(await s.h.store.get(id)).toMatchObject({ state: 'not-started' });
    expect(s.h.tracked.pendingMessages).toMatchObject([
      { messageId: id, dispatchReserved: false },
    ]);

    // The grant ended; the flush took the entry and waits to journal.
    const open = s.holdGate();
    const second = s.router.flushPending(s.h.agentId, s.h.tracked, dispatcher);
    await settleEvents();
    expect(s.h.tracked.pendingMessages).toHaveLength(0);
    await expect(
      s.h.coordinator.cancel(s.h.agentId, id, user),
    ).resolves.toMatchObject({ state: 'cancelled' });
    open();
    await second;

    expect(dispatcher.continueConversation).toHaveBeenCalledTimes(1);
    expect(await s.h.store.get(id)).toMatchObject({ state: 'cancelled' });
  });

  it('is delivered after a failed hold write once storage recovers', async () => {
    const { id, dispatcher, behaviours } = await queued(s);
    s.failNextHeldWrites(1);
    behaviours.push(async (messageId) => {
      s.router.holdRefusedTurn(s.h.agentId, s.h.tracked, messageId, 1);
    });
    await s.router.flushPending(s.h.agentId, s.h.tracked, dispatcher);
    await settleEvents();

    // The next flush finds the failed write and reports it; the entry stays queued.
    await s.router.flushPending(s.h.agentId, s.h.tracked, dispatcher);
    expect(s.router.messageStatus(s.h.agentId, s.h.tracked, id)).toMatchObject({
      status: 'failed',
      reason: 'storage-unavailable',
    });
    expect(s.h.tracked.pendingMessages).toHaveLength(1);

    // Storage works again: the same entry writes the hold again and goes out.
    await s.router.flushPending(s.h.agentId, s.h.tracked, dispatcher);
    expect(dispatcher.continueConversation).toHaveBeenCalledTimes(2);
    expect(await s.h.store.get(id)).toMatchObject({ state: 'dispatching' });
    expect(s.h.tracked.pendingMessages).toHaveLength(0);
  });

  it('returns the envelope of a refused direct send to not-started before the next dispatch', async () => {
    const { id } = await queued(s);
    // A direct send: the dispatcher journaled it, then the lane's pre-flight refused it.
    s.h.tracked.pendingMessages.splice(0);
    s.h.setInfo({ status: 'completed' });
    await s.h.store.markDispatching(id);
    const dispatcher: ContinuationDispatcher = {
      continueConversation: jest.fn(async () => {
        s.setGrant(true);
        throw refusal();
      }),
    };
    const outcome = await s.router.route(
      s.h.agentId,
      s.h.tracked,
      'later',
      dispatcher,
      'queue',
      id,
    );
    expect(outcome).toMatchObject({ mode: 'queue-next-turn', messageId: id });
    await settleEvents();

    // Nothing else wrote the envelope: the router returned it itself.
    expect(await s.h.store.get(id)).toMatchObject({ state: 'not-started' });
    expect(s.h.tracked.pendingMessages).toMatchObject([
      { messageId: id, dispatchReserved: false },
    ]);
  });

  it('refuses a cancel once the redelivery journaled, and sends it once', async () => {
    const { id, dispatcher, behaviours } = await queued(s);
    behaviours.push(async (messageId) => {
      s.router.holdRefusedTurn(s.h.agentId, s.h.tracked, messageId, 1);
    });
    await s.router.flushPending(s.h.agentId, s.h.tracked, dispatcher);
    await settleEvents();

    // The redelivery is in its pre-flight when the cancel arrives.
    let preflight!: () => void;
    behaviours.push(
      () => new Promise<void>((resolve) => (preflight = resolve)),
    );
    const second = s.router.flushPending(s.h.agentId, s.h.tracked, dispatcher);
    await settleEvents();
    expect(await s.h.store.get(id)).toMatchObject({ state: 'dispatching' });
    await expect(s.h.coordinator.cancel(s.h.agentId, id, user)).rejects.toThrow(
      'no longer cancellable',
    );
    preflight();
    await second;

    expect(dispatcher.continueConversation).toHaveBeenCalledTimes(2);
    expect(await s.h.store.get(id)).not.toMatchObject({ state: 'cancelled' });
  });

  it('returns its envelope to not-started when a grant refuses it in the pre-flight', async () => {
    const { id, dispatcher, behaviours } = await queued(s);
    behaviours.push(async () => {
      s.setGrant(true);
      throw refusal();
    });
    await s.router.flushPending(s.h.agentId, s.h.tracked, dispatcher);
    await settleEvents();

    expect(await s.h.store.get(id)).toMatchObject({ state: 'not-started' });
    expect(s.h.tracked.pendingMessages).toMatchObject([
      { messageId: id, dispatchReserved: false },
    ]);
    // Nothing ran, so the user can still cancel it.
    await expect(
      s.h.coordinator.cancel(s.h.agentId, id, user),
    ).resolves.toMatchObject({ state: 'cancelled' });
    expect(s.h.tracked.pendingMessages).toHaveLength(0);
  });

  it('is redelivered after the grant ends with a fresh journal write', async () => {
    const { id, dispatcher, behaviours } = await queued(s);
    behaviours.push(async () => {
      s.setGrant(true);
      throw refusal();
    });
    await s.router.flushPending(s.h.agentId, s.h.tracked, dispatcher);
    await settleEvents();
    const before = (await s.h.store.get(id))?.attemptCount ?? 0;

    s.setGrant(false);
    await s.router.flushPending(s.h.agentId, s.h.tracked, dispatcher);
    expect(dispatcher.continueConversation).toHaveBeenCalledTimes(2);
    expect(await s.h.store.get(id)).toMatchObject({
      state: 'dispatching',
      attemptCount: before + 1,
    });
  });

  it('is not reset by the hold of an earlier turn once a newer turn started', async () => {
    const { id, dispatcher, behaviours } = await queued(s);
    behaviours.push(async (messageId) => {
      s.router.holdRefusedTurn(s.h.agentId, s.h.tracked, messageId, 1);
    });
    await s.router.flushPending(s.h.agentId, s.h.tracked, dispatcher);
    await s.router.flushPending(s.h.agentId, s.h.tracked, dispatcher);
    await settleEvents();
    // The second attempt journaled after the hold wrote `not-started`.
    expect(await s.h.store.get(id)).toMatchObject({ state: 'dispatching' });
    await s.h.store.transition(
      id,
      { state: 'started', turnSeq: 2, maybeDelivered: true },
      ['dispatching'],
    );
    // A hold of turn 1 finds turn 2 and leaves it alone.
    await s.h.store.markHeld(id, 1);
    expect(await s.h.store.get(id)).toMatchObject({
      state: 'started',
      turnSeq: 2,
    });
  });
});
