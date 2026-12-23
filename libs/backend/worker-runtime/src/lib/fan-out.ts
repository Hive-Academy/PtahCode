import type { FlatStreamEventUnion } from '@ptah-extension/shared';
import type {
  ControlFrame,
  EventFrame,
  BaselineRecord,
} from '@ptah-extension/worker-protocol';

export type FitLegacy = (
  events: readonly FlatStreamEventUnion[],
  encodedBytes: (items: readonly FlatStreamEventUnion[]) => number,
) => readonly FlatStreamEventUnion[];

function fitBaseline(frame: EventFrame, fit: FitLegacy): EventFrame {
  const payload = structuredClone(frame.payload as BaselineRecord);
  const withEvents = (events: readonly FlatStreamEventUnion[]) => ({
    ...frame,
    payload: { ...payload, events },
  });
  return withEvents(
    fit(payload.events, (items) =>
      Buffer.byteLength(JSON.stringify(withEvents(items))),
    ),
  );
}

export type SessionSubscriber = (frame: EventFrame | ControlFrame) => void;

interface SubscriberState {
  canonical: boolean;
  fit?: FitLegacy;
  send: SessionSubscriber;
  replayTo: number;
  replaying: boolean;
  buffered: EventFrame[];
}

/** Live frames wait behind an attach's fixed replay boundary. */
export class SessionFanOut {
  private readonly subscribers = new Set<SubscriberState>();

  subscribe(send: SessionSubscriber, replayTo: number, fit?: FitLegacy) {
    return this.register(send, replayTo, false, fit);
  }
  subscribeCanonical(send: SessionSubscriber, replayTo: number) {
    return this.register(send, replayTo, true);
  }

  private register(
    send: SessionSubscriber,
    replayTo: number,
    canonical: boolean,
    fit?: FitLegacy,
  ): { finishReplay: () => void; unsubscribe: () => void } {
    const state: SubscriberState = {
      send,
      canonical,
      fit,
      replayTo,
      replaying: true,
      buffered: [],
    };
    this.subscribers.add(state);
    return {
      finishReplay: () => {
        if (!this.subscribers.has(state)) return;
        state.replaying = false;
        for (const frame of state.buffered) this.send(state, frame);
        state.buffered.length = 0;
      },
      unsubscribe: () => {
        this.subscribers.delete(state);
      },
    };
  }

  publishCanonical(read: () => EventFrame): void {
    for (const state of this.subscribers) {
      if (state.canonical) {
        this.dispatch(read(), true);
        return;
      }
    }
  }

  publish(frame: EventFrame): void {
    this.dispatch(frame, false);
  }

  private dispatch(frame: EventFrame, canonical: boolean): void {
    for (const state of this.subscribers) {
      if (canonical !== state.canonical || frame.seq <= state.replayTo)
        continue;
      if (state.replaying) state.buffered.push(frame);
      else this.send(state, frame);
    }
  }

  degraded(sessionId: string): void {
    const frame: ControlFrame = {
      v: 1,
      kind: 'ctl',
      type: 'session-state',
      payload: { sessionId, degraded: 'log-write-failed' },
    };
    for (const state of this.subscribers) this.send(state, frame);
  }

  private send(state: SubscriberState, frame: EventFrame | ControlFrame): void {
    try {
      state.send(
        state.fit && frame.kind === 'evt' && frame.type === 'worker:baseline'
          ? fitBaseline(frame, state.fit)
          : frame,
      );
    } catch {
      this.subscribers.delete(state);
    }
  }
}
