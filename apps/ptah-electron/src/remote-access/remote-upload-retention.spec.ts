import type { SdkAdapterTurnFailedEvent } from '@ptah-extension/agent-sdk';
import type { AgentMessageEnvelope } from '@ptah-extension/cli-agent-runtime';
import type {
  TurnStateObservation,
  UploadLivenessProbe,
} from '@ptah-extension/remote-access';
import {
  SessionId,
  type QueuedFollowUpStateChange,
  type TurnStateEvent,
} from '@ptah-extension/shared';
import {
  RemoteUploadRetention,
  type RetentionClaims,
  type RetentionSources,
} from './remote-upload-retention';

/** A bus that counts its live listeners. */
class FakeBus<T> {
  readonly listeners = new Set<(value: T) => void>();
  subscribe(listener: (value: T) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(value: T): void {
    for (const listener of [...this.listeners]) listener(value);
  }
}

type EnvelopeListener = Parameters<RetentionSources['envelopes']['subscribe']>[0];

function harness(options: { queueStates?: boolean; probe?: boolean } = {}) {
  const turnStates = new FakeBus<TurnStateObservation>();
  const queueStates = new FakeBus<QueuedFollowUpStateChange>();
  const turnFailures = new FakeBus<SdkAdapterTurnFailedEvent>();
  const envelopeListeners = new Set<EnvelopeListener>();
  const hasLiveClientMessage = jest.fn(() => false);
  let probe: UploadLivenessProbe | undefined;
  const claims = {
    observeTurnState: jest.fn(),
    observeQueueState: jest.fn(),
    observeTurnFailed: jest.fn(),
    observeEnvelopeTerminal: jest.fn(),
    observeEnvelopeReopened: jest.fn(() => ({ ok: true as const, charged: true })),
    useLivenessProbe: jest.fn((next: UploadLivenessProbe) => {
      probe = next;
      return () => {
        if (probe === next) probe = undefined;
      };
    }),
  } satisfies RetentionClaims;
  const adapter: RetentionSources['adapter'] = {
    ...(options.queueStates === false
      ? {}
      : {
          onQueuedFollowUpState: (listener) => queueStates.subscribe(listener),
        }),
    ...(options.probe === false ? {} : { hasLiveClientMessage }),
  };
  const sources: RetentionSources = {
    broadcaster: { onTurnState: (listener) => turnStates.subscribe(listener) },
    adapter,
    sdkAdapterEvents: {
      onTurnFailed: (listener) => turnFailures.subscribe(listener),
    },
    envelopes: {
      subscribe: (listener) => {
        envelopeListeners.add(listener);
        return () => envelopeListeners.delete(listener);
      },
    },
  };
  return {
    turnStates,
    queueStates,
    turnFailures,
    envelopeListeners,
    hasLiveClientMessage,
    claims,
    sources,
    probe: () => probe,
  };
}

const SESSION = '3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b';

function envelope(state: AgentMessageEnvelope['state']): AgentMessageEnvelope {
  // Only `id` and `state` are read; the rest of the record is irrelevant here.
  return { id: 'env-1', state } as AgentMessageEnvelope;
}

const turnEvent: TurnStateEvent = {
  id: 'evt-1',
  eventType: 'turn_state',
  messageId: 'turn-state-session-1',
  sessionId: 'session-1',
  timestamp: 1000,
  phase: 'idle',
  revision: 2,
  backgroundTasks: [],
  sessionCrons: [],
  terminalReason: null,
};

const failedEvent: SdkAdapterTurnFailedEvent = {
  sessionId: 'session-1',
  cwd: '/work',
  lastAssistantMessage: null,
  error: 'unknown',
  errorDetails: 'boom',
  terminalReason: null,
  timestamp: 1234,
  turnRevision: 3,
  source: 'hook',
};

describe('RemoteUploadRetention', () => {
  it('forwards each turn_state observation to the store unchanged', () => {
    const h = harness();
    new RemoteUploadRetention(h.sources, h.claims);
    const observation: TurnStateObservation = {
      tabId: 'tab-1',
      sessionId: 'session-1',
      event: turnEvent,
    };

    h.turnStates.emit(observation);

    expect(h.claims.observeTurnState).toHaveBeenCalledTimes(1);
    expect(h.claims.observeTurnState.mock.calls[0][0]).toBe(observation);
  });

  it('forwards each queued follow-up state change to the store unchanged', () => {
    const h = harness();
    new RemoteUploadRetention(h.sources, h.claims);
    const change: QueuedFollowUpStateChange = {
      sessionId: SessionId.from('3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b'),
      clientMessageId: 'cm-1',
      state: 'failed',
      reason: 'Session ended',
    };

    h.queueStates.emit(change);

    expect(h.claims.observeQueueState).toHaveBeenCalledTimes(1);
    expect(h.claims.observeQueueState.mock.calls[0][0]).toBe(change);
  });

  it('forwards a turn failure as its session id and timestamp', () => {
    const h = harness();
    new RemoteUploadRetention(h.sources, h.claims);

    h.turnFailures.emit(failedEvent);

    expect(h.claims.observeTurnFailed).toHaveBeenCalledTimes(1);
    expect(h.claims.observeTurnFailed.mock.calls[0][0]).toStrictEqual({
      sessionId: 'session-1',
      timestamp: 1234,
    });
  });

  it('forwards lane envelope terminal and reopen events as id and state', () => {
    const h = harness();
    new RemoteUploadRetention(h.sources, h.claims);
    expect(h.envelopeListeners.size).toBe(1);
    const [listener] = [...h.envelopeListeners];

    listener.terminal?.(envelope('settled'));
    listener.reopened?.(envelope('not-started'));

    expect(h.claims.observeEnvelopeTerminal).toHaveBeenCalledWith({
      id: 'env-1',
      state: 'settled',
    });
    expect(h.claims.observeEnvelopeReopened).toHaveBeenCalledWith({
      id: 'env-1',
      state: 'not-started',
    });
  });

  it('answers the liveness probe from the agent adapter', () => {
    const h = harness();
    new RemoteUploadRetention(h.sources, h.claims);

    const probe = h.probe();
    expect(probe).toBeDefined();
    expect(probe?.(SESSION, 'cm-1')).toBe(false);
    expect(h.hasLiveClientMessage).toHaveBeenCalledWith(SESSION, 'cm-1');
  });

  it('gives no liveness answer without a probe or for a non-session id', () => {
    const h = harness({ probe: false });
    new RemoteUploadRetention(h.sources, h.claims);
    expect(h.probe()?.(SESSION, 'cm-1')).toBeUndefined();

    const withProbe = harness();
    new RemoteUploadRetention(withProbe.sources, withProbe.claims);
    expect(withProbe.probe()?.('tab-1', 'cm-1')).toBeUndefined();
    expect(withProbe.hasLiveClientMessage).not.toHaveBeenCalled();
  });

  it('detaches every subscription and the liveness probe on dispose', () => {
    const h = harness();
    const retention = new RemoteUploadRetention(h.sources, h.claims);
    expect(h.turnStates.listeners.size).toBe(1);
    expect(h.queueStates.listeners.size).toBe(1);
    expect(h.turnFailures.listeners.size).toBe(1);

    retention.dispose();

    expect(h.turnStates.listeners.size).toBe(0);
    expect(h.queueStates.listeners.size).toBe(0);
    expect(h.turnFailures.listeners.size).toBe(0);
    expect(h.envelopeListeners.size).toBe(0);
    expect(h.probe()).toBeUndefined();
    h.turnStates.emit({ tabId: 'tab-1', sessionId: 'session-1', event: turnEvent });
    h.turnFailures.emit(failedEvent);
    expect(h.claims.observeTurnState).not.toHaveBeenCalled();
    expect(h.claims.observeTurnFailed).not.toHaveBeenCalled();
  });

  it('is idempotent on a second dispose', () => {
    const h = harness();
    const retention = new RemoteUploadRetention(h.sources, h.claims);

    retention.dispose();

    expect(() => retention.dispose()).not.toThrow();
    expect(h.turnStates.listeners.size).toBe(0);
  });

  it('tolerates an adapter without queued follow-up states', () => {
    const h = harness({ queueStates: false });
    let retention: RemoteUploadRetention | undefined;

    expect(() => {
      retention = new RemoteUploadRetention(h.sources, h.claims);
    }).not.toThrow();
    expect(h.turnStates.listeners.size).toBe(1);
    expect(h.turnFailures.listeners.size).toBe(1);
    expect(h.probe()).toBeDefined();

    expect(() => retention?.dispose()).not.toThrow();
    expect(h.turnStates.listeners.size).toBe(0);
    expect(h.turnFailures.listeners.size).toBe(0);
    expect(h.probe()).toBeUndefined();
  });
});
