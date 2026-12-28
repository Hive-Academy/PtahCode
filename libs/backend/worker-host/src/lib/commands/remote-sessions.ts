import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import type { DriverHolder } from '@ptah-extension/platform-core';
import type {
  ISdkPermissionHandler,
  PermissionRequest,
  RpcMethodResult,
  SessionTurnPhase,
} from '@ptah-extension/shared';
import type {
  ControlFrame,
  RemoteMethod,
  RemoteSessionSummary,
  WorkerErrorCode,
  WorkerGrant,
  WorkerMethodParams,
  WorkerMethodResult,
} from '@ptah-extension/worker-protocol';
import type {
  CapturedEvent,
  HistoryReader,
  RpcHandlerPort,
  RpcSpec,
  SessionLogWriter,
  WorkerHandlers,
  WorkerMethodHandler,
  WorkerPeer,
} from '@ptah-extension/worker-runtime';
import {
  createWorkWatch,
  fitLegacy,
  legacyFrame,
  legacySnapshot,
  type HostOptions,
  type WorkWatchDeps,
} from './work-watch';
export type { RemoteSessionLogs } from './work-watch';

/** Routing key for an event of a worker tab whose session ID is not known yet. */
const TAB_KEY = 'tab:';
const TURN_END_EVENTS = new Set([
  'session:turnEnded',
  'session:turnFailed',
  'chat:sessionEnded',
]);
/**
 * The engine's turn phases that say a turn ended; `isTerminalTurnPhase` in
 * `@ptah-extension/shared` is the same set.
 */
const TERMINAL_TURN_PHASES: ReadonlySet<string> = new Set<SessionTurnPhase>([
  'awaiting-background',
  'sleeping',
  'idle',
  'failed',
]);
/** W6: `session.start` answers after `session:id-resolved` or fails. */
const RESOLUTION_TIMEOUT_MS = 30_000;
/** Tab-only permission requests held per starting tab. */
const HELD_PERMISSIONS_LIMIT = 100;
const SESSION_LIST_LIMIT = 500;

/** A refusal whose code the connection maps to fixed wire copy. */
export class RemoteMethodError extends Error {
  constructor(readonly code: WorkerErrorCode) {
    super(code);
    this.name = 'RemoteMethodError';
  }
}

export interface RemoteSessionDeps extends WorkWatchDeps {
  rpc: RpcHandlerPort;
  history: HistoryReader;
  permissions: ISdkPermissionHandler;
  machineInfo: (grant: WorkerGrant) => WorkerMethodResult<'machine.info'>;
  /** `WORKER_CLOSE_CODES.REVOKED`, sent after `token.revokeSelf`. */
  revokedCloseCode: number;
  /**
   * Revokes the token and closes its other live connections; the caller's
   * own connection (`callerId`) closes after its reply.
   */
  revokeToken: (tokenId: string, callerId: string) => Promise<void>;
  requestRelease: (sessionId: string) => Promise<string>;
}

