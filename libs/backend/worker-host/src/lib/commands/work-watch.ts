import { randomUUID } from 'node:crypto';
import type { FlatStreamEventUnion } from '@ptah-extension/shared';
import type {
  BaselineRecord,
  Card,
  Catalog,
  EventFrame,
  Failure,
  Id,
  Lock,
  Picked,
  Receipt,
  Ref,
  Session,
  Work,
  WorkerErrorCode,
  WorkerGrant,
  WorkerMethodResult,
  WorkerMethodParams,
} from '@ptah-extension/worker-protocol';
import type {
  Admission,
  AdmissionTurn,
  CapturedEvent,
  EngineAdmission,
  EnginePort,
  FitLegacy,
  HistorySubscription,
  ProfileContext,
  ProfileOptions,
  SessionLogWriter,
  Transcript,
  SessionMetadataReader,
  WorkspaceRegistry,
  WorkerPaths,
  WorkerPeer,
  WorkerSessionIndex,
} from '@ptah-extension/worker-runtime';
import type {
  ISessionDriverLock,
  IWorkspaceLifecycleProvider,
} from '@ptah-extension/platform-core';
export interface RemoteSessionLogs {
  openSession(sessionId: string): Promise<SessionLogWriter>;
  findWriter(sessionId: string): SessionLogWriter | undefined;
}

export interface WorkWatchDeps {
  runtime: typeof import('@ptah-extension/worker-runtime');
  machineId: string;
  maxActiveTurns: number;
  registry: WorkspaceRegistry;
  logs: RemoteSessionLogs;
  metadata: SessionMetadataReader;
  lock: ISessionDriverLock;
  workspaces: Pick<IWorkspaceLifecycleProvider, 'addFolder'>;
  providerReady: () => boolean;
  clientName: (tokenId: string) => string | undefined;
  log: (message: string) => void;
  resolveTimeoutMs?: number;
}

const frameBytes = 1024 * 1024;
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

function notice(
  events: readonly FlatStreamEventUnion[],
): FlatStreamEventUnion[] {
  const used = new Set(events.flatMap((event) => [event.messageId, event.id]));
  let index = 0;
  let messageId: string;
  do {
    messageId = 'history-notice-' + index++;
  } while (
    ['', '-start', '-text', '-end'].some((suffix) =>
      used.has(messageId + suffix),
    )
  );
  const base = {
    messageId,
    timestamp: events[0]?.timestamp ?? 0,
    source: 'history' as const,
  };
  return [
    {
      ...base,
      id: messageId + '-start',
      eventType: 'message_start',
      role: 'assistant',
    },
    {
      ...base,
      id: messageId + '-text',
      eventType: 'text_delta',
      blockIndex: 0,
      delta: 'Older history is not shown.',
    },
    { ...base, id: messageId + '-end', eventType: 'message_complete' },
  ];
}

const STANDALONE_EVENT_TYPES: ReadonlySet<FlatStreamEventUnion['eventType']> =
  new Set([
    'compaction_start',
    'compaction_complete',
    'background_agent_started',
    'background_agent_completed',
    'background_agent_stopped',
    'background_tasks_snapshot',
    'agent_progress',
    'agent_status',
    'agent_completed',
    'turn_state',
  ]);

/** Count the envelope once, then one comma and one UTF-8 JSON value per added event. */
export const fitLegacy: FitLegacy = (events, encodedBytes) => {
  if (encodedBytes(events) <= frameBytes) return events;
  const prefix = notice(events);
  let size = encodedBytes(prefix);
  let first = events.length;
  const pending = new Set<string>();
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    size += 1 + bytes(event);
    if (size > frameBytes) break;
    if (STANDALONE_EVENT_TYPES.has(event.eventType)) {
      if (!pending.size) first = i;
      continue;
    }
    if (event.eventType === 'message_complete') pending.add(event.messageId);
    else if (!pending.has(event.messageId)) break;
    if (event.eventType === 'message_start') {
      pending.delete(event.messageId);
      if (!pending.size && !event.parentToolUseId) first = i;
    }
  }
  return [...prefix, ...events.slice(first)];
};

