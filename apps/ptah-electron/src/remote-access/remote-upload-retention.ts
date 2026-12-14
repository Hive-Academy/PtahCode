/**
 * Feeds the remote upload store the turn, queue and failure signals that
 * retire message claims (R7, T3-T5), and installs the follow-up receipt
 * lookup its backstop reads. Each forward is a single store call with the
 * source's payload unchanged; only the turn-failed event is narrowed to the
 * two fields the store reads.
 */

import type { SdkAdapterEvents } from '@ptah-extension/agent-sdk';
import type {
  RemoteUploadClaims,
  TurnStateObservation,
  UploadReceiptLookup,
} from '@ptah-extension/remote-access';
import type { FollowUpQueueOperations } from '@ptah-extension/shared';

/** The store's retention inputs; the claim side belongs to the gateway. */
export type RetentionClaims = Pick<
  RemoteUploadClaims,
  | 'observeTurnState'
  | 'observeQueueState'
  | 'observeTurnFailed'
  | 'useReceiptLookup'
>;

export interface RetentionSources {
  /** `ChatStreamBroadcaster`: every `turn_state` event, hidden tabs included. */
  broadcaster: {
    onTurnState(listener: (observation: TurnStateObservation) => void): () => void;
  };
  /** `TOKENS.AGENT_ADAPTER`; the queue subscription is optional on adapters. */
  adapter: Pick<FollowUpQueueOperations, 'onQueuedFollowUpState'>;
  sdkAdapterEvents: Pick<SdkAdapterEvents, 'onTurnFailed'>;
  /** `ChatFollowUpQueueService`, the singleton the chat pipeline writes. */
  followUpQueue: { receipt: UploadReceiptLookup };
}

export class RemoteUploadRetention {
  private readonly subscriptions: Array<() => void> = [];

  constructor(sources: RetentionSources, claims: RetentionClaims) {
    const { broadcaster, adapter, sdkAdapterEvents, followUpQueue } = sources;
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
      claims.useReceiptLookup((sessionId, tabId, clientMessageId) =>
        followUpQueue.receipt(sessionId, tabId, clientMessageId),
      ),
    );
  }

  /** Detach every subscription and the receipt lookup. Idempotent. */
  dispose(): void {
    while (this.subscriptions.length > 0) {
      const off = this.subscriptions.pop();
      if (off) {
        off();
      }
    }
  }
}
