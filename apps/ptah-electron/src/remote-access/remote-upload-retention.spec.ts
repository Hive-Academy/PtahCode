import type { SdkAdapterTurnFailedEvent } from '@ptah-extension/agent-sdk';
import type {
  TurnStateObservation,
  UploadReceiptLookup,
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

function harness(options: { queueStates?: boolean } = {}) {
  const turnStates = new FakeBus<TurnStateObservation>();
  const queueStates = new FakeBus<QueuedFollowUpStateChange>();
  const turnFailures = new FakeBus<SdkAdapterTurnFailedEvent>();
  const receipt = jest.fn<ReturnType<UploadReceiptLookup>, Parameters<UploadReceiptLookup>>(
    () => 'queued',
  );
  let lookup: UploadReceiptLookup | undefined;
  const claims = {
    observeTurnState: jest.fn(),
    observeQueueState: jest.fn(),
    observeTurnFailed: jest.fn(),
    useReceiptLookup: jest.fn((next: UploadReceiptLookup) => {
      lookup = next;
      return () => {
        if (lookup === next) lookup = undefined;
      };
    }),
  } satisfies RetentionClaims;
  const adapter: RetentionSources['adapter'] =
    options.queueStates === false
      ? {}
      : { onQueuedFollowUpState: (listener) => queueStates.subscribe(listener) };
  const sources: RetentionSources = {
    broadcaster: { onTurnState: (listener) => turnStates.subscribe(listener) },
    adapter,
    sdkAdapterEvents: {
      onTurnFailed: (listener) => turnFailures.subscribe(listener),
    },
    followUpQueue: { receipt },
  };
  return {
    turnStates,
    queueStates,
    turnFailures,
    receipt,
    claims,
    sources,
    lookup: () => lookup,
  };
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

  it('answers the store backstop from the follow-up queue receipts', () => {
    const h = harness();
    new RemoteUploadRetention(h.sources, h.claims);

    const lookup = h.lookup();
    expect(lookup).toBeDefined();
    expect(lookup?.('session-1', 'tab-1', 'cm-1')).toBe('queued');
    expect(h.receipt).toHaveBeenCalledWith('session-1', 'tab-1', 'cm-1');
  });

  it('detaches every subscription and the receipt lookup on dispose', () => {
    const h = harness();
    const retention = new RemoteUploadRetention(h.sources, h.claims);
    expect(h.turnStates.listeners.size).toBe(1);
    expect(h.queueStates.listeners.size).toBe(1);
    expect(h.turnFailures.listeners.size).toBe(1);

    retention.dispose();

    expect(h.turnStates.listeners.size).toBe(0);
    expect(h.queueStates.listeners.size).toBe(0);
    expect(h.turnFailures.listeners.size).toBe(0);
    expect(h.lookup()).toBeUndefined();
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
    expect(h.lookup()).toBeDefined();

    expect(() => retention?.dispose()).not.toThrow();
    expect(h.turnStates.listeners.size).toBe(0);
    expect(h.turnFailures.listeners.size).toBe(0);
    expect(h.lookup()).toBeUndefined();
  });
});