export function legacyFrame(frame: EventFrame): EventFrame {
  if (frame.type !== 'worker:baseline') return frame;
  const payload = frame.payload as BaselineRecord;
  const wrap = (events: readonly FlatStreamEventUnion[]) => ({
    ...frame,
    payload: { ...payload, events },
  });
  return wrap(fitLegacy(payload.events, (items) => bytes(wrap(items))));
}

type Snapshot = Extract<
  WorkerMethodResult<'session.attach'>,
  { mode: 'snapshot' }
>;
export function legacySnapshot(snapshot: Snapshot): Snapshot {
  // WorkerPeer omits the request ID. Reserve 64 maximally escaped UTF-16 units.
  const id = '\u0000'.repeat(64);
  const items = fitLegacy(snapshot.events, (events) =>
    bytes({ v: 1, kind: 'res', id, ok: true, result: { ...snapshot, events } }),
  );
  return { ...snapshot, events: [...items] };
}

export async function replayCanonical(
  writer: SessionLogWriter,
  subscription: HistorySubscription,
  fromSeq: number,
  log?: (message: string) => void,
) {
  const { signal } = subscription;
  if (signal.aborted) return;
  const head = writer.log.canonicalHead;
  let tail = Promise.resolve();
  const live = writer.fanOut.subscribeCanonical((frame) => {
    if (frame.kind !== 'evt') {
      subscription.detach();
      return;
    }
    // degradation-audit: reported - sendEvent emits any history-error for baseline
    // frames; stop() logs any error via log, unsubscribes fan-out, and detaches.
    tail = tail
      .then(async () => {
        if (!signal.aborted) await subscription.sendEvent(frame);
      })
      .catch(stop);
  }, head);
  function stop(error?: unknown) {
    if (error !== undefined) {
      const name = error instanceof Error ? error.name : 'unknown';
      const code =
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        typeof error.code === 'string'
          ? ` (${error.code})`
          : '';
      log?.(`[ptah-worker] history replay failed: ${name}${code}`);
    }
    live.unsubscribe();
    if (!signal.aborted) subscription.detach();
  }
  signal.addEventListener('abort', live.unsubscribe, { once: true });
  try {
    for (const frame of writer.log.replayCanonical(fromSeq, head)) {
      if (signal.aborted) return;
      await subscription.sendEvent(frame);
    }
    if (!signal.aborted) live.finishReplay();
  } catch (error) {
    stop(error);
  }
}

export interface HostEngine {
  port: EnginePort;
  catalog(workspaceId: Id): Promise<Catalog>;
  legacySettings(workspaceId: Id): Promise<Picked>;
  /**
   * Refuse one card whose request ID the worker cannot hold. Call it
   * synchronously, before the emit promise of that card resolves. A late call
   * for a question leaves its ID in the refused set: the question stays open
   * until its deadline, abort or Stop, and the outcome delivery then fails. A
   * permission card is denied at once.
   */
  denyOverflow(input: Admission, card: Card): void;
}

export interface HostOptions extends HostEngine {
  paths: WorkerPaths;
  allowed(tokenId: string, workspaceId: string): boolean;
  revoke(tokenId: string): Promise<boolean>;
}

function active(work: Work) {
  return !['ended', 'failed', 'interrupted'].includes(work.state);
}
function refOf({ workspaceId, workId, generation }: Ref): Ref {
  return { workspaceId, workId, generation };
}

/** Exact refs of non-terminal work (including pre-ID, waiting, background, and unknown). */
export function remainingWorkRefs(works: readonly Work[]): Ref[] {
  return works.filter(active).map(refOf);
}

export interface Admin2RevokeDeps {
  revoke: (tokenId: string) => Promise<boolean>;
  listWorks: () => readonly Work[];
}

/**
 * Local operator handler for profile 2 `admin.grants.revoke`. Revokes the
 * token, closes its live connections immediately, leaves admitted work intact,
 * and returns every remaining non-terminal work ref even with zero paired PCs.
 */
