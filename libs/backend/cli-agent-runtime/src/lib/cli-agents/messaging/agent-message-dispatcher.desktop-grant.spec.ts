/**
 * classifyAttemptFailure: a message that the host refuses while an agent
 * controls the desktop never reached the lane, so it fails as refused and
 * is not reported as an unknown outcome.
 */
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
