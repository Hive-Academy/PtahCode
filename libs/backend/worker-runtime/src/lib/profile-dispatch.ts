import { randomUUID } from 'node:crypto';
import {
  ADMIN2_METHOD_SCHEMAS,
  V2_METHOD_SCHEMAS,
  HistoryLimits,
  IdSchema,
  reply2Schema,
  request2Schema,
  ReceiptSchema,
  Record2Schema,
  type EventFrame,
  AttachSchema,
  RefSchema,
  type Admin2,
  type V2,
  type Result2,
  type Id,
  type Session,
  type WorkPage,
  type Work,
  type WorkerGrant,
  type ClientFrame,
  type Failure,
  type Live,
  type Ref,
} from '@ptah-extension/worker-protocol';
import { ProfileAccess } from './worker-authorizer';
import {
  HistoryChannel,
  ProfileFailure,
  type HistorySubscription,
} from './worker-methods';
import type { WorkerSessionIndex } from './worker-session-index';
import type { WorkRegistry } from './work-registry';
import type { WorkspaceRegistry } from './workspace-registry';
import { parseCapacityLimit, InvalidCapacityLimitError } from './turn-capacity';
import { computeCommandFingerprint } from './work-journal';

export type Dispatch = <K extends keyof V2>(
  method: K,
  params: V2[K][0],
) => Promise<Result2<K>>;
type Methods = V2 & Admin2;
type Name = keyof Methods;
type Params = Methods[Name][0];
const methods = { ...V2_METHOD_SCHEMAS, ...ADMIN2_METHOD_SCHEMAS };
type Handlers = {
  [K in Name]: (
    params: Methods[K][0],
    context: ProfileContext,
  ) => Promise<Methods[K][1]>;
};
export interface ProfileContext {
  readonly actorKey: string | null;
  readonly tokenId: string | null;
  readonly grant: WorkerGrant | null;
  readonly requestId: string;
  readonly subscription?: HistorySubscription;
  /** Recheck inside the commit boundary after waiting on an engine or lock. */
  check: () => Promise<void>;
  afterReply: (task: () => void) => void;
}
export interface ProfileOptions {
  registry: WorkRegistry;
  workspaces?: Pick<WorkspaceRegistry, 'has'>;
  sessions: WorkerSessionIndex;
  handlers: Pick<
    Handlers,
    | 'session.start'
    | 'session.continue'
    | 'session.attach'
    | 'session.detach'
    | 'models.list'
    | 'session.mode.set'
    | 'work.policy.set'
    | 'work.stop'
    | 'permission.respond'
    | 'question.respond'
    | 'admin.work.stop'
    | 'admin.grants.revoke'
  >;
  liveActor?: (target: Session | Ref, value: Live) => string | null;
}
export interface ProfileSocket {
  tokenId: string | null;
  grant: WorkerGrant | null;
  admin: boolean;
  current: () => boolean;
  hasWorkspace?: (workspaceId: string) => boolean;
  send: (frame: unknown) => void;
  onError?: (error: unknown) => void;
}
export function profileError(id: string, code: Failure['code']) {
  return {
    v: 1,
    kind: 'res',
    id,
    ok: false,
    error: { code, reason: code },
    meta: { now: Date.now() },
  };
}
function requireAccess<T>(value: T | undefined | null): T {
  if (value == null) throw new ProfileFailure('NOT_PERMITTED');
  return value;
}
function allowed(test: boolean): void {
  if (!test) throw new ProfileFailure('NOT_PERMITTED');
}
function isMethod(name: string): name is Name {
  return Object.hasOwn(methods, name);
}
function reply(id: string, result: unknown) {
  return { v: 1, kind: 'res', id, ok: true, result, meta: { now: Date.now() } };
}
const freshId = () => IdSchema.parse(randomUUID());

