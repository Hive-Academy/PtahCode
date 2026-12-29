import { randomUUID } from 'node:crypto';
import {
  HistoryLimits,
  EventFrame2Schema,
  BaselineRecordSchema,
  HistoryPagesSchema,
  HistoryErrorSchema,
  IdSchema,
  type HistoryHead,
  type HistoryPage,
  type HistoryError,
  type Session,
  type Attach,
  type WireAttach,
  type EventFrame,
  type Failure,
  isWorkerErrorCode,
  REMOTE_METHODS,
  WORKER_METHOD_SCHEMAS,
  workerError,
  type RemoteMethod,
  type WorkerGrant,
  type WorkerError,
} from '@ptah-extension/worker-protocol';
import type { WorkerResource } from './worker-authorizer';
import { WorkerAuthorizer } from './worker-authorizer';

type MethodRow = {
  readonly method: RemoteMethod;
  readonly params: (typeof WORKER_METHOD_SCHEMAS)[RemoteMethod]['params'];
  readonly result: (typeof WORKER_METHOD_SCHEMAS)[RemoteMethod]['result'];
  readonly resources: (
    params: Record<string, unknown>,
  ) => readonly WorkerResource[];
  readonly handler: RemoteMethod;
};
const machine = (): readonly WorkerResource[] => [{ kind: 'machine' }];
const token = (): readonly WorkerResource[] => [{ kind: 'token' }];
const workspace = (
  params: Record<string, unknown>,
): readonly WorkerResource[] => [
  { kind: 'workspace', workspaceId: String(params.workspaceId) },
];
const session = (
  params: Record<string, unknown>,
): readonly WorkerResource[] => [
  { kind: 'session', sessionId: String(params.sessionId) },
];
function row<M extends RemoteMethod>(
  method: M,
  resources: MethodRow['resources'],
): MethodRow {
  return {
    method,
    ...WORKER_METHOD_SCHEMAS[method],
    resources,
    handler: method,
  };
}
/** The single source of truth for the remote callable surface. */
export const WORKER_METHODS = {
  'machine.info': row('machine.info', machine),
  'workspaces.list': row('workspaces.list', machine),
  'sessions.list': row('sessions.list', workspace),
  'session.attach': row('session.attach', session),
  'session.detach': row('session.detach', session),
  'session.start': row('session.start', workspace),
  'session.continue': row('session.continue', session),
  'session.stop': row('session.stop', session),
  'permission.respond': row('permission.respond', session),
  'token.revokeSelf': row('token.revokeSelf', token),
} as const satisfies Record<RemoteMethod, MethodRow>;

export type WorkerMethodHandler = (
  params: unknown,
  grant: WorkerGrant,
) => Promise<unknown>;
export type WorkerHandlers = Readonly<
  Record<RemoteMethod, WorkerMethodHandler>
>;
export type WorkerDispatchResult =
  { ok: true; value: unknown } | { ok: false; error: WorkerError };

/** Parse, authorize, invoke, validate. No handler can run before the grant check. */
export async function dispatchWorkerMethod(
  method: string,
  params: unknown,
  grant: WorkerGrant,
  authorizer: WorkerAuthorizer,
  handlers: WorkerHandlers,
): Promise<WorkerDispatchResult> {
  if (!Object.hasOwn(WORKER_METHODS, method))
    return { ok: false, error: workerError('INVALID_PARAMS') };
  const name = method as RemoteMethod;
  const row = WORKER_METHODS[name];
  const parsed = row.params.safeParse(params);
  if (!parsed.success)
    return { ok: false, error: workerError('INVALID_PARAMS') };
  const denied = await authorizer.check(
    grant,
    row.resources(parsed.data as Record<string, unknown>),
  );
  if (denied) return { ok: false, error: denied };
  try {
    const value = await handlers[row.handler](parsed.data, grant);
    const result = row.result.safeParse(value);
    if (!result.success) return { ok: false, error: workerError('INTERNAL') };
    return { ok: true, value: result.data };
  } catch (error) {
    // A typed refusal (TURN_IN_FLIGHT, WORKER_BUSY, ALREADY_ANSWERED, ...)
    // keeps its code and fixed copy; anything else stays INTERNAL.
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? error.code
        : undefined;
    return {
      ok: false,
      error: workerError(isWorkerErrorCode(code) ? code : 'INTERNAL'),
    };
  }
}

// Compile-time parity and a runtime drift spec guard changes to the protocol list.
export const WORKER_REMOTE_METHOD_NAMES: readonly RemoteMethod[] =
  REMOTE_METHODS;

export class ProfileFailure extends Error {
  constructor(readonly code: Failure['code']) {
    super(code);
  }
}

type Events = HistoryPage['events'];
export type SendHistory = (head: HistoryHead, events: Events) => Promise<void>;
type Snapshot = Extract<Attach, { mode: 'snapshot' }>;
type SnapshotHead = Extract<HistoryHead, { source: 'snapshot' }>;
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const freshId = () => IdSchema.parse(randomUUID());