export function createAdmin2RevokeHandler(
  deps: Admin2RevokeDeps,
): ProfileOptions['handlers']['admin.grants.revoke'] {
  return async ({ tokenId }, context) => {
    if (context.grant || context.tokenId || context.actorKey) {
      const { ProfileFailure } = await import('@ptah-extension/worker-runtime');
      throw new ProfileFailure('NOT_PERMITTED');
    }
    await context.check();
    const revoked = await deps.revoke(tokenId);
    return {
      revoked,
      remaining: remainingWorkRefs(deps.listWorks()),
    };
  };
}
function refuse(code: WorkerErrorCode): never {
  throw Object.assign(new Error(code), { code });
}
function requireAccepted(receipt: Receipt) {
  if (receipt.state === 'refused') {
    const codes: Partial<Record<Failure['code'], WorkerErrorCode>> = {
      FULL: 'WORKER_BUSY',
      PRESSURE: 'WORKER_BUSY',
      CLOSING: 'WORKER_BUSY',
      TURN_IN_FLIGHT: 'TURN_IN_FLIGHT',
      HELD: 'SESSION_DRIVEN_ELSEWHERE',
      LOCK_UNKNOWN: 'DRIVER_LOCK_UNAVAILABLE',
      NOT_PERMITTED: 'NOT_FOUND_OR_FORBIDDEN',
      ALREADY_ANSWERED: 'ALREADY_ANSWERED',
      EXPIRED: 'ALREADY_ANSWERED',
      SETTINGS_REFUSED: 'NO_PROVIDER_READY',
      UNSUPPORTED: 'NO_PROVIDER_READY',
    };
    refuse(codes[receipt.error.code] ?? 'INTERNAL');
  }
  if (receipt.state === 'unknown') refuse('INTERNAL');
  return receipt;
}

function waitForSession(admission: EngineAdmission, ref: Ref, timeout: number) {
  return new Promise<{ sessionId: string; turnId: string }>(
    (resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        off();
      };
      const check = () => {
        const work = admission.registry.getWork(ref);
        if (
          work?.sessionId &&
          work.state !== 'starting' &&
          work.state !== 'unknown' &&
          work.state !== 'interrupted' &&
          work.state !== 'failed'
        ) {
          done();
          resolve({ sessionId: work.sessionId, turnId: work.turnId });
        } else if (!work || !active(work) || work.state === 'unknown') {
          done();
          reject(new Error('Session unavailable'));
        }
      };
      const off = admission.registry.onPublish(check);
      const timer = setTimeout(() => {
        done();
        reject(new Error('Session resolution timed out'));
      }, timeout);
      check();
    },
  );
}

function legacyContext(options: HostOptions, id: (s: string) => Id) {
  const controllerId = id(randomUUID());
  const command = () => ({ controllerId, operationId: id(randomUUID()) });
  function context(
    peer: WorkerPeer,
    grant: WorkerGrant,
    workspaceId: string,
  ): ProfileContext {
    const { tokenId } = peer;
    return {
      tokenId,
      grant,
      actorKey: JSON.stringify([tokenId, controllerId]),
      requestId: randomUUID(),
      afterReply: (task) => peer.afterReply(task),
      check: async () => {
        if (
          !tokenId ||
          !grant.workspaceIds.includes(workspaceId) ||
          !options.allowed(tokenId, workspaceId)
        )
          refuse('NOT_FOUND_OR_FORBIDDEN');
      },
    };
  }
  return { command, context };
}
function admissionChecks(
  deps: WorkWatchDeps,
  sessions: WorkerSessionIndex,
  options: HostOptions,
) {
  const grant = (): WorkerGrant => ({
    machineId: deps.machineId,
    workspaceIds: deps.registry.list().map((w) => w.workspaceId),
  });
  const unique = async (session: Session) =>
    (await sessions.workspaceOf(session.sessionId, grant())) ===
    session.workspaceId;
  const lockFor = async (sessionId: string): Promise<Lock> => {
    try {
      const holder = await deps.lock.holder(sessionId);
      if (
        !holder ||
        deps.lock
          .held()
          .some(
            (h) =>
              h.sessionId === sessionId &&
              h.purpose === 'drive' &&
              h.state === 'held',
          )
      )
        return { state: 'free' };
      return { state: 'held', holder: holder.label };
    } catch {
      return { state: 'unknown' };
    }
  };
  const validate = async (
    turn: AdmissionTurn,
  ): Promise<Failure | undefined> => {
    const workspace = deps.registry
      .list()
      .find((w) => w.workspaceId === turn.workspaceId);
    if (!workspace)
      return { code: 'NOT_PERMITTED', reason: 'Unavailable workspace' };
    if (!deps.providerReady())
      return { code: 'UNSUPPORTED', reason: 'Provider unavailable' };
    deps.workspaces.addFolder(workspace.path);
    if (turn.sessionId) {
      if (
        !(await unique({
          workspaceId: turn.workspaceId,
          sessionId: turn.sessionId,
        }))
      )
        return { code: 'NOT_PERMITTED', reason: 'Unavailable session' };
      const metadata = await deps.metadata.get(turn.sessionId);
      if (
        metadata?.codexExecution?.runtime === 'codex-app-server' ||
        metadata?.providerSessionExecution?.runtime === 'provider-session'
      )
        return { code: 'UNSUPPORTED', reason: 'Unsupported session provider' };
      const lock = await lockFor(turn.sessionId);
      if (lock.state !== 'free')
        return {
          code: lock.state === 'held' ? 'HELD' : 'LOCK_UNKNOWN',
          reason: 'Driver unavailable',
        };
    }
    const catalog = await options.catalog(turn.workspaceId);
    const { model, effort, catalogRevision } = turn.settings;
    const choice = catalog.models.find((m) => m.id === model);
    // `null` means "no effort tier", valid only for a model without tiers:
    // the engine proves the applied effort and would end such a turn later.
    if (
      !choice ||
      catalog.revision !== catalogRevision ||
      (effort === null
        ? choice.efforts.length > 0
        : !choice.efforts.includes(effort))
    )
      return {
        code: 'SETTINGS_REFUSED',
        reason: 'Model or effort unavailable',
      };
    return undefined;
  };

  return {
    validate,
    unique,
    lockFor,
    workspaceOf: (sessionId: string) =>
      sessions.workspaceOf(sessionId, grant()),
  };
}