/** Created only after authentication. No controller, cursors or subscriptions cross sockets. */
export class ProfileDispatch {
  private controller?: Id;
  private readonly channel: HistoryChannel;
  private readonly epoch = freshId();
  private revision = 0;
  private page?: { cursor: Id; revision: number; items: readonly Work[] };
  private unwatch?: () => void;
  private notices = Promise.resolve();
  constructor(
    private readonly options: ProfileOptions,
    private readonly socket: ProfileSocket,
  ) {
    this.channel = new HistoryChannel(socket.send);
  }
  close(): void {
    this.channel.clear();
    this.unwatch?.();
    this.page = undefined;
  }
  private hasWorkspace(workspaceId: string): boolean {
    const profileWorkspaces = this.options.workspaces;
    const socketHas = this.socket.hasWorkspace;
    if (!profileWorkspaces && !socketHas) return false;
    return (
      (!profileWorkspaces || profileWorkspaces.has(workspaceId)) &&
      (!socketHas || socketHas(workspaceId))
    );
  }
  private access(): ProfileAccess {
    const { tokenId, grant, admin, current } = this.socket;
    allowed(current() && (admin ? !tokenId && !grant : !!grant && !!tokenId));
    return new ProfileAccess(
      this.options.sessions,
      this.options.registry,
      grant,
      admin ? null : JSON.stringify([tokenId, this.controller]),
      current,
      this.options.liveActor,
      (workspaceId) => this.hasWorkspace(workspaceId),
    );
  }
  async receive(frame: ClientFrame, text: string): Promise<void> {
    const { id, method } = frame;
    let subscription: HistorySubscription | undefined;
    const tasks: (() => void)[] = [];
    try {
      if (!isMethod(method)) throw new ProfileFailure('UNSUPPORTED');
      allowed(
        Object.hasOwn(ADMIN2_METHOD_SCHEMAS, method) === this.socket.admin,
      );
      const parsed = request2Schema(method).safeParse(JSON.parse(text));
      if (!parsed.success) throw new ProfileFailure('INVALID_PARAMS');
      const params = parsed.data.params;
      const access = this.access();
      if (!this.socket.admin && method !== 'controller.bind') {
        allowed(
          !!this.controller &&
            (!('controllerId' in params) ||
              params.controllerId === this.controller),
        );
      }
      const ownedDetach =
        method === 'session.detach' &&
        'sessionId' in params &&
        this.channel.has({
          workspaceId: params.workspaceId,
          sessionId: params.sessionId,
        });
      const check = async () =>
        allowed(
          ownedDetach
            ? access.current()
            : await access.permits(method, params),
        );
      await check();
      if (method === 'session.attach' && 'sessionId' in params) {
        const session = {
          sessionId: params.sessionId,
          workspaceId: params.workspaceId,
        };
        subscription = this.channel.attach(
          session,
          id,
          () => access.session(session),
          (frame) => this.projectEvent(access, session, frame),
          () => access.allows(session.workspaceId),
        );
      }
      const context: ProfileContext = {
        requestId: id,
        tokenId: this.socket.tokenId,
        actorKey: access.actorKey,
        grant: access.grant,
        check,
        subscription,
        afterReply: (task) => tasks.push(task),
      };
      const handlers = this.handlers(access);
      allowed(access.current());
      const result = await this.invoke(handlers, method, params, context);
      await check();
      const projected = await this.project(
        method,
        params,
        result,
        context,
        access,
      );
      const response = reply2Schema(method).safeParse(reply(id, projected));
      if (!response.success || !response.data.ok)
        throw new ProfileFailure('INVALID_PARAMS');
      await check();
      this.socket.send(
        this.finalizeResponse(
          access,
          method,
          params,
          response.data,
          ownedDetach,
        ),
      );
    } catch (error) {
      // degradation-audit: reported - sends a profileError response frame to
      // the caller and forwards unexpected errors to socket.onError.
      subscription?.detach();
      if (!(error instanceof ProfileFailure)) this.socket.onError?.(error);
      this.socket.send(
        profileError(
          id,
          error instanceof ProfileFailure ? error.code : 'STORAGE',
        ),
      );
      return;
    }
    for (const task of tasks) {
      try {
        task();
      } catch (error) {
        this.socket.onError?.(error);
      }
    }
  }
  private finalizeResponse(
    access: ProfileAccess,
    method: Name,
    params: Params,
    frame: {
      v: 1;
      kind: 'res';
      id: string;
      ok: true;
      result: unknown;
      meta: { now: number };
    },
    ownedDetach: boolean,
  ) {
    allowed(access.current());
    if (method === 'capacity.set') allowed(access.hasLiveWorkspace());
    else if (method === 'session.detach' && ownedDetach)
      allowed(access.current());
    else if ('target' in params) allowed(access.allows(params.target.workspaceId));
    else if ('workspaceId' in params && params.workspaceId !== null)
      allowed(access.allows(params.workspaceId));
    if (
      method === 'work.list' ||
      method === 'admin.work.list' ||
      method === 'work.watch'
    ) {
      const page = frame.result as WorkPage;
      if (page.items.some((item) => !access.allows(item.workspaceId))) {
        return {
          ...frame,
          result: {
            ...page,
            items: page.items.filter((item) => access.allows(item.workspaceId)),
          },
        };
      }
    }
    return frame;
  }
  private async projectEvent(
    access: ProfileAccess,
    session: Session,
    frame: EventFrame,
  ): Promise<EventFrame> {
    allowed(access.allows(session.workspaceId));
    const { type, payload } = frame;
    if (payload && typeof payload === 'object') {
      if ('sessionId' in payload)
        allowed(payload.sessionId === session.sessionId);
      if ('workspaceId' in payload)
        allowed(payload.workspaceId === session.workspaceId);
      allowed(!('controllerId' in payload) && !('actorKey' in payload));
    }
    const record = Record2Schema.safeParse({ type, payload });
    if (!record.success) return frame;
    const value = record.data.payload;
    if ('requestId' in value) {
      const projected = requireAccess(await access.card(value, session));
      return {
        ...frame,
        payload: {
          ...value,
          outcome: value.outcome ? projected.outcome : null,
        },
      };
    }
    return { ...frame, payload: access.live(session, value) };
  }
  private invoke<K extends Name>(
    handlers: Handlers,
    method: K,
    params: Methods[K][0],
    context: ProfileContext,
  ) {
    return handlers[method](params, context);
  }
  private handlers(access: ProfileAccess): Handlers {
    const { registry } = this.options;
    return {
      ...this.options.handlers,
      'controller.bind': async ({ controllerId }) => {
        allowed(!this.controller);
        this.controller = controllerId;
        return { bound: true };
      },
      'operation.get': async (params) =>
        registry.journal.withLock(async (tx) => {
          allowed(
            access.current() &&
              (params.workspaceId === null ||
                access.allows(params.workspaceId)),
          );
          const previous = tx.inspectCommand(params);
          if (previous.kind === 'claimed')
            allowed(
              (previous.scope?.workspaceId ?? null) === params.workspaceId,
            );
          return tx.lookupOrFence(params);
        }),
      'work.get': async (ref) => requireAccess(await access.work(ref)),
      'work.list': (p, c) => this.list(access, c.requestId, p.cursor),
      'admin.work.list': (p, c) => this.list(access, c.requestId, p.cursor),
      'work.watch': async (_, c) => {
        this.unwatch ??= registry.onPublish((change) => {
          if (!access.allows(change.ref.workspaceId)) return;
          const ref = RefSchema.parse({
            workspaceId: change.ref.workspaceId,
            workId: change.ref.workId,
            generation: change.ref.generation,
          });
          this.notices = this.notices
            .then(async () => {
              if (
                !(await access.permits('work.get', ref)) ||
                !access.allows(ref.workspaceId)
              )
                return;
              this.socket.send({
                v: 1,
                kind: 'ctl',
                type: 'work.changed',
                payload: { epoch: this.epoch, revision: ++this.revision, ref },
              });
            })
            .catch((error) => {
              this.socket.onError?.(error);
            });
        });
        return this.list(access, c.requestId);
      },
      'capacity.get': async () => registry.capacity.snapshot(),
      // R2's convenience wrapper takes the lock internally. Use its transaction
      // primitives here to check the grant after acquiring that same lock.
      'capacity.set': async (p) =>
        registry.journal.withLock(async (tx) => {
          allowed(access.hasLiveWorkspace());
          const command = {
            controllerId: p.controllerId,
            operationId: p.operationId,
          };
          const fingerprint = computeCommandFingerprint(
            'capacity.set',
            null,
            p,
          );
          if (tx.inspectCommand(command).kind !== 'missing')
            return tx.claim(command, fingerprint, null);
          let limit: number;
          try {
            limit = parseCapacityLimit(p.limit);
          } catch (error) {
            if (!(error instanceof InvalidCapacityLimitError)) throw error;
            return tx.recordRefused(command, fingerprint, null, {
              code: 'INVALID_PARAMS',
              reason: 'Invalid capacity limit',
            });
          }
          await tx.claim(command, fingerprint, null);
          allowed(access.hasLiveWorkspace());
          const result = await registry.capacity.setLimit(limit);
          return tx.recordApplied(command, {
            operationId: p.operationId,
            state: 'applied',
            result,
          });
        }),
    };
  }
  private async list(
    access: ProfileAccess,
    id: string,
    cursor?: Id,
  ): Promise<WorkPage> {
    const revision = this.revision;
    let items: readonly Work[];
    if (cursor) {
      if (this.page?.cursor !== cursor || this.page.revision !== revision)
        throw new ProfileFailure('STALE');
      const permitted: Work[] = [];
      for (const work of this.page.items) {
        if (
          await access.permits('work.get', {
            workspaceId: work.workspaceId,
            workId: work.workId,
            generation: work.generation,
          })
        )
          permitted.push(work);
      }
      items = permitted;
    } else {
      const visible = this.options.registry
        .listWorks()
        .filter((work) => access.allows(work.workspaceId));
      items = (
        await Promise.all(visible.map((work) => access.work(work)))
      ).filter((work): work is Work => !!work);
    }
    allowed(access.current());
    items = items.filter((work) => access.allows(work.workspaceId));
    if (revision !== this.revision) throw new ProfileFailure('STALE');
    const page: WorkPage = {
      epoch: this.epoch,
      revision,
      items: [],
      next: freshId(),
    };
    let size = Buffer.byteLength(JSON.stringify(reply(id, page)));
    let end = 0;
    for (const item of items) {
      size += Buffer.byteLength(JSON.stringify(item)) + (end ? 1 : 0);
      if (size > HistoryLimits.frameBytes) break;
      end++;
    }
    if (!end && items.length) throw new ProfileFailure('PRESSURE');
    const next = end < items.length ? page.next : null;
    this.page = next
      ? { cursor: next, revision, items: items.slice(end) }
      : undefined;
    return { ...page, next, items: items.slice(0, end) };
  }
  private async project(
    method: Name,
    p: Params,
    result: unknown,
    c: ProfileContext,
    access: ProfileAccess,
  ): Promise<unknown> {
    if ('operationId' in p) {
      const receipt = ReceiptSchema.parse(result);
      allowed(receipt.operationId === p.operationId);
      const target =
        'target' in p
          ? p.target
          : 'workId' in p
            ? {
                workId: p.workId,
                generation: p.generation,
                workspaceId: p.workspaceId,
              }
            : 'sessionId' in p
              ? { workspaceId: p.workspaceId, sessionId: p.sessionId }
              : undefined;
      const workspaceId =
        target?.workspaceId ?? ('workspaceId' in p ? p.workspaceId : null);
      return requireAccess(await access.receipt(receipt, workspaceId, target));
    }
    if (!('sessionId' in p)) return result;
    const session = { workspaceId: p.workspaceId, sessionId: p.sessionId };
    if (method === 'session.detach') this.channel.detach(session);
    if (method !== 'session.attach') return result;
    const subscription = requireAccess(c.subscription);
    const parsed = AttachSchema.safeParse(result);
    if (!parsed.success) throw new ProfileFailure('HISTORY_FAILED');
    const a = parsed.data;
    const work = await Promise.all(
      a.work.map(async (w) => requireAccess(await access.work(w, session))),
    );
    const outcomes = await Promise.all(
      a.outcomes.map(async (card) =>
        requireAccess(await access.card(card, session)),
      ),
    );
    const projected = {
      ...a,
      work,
      outcomes,
      liveState: access.live(session, a.liveState),
    };
    if (projected.mode === 'log') {
      subscription.bindLog(projected.epoch, projected.fromSeq);
      return projected;
    }
    return subscription.sendSnapshot(projected, (wire) => {
      if (
        !reply2Schema('session.attach').safeParse(reply(c.requestId, wire))
          .success
      )
        throw new ProfileFailure('HISTORY_TOO_LARGE');
    });
  }
}
