/**
 * Feeds the remote upload store the turn, queue, failure and lane-envelope
 * signals that retire message claims (R7, retention addendum T3, T4, T6 and
 * L1 to L3), and installs the liveness probe that T6 and the backstop ask.
 * Each forward is a single store call; the turn-failed event and an envelope
 * are narrowed to the fields the store reads.
 */

import { lstat } from 'fs/promises';
import { isAbsolute, relative, resolve } from 'path';
import type { SdkAdapterEvents } from '@ptah-extension/agent-sdk';
import type {
  AgentMessageCoordinator,
  AgentMessageEnvelope,
  AgentMessageEnvelopeStore,
} from '@ptah-extension/cli-agent-runtime';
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
  | 'root'
  | 'observeTurnState'
  | 'observeQueueState'
  | 'observeTurnFailed'
  | 'observeEnvelopeTerminal'
  | 'observeEnvelopeReopened'
  | 'useLivenessProbe'
  | 'resolveUploadPath'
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
  /**
   * `CLI_AGENT_RUNTIME_TOKENS.AGENT_MESSAGE_COORDINATOR`: fails a Retry whose
   * remote files lost their claim, and runs the on-disk check before every
   * Retry and scheduled delivery.
   */
  lanes: Pick<AgentMessageCoordinator, 'withdrawHeldFiles' | 'useHeldFilesCheck'>;
  /**
   * `CHAT_TOKENS.PTAH_CLI`: sessions whose sends carry no client message id,
   * keyed or a Ptah CLI tab's resolved SDK session.
   */
  ptahCliSessions: { isPtahCliSession(sessionId: string): boolean };
}

/**
 * `undefined` (no answer) when the adapter has no probe, the id is not a
 * session id, or the session is a Ptah CLI one (keyed, or a CLI tab's resolved
 * SDK session); the store treats that as live,
 * so only its ceiling collects. A Ptah CLI continue reaches the SDK adapter
 * with no client message id, so that adapter's `false` would be about an id
 * it was never told, not proof the consumer is gone.
 */
function livenessProbe(
  adapter: RetentionSources['adapter'],
  ptahCliSessions: RetentionSources['ptahCliSessions'],
): UploadLivenessProbe {
  return (sessionId, clientMessageId) =>
    SessionId.validate(sessionId) && !ptahCliSessions.isPtahCliSession(sessionId)
      ? adapter.hasLiveClientMessage?.(sessionId, clientMessageId)
      : undefined;
}

/** Whether `file` lies under the uploads root. */
function underRoot(file: string, root: string): boolean {
  const rel = relative(root, resolve(file));
  return rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel);
}

/** Whether the envelope's held turn names a file under the uploads root. */
function namesRemoteUpload(envelope: AgentMessageEnvelope, root: string): boolean {
  return (envelope.turn?.files ?? []).some((file) => underRoot(file, root));
}

/** Every upload the turn names is still a regular file; other paths are not ours. */
async function remoteUploadsPresent(
  files: readonly string[],
  claims: Pick<RetentionClaims, 'root' | 'resolveUploadPath'>,
): Promise<boolean> {
  for (const file of files) {
    if (!underRoot(file, claims.root)) continue;
    try {
      // The ancestor/leaf symlink check closes a device directory swapped
      // for a symlink to a same-named file elsewhere (E); a swap after this
      // call still reaches the later lstat, same as any other TOCTOU window
      // in this design (Node has no openat).
      const real = await claims.resolveUploadPath(file);
      if (!(await lstat(real)).isFile()) return false;
    } catch {
      // degradation-audit: reported - ENOENT after a restart wipe or sweep, a refused ancestor symlink, or unreadable: the Retry fails attachments-unavailable with its text kept.
      return false;
    }
  }
  return true;
}

export class RemoteUploadRetention {
  private readonly subscriptions: Array<() => void> = [];

  constructor(sources: RetentionSources, claims: RetentionClaims) {
    const { broadcaster, adapter, sdkAdapterEvents, envelopes, lanes } =
      sources;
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
        // Charged or kept retained: the store already applied it. Gone: no
        // claim holds the envelope's files. That is also true of a desktop
        // lane, so only a turn naming an uploaded file proves an eviction;
        // that Retry then fails `attachments-unavailable` (option A).
        reopened: (envelope) => {
          const result = claims.observeEnvelopeReopened({
            id: envelope.id,
            state: envelope.state,
          });
          if (!result.ok && namesRemoteUpload(envelope, claims.root))
            lanes.withdrawHeldFiles(envelope.id);
        },
      }),
    );
    this.subscriptions.push(
      claims.useLivenessProbe(livenessProbe(adapter, sources.ptahCliSessions)),
    );
    // A non-terminal envelope never reopens, so its Retry skips the claim
    // check above; the files themselves can still be gone after a restart
    // wipe or a sweep (recheck E).
    this.subscriptions.push(
      lanes.useHeldFilesCheck((files) => remoteUploadsPresent(files, claims)),
    );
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
