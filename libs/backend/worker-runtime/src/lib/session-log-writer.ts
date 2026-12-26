import type {
  EventFrame,
  Record2,
  SessionEventType,
} from '@ptah-extension/worker-protocol';
import { SessionEventLog } from './session-event-log';
import { SessionFanOut } from './fan-out';

export class SessionLogFailedError extends Error {
  readonly code = 'SESSION_LOG_FAILED' as const;
  constructor() {
    super(
      'The session event log failed. Restart the worker before continuing.',
    );
    this.name = 'SessionLogFailedError';
  }
}

type PendingItem =
  | {
      kind: 'append';
      append: () => Promise<EventFrame>;
      canonical: boolean;
      after?: () => void;
      resolve: (frame: EventFrame) => void;
      reject: (error: Error) => void;
    }
  | {
      kind: 'sync';
      resolve: () => void;
      reject: (error: Error) => void;
    };

export interface SessionLogWriterOptions {
  /** Called once, on the first append failure; implementation aborts the active turn. */
  onAppendFailed: (sessionId: string, error: unknown) => void;
  /** Test seam for a slow or failed append; production uses log.append. */
  append?: (type: SessionEventType, payload: unknown) => Promise<EventFrame>;
  now?: () => number;
}

/** The sole producer of live evt frames. A frame is published after append resolves. */
export class SessionLogWriter {
  private readonly queue: PendingItem[] = [];
  private lastSync = -Infinity;
  private turnOpen = false;
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private draining = false;
  private failed = false;
  private closed = false;
  private closing: Promise<void> | undefined;
  constructor(
    readonly log: SessionEventLog,
    /** Subscribers attach here; only this writer publishes to it. */
    readonly fanOut: SessionFanOut,
    private readonly options: SessionLogWriterOptions,
  ) {}

  get head(): number {
    return this.log.head;
  }
  get latestMark() {
    return this.log.latestMark;
  }
  get degraded(): boolean {
    return this.failed;
  }

  enqueue(type: SessionEventType, payload: unknown): Promise<EventFrame> {
    let deferred = false;
    return this.schedule(
      () => {
        const now = this.options.now?.() ?? Date.now();
        const boundary =
          type === 'worker:turn.begin' ||
          type === 'worker:turn.end' ||
          type === 'worker:turn.interrupted';
        if (type === 'worker:turn.begin') this.turnOpen = true;
        else if (
          type === 'worker:turn.end' ||
          type === 'worker:turn.interrupted'
        )
          this.turnOpen = false;
        deferred = this.turnOpen && !boundary && now - this.lastSync < 1000;
        if (!deferred) {
          this.lastSync = now;
          this.clearFlushTimer();
        }
        return this.options.append
          ? this.options.append(type, payload)
          : this.log.append(type, payload, deferred);
      },
      false,
      () => {
        if (deferred) this.armFlushTimer();
      },
    );
  }

  enqueue2(record: Record2): Promise<EventFrame> {
    return this.schedule(() => {
      this.lastSync = this.options.now?.() ?? Date.now();
      this.clearFlushTimer();
      return this.log.append2(record);
    }, true);
  }

  sync(): Promise<void> {
    if (this.failed) return Promise.reject(new SessionLogFailedError());
    if (this.closed)
      return Promise.reject(new Error('Session log writer is closed'));
    return this.enqueueSync();
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    this.clearFlushTimer();
    this.closing = (async () => {
      try {
        if (!this.failed) await this.enqueueSync();
      } finally {
        await this.log.close();
      }
    })();
    return this.closing;
  }

  private enqueueSync(): Promise<void> {
    if (this.failed) return Promise.reject(new SessionLogFailedError());
    return new Promise<void>((resolve, reject) => {
      this.queue.push({ kind: 'sync', resolve, reject });
      void this.drain();
    });
  }

  private armFlushTimer(): void {
    if (this.flushTimer || this.closed || this.failed) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      if (this.closed || this.failed) return;
      // degradation-audit: reported - a failed timer sync degrades the writer
      // via fail(), invoking onAppendFailed and notifying subscribers.
      void this.sync().catch(() => undefined);
    }, 1000);
    this.flushTimer.unref?.();
  }

  private clearFlushTimer(): void {
    if (!this.flushTimer) return;
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
  }

  private schedule(
    append: () => Promise<EventFrame>,
    canonical: boolean,
    after?: () => void,
  ): Promise<EventFrame> {
    if (this.failed) return Promise.reject(new SessionLogFailedError());
    if (this.closed)
      return Promise.reject(new Error('Session log writer is closed'));
    if (this.queue.length >= 10_000) {
      this.fail(new Error('Session capture queue overflow'));
      return Promise.reject(new SessionLogFailedError());
    }
    return new Promise<EventFrame>((resolve, reject) => {
      this.queue.push({
        kind: 'append',
        append,
        canonical,
        after,
        resolve,
        reject,
      });
      void this.drain();
    });
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (!this.failed && this.queue.length > 0) {
        const item = this.queue.shift();
        if (!item) break;
        try {
          if (item.kind === 'sync') {
            this.clearFlushTimer();
            await this.log.sync();
            if (this.failed) {
              item.reject(new SessionLogFailedError());
              break;
            }
            this.lastSync = this.options.now?.() ?? Date.now();
            item.resolve();
            continue;
          }
          const previous = this.log.canonicalHead;
          const frame = await item.append();
          // An overflow can fail the writer while this write is in flight.
          if (this.failed) {
            item.reject(new SessionLogFailedError());
            break;
          }
          const { canonical, legacy, visible } = this.log.projection();
          if (
            canonical.afterSeq !== previous + 1 ||
            frame.seq !== (item.canonical ? canonical : legacy).afterSeq
          )
            throw new Error('Append did not advance log head');
          if (visible)
            this.fanOut.publish(
              item.canonical ? this.log.replay(legacy.afterSeq - 1)[0] : frame,
            );
          this.fanOut.publishCanonical(() =>
            item.canonical ? frame : this.log.replayCanonical(previous)[0],
          );
          item.after?.();
          item.resolve(frame);
        } catch (error) {
          item.reject(new SessionLogFailedError());
          this.fail(error);
        }
      }
    } finally {
      this.draining = false;
    }
  }

  private fail(error: unknown): void {
    if (this.failed) return;
    this.failed = true;
    this.clearFlushTimer();
    for (const item of this.queue.splice(0))
      item.reject(new SessionLogFailedError());
    try {
      this.options.onAppendFailed(this.log.sessionId, error);
    } finally {
      this.fanOut.degraded(this.log.sessionId);
    }
  }
}
