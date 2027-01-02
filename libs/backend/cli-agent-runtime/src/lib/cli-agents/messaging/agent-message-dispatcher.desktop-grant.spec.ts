/**
 * classifyAttemptFailure: a message that the host refuses while an agent
 * controls the desktop never reached the lane, so it fails as refused and
 * is not reported as an unknown outcome.
 */
import type { AgentMessageOutcome } from '@ptah-extension/shared';
import { harness, idOf } from './__fixtures__/agent-message-harness';
import { RpcUserError } from '@ptah-extension/vscode-core';
import { classifyAttemptFailure } from './agent-message-dispatcher';
import type { AgentMessageEnvelope } from './envelope/agent-message-envelope.schema';

const before = { everDispatched: false } as AgentMessageEnvelope;

describe('classifyAttemptFailure during a desktop grant', () => {
  it('fails delivery-refused with nothing delivered', () => {
    const { patch, reason } = classifyAttemptFailure(
      new RpcUserError('refused', 'DESKTOP_GRANT_ACTIVE'),
      before,
    );
    expect(reason).toBe('delivery-refused');
    expect(patch).toMatchObject({
      state: 'failed',
      reason: 'delivery-refused',
      everDispatched: false,
    });
    expect(patch).not.toHaveProperty('maybeDelivered');
  });

  it('keeps outcome-unknown for another RPC user error', () => {
    const { patch } = classifyAttemptFailure(
      new RpcUserError('other', 'REMOTE_FORBIDDEN'),
      before,
    );
    expect(patch).toMatchObject({ state: 'outcome-unknown' });
  });
});

describe('AgentMessageDispatcher after an interrupted turn', () => {
  it.each([true, false])(
    'persists queued interruption metadata (still parked: %s)',
    async (parked) => {
      const h = harness();
      h.setInfo({ status: 'running' });
      const detail =
        'The turn was interrupted; its partial work was discarded. The replacement message is queued.';
      h.sendToAgent.mockImplementationOnce(
        async (
          _agentId: string,
          text: string,
          _delivery?: string,
          messageId?: string,
        ): Promise<AgentMessageOutcome> => {
          if (!messageId) throw new Error('Expected a journaled message');
          if (parked)
            h.tracked.pendingMessages.push({
              messageId,
              text,
              cliSessionId: 'session',
              journaled: true,
            });
          return {
            mode: 'queue-next-turn',
            partialTurnLost: true,
            detail,
            messageId,
          };
        },
      );
      const outcome = await h.coordinator.send(
        {
          agentId: h.agentId,
          message: 'replacement',
          delivery: 'now',
          allowPartialTurnLoss: true,
        },
        { kind: 'parent' },
      );
      expect(outcome).toMatchObject({
        mode: 'queue-next-turn',
        partialTurnLost: true,
        detail,
        receipt: { partialTurnLost: true, lastError: detail },
      });
      expect(await h.store.get(idOf(outcome))).toMatchObject({
        state: parked ? 'not-started' : 'dispatching',
        partialTurnLost: true,
        lastError: detail,
        attemptCount: parked ? 0 : 1,
      });
    },
  );

  it('persists partial turn loss and refusal detail while keeping a full queue retryable', async () => {
    const h = harness();
    h.setInfo({ status: 'running' });
    const detail =
      'The running turn was interrupted and its partial work was discarded. The queue is full; the new message was not delivered.';
    h.sendToAgent.mockResolvedValueOnce({
      mode: 'unsupported',
      reasonCode: 'queue-full',
      partialTurnLost: true,
      detail,
    });
    const outcome = await h.coordinator.send(
      {
        agentId: h.agentId,
        message: 'replacement',
        delivery: 'now',
        allowPartialTurnLoss: true,
      },
      { kind: 'parent' },
    );
    expect(h.sendToAgent).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({
      mode: 'unsupported',
      reasonCode: 'queue-full',
      partialTurnLost: true,
      detail,
      receipt: {
        state: 'blocked-retryable',
        partialTurnLost: true,
        lastError: detail,
      },
    });
    expect(await h.store.get(idOf(outcome))).toMatchObject({
      state: 'blocked-retryable',
      reason: 'queue-full',
      partialTurnLost: true,
      lastError: detail,
      everDispatched: false,
    });
  });
});