/** Account for the actual envelope, including the decimal width of pages and index. */
function splitHistory(head: HistoryHead, events: Events): HistoryPage[] {
  const sizes: number[] = [];
  let eventBytes = 0;
  for (const event of events) {
    const size = bytes(event);
    eventBytes += size;
    if (
      size > HistoryLimits.frameBytes ||
      eventBytes > HistoryLimits.totalBytes
    )
      throw new ProfileFailure('HISTORY_TOO_LARGE');
    sizes.push(size);
  }
  let count = 1;
  for (;;) {
    const pages: HistoryPage[] = [];
    let start = 0;
    let total = 0;
    do {
      const page: HistoryPage = {
        ...head,
        v: 1,
        kind: 'history',
        index: pages.length,
        pages: count,
        events: [],
      };
      let size = bytes(page);
      let end = start;
      while (end < events.length) {
        const next = size + sizes[end] + (end === start ? 0 : 1);
        if (next > HistoryLimits.frameBytes) break;
        size = next;
        end++;
      }
      total += size;
      if (
        (end === start && events.length > 0) ||
        total > HistoryLimits.totalBytes ||
        pages.length >= HistoryLimits.pages
      )
        throw new ProfileFailure('HISTORY_TOO_LARGE');
      pages.push({ ...page, events: events.slice(start, end) });
      start = end;
    } while (start < events.length);
    if (count === pages.length) return HistoryPagesSchema.parse(pages);
    count = pages.length;
  }
}

/** One per socket. Detach and replacement invalidate queued sends even for the same tuple. */
export class HistoryChannel {
  private readonly subscriptions = new Map<string, HistorySubscription>();
  private active = 0;
  constructor(
    private readonly emit: (
      frame: HistoryPage | HistoryError | EventFrame,
    ) => void,
  ) {}
  clear(): void {
    for (const subscription of [...this.subscriptions.values()])
      subscription.detach();
  }
  detach(session: Session): void {
    this.subscriptions.get(this.key(session))?.detach();
  }
  has(session: Session): boolean {
    return this.subscriptions.has(this.key(session));
  }
  private key(session: Session) {
    return JSON.stringify([session.workspaceId, session.sessionId]);
  }
  attach(
    session: Session,
    requestId: string,
    valid: () => Promise<boolean>,
    project: (frame: EventFrame) => Promise<EventFrame> = async (frame) =>
      frame,
    validSync: () => boolean = () => true,
  ): HistorySubscription {
    const key = this.key(session);
    for (const existing of this.subscriptions.values()) {
      if (existing.requestId === requestId)
        throw new ProfileFailure('INVALID_PARAMS');
    }
    this.detach(session);
    const subscription: HistorySubscription = new HistorySubscription(
      session,
      requestId,
      async () =>
        (await valid()) && this.subscriptions.get(key) === subscription,
      this.emit,
      project,
      async (task) => {
        if (this.active >= HistoryLimits.activePerSocket)
          throw new ProfileFailure('HISTORY_FAILED');
        this.active++;
        try {
          await task();
        } finally {
          this.active--;
        }
      },
      () => {
        if (this.subscriptions.get(key) === subscription)
          this.subscriptions.delete(key);
      },
      () =>
        !subscription.signal.aborted &&
        this.subscriptions.get(key) === subscription &&
        validSync(),
    );
    this.subscriptions.set(key, subscription);
    return subscription;
  }
}

