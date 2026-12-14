/**
 * Feeds the remote upload store the turn, queue, failure and lane-envelope
 * signals that retire message claims (R7, retention addendum T3, T4, T6 and
 * L1 to L3), and installs the liveness probe that T6 and the backstop ask.
 * Each forward is a single store call; the turn-failed event and an envelope
 * are narrowed to the fields the store reads.
 */

import type { SdkAdapterEvents } from '@ptah-extension/agent-sdk';
import type { AgentMessageEnvelopeStore } from '@ptah-extension/cli-agent-runtime';
import type {
  RemoteUploadClaims,
  TurnStateObservation,
  UploadLivenessProbe,
} from '@ptah-extension/remote-access';
import {
  SessionId,
  type ClientMessageLivenessProbe,
  type FollowUpQueueOperations,
} from '@ptah-extension/shared';

/** The store's retention inputs; the claim side belongs to the gateway. */
export type RetentionClaims = Pick<
  RemoteUploadClaims,
  | 'observeTurnState'
  | 'observeQueueState'
  | 'observeTurnFailed'
  | 'observeEnvelopeTerminal'
  | 'observeEnvelopeReopened'
  | 'useLivenessProbe'
>;

export interface RetentionSources {
  /** `ChatStreamBroadcaster`: every `turn_state` event, hidden tabs included. */
  broadcaster: {
    onTurnState(listener: (observation: TurnStateObservation) => void): () => void;
  };
  /** `TOKENS.AGENT_ADAPTER`; the queue subscription and the probe are optional on adapters. */
  adapter: Pick<FollowUpQueueOperations, 'onQueuedFollowUpState'> &
    Pick<ClientMessageLivenessProbe, 'hasLiveClientMessage'>;
  sdkAdapterEvents: Pick<SdkAdapterEvents, 'onTurnFailed'>;
  /** `CLI_AGENT_RUNTIME_TOKENS.AGENT_MESSAGE_ENVELOPE_STORE`: lane envelope terminal and reopen events. */
  envelopes: Pick<AgentMessageEnvelopeStore, 'subscribe'>;
}

/**
 * `undefined` (no answer) when the adapter has no probe or the id is not a
 * session id; the store treats that as live, so only its ceiling collects.
 */
function livenessProbe(
  adapter: RetentionSources['adapter'],
): UploadLivenessProbe {
  return (sessionId, clientMessageId) =>
    SessionId.validate(sessionId)
      ? adapter.hasLiveClientMessage?.(sessionId, clientMessageId)
      : undefined;
}

export class RemoteUploadRetention {
  private readonly subscriptions: Array<() => void> = [];

  constructor(sources: RetentionSources, claims: RetentionClaims) {
    const { broadcaster, adapter, sdkAdapterEvents, envelopes } = sources;
    this.subscriptions.push(
      broadcaster.onTurnState((observation) =>
        claims.observeTurnState(observation),
      ),
    );
    // An adapter without queued follow-ups never reports queue states, so
    // there is nothing to subscribe to and nothing to detach.
    const offQueueState = adapter.onQueuedFollowUpState?.((change) =>
      claims.observeQueueState(change),
    );
    if (offQueueState) this.subscriptions.push(offQueueState);
    this.subscriptions.push(
      sdkAdapterEvents.onTurnFailed((event) =>
        claims.observeTurnFailed({
          sessionId: event.sessionId,
          timestamp: event.timestamp,
        }),
      ),
    );
    this.subscriptions.push(
      envelopes.subscribe({
        terminal: (envelope) =>
          claims.observeEnvelopeTerminal({
            id: envelope.id,
            state: envelope.state,
          }),
        // The reopen result (charged, kept retained, or gone) changes nothing
        // here: the store already applied it to the claim.
        reopened: (envelope) => {
          claims.observeEnvelopeReopened({
            id: envelope.id,
            state: envelope.state,
          });
        },
      }),
    );
    this.subscriptions.push(claims.useLivenessProbe(livenessProbe(adapter)));
  }

  /** Detach every subscription and the liveness probe. Idempotent. */
  dispose(): void {
    while (this.subscriptions.length > 0) {
      const off = this.subscriptions.pop();
      if (off) {
        off();
      }
    }
  }
}
