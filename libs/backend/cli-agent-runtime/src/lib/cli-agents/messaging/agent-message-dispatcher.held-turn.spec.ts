/**
 * A turn that a desktop grant held is never recorded as started or completed:
 * the message waits in the queue and a later delivery starts it.
 */
import type { AgentMessageOutcome } from '@ptah-extension/shared';
import {
  harness,
  idOf,
  settleEvents,
} from './__fixtures__/agent-message-harness';

const anonymousParent = { kind: 'parent' } as const;

describe('AgentMessageDispatcher with a turn that a grant held', () => {
  /** The router accepted a direct send, then the grant refused its turn. */
  function heldDirectSend() {
    const h = harness();
    const held = new Set<string>();
    h.manager.isTurnHeld = (_agentId: string, messageId: string) =>
      held.has(messageId);
    h.setInfo({ status: 'completed' });
    h.sendToAgent.mockImplementationOnce(
      async (
        _id: string,
        text: string,
        _delivery?: string,
        messageId?: string,
      ): Promise<AgentMessageOutcome> => {
        if (!messageId) throw new Error('a direct send carries an id');
        // The refusal came back before the dispatcher wrote `started`: the
        // message is queued again and the lane record is as before the turn.
        held.add(messageId);
        h.tracked.pendingMessages.unshift({
          messageId,
          cliSessionId: 'session',
          text,
          journaled: true,
        });
        return {
          mode: 'start-turn',
          messageId,
          detail: 'this message starts a NEW turn on the same conversation',
        };
      },
    );
    return h;
  }

  it('leaves a direct send queued, not started and not completed', async () => {
    const h = heldDirectSend();
    const outcome = await h.coordinator.send(
      { agentId: h.agentId, message: 'direct' },
      anonymousParent,
    );
    await settleEvents();
    const id = idOf(outcome);
    expect(await h.store.get(id)).toMatchObject({ state: 'not-started' });
    expect(outcome.receipt).toMatchObject({ state: 'accepted' });
    expect(h.tracked.pendingMessages).toHaveLength(1);
    // The router said a new turn started; the held message says it is queued.
    expect(outcome.mode).toBe('queue-next-turn');
    expect(outcome.detail).toContain('Queued: an agent controls the desktop');
    expect(outcome.detail).not.toContain('NEW turn');
  });

  it('undoes the attempt of a direct send that the router already returned to not-started', async () => {
    const h = harness();
    h.setInfo({ status: 'completed' });
    h.sendToAgent.mockImplementationOnce(
      async (
        _id: string,
        text: string,
        _delivery?: string,
        messageId?: string,
      ): Promise<AgentMessageOutcome> => {
        if (!messageId) throw new Error('a direct send carries an id');
        // What the router does when a grant refuses the pre-flight: the
        // envelope goes back to `not-started` and the entry is queued.
        await h.store.markHeld(messageId);
        h.tracked.pendingMessages.unshift({
          messageId,
          cliSessionId: 'session',
          text,
          journaled: true,
        });
        return {
          mode: 'queue-next-turn',
          messageId,
          detail: 'Message is pending.',
        };
      },
    );
    const outcome = await h.coordinator.send(
      { agentId: h.agentId, message: 'direct' },
      anonymousParent,
    );
    await settleEvents();

    expect(await h.store.get(idOf(outcome))).toMatchObject({
      state: 'not-started',
      mode: 'queue-next-turn',
      everDispatched: false,
      attemptCount: 0,
    });
  });

  it('keeps the interrupt statement in the detail of a held interrupt-resume', async () => {
    const h = harness();
    const held = new Set<string>();
    h.manager.isTurnHeld = (_agentId: string, messageId: string) =>
      held.has(messageId);
    h.setInfo({ status: 'running' });
    h.sendToAgent.mockImplementationOnce(
      async (
        _id: string,
        text: string,
        _delivery?: string,
        messageId?: string,
      ): Promise<AgentMessageOutcome> => {
        if (!messageId) throw new Error('a direct send carries an id');
        held.add(messageId);
        h.tracked.pendingMessages.unshift({
          messageId,
          cliSessionId: 'session',
          text,
          journaled: true,
        });
        return {
          mode: 'interrupt-resume',
          messageId,
          detail: "The aborted turn's partial work is DISCARDED.",
        };
      },
    );
    const outcome = await h.coordinator.send(
      { agentId: h.agentId, message: 'now', delivery: 'now' },
      anonymousParent,
    );
    expect(outcome.mode).toBe('queue-next-turn');
    expect(outcome.detail).toContain('Queued: an agent controls the desktop');
    expect(outcome.detail).toContain('DISCARDED');
    // The running turn was interrupted: its partial work is lost.
    expect(outcome.partialTurnLost).toBe(true);
    expect(outcome.receipt).toMatchObject({ partialTurnLost: true });
    expect(await h.store.get(idOf(outcome))).toMatchObject({
      state: 'not-started',
      partialTurnLost: true,
      lastError: expect.stringContaining('DISCARDED'),
    });
  });

  it('records a turn as started when it was not held', async () => {
    const h = harness();
    h.manager.isTurnHeld = () => false;
    h.setInfo({ status: 'running' });
    h.sendToAgent.mockResolvedValueOnce({ mode: 'start-turn' });
    const outcome = await h.coordinator.send(
      { agentId: h.agentId, message: 'direct' },
      anonymousParent,
    );
    expect(outcome.receipt).toMatchObject({ state: 'started' });
  });
});