export class HistorySubscription {
  private queue = Promise.resolve();
  private epoch?: string;
  private lastSeq = 0;
  private failed = false;
  private snapshot?: SnapshotHead;
  constructor(
    private readonly session: Session,
    readonly requestId: string,
    private readonly valid: () => Promise<boolean>,
    private readonly emit: (
      frame: HistoryPage | HistoryError | EventFrame,
    ) => void,
    private readonly project: (frame: EventFrame) => Promise<EventFrame>,
    private readonly acquire: (task: () => Promise<void>) => Promise<void>,
    private readonly remove: () => void,
    private readonly validSync: () => boolean = () => true,
  ) {}
  private readonly lifetime = new AbortController();
  get signal(): AbortSignal {
    return this.lifetime.signal;
  }
  private canEmit(): boolean {
    return !this.failed && this.validSync();
  }
  detach(): void {
    this.failed = true;
    this.remove();
    this.lifetime.abort();
  }
  private enqueue(task: () => Promise<void>): Promise<void> {
    const send = this.queue.then(async () => {
      if (this.failed || !(await this.valid()))
        throw new ProfileFailure('HISTORY_FAILED');
      await task();
    });
    this.queue = send.catch(() => {
      this.detach();
    });
    return send;
  }
  bindLog(epoch: string, fromSeq: number): void {
    if (this.epoch !== undefined || this.snapshot)
      throw new ProfileFailure('HISTORY_FAILED');
    this.epoch = epoch;
    this.lastSeq = fromSeq;
  }
  async sendEvent(frame: EventFrame): Promise<void> {
    if (frame.type === 'worker:baseline') {
      const parsed = BaselineRecordSchema.strict().safeParse(frame.payload);
      if (!parsed.success) {
        return this.enqueue(async () => {
          if (
            frame.sessionId === this.session.sessionId &&
            frame.epoch === this.epoch &&
            frame.seq === this.lastSeq + 1 &&
            this.canEmit()
          ) {
            this.emit(
              HistoryErrorSchema.parse({
                v: 1,
                kind: 'history-error',
                requestId: this.requestId,
                sessionId: frame.sessionId,
                watermark: { epoch: frame.epoch, afterSeq: frame.seq },
                code: 'FAILED',
              }),
            );
          }
          throw new ProfileFailure('HISTORY_FAILED');
        });
      }
      const { events, historyMark } = parsed.data;
      return this.sendHistory(
        {
          source: 'baseline',
          requestId: this.requestId,
          workspaceId: this.session.workspaceId,
          sessionId: IdSchema.parse(frame.sessionId),
          snapshotId: freshId(),
          seq: frame.seq,
          ts: frame.ts,
          watermark: { epoch: frame.epoch, afterSeq: frame.seq },
          pages: 1,
          eventCount: events.length,
          historyMark,
        },
        events,
      );
    }
    return this.enqueue(async () => {
      if (
        frame.sessionId !== this.session.sessionId ||
        frame.epoch !== this.epoch ||
        frame.seq !== this.lastSeq + 1
      )
        throw new ProfileFailure('HISTORY_FAILED');
      const projected = await this.project(EventFrame2Schema.parse(frame));
      if (!(await this.valid()) || !this.canEmit())
        throw new ProfileFailure('HISTORY_FAILED');
      this.emit(EventFrame2Schema.parse(projected));
      this.lastSeq = frame.seq;
    });
  }
  async sendSnapshot(
    snapshot: Snapshot,
    preflight: (reply: WireAttach) => void,
  ): Promise<WireAttach> {
    const head: SnapshotHead = {
      ...this.session,
      requestId: this.requestId,
      source: 'snapshot',
      live: false,
      drivenBy: snapshot.drivenBy,
      snapshotId: freshId(),
      watermark: { epoch: freshId(), afterSeq: 0 },
      eventCount: snapshot.events.length,
      pages: 1,
    };
    const reply = (history: SnapshotHead) => ({
      ...snapshot,
      events: [],
      history,
    });
    await this.deliver(head, snapshot.events, (history) =>
      preflight(reply(history)),
    );
    if (!this.snapshot) throw new ProfileFailure('HISTORY_FAILED');
    return reply(this.snapshot);
  }
  sendHistory: SendHistory = (head, events) => this.deliver(head, events);
  private deliver(
    head: HistoryHead,
    events: Events,
    preflight?: (head: SnapshotHead) => void,
  ): Promise<void> {
    return this.enqueue(async () => {
      if (
        head.requestId !== this.requestId ||
        head.sessionId !== this.session.sessionId ||
        head.workspaceId !== this.session.workspaceId ||
        (head.source === 'baseline'
          ? head.watermark.epoch !== this.epoch ||
            head.seq !== this.lastSeq + 1 ||
            head.seq !== head.watermark.afterSeq
          : !!(this.epoch || this.snapshot))
      )
        throw new ProfileFailure('HISTORY_FAILED');
      try {
        await this.acquire(async () => {
          const pages = splitHistory(head, events);
          const header = { ...head, pages: pages.length };
          if (header.source === 'snapshot') {
            preflight?.(header);
            this.snapshot = header;
          }
          const deadline = Date.now() + HistoryLimits.timeoutMs;
          for (const page of pages) {
            if (
              !(await this.valid()) ||
              !this.canEmit() ||
              Date.now() >= deadline
            )
              throw new ProfileFailure('HISTORY_FAILED');
            this.emit(page);
          }
          if (header.source === 'baseline') this.lastSeq = header.seq;
        });
      } catch (error) {
        const large =
          error instanceof ProfileFailure && error.code === 'HISTORY_TOO_LARGE';
        if (head.source === 'baseline' && (await this.valid()) && this.canEmit()) {
          this.emit(
            HistoryErrorSchema.parse({
              v: 1,
              kind: 'history-error',
              requestId: this.requestId,
              sessionId: head.sessionId,
              watermark: head.watermark,
              code: large ? 'TOO_LARGE' : 'FAILED',
            }),
          );
        }
        throw new ProfileFailure(
          large ? 'HISTORY_TOO_LARGE' : 'HISTORY_FAILED',
        );
      }
    });
  }
}