interface EventRoute {
  input: Admission;
  writer?: SessionLogWriter;
  pending: CapturedEvent[];
}

function captureEngine(
  deps: WorkWatchDeps,
  options: HostOptions,
  sessions: WorkerSessionIndex,
  transcript: Transcript,
  unique: (s: Session) => Promise<boolean>,
  onError: (e: unknown) => void,
  admission: () => EngineAdmission,
) {
  const { runtime } = deps;
  const routes = new Map<string, EventRoute>();
  const capture = new runtime.WorkerEventCapture(
    (payload) => {
      if (!payload || typeof payload !== 'object') return null;
      const sessionId = 'sessionId' in payload ? payload.sessionId : undefined;
      if ('tabId' in payload && typeof payload.tabId === 'string') {
        const route = routes.get(payload.tabId);
        if (!route) return null;
        const bound = route.writer?.log.sessionId;
        return bound && sessionId && bound !== sessionId ? null : payload.tabId;
      }
      if (typeof sessionId !== 'string') return null;
      return (
        [...routes.values()].find((r) => r.writer?.log.sessionId === sessionId)
          ?.input.tabId ?? null
      );
    },
    (key, event) => {
      const route = routes.get(key);
      if (!route) return;
      if (route.writer) {
        // degradation-audit: reported - onError logs the enqueue failure via deps.log;
        // SessionLogWriter also surfaces append failures via its writer callbacks.
        void route.writer.enqueue(event.type, event.payload).catch(onError);
      } else route.pending.push(structuredClone(event));
    },
    2,
  );
  const engine: EnginePort = {
    recover: (owner) => options.port.recover(owner),
    prepare(input, emit) {
      const pending: CapturedEvent[] = [];
      const route: EventRoute = { input, pending };
      routes.set(input.tabId, route);
      const waiting = new Set<string>();
      const bind = async (sessionId: Id) => {
        const writer = await deps.logs.openSession(sessionId);
        await transcript.baseline(sessionId, writer);
        const work = admission().registry.getWork(input.ref);
        if (!work || !active(work)) throw new Error('Retired work');
        await writer.enqueue('worker:turn.begin', { turnId: work.turnId });
        route.writer = writer;
        for (const event of pending.splice(0)) {
          // degradation-audit: reported - onError logs the enqueue failure via deps.log;
          // SessionLogWriter also surfaces append failures via its writer callbacks.
          void writer.enqueue(event.type, event.payload).catch(onError);
        }
        waiting.clear();
      };
      const handle = options.port.prepare(input, async (item) => {
        if (!routes.has(input.tabId)) return;
        if ('kind' in item && item.kind === 'session' && !route.writer) {
          if (input.sessionId && input.sessionId !== item.sessionId)
            throw new Error('Session mismatch');
          if (!input.sessionId) {
            if (
              admission()
                .registry.listWorks()
                .some(
                  (w) =>
                    w.sessionId === item.sessionId &&
                    (active(w) || w.workspaceId !== input.ref.workspaceId),
                )
            )
              throw new Error('Conflicting session');
            sessions.remember(item.sessionId, input.ref.workspaceId);
            if (
              !(await unique({
                workspaceId: input.ref.workspaceId,
                sessionId: item.sessionId,
              }))
            )
              throw new Error('Ambiguous session');
            await bind(item.sessionId);
          }
        }
        if ('requestId' in item && !route.writer) {
          if (item.outcome) waiting.delete(item.requestId);
          else if (!waiting.has(item.requestId) && waiting.size >= 100) {
            options.denyOverflow(input, item);
            deps.log('[ptah-worker] pending request denied: limit');
            return emit({
              ...item,
              outcome: {
                kind: 'overflow',
                source: 'system',
                by: { displayName: 'Worker', mine: false },
                reason: 'Too many pending requests',
                operationId: null,
              },
            });
          } else waiting.add(item.requestId);
        }
        await emit(item);
      });
      return {
        get spawnAttempted() {
          return handle.spawnAttempted;
        },
        ready: handle.ready.then(async (live) => {
          if (input.sessionId && routes.has(input.tabId))
            await bind(input.sessionId);
          return live;
        }),
        submit: (text) => handle.submit(text),
        stop: () => handle.stop(),
        answer: (...args) => handle.answer(...args),
        change: (...args) => handle.change(...args),
        setQuestionWait: (ms) => handle.setQuestionWait(ms),
      };
    },
  };

  function observe(registry: EngineAdmission['registry']) {
    registry.onPublish(({ ref }) => {
      const work = registry.getWork(ref);
      if (!work || active(work)) return;
      for (const [tab, route] of routes) {
        if (
          route.input.ref.workId !== ref.workId ||
          route.input.ref.generation !== ref.generation
        )
          continue;
        routes.delete(tab);
        if (route.writer) {
          // degradation-audit: reported - onError logs the enqueue failure via deps.log;
          // SessionLogWriter also surfaces append failures via its writer callbacks.
          void route.writer
            .enqueue(
              work.state === 'ended'
                ? 'worker:turn.end'
                : 'worker:turn.interrupted',
              { turnId: work.turnId },
            )
            .catch(onError);
        }
      }
    });
  }
  return { capture, engine, observe };
}
export async function createWorkWatch(
  deps: WorkWatchDeps,
  sessions: WorkerSessionIndex,
  transcript: Transcript,
  options: HostOptions,
) {
  const { runtime } = deps;
  const { IdSchema } = await import('@ptah-extension/worker-protocol');
  const id = (value: string) => IdSchema.parse(value);
  const { validate, unique, lockFor, workspaceOf } = admissionChecks(
    deps,
    sessions,
    options,
  );
  const onError = (error: unknown) =>
    deps.log(
      '[ptah-worker] engine admission failed: ' +
        (error instanceof Error ? error.name : 'unknown'),
    );
  const { engine, capture, observe } = captureEngine(
    deps,
    options,
    sessions,
    transcript,
    unique,
    onError,
    () => admission,
  );
  const admission: EngineAdmission = await runtime.EngineAdmission.open(
    options.paths,
    {
      sessions,
      engine,
      validate,
      onError,
      journal: { workerId: deps.machineId },
      capacity: { cliLimit: deps.maxActiveTurns },
      displayName: (c) =>
        c.tokenId
          ? (deps.clientName(c.tokenId) ?? 'Remote client')
          : 'Operator',
      openSession: (session) => deps.logs.openSession(session.sessionId),
    },
  );
  const { registry } = admission;
  observe(admission.registry);
  const current = (sessionId: string) =>
    registry.listWorks().find((w) => w.sessionId === sessionId && active(w));
  const profile2 = admission.profile(
    {
      'models.list': async ({ workspaceId }, context) => {
        if (!deps.registry.list().some((w) => w.workspaceId === workspaceId))
          throw new runtime.ProfileFailure('NOT_FOUND');
        const catalog = await options.catalog(workspaceId);
        await context.check();
        return catalog;
      },
      'admin.grants.revoke': createAdmin2RevokeHandler({
        revoke: options.revoke,
        listWorks: () => registry.listWorks(),
      }),
      'session.detach': async () => ({}),
      'session.attach': async (params, context) => {
        const { sessionId, workspaceId, cursorPosition } = params;
        const { subscription } = context;
        if (!subscription || params.cursor || !(await unique(params)))
          throw new runtime.ProfileFailure('NOT_FOUND');
        const writer = deps.logs.findWriter(sessionId) ?? null;
        const lock = await lockFor(sessionId);
        const metadata = await deps.metadata.get(sessionId);
        const native =
          metadata?.codexExecution?.runtime === 'codex-app-server' ||
          metadata?.providerSessionExecution?.runtime === 'provider-session';
        const result = await transcript
          .attach(
            sessionId,
            writer?.log ?? null,
            writer,
            undefined,
            !!current(sessionId),
            native,
            cursorPosition ?? null,
          )
          .catch(() => {
            throw new runtime.ProfileFailure('HISTORY_FAILED');
          });
        await context.check();
        if (subscription.signal.aborted)
          throw new runtime.ProfileFailure('HISTORY_FAILED');
        const work = registry
          .listWorks(workspaceId)
          .filter((w) => w.sessionId === sessionId);
        const latest = work.at(-1);
        if (result.mode === 'log' && writer)
          context.afterReply(
            () =>
              void replayCanonical(
                writer,
                subscription,
                result.fromSeq,
                deps.log,
              ),
          );
        return structuredClone({
          ...result,
          work,
          lock,
          liveState: latest?.live ?? null,
          outcomes: work.flatMap((w) => w.cards.filter((c) => c.outcome)),
          watermark: result.mode === 'log' ? result.headSeq : 0,
          next: null,
        });
      },
    },
    deps.registry,
  );
  const { command, context } = legacyContext(options, id);
  return {
    admission,
    profile2,
    current,
    workspaceOf,
    allowed: options.allowed,
    tap: (type: string, payload: unknown) => capture.capture(type, payload),
    async turn(
      peer: WorkerPeer,
      grant: WorkerGrant,
      workspace: string,
      prompt: string,
      sessionId?: string,
    ) {
      const workspaceId = id(workspace);
      const settings = await options.legacySettings(workspaceId);
      const receipt = requireAccepted(
        await admission.admit(
          {
            ...command(),
            workspaceId,
            prompt,
            settings,
            wait: { hookMs: 60000, questionMs: 300000 },
            ...(sessionId ? { sessionId: id(sessionId) } : {}),
          },
          context(peer, grant, workspaceId),
          1,
        ),
      );
      if (receipt.state === 'applied') return refuse('INTERNAL');
      return waitForSession(
        admission,
        receipt.work,
        deps.resolveTimeoutMs ?? 30000,
      );
    },
    async stop(peer: WorkerPeer, grant: WorkerGrant, sessionId: string) {
      const work = current(sessionId);
      if (!work) return { stopped: false };
      requireAccepted(
        await profile2.handlers['work.stop'](
          { ...command(), ...refOf(work) },
          context(peer, grant, work.workspaceId),
        ),
      );
      return { stopped: true };
    },
    async answer(
      peer: WorkerPeer,
      grant: WorkerGrant,
      params: WorkerMethodParams<'permission.respond'>,
    ) {
      const work = current(params.sessionId);
      if (
        !work ||
        !work.cards.some(
          (c) =>
            c.requestId === params.requestId &&
            c.kind === 'permission' &&
            !c.outcome,
        )
      )
        return refuse('ALREADY_ANSWERED');
      const value =
        params.decision === 'allow'
          ? { decision: 'allow' as const }
          : { decision: 'deny' as const, reason: params.reason };
      requireAccepted(
        await profile2.handlers['permission.respond'](
          {
            ...command(),
            ...refOf(work),
            requestId: id(params.requestId),
            value,
          },
          context(peer, grant, work.workspaceId),
        ),
      );
      return { applied: true as const };
    },
  };
}