type WorkWatch = Awaited<ReturnType<typeof createWorkWatch>>;
export interface RemoteSessions {
  install(options: HostOptions): Promise<WorkWatch>;
  /** The synchronous push tap (W7): classify, route and enqueue only. */
  tap(type: string, payload: unknown): void;
  handle(
    method: string,
    params: unknown,
    grant: WorkerGrant,
    peer: WorkerPeer,
  ): Promise<unknown>;
  /**
   * Shutdown, after the listener closed and before the logs close: refuses
   * new turns, cancels or awaits pending starts and aborts admitted turns.
   */
  drain(): Promise<void>;
  /** Frees every driver lock this process holds. */
  releaseLocks(): Promise<void>;
  /** Wire into `SessionLogWriterOptions.onAppendFailed`. */
  onAppendFailed(sessionId: string): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(record: Record<string, unknown> | undefined, key: string) {
  const value = record?.[key];
  return typeof value === 'string' && value ? value : undefined;
}

function isPermissionRequest(
  value: Record<string, unknown>,
): value is Record<string, unknown> & PermissionRequest {
  return typeof value.id === 'string' && typeof value.toolName === 'string';
}

/**
 * The `turn_state` event a `chat:chunk` carries, or undefined. A
 * retirement-only state reports background work after its turn ended, so it
 * never ends a turn.
 */
function turnStateOf(record: Record<string, unknown> | undefined) {
  const event = isRecord(record?.event) ? record.event : undefined;
  if (event?.eventType !== 'turn_state' || event.retirementOnly === true)
    return undefined;
  const phase = text(event, 'phase');
  const revision = event.revision;
  if (!phase || typeof revision !== 'number') return undefined;
  return {
    sessionId: text(event, 'sessionId') ?? text(record, 'sessionId'),
    tabId: text(record, 'tabId'),
    terminal: TERMINAL_TURN_PHASES.has(phase),
    revision,
  };
}

/** `session.start`'s `name` limit in `@ptah-extension/worker-protocol`. */
export const SESSION_NAME_MAX_LENGTH = 256;
/**
 * C0 and C1 controls, bidi embeddings, overrides, isolates and marks, and
 * zero-width characters: the set the Machines view drops from display text.
 */
const UNSAFE_NAME_CHARACTERS =
  // eslint-disable-next-line no-control-regex -- matching control characters is the purpose: they are removed.
  /[\u0000-\u001F\u007F-\u009F\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;
/** Controls that separate words; they become a space. */
const SEPARATING_CONTROL = /[\t\n\v\f\r\u0085]/;

/**
 * A session name from its first prompt, cleaned the way the Machines view
 * cleans display text: controls and invisible characters dropped (word
 * separators become a space), whitespace collapsed, trimmed, and cut at
 * {@link SESSION_NAME_MAX_LENGTH} UTF-16 units (the `session.start` name
 * schema's measure) with an ellipsis, never inside a surrogate pair. Undefined
 * when nothing is left, so the engine falls back to its dated name.
 */
export function sessionNameFromPrompt(prompt: string): string | undefined {
  const clean = prompt
    .replace(UNSAFE_NAME_CHARACTERS, (char) =>
      SEPARATING_CONTROL.test(char) ? ' ' : '',
    )
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return undefined;
  if (clean.length <= SESSION_NAME_MAX_LENGTH) return clean;
  // Whole code points that fit with room for the one-unit ellipsis.
  let cut = '';
  for (const point of clean) {
    if (cut.length + point.length > SESSION_NAME_MAX_LENGTH - 1) break;
    cut += point;
  }
  return cut.trimEnd() + '\u2026';
}

function isCapturedEvent(value: unknown): value is CapturedEvent {
  return (
    isRecord(value) && typeof value.type === 'string' && 'payload' in value
  );
}

/**
 * Binds a handler to its method's parsed params. `dispatchWorkerMethod`
 * parses `params` with this method's schema before any handler runs, so the
 * narrowing is the schema's own output type.
 */
function method<M extends RemoteMethod>(
  handler: (
    params: WorkerMethodParams<M>,
    grant: WorkerGrant,
  ) => Promise<WorkerMethodResult<M>>,
): WorkerMethodHandler {
  return (params, grant) => handler(params as WorkerMethodParams<M>, grant);
}

/** Composes the worker-runtime session pieces behind the remote method table. */
export function createRemoteSessions(deps: RemoteSessionDeps): RemoteSessions {
  const { runtime } = deps;
  const rpc = new runtime.InProcessRpc(deps.rpc, (ref, error) =>
    deps.log(`[ptah-worker] in-process RPC failed (ref ${ref}): ${error}`),
  );
  const owner: DriverHolder = {
    kind: 'worker',
    hostname: hostname(),
    pid: process.pid,
    label: `Ptah worker on ${hostname()}`,
    acquiredAt: new Date().toISOString(),
    responding: true,
  };
  const writerOf = (sessionId: string): SessionLogWriter => {
    const writer = deps.logs.findWriter(sessionId);
    if (!writer) throw new runtime.SessionLogFailedError();
    return writer;
  };
  const errorName = (error: unknown): string =>
    error instanceof Error ? error.name : 'unknown';
  /** Releases one session's driver lock: the gated operator path, then directly. */
  const releaseLock = async (sessionId: string): Promise<void> => {
    try {
      await deps.requestRelease(sessionId);
    } catch (error) {
      deps.log(
        `[ptah-worker] lock release request failed: ${errorName(error)}`,
      );
    }
    for (const held of deps.lock.held()) {
      if (held.sessionId !== sessionId) continue;
      try {
        await deps.lock.release(held.sessionId, held.nonce);
      } catch (error) {
        deps.log(`[ptah-worker] lock release failed: ${errorName(error)}`);
      }
    }
  };
  const transcript = new runtime.Transcript(deps.history, deps.lock, owner);
  const driver = new runtime.SessionDriver(
    rpc,
    transcript,
    deps.metadata,
    writerOf,
    deps.providerReady,
    deps.maxActiveTurns,
    {
      resolveTimeoutMs: deps.resolveTimeoutMs ?? RESOLUTION_TIMEOUT_MS,
      // An admitted turn that never registered was aborted: free its lock.
      onAbandoned: (sessionId) => void releaseLock(sessionId),
      // The engine ended a start that never reported its session.
      onUnresolvedEnded: () => void releaseUnattributed(),
    },
  );
  /**
   * True when a held lock's session is one this worker started or continued.
   * The engine binds a new session's lock when it resolves the session ID,
   * so a held lock of any other session may belong to a start that never
   * reported its session (`session:id-resolved` lost or late).
   */
  const attributable = (sessionId: string): boolean =>
    tabsBySession.has(sessionId);
  /**
   * Frees the drive locks no known session explains, once no started turn is
   * still waiting for its session: none of them can belong to a running turn.
   */
  const releaseUnattributed = async (): Promise<void> => {
    if (driver.unresolvedStarts() > 0) return;
    const sessions = new Set(
      deps.lock
        .held()
        // A refresh lock is a transcript read, never a turn of this worker.
        .filter((held) => held.purpose !== 'refresh')
        .map((held) => held.sessionId),
    );
    for (const sessionId of sessions)
      if (!attributable(sessionId) && !driver.running(sessionId))
        await releaseLock(sessionId);
  };
  const workspaceById = (workspaceId: string) =>
    deps.registry.list().find((item) => item.workspaceId === workspaceId);
  const listSessions = async (workspaceId: string) => {
    const workspace = workspaceById(workspaceId);
    if (!workspace) throw new RemoteMethodError('NOT_FOUND_OR_FORBIDDEN');
    // The engine authorizes session reads and turns against its own folders.
    deps.workspaces.addFolder(workspace.path);
    const result = await rpc.call(
      'session:list',
      { workspacePath: workspace.path, limit: SESSION_LIST_LIMIT },
      runtime.IN_PROCESS_SPECS['session:list'] as unknown as RpcSpec<
        RpcMethodResult<'session:list'>
      >,
    );
    if (!result.ok) throw new RemoteMethodError(result.error.code);
    return result.value.sessions;
  };
  const sessionIndex = new runtime.WorkerSessionIndex(async (workspaceId) =>
    (await listSessions(workspaceId)).map((session) => session.id),
  );
  let watch: WorkWatch | undefined;
  const authorizer = new runtime.WorkerAuthorizer(deps.machineId, sessionIndex);
  /** requestId → sessionId, so `permission:auto-resolved` reaches its log. */
  const permissionSessions = new Map<string, string>();
  // An unanswered remote request is denied after 60 s (decision 27); the
  // expiry writes the same answered record a controller's reply would.
  const pending = new runtime.PendingPermissionIndex(deps.permissions, {
    findWriter: (sessionId) => deps.logs.findWriter(sessionId),
    onExpired: (requestId) => permissionSessions.delete(requestId),
  });
  const tabsBySession = new Map<string, string>();
  /** peer id → session id → unsubscribe. */
  const subscriptions = new Map<string, Map<string, () => void>>();

  const deliver = (sessionId: string, event: unknown): void => {
    if (!isCapturedEvent(event)) return;
    // Only sessions this worker drives have a log; other events are not ours.
    const writer = deps.logs.findWriter(sessionId);
    if (!writer) return;
    // degradation-audit: reported - an append failure degrades the writer,
    // which aborts the turn and sends subscribers ctl session-state.
    writer.enqueue(event.type, event.payload).catch(() => undefined);
  };

  const routeKey = (payload: unknown): string | null => {
    const record = isRecord(payload) ? payload : undefined;
    const tabId = text(record, 'tabId');
    if (tabId) {
      const fromTab = driver.sessionForTab(tabId);
      if (fromTab) return fromTab;
      if (driver.admittingTab(tabId)) return `${TAB_KEY}${tabId}`;
    }
    const sessionId = text(record, 'sessionId');
    if (sessionId) return sessionId;
    const requestId = text(record, 'id');
    return (requestId && permissionSessions.get(requestId)) || null;
  };

  const capture = new runtime.WorkerEventCapture(routeKey, (key, event) => {
    if (key.startsWith(TAB_KEY))
      driver.route(key.slice(TAB_KEY.length), event, deliver);
    else driver.routeSession(key, event, deliver);
  });

  const unsubscribe = (peerId: string, sessionId: string): void => {
    const peerSubscriptions = subscriptions.get(peerId);
    peerSubscriptions?.get(sessionId)?.();
    peerSubscriptions?.delete(sessionId);
  };

  const subscribe = (
    peer: WorkerPeer,
    sessionId: string,
    writer: SessionLogWriter,
    fromSeq: number,
    authorized: () => boolean,
  ): void => {
    // After the attach result is sent: read the head, register with the
    // fan-out and replay up to it in one synchronous step (W7), so no live
    // frame can fall between the replay and the subscription.
    peer.afterReply(() => {
      unsubscribe(peer.id, sessionId);
      let peerSubscriptions = subscriptions.get(peer.id);
      if (!peerSubscriptions) {
        const created = new Map<string, () => void>();
        peerSubscriptions = created;
        subscriptions.set(peer.id, created);
        peer.onClose(() => {
          for (const stop of created.values()) stop();
          subscriptions.delete(peer.id);
        });
      }
      const replayTo = writer.head;
      const subscription = writer.fanOut.subscribe(
        (frame) => {
          if (authorized()) peer.send(frame);
          else unsubscribe(peer.id, sessionId);
        },
        replayTo,
        fitLegacy,
      );
      peerSubscriptions.set(sessionId, subscription.unsubscribe);
      for (const frame of writer.log.replay(fromSeq, replayTo))
        if (authorized()) peer.send(legacyFrame(frame));
      subscription.finishReplay();
    });
  };

  /**
   * True when this process's lock on the session is only the engine's idle
   * record: the engine keeps its record, and so its drive lock, after a turn
   * ends (success or failure). It needs all of:
   * - a session this worker started or continued, with no turn of this
   *   driver that may still run;
   * - a held drive lock of this process (not a refresh, not releasing);
   * - the engine's own turn state (`session:status`) saying the turn ended
   *   (`idle` or `failed`) with no background tasks and no session crons. This covers a turn admitted by any other
   *   in-process path, which `driver.running` cannot see.
   * Any doubt (status refused, no turn state, generating, background work)
   * answers false, so the lock is listed as a running driver.
   */
  const idleEngineSession = async (sessionId: string): Promise<boolean> => {
    if (!attributable(sessionId) || driver.running(sessionId)) return false;
    const drive = deps.lock
      .held()
      .some(
        (held) =>
          held.sessionId === sessionId &&
          held.purpose === 'drive' &&
          held.state === 'held',
      );
    if (!drive) return false;
    const status = await rpc.call(
      'session:status',
      { sessionId },
      runtime.IN_PROCESS_SPECS['session:status'] as unknown as RpcSpec<
        RpcMethodResult<'session:status'>
      >,
    );
    if (!status.ok || status.value.isStreaming) return false;
    const turn = status.value.turnState;
    // A failed turn keeps the background tasks and crons it reported
    // (`settleTurn` picks `failed` first): those still count as running.
    return (
      (turn?.phase === 'idle' || turn?.phase === 'failed') &&
      turn.backgroundTasks?.length === 0 &&
      turn.sessionCrons?.length === 0
    );
  };
  const holderOf = async (sessionId: string) => {
    try {
      return await deps.lock.holder(sessionId);
    } catch (error) {
      // degradation-audit: reported - the list omits the driver; attach and
      // continue still decide on the lock itself and fail closed.
      deps.log(
        `[ptah-worker] driver lock holder read failed: ${error instanceof Error ? error.name : 'unknown'}`,
      );
      return null;
    }
  };

  const handlersFor = (peer: WorkerPeer): WorkerHandlers => ({
    'machine.info': method<'machine.info'>(async (_params, grant) =>
      deps.machineInfo(grant),
    ),
    'workspaces.list': method<'workspaces.list'>(async (_params, grant) =>
      deps.registry
        .list()
        .filter((item) => grant.workspaceIds.includes(item.workspaceId))
        .map((item) => ({
          workspaceId: item.workspaceId,
          name: item.name,
          path: item.path,
        })),
    ),
    'sessions.list': method<'sessions.list'>(async ({ workspaceId }) => {
      const sessions = await listSessions(workspaceId);
      return Promise.all(
        sessions.map(async (session): Promise<RemoteSessionSummary> => {
          sessionIndex.remember(session.id, workspaceId);
          const driving =
            !!watch?.current(session.id) || driver.driving(session.id);
          // The engine's idle record keeps this process's lock between
          // turns; that lock is not a running driver.
          const idleHere = !driving && (await idleEngineSession(session.id));
          const holder =
            driving || idleHere ? null : await holderOf(session.id);
          const driverInfo = driving
            ? { kind: owner.kind, label: owner.label }
            : holder
              ? { kind: holder.kind, label: holder.label }
              : undefined;
          return {
            sessionId: session.id,
            title: session.name.slice(0, 1024),
            state: driverInfo ? 'running' : 'idle',
            ...(driverInfo ? { driver: driverInfo } : {}),
            updatedAt: session.lastActivityAt,
            provider: session.providerId || 'claude',
            logged: !!deps.logs.findWriter(session.id)?.latestMark,
          };
        }),
      );
    }),
    'session.attach': method<'session.attach'>(
      async ({ sessionId, afterSeq, epoch }, grant) => {
        const workspaceId = await watch?.workspaceOf(sessionId);
        const authorized = () =>
          !watch ||
          !!(
            workspaceId &&
            grant.workspaceIds.includes(workspaceId) &&
            peer.tokenId &&
            watch.allowed(peer.tokenId, workspaceId)
          );
        if (!authorized())
          throw new RemoteMethodError('NOT_FOUND_OR_FORBIDDEN');
        const writer = deps.logs.findWriter(sessionId) ?? null;
        const log = writer?.log ?? null;
        // Another epoch is another log: answer as a fresh attach, whose
        // result carries the current epoch (W7 resync).
        const from =
          epoch !== undefined && log && epoch !== log.epoch
            ? undefined
            : afterSeq;
        const result = watch?.current(sessionId)
          ? await transcript.attach(sessionId, log, writer, from, true)
          : await driver.attach(sessionId, log, writer, from);
        if (!authorized())
          throw new RemoteMethodError('NOT_FOUND_OR_FORBIDDEN');
        if (result.mode === 'snapshot') {
          peer.afterReply(() => unsubscribe(peer.id, sessionId));
          return legacySnapshot(result);
        }
        if (result.mode === 'log' && writer)
          subscribe(peer, sessionId, writer, result.fromSeq, authorized);
        return result;
      },
    ),
    'session.detach': method<'session.detach'>(async ({ sessionId }) => {
      unsubscribe(peer.id, sessionId);
      return {};
    }),
    'session.start': method<'session.start'>(
      async ({ workspaceId, prompt, name }, grant) => {
        if (watch) return watch.turn(peer, grant, workspaceId, prompt);
        const workspace = workspaceById(workspaceId);
        if (!workspace) throw new RemoteMethodError('NOT_FOUND_OR_FORBIDDEN');
        deps.workspaces.addFolder(workspace.path);
        const tabId = randomUUID();
        try {
          // Named after its first prompt, as the live view titles it; the
          // engine names a session with no usable prompt by its date.
          const sessionName = name ?? sessionNameFromPrompt(prompt);
          const turn = await driver.start(
            {
              tabId,
              prompt,
              workspacePath: workspace.path,
              ...(sessionName ? { name: sessionName } : {}),
            },
            async (sessionId) => {
              await deps.logs.openSession(sessionId);
              sessionIndex.remember(sessionId, workspaceId);
              tabsBySession.set(sessionId, tabId);
            },
            deliver,
          );
          return { sessionId: turn.sessionId, turnId: turn.turnId };
        } finally {
          // A timed-out start can still resolve: its held requests are bound
          // on the late `session:id-resolved` (see tap). Otherwise nothing
          // can answer them, so they are denied now.
          if (!driver.awaitingSession(tabId)) pending.denyHeld(tabId);
        }
      },
    ),
    'session.continue': method<'session.continue'>(
      async ({ sessionId, prompt }, grant) => {
        if (deps.logs.findWriter(sessionId)?.degraded)
          throw new runtime.SessionLogFailedError();
        const workspaceId = await sessionIndex.workspaceOf(sessionId, grant);
        const workspace = workspaceId ? workspaceById(workspaceId) : undefined;
        if (!workspace) throw new RemoteMethodError('NOT_FOUND_OR_FORBIDDEN');
        deps.workspaces.addFolder(workspace.path);
        if (watch && workspaceId) {
          const { turnId } = await watch.turn(
            peer,
            grant,
            workspaceId,
            prompt,
            sessionId,
          );
          return { turnId };
        }
        await deps.logs.openSession(sessionId);
        const tabId = tabsBySession.get(sessionId) ?? randomUUID();
        tabsBySession.set(sessionId, tabId);
        const turn = await driver.continue(sessionId, tabId, prompt);
        return { turnId: turn.turnId };
      },
    ),
    'session.stop': method<'session.stop'>(async ({ sessionId }, grant) => {
      if (watch) return watch.stop(peer, grant, sessionId);
      if (!driver.driving(sessionId)) return { stopped: false };
      // A refused chat:abort leaves the turn running: report it, keep the slot.
      if (!(await driver.abort(sessionId)))
        throw new RemoteMethodError('INTERNAL');
      return { stopped: true };
    }),
    'permission.respond': method<'permission.respond'>(
      async ({ sessionId, requestId, decision, reason }, grant) => {
        if (watch)
          return watch.answer(peer, grant, {
            sessionId,
            requestId,
            decision,
            reason,
          });
        const writer = deps.logs.findWriter(sessionId);
        if (!writer) throw new runtime.PermissionAnswerError();
        const by =
          (peer.tokenId && deps.clientName(peer.tokenId)) || 'Remote client';
        await pending.answer(
          sessionId,
          { id: requestId, decision, ...(reason ? { reason } : {}) },
          by.slice(0, 128),
          writer,
        );
        permissionSessions.delete(requestId);
        return { applied: true };
      },
    ),
    'token.revokeSelf': method<'token.revokeSelf'>(async () => {
      if (!peer.tokenId) throw new RemoteMethodError('NOT_FOUND_OR_FORBIDDEN');
      await deps.revokeToken(peer.tokenId, peer.id);
      peer.afterReply(() => {
        const goodbye: ControlFrame = {
          v: 1,
          kind: 'ctl',
          type: 'goodbye',
          payload: { reason: 'revoked' },
        };
        peer.send(goodbye);
        peer.close(deps.revokedCloseCode);
      });
      return {};
    }),
  });

  return {
    async install(options) {
      if (watch) throw new Error('Engine already installed');
      watch = await createWorkWatch(deps, sessionIndex, transcript, options);
      return watch;
    },
    onAppendFailed: driver.onAppendFailed,
    tap(type, payload) {
      if (watch) return watch.tap(type, payload);
      const record = isRecord(payload) ? payload : undefined;
      if (
        type === 'permission:request' &&
        record &&
        isPermissionRequest(record)
      ) {
        const tabId = text(record, 'tabId');
        const sessionId =
          text(record, 'sessionId') ??
          (tabId ? driver.knownSession(tabId) : undefined);
        if (sessionId) {
          pending.add(record, sessionId);
          permissionSessions.set(record.id, sessionId);
        } else if (tabId && driver.awaitingSession(tabId)) {
          // Bound to its session when `session:id-resolved` arrives; its
          // 60 s deadline runs from now on (decision 27).
          if (pending.heldCount(tabId) < HELD_PERMISSIONS_LIMIT)
            pending.hold(record, tabId);
          else {
            // Over the hold limit: deny now, so the SDK never waits on a
            // request that no deadline covers (decision 27).
            deps.log('[ptah-worker] held permission request denied: limit');
            deps.permissions.cancelRequest?.(
              record.id,
              'host-delivery-failed',
              'Too many remote permission requests are pending',
            );
            return;
          }
        }
      } else if (type === 'permission:auto-resolved') {
        const requestId = text(record, 'id');
        if (requestId) pending.remove(requestId);
      } else if (type === 'permission:session-cleanup') {
        const sessionId = text(record, 'sessionId');
        if (sessionId) pending.clearSession(sessionId);
      } else if (type === 'session:id-resolved') {
        const tabId = text(record, 'tabId');
        const sessionId = text(record, 'realSessionId');
        if (tabId && sessionId) {
          driver.tabResolved(tabId, sessionId);
          for (const requestId of pending.bindTab(tabId, sessionId))
            permissionSessions.set(requestId, sessionId);
        }
      }
      capture.capture(type, payload);
      if (type === 'permission:auto-resolved') {
        const requestId = text(record, 'id');
        if (requestId) permissionSessions.delete(requestId);
      }
      // After capture, so the terminal event precedes the end record. A turn
      // still being admitted ends right after it registers.
      if (TURN_END_EVENTS.has(type))
        driver
          .terminal(text(record, 'sessionId'), text(record, 'tabId'))
          .catch((error: unknown) =>
            deps.log(
              `[ptah-worker] turn end record failed: ${errorName(error)}`,
            ),
          );
      // The engine's turn state ends a turn the SDK interrupted (a denied
      // tool), where no `session:turnEnded` follows.
      const turnState = type === 'chat:chunk' ? turnStateOf(record) : undefined;
      if (turnState)
        driver
          .turnState(turnState)
          .catch((error: unknown) =>
            deps.log(
              `[ptah-worker] turn end record failed: ${errorName(error)}`,
            ),
          );
    },

    async handle(name, params, grant, peer) {
      const outcome = await runtime.dispatchWorkerMethod(
        name,
        params,
        grant,
        authorizer,
        handlersFor(peer),
      );
      if (!outcome.ok) throw new RemoteMethodError(outcome.error.code);
      return outcome.value;
    },

    async drain() {
      // The listener is closed, so no answer can arrive: stop every expiry
      // timer before the logs close.
      pending.dispose();
      const { unresolvedTabs, failedAborts } = await driver.drain();
      if (unresolvedTabs.length > 0)
        deps.log(
          `[ptah-worker] ${unresolvedTabs.length} started turn(s) never reported a session and could not be aborted`,
        );
      if (failedAborts.length > 0)
        deps.log(
          `[ptah-worker] chat:abort was refused for ${failedAborts.length} turn(s)`,
        );
    },

    async releaseLocks() {
      // The process is stopping: a lock still held now would be stranded.
      // A turn whose chat:abort was refused may still run, so its lock stays
      // held until the engine ends it; it dies with this process at worst.
      // A start that never reported its session may still run too, and its
      // lock is keyed by a session this worker never learned: while one
      // exists, every lock no known session explains stays held.
      const sessions = new Set(deps.lock.held().map((held) => held.sessionId));
      const unresolved = driver.unresolvedStarts();
      let kept = 0;
      let unattributed = 0;
      for (const sessionId of sessions) {
        if (watch?.current(sessionId) || driver.running(sessionId)) kept += 1;
        else if (unresolved > 0 && !attributable(sessionId)) unattributed += 1;
        else await releaseLock(sessionId);
      }
      if (kept > 0)
        deps.log(
          `[ptah-worker] kept the driver lock of ${kept} turn(s) that may still run`,
        );
      if (unattributed > 0)
        deps.log(
          `[ptah-worker] kept ${unattributed} driver lock(s) that may belong to ${unresolved} start(s) that never reported a session`,
        );
    },
  };
}
