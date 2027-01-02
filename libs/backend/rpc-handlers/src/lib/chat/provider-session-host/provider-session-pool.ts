/**
 * ProviderSessionPool — the single host-side owner of provider-session
 * processes (plan decision A15). It keys live sessions by chat session id,
 * serialises open/load/close per id, enforces a host-wide live cap with LRU
 * eviction of idle entries, closes idle entries, mints and revokes the Ptah
 * MCP caller credential of each process, and records pids for the crash
 * sweep. The chat adapter, the history port and per-tab close all go
 * through it.
 */
import { resolve } from 'node:path';
import {
  ProviderSessionChatAdapterError,
  type ProviderSessionReleaseReason,
} from '@ptah-extension/agent-sdk';
import {
  INTERACTIVE_MCP_CREDENTIAL_MAX_AGE_MS,
  type IMcpCallerCredentials,
  type McpCallerToolProfile,
} from '@ptah-extension/platform-core';
import {
  type ProviderAvailableCommand,
  type ProviderSession,
  type ProviderSessionAttach,
  type AcpProviderSessionOpenRequest,
  type PiProviderSessionOpenRequest,
  type ProviderSessionOpenRequest,
  type ProviderSessionRuntime,
  type ProviderSessionSpawnedProcess,
} from '@ptah-extension/provider-session-contracts';
import type {
  FlatStreamEventUnion,
  ProviderSessionProfileId,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import type { CustomAcpLaunch, CustomAcpOpen } from './custom-acp-agents-port';
import type { ProviderSessionPidLedger } from './provider-session-pid-ledger';
import { ProviderLiveHistory } from './provider-live-history';
import { sameWorkspaceRoot } from '../../utils/workspace-authorization';

/** Host-wide live process cap (agy unpacks about 1 GB per process). */
export const PROVIDER_SESSION_MAX_LIVE = 3;
/** An entry with no turn for this long is closed by the sweep. */
export const PROVIDER_SESSION_IDLE_CLOSE_MS = 10 * 60 * 1000;
/** One sweep per pool. */
export const PROVIDER_SESSION_SWEEP_INTERVAL_MS = 60 * 1000;
/** A history read covers an agy cold start. */
export const PROVIDER_SESSION_HISTORY_TIMEOUT_MS = 90 * 1000;
/** Bound of one entry's close. */
export const PROVIDER_SESSION_CLOSE_TIMEOUT_MS = 5 * 1000;
const SEND_LOAD_TIMEOUT_MS = 20_000;

/** Only the runtime load, never admission, build or prompt, can trigger resume. */
class SendLoadFailed extends Error {}

function canRetryLoad(error: unknown, timedOut: boolean): boolean {
  if (error instanceof ProviderSessionChatAdapterError) return false;
  const code =
    error && typeof error === 'object' && 'code' in error
      ? error.code
      : undefined;
  if (
    code === 'auth-required' ||
    code === 'server-auth-failed' ||
    code === 'binary-missing' ||
    code === 'ENOENT' ||
    (code === 'cancelled' && !timedOut)
  )
    return false;
  // ACP also reports authentication failures under generic setup codes.
  // Match its fixed diagnostics locally, without forwarding the message.
  if (!(error instanceof Error)) return true;
  return !(
    error.message.includes(' is not signed in:') ||
    error.message.includes(' authentication unavailable. Retry.') ||
    error.message.includes(
      'does not advertise gemini-api-key authentication.',
    ) ||
    error.message.startsWith('Gemini API key required.')
  );
}

/** The runtime a profile opens through, with what its agent advertises. */
export interface ProviderSessionPoolRuntime {
  readonly profile?: ProviderSessionProfileId;
  readonly runtime: ProviderSessionRuntime;
  /** The agent advertises `session/load` (native history replay). */
  readonly load: boolean;
}

/** What the pool hands the request builder for one open. */
export interface ProviderSessionPoolOpenContext {
  /** Raw Ptah MCP caller token; absent when no credential could be minted. */
  readonly mcpToken?: string;
  /** Chosen by the pool; absent for a new session. */
  readonly attach?: ProviderSessionAttach;
  /** What `resolveCustomAcp` answered for this open. */
  readonly customAcp?: CustomAcpOpen;
}

interface PoolRequestBase {
  readonly providerId?: string;
  readonly keyRevision?: number;
  /** Recheck after waiting on the lock or a process slot. */
  assertCurrent?(): void;
  /**
   * Custom agents only: finds the program and reads the secrets, once per
   * open. It rejects before a live entry is closed and before any spawn.
   */
  resolveCustomAcp?(): Promise<CustomAcpOpen>;
  /** Workspace the credential is bound to. */
  readonly workspaceRoot: string;
  /** Stored native id. Antigravity tries to collect replay before sending. */
  readonly nativeSessionId?: string;
  /** False: the session attaches no Ptah MCP, so no credential is minted. */
  readonly ptahMcp?: boolean;
  /** Main chat must not open a tool-less process when Ptah MCP was requested. */
  readonly requirePtahMcp?: boolean;
  /** Bound into the credential; `apps` limits the caller to the Apps tools. */
  readonly toolProfile?: McpCallerToolProfile;
  /**
   * Fingerprint of the open options a running process cannot change (its MCP
   * set and tool profile). A live entry opened with a different key (a
   * history read's open, adopted by a send) is reopened by `acquire`.
   */
  readonly openOptionsKey?: string;
}

/** Build only on open, under the session lock and before reserving a slot. */
type BuiltRequest<P extends ProviderSessionOpenRequest> = P | Promise<P>;

export type ProviderSessionPoolRequest = PoolRequestBase &
  (
    | {
        readonly profile: Exclude<ProviderSessionProfileId, 'pi'>;
        build(
          context: ProviderSessionPoolOpenContext,
        ): BuiltRequest<AcpProviderSessionOpenRequest>;
      }
    | {
        readonly profile: 'pi';
        readonly ptahMcp?: never;
        readonly requirePtahMcp?: never;
        readonly toolProfile?: never;
        readonly providerId: 'ptah-pi';
        readonly openOptionsKey: string;
        assertCurrent(): void;
        build(
          context: Pick<ProviderSessionPoolOpenContext, 'attach'>,
        ): BuiltRequest<PiProviderSessionOpenRequest>;
      }
  );

export interface ProviderSessionPoolHistory {
  readonly events: FlatStreamEventUnion[];
}

/**
 * Why a caller gives a session back: the adapter's reasons
 * (`ProviderSessionReleaseReason`, agent-sdk) plus the host-only paths
 * `deleted` (session:delete) and `crashed` (the process exited).
 */
export type ProviderSessionPoolReleaseReason =
  ProviderSessionReleaseReason | 'deleted' | 'crashed';

type CloseReason =
  | ProviderSessionPoolReleaseReason
  | 'idle'
  | 'evicted'
  | 'history-reopen'
  | 'options-changed'
  | 'key-changed'
  | 'shutdown';

export type ProviderSessionHistoryErrorReason =
  'history-unavailable' | 'busy' | 'timeout';

/**
 * A history read the pool refused or could not finish. The history router
 * maps every port failure to `nativeReadFailed`; the reason stays internal.
 */
export class ProviderSessionHistoryError extends Error {
  constructor(
    readonly reason: ProviderSessionHistoryErrorReason,
    options?: ErrorOptions,
  ) {
    super(`Provider-session history ${reason}`, options);
    this.name = 'ProviderSessionHistoryError';
  }
}

export interface ProviderSessionPoolDeps {
  readonly antigravityTemplates?: (
    scope: {
      workspaceRoot: string;
      providerId: string | undefined;
      sessionId: string;
    },
    fresh: boolean,
  ) => AcpProviderSessionOpenRequest['antigravityTemplates'];
  readonly invalidateCommands?: (scope: {
    sessionId: string;
    providerId?: string;
  }) => void;
  /**
   * The runtime injected for a profile; `undefined` when not bound in this
   * host. Called for every open, and the pool keeps no answer. A `custom-acp`
   * runtime carries the agent's secrets, so build a new one for each call
   * that has `customAcp`.
   */
  readonly runtimeFor: (
    profile: ProviderSessionProfileId,
    keyRevision?: number,
    providerId?: string,
    customAcp?: CustomAcpLaunch,
  ) => ProviderSessionPoolRuntime | undefined;
  readonly credentials?: Pick<IMcpCallerCredentials, 'issue' | 'revokeSubject'>;
  readonly pidLedger: ProviderSessionPidLedger;
  readonly logger: Pick<Logger, 'debug' | 'warn' | 'error'>;
}

interface PoolEntry {
  readonly workspaceRoot: string;
  readonly entryGeneration: number;
  detachCommands?: () => void;
  readonly providerId: string | undefined;
  readonly keyRevision: number | undefined;
  readonly sessionId: string;
  readonly profile: ProviderSessionProfileId;
  readonly session: ProviderSession;
  readonly history?: ProviderLiveHistory;
  readonly initialPermission: ProviderSessionOpenRequest['policy']['permission'];
  /** What this process actually received, which may differ from requested options. */
  readonly ptahAttached: boolean;
  /** Revoke key of this process's MCP credential; unique per open. */
  readonly credentialSubject: string | undefined;
  /** The open options it started with (`ProviderSessionPoolRequest.openOptionsKey`). */
  readonly openOptionsKey: string | undefined;
  readonly row: LedgerRow;
  lastActiveAt: number;
  retireAfterTurn?: boolean;
}

/**
 * The ledger row of one open's process. `watched`: the runtime reported the
 * spawn (`onSpawn`), so the row goes when the process exit is observed;
 * otherwise the pool records `getPid()` after the open and removes the row
 * only after a close that settled within the bound.
 */
interface LedgerRow {
  pid: number | undefined;
  watched: boolean;
  exited?: Promise<void>;
}

/** One open in flight; `dispose` aborts it and waits (bounded) for it to settle. */
interface OpenInFlight {
  readonly abort: AbortController;
  settled: Promise<unknown>;
}

export class ProviderSessionPool {
  /** Insertion order is LRU order: a touch re-inserts the entry. */
  private generation = 0;
  private readonly entries = new Map<string, PoolEntry>();
  private readonly locks = new Map<string, Promise<void>>();
  /** Opens in flight; they hold a cap slot before they own an entry. */
  private opening = 0;
  /** Every open not settled yet, so `dispose` can abort it. */
  private readonly inFlight = new Set<OpenInFlight>();
  private sweepTimer: ReturnType<typeof setInterval> | undefined;
  private disposed = false;
  /** Makes each open's credential subject unique (see `credentialSubject`). */
  private openSequence = 0;

  constructor(private readonly deps: ProviderSessionPoolDeps) {}
  peekAvailableCommands(scope: {
    sessionId: string;
    providerId: string;
    profile: ProviderSessionProfileId;
    workspaceRoot: string;
  }): readonly ProviderAvailableCommand[] | undefined {
    const entry = this.entries.get(scope.sessionId);
    if (
      !entry ||
      entry.profile !== 'antigravity' ||
      entry.profile !== scope.profile ||
      entry.providerId !== scope.providerId ||
      !sameWorkspaceRoot(entry.workspaceRoot, scope.workspaceRoot)
    )
      return undefined;
    return entry.session.getAvailableCommands?.();
  }

  private watchCommands(entry: PoolEntry): void {
    if (entry.profile !== 'antigravity') return;
    const { sessionId, entryGeneration, session } = entry;
    const notify = () => {
      const current = this.entries.get(sessionId);
      if (current === entry && current.entryGeneration === entryGeneration)
        this.invalidateCommands(entry);
    };
    entry.detachCommands = session.onCommandsUpdated?.(notify);
    if (session.getAvailableCommands?.() !== undefined) notify();
  }

  private invalidateCommands({ sessionId, providerId }: PoolEntry): void {
    try {
      this.deps.invalidateCommands?.({ sessionId, providerId });
    } catch (error) {
      this.deps.logger.warn('Command invalidation failed.', {
        sessionId,
        error,
      });
    }
  }

  /**
   * The live session for `sessionId`, opening (or resuming) one when none is
   * live. A live entry whose open options differ (a history read opened it
   * with Ptah MCP only) is closed and resumed with this request's options,
   * under this id's lock; only the old process's credential is revoked.
   */
  acquire(
    sessionId: string,
    request: ProviderSessionPoolRequest,
    signal?: AbortSignal,
  ): Promise<ProviderSession> {
    return this.withLock(sessionId, async () => {
      const live = this.entries.get(sessionId);
      request.assertCurrent?.();
      const changed = live && !sameConnection(live, request);
      if (changed && live.session.isTurnRunning())
        throw new ProviderSessionChatAdapterError('unavailable', 'acquire');
      if (
        live &&
        request.requirePtahMcp &&
        !live.ptahAttached &&
        live.session.isTurnRunning()
      )
        throw new ProviderSessionChatAdapterError(
          'unavailable',
          'mcp-attachment',
        );
      if (
        live &&
        !changed &&
        (!request.requirePtahMcp || live.ptahAttached) &&
        !mustReopen(live, request)
      )
        return this.touch(live).session;
      // The runtime is checked before the close: an unbound profile keeps
      // the live entry rather than leaving the tab with nothing.
      const customAcp = request.resolveCustomAcp
        ? await raceAbort(request.resolveCustomAcp(), signal)
        : undefined;
      // While the program and secrets were read, the agent may have changed
      // or a turn may have started; the live entry then stays.
      if (customAcp) request.assertCurrent?.();
      if (customAcp && live?.session.isTurnRunning())
        throw new ProviderSessionChatAdapterError('unavailable', 'acquire');
      const runtime = this.runtimeOf(request, 'acquire', customAcp?.launch);
      if (live) {
        // Model switches and warm options changes on the same Pi chat keep its
        // background jobs alive, whereas switching to another native session or
        // another provider closes the prior entry without idle preservation.
        const samePi = request.profile === 'pi' && live.profile === 'pi';
        const resumePi =
          samePi && request.nativeSessionId === live.session.nativeSessionId;
        const closeReason: CloseReason = resumePi
          ? 'idle'
          : samePi && request.nativeSessionId === undefined
            ? 'options-changed'
            : live.profile === 'pi'
              ? 'session-ended'
              : 'options-changed';
        await this.closeEntry(live, closeReason);
      }
      const { nativeSessionId, profile, providerId, keyRevision } = request;
      const attach: ProviderSessionAttach | undefined = nativeSessionId
        ? { nativeSessionId, method: 'resume', onFailure: 'error' }
        : undefined;
      if (attach && profile === 'antigravity' && runtime.load) {
        try {
          const loaded = await this.open(
            sessionId,
            request,
            runtime,
            { ...attach, method: 'load' },
            signal,
            true,
          );
          return loaded.session;
        } catch (error) {
          if (!(error instanceof SendLoadFailed)) throw error;
          signal?.throwIfAborted();
          request.assertCurrent?.();
          if (
            this.disposed ||
            request.providerId !== providerId ||
            request.profile !== profile ||
            request.keyRevision !== keyRevision ||
            request.nativeSessionId !== nativeSessionId
          )
            throw new ProviderSessionChatAdapterError('unavailable', 'acquire');
          this.deps.logger.warn(
            'Antigravity history load failed. Retrying with resume.',
          );
        }
      }
      const entry = await this.open(
        sessionId,
        request,
        runtime,
        attach,
        signal,
        false,
        customAcp,
      );
      return entry.session;
    });
  }

  /**
   * The native replay of `sessionId`, projected to the flat stream. Opens with
   * `load` and keeps the session as the tab's live entry, so the next send
   * needs no second spawn.
   */
  acquireForHistory(
    sessionId: string,
    request: ProviderSessionPoolRequest,
    signal?: AbortSignal,
  ): Promise<ProviderSessionPoolHistory> {
    return this.withLock(sessionId, async () => {
      const live = this.entries.get(sessionId);
      signal?.throwIfAborted();
      request.assertCurrent?.();
      if (
        live?.history &&
        sameConnection(live, request) &&
        request.nativeSessionId === live.session.nativeSessionId &&
        (!live.history.incomplete || live.session.isTurnRunning())
      ) {
        this.touch(live);
        return { events: live.history.snapshot() };
      }
      if (live?.session.isTurnRunning())
        throw new ProviderSessionHistoryError('busy');
      const customAcp = request.resolveCustomAcp
        ? await raceAbort(request.resolveCustomAcp(), signal)
        : undefined;
      if (customAcp) request.assertCurrent?.();
      if (customAcp && live?.session.isTurnRunning())
        throw new ProviderSessionHistoryError('busy');
      const runtime = this.deps.runtimeFor(
        request.profile,
        request.keyRevision,
        request.providerId,
        customAcp?.launch,
      );
      if (this.disposed || !runtime?.load || !request.nativeSessionId)
        throw new ProviderSessionHistoryError('history-unavailable');
      if (live) await this.closeEntry(live, 'history-reopen');
      const timeout = new AbortController();
      const timer = setTimeout(
        () => timeout.abort(new ProviderSessionHistoryError('timeout')),
        PROVIDER_SESSION_HISTORY_TIMEOUT_MS,
      );
      const unlink = linkAbort(signal, timeout);
      try {
        const entry = await this.open(
          sessionId,
          request,
          runtime,
          {
            nativeSessionId: request.nativeSessionId,
            method: 'load',
            onFailure: 'error',
          },
          timeout.signal,
          false,
          customAcp,
        );
        if (!entry.history)
          throw new ProviderSessionHistoryError('history-unavailable');
        return { events: entry.history.snapshot() };
      } finally {
        clearTimeout(timer);
        unlink();
      }
    });
  }

  /** Whether `session` is still the live entry of `sessionId` (no lock, O(1)). */
  holds(sessionId: string, session: ProviderSession): boolean {
    return this.entries.get(sessionId)?.session === session;
  }

  initialPermission(
    sessionId: string,
    session: ProviderSession,
  ): PoolEntry['initialPermission'] | undefined {
    const entry = this.entries.get(sessionId);
    return entry?.session === session ? entry.initialPermission : undefined;
  }

  /** Close one entry; a no-op when `sessionId` is not live. */
  release(
    sessionId: string,
    reason: ProviderSessionPoolReleaseReason,
  ): Promise<void> {
    return this.withLock(sessionId, async () => {
      const entry = this.entries.get(sessionId);
      if (entry) await this.closeEntry(entry, reason);
    });
  }

  /** Retire only the processes observed at notification time, never their replacements. */
  async retireStaleKeys(
    providerId: string,
    currentRevision: number | undefined,
  ): Promise<void> {
    if (this.disposed) return;
    const stale = [...this.entries.values()].filter(
      (entry) =>
        entry.providerId === providerId &&
        entry.keyRevision !== undefined &&
        entry.keyRevision !== currentRevision,
    );
    await Promise.all(
      stale.map((entry) =>
        this.withLock(entry.sessionId, async () => {
          if (this.disposed || this.entries.get(entry.sessionId) !== entry)
            return;
          if (entry.session.isTurnRunning()) entry.retireAfterTurn = true;
          else await this.closeEntry(entry, 'key-changed');
        }),
      ),
    );
  }

  /** Disable removes even busy Pi entries synchronously before a new generation can open. */
  async retirePi(sessionId?: string): Promise<void> {
    const entries = [...this.entries.values()].filter(
      (entry) =>
        entry.profile === 'pi' &&
        (sessionId === undefined || entry.sessionId === sessionId),
    );
    await Promise.all(entries.map((entry) => this.closeEntry(entry, 'reset')));
  }

  /** Close every live entry; the pool stays usable. */
  async releaseAll(): Promise<void> {
    await this.closeAll('reset');
  }

  /**
   * Close every entry (each bounded), abort every open in flight (the
   * runtime stops its process; a late session is closed) and stop the sweep;
   * later calls refuse. Waits for the aborted opens at most one close bound.
   */
  async dispose(): Promise<void> {
    this.disposed = true;
    this.stopSweep();
    const opens = [...this.inFlight];
    for (const open of opens)
      open.abort.abort(
        new ProviderSessionChatAdapterError('unavailable', 'acquire'),
      );
    await Promise.all([
      this.closeAll('shutdown'),
      withinBound(
        Promise.allSettled(opens.map((open) => open.settled)),
        PROVIDER_SESSION_CLOSE_TIMEOUT_MS,
      ),
    ]);
  }

  private async closeAll(reason: CloseReason): Promise<void> {
    const entries = [...this.entries.values()];
    await Promise.all(entries.map((entry) => this.closeEntry(entry, reason)));
  }

  private runtimeOf(
    request: ProviderSessionPoolRequest,
    operation: string,
    customAcp?: CustomAcpLaunch,
  ): ProviderSessionPoolRuntime {
    const runtime = this.disposed
      ? undefined
      : this.deps.runtimeFor(
          request.profile,
          request.keyRevision,
          request.providerId,
          customAcp,
        );
    if (!runtime)
      throw new ProviderSessionChatAdapterError('unavailable', operation);
    return runtime;
  }

  /**
   * Opens and registers one entry. On failure nothing stays: the slot, the
   * credential and any late session are released before the error rethrows.
   */
  private async open(
    sessionId: string,
    request: ProviderSessionPoolRequest,
    runtime: ProviderSessionPoolRuntime,
    attach: ProviderSessionAttach | undefined,
    callerSignal: AbortSignal | undefined,
    sendLoad = false,
    customAcp?: CustomAcpOpen,
  ): Promise<PoolEntry> {
    // Aborted by the caller or by `dispose`; the runtime stops the process.
    const abort = new AbortController();
    const unlink = linkAbort(callerSignal, abort);
    const opening = this.openTracked(
      sessionId,
      request,
      runtime,
      attach,
      abort.signal,
      sendLoad,
      customAcp,
    );
    const tracked: OpenInFlight = { abort, settled: opening };
    this.inFlight.add(tracked);
    try {
      return await opening;
    } finally {
      this.inFlight.delete(tracked);
      unlink();
    }
  }

  private async openTracked(
    sessionId: string,
    request: ProviderSessionPoolRequest,
    binding: ProviderSessionPoolRuntime,
    attach: ProviderSessionAttach | undefined,
    signal: AbortSignal,
    sendLoad: boolean,
    customAcp: CustomAcpOpen | undefined,
  ): Promise<PoolEntry> {
    const { runtime } = binding;
    if (
      (binding.profile !== undefined && binding.profile !== request.profile) ||
      (request.profile === 'pi' &&
        (binding.profile !== 'pi' || request.providerId !== 'ptah-pi'))
    )
      throw new ProviderSessionChatAdapterError(
        'unavailable',
        'provider-profile-mismatch',
      );
    let session: ProviderSession | undefined;
    let opening: Promise<ProviderSession> | undefined;
    let reserved = false;
    // One subject per open, so an older process's close (idle, eviction,
    // history reopen; not under this id's lock) never revokes a newer token.
    const credentialSubject =
      request.profile === 'pi'
        ? undefined
        : `${sessionId}#${++this.openSequence}`;
    const row: LedgerRow = { pid: undefined, watched: false };
    const onSpawn = (spawned: ProviderSessionSpawnedProcess): void =>
      this.watchSpawn(request.profile, row, spawned);
    try {
      // Built before a slot is taken: a refused build (CLI not installed)
      // evicts nobody.
      const built = await raceAbort(
        Promise.resolve().then(() =>
          request.profile === 'pi'
            ? request.build({ attach })
            : request.build({
                mcpToken:
                  !credentialSubject || request.ptahMcp === false
                    ? undefined
                    : this.issueCredential(
                        sessionId,
                        credentialSubject,
                        request,
                      ),
                attach,
                ...(customAcp ? { customAcp } : {}),
              }),
        ),
        signal,
      );
      const openRequest =
        built.profile === 'antigravity' &&
        built.consumer === 'chat' &&
        this.deps.antigravityTemplates
          ? {
              ...built,
              antigravityTemplates: this.deps.antigravityTemplates(
                {
                  workspaceRoot: built.policy.cwd,
                  providerId: request.providerId,
                  sessionId,
                },
                !attach,
              ),
            }
          : built;
      if (
        openRequest.profile !== request.profile ||
        (openRequest.profile === 'pi' && openRequest.runId !== sessionId)
      )
        throw new ProviderSessionChatAdapterError(
          'unavailable',
          'provider-profile-mismatch',
        );
      const ptahAttached =
        openRequest.profile !== 'pi' &&
        openRequest.mcp.some((server) => server.name === 'ptah');
      if (request.requirePtahMcp && !ptahAttached) {
        throw new ProviderSessionChatAdapterError(
          'unavailable',
          'mcp-attachment',
        );
      }
      await this.reserveSlot();
      reserved = true;
      opening = Promise.resolve().then(() => {
        request.assertCurrent?.();
        signal.throwIfAborted();
        if (sendLoad && openRequest.profile !== 'pi') {
          return this.loadBeforeSend(
            runtime,
            { ...openRequest, onSpawn, waitForProcessExit: true },
            signal,
            row,
          );
        }
        return runtime.open(
          openRequest.profile === 'pi'
            ? openRequest
            : { ...openRequest, onSpawn },
          signal,
        );
      });
      session = await raceAbort(opening, signal);
      request.assertCurrent?.();
      if (
        request.profile === 'pi' &&
        attach &&
        session.nativeSessionId !== attach.nativeSessionId
      )
        throw new ProviderSessionChatAdapterError(
          'unavailable',
          'pi-resume-mismatch',
        );
      if (this.disposed)
        throw new ProviderSessionChatAdapterError('unavailable', 'acquire');
      const entry: PoolEntry = {
        workspaceRoot: resolve(request.workspaceRoot),
        entryGeneration: ++this.generation,
        sessionId,
        profile: request.profile,
        providerId: request.providerId,
        keyRevision: request.keyRevision,
        session,
        history:
          binding.load &&
          request.profile !== 'pi' &&
          (request.profile === 'antigravity' || attach?.method === 'load')
            ? new ProviderLiveHistory(
                sessionId,
                session,
                this.deps.logger,
                attach?.method === 'resume',
              )
            : undefined,
        initialPermission: openRequest.policy.permission,
        ptahAttached,
        credentialSubject,
        openOptionsKey: request.openOptionsKey,
        row,
        lastActiveAt: Date.now(),
      };
      this.entries.set(sessionId, entry);
      this.watchCommands(entry);
      this.recordPid(entry);
      this.startSweep();
      return entry;
    } catch (error: unknown) {
      this.revokeCredential(credentialSubject);
      // An open that resolved late (timeout, abort, dispose) is closed here;
      // only this open's credential is revoked, so a newer open's stays valid.
      // A watched row goes with the process exit; nothing else was recorded.
      if (session) void this.closeProcess(session);
      else
        void opening?.then(
          (late) => this.closeProcess(late),
          () => undefined,
        );
      throw error;
    } finally {
      if (reserved) this.opening -= 1;
    }
  }

  /** The runtime stops its child on abort. Wait for teardown before releasing
   * the slot, including a late success that raced the deadline. */
  private async loadBeforeSend(
    runtime: ProviderSessionRuntime,
    request: AcpProviderSessionOpenRequest,
    signal: AbortSignal,
    row: LedgerRow,
  ): Promise<ProviderSession> {
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), SEND_LOAD_TIMEOUT_MS);
    try {
      let session: ProviderSession;
      try {
        session = await runtime.open(
          request,
          AbortSignal.any([signal, deadline.signal]),
        );
      } catch (error) {
        signal.throwIfAborted();
        if (!canRetryLoad(error, deadline.signal.aborted)) throw error;
        deadline.abort();
        await this.confirmLoadExit(row);
        throw new SendLoadFailed();
      }
      if (!deadline.signal.aborted) return session;
      if (!(await this.closeProcess(session)))
        throw new ProviderSessionChatAdapterError('unavailable', 'acquire');
      await this.confirmLoadExit(row);
      throw new SendLoadFailed();
    } finally {
      clearTimeout(timer);
    }
  }

  private async confirmLoadExit(row: LedgerRow): Promise<void> {
    // A failure before spawn has no process to wait for. A watched PID
    // stays in the ledger until its real exit, including after timeout.
    const exit = row.exited;
    if (exit && !(await this.waitForClose(() => exit))) {
      throw new ProviderSessionChatAdapterError('unavailable', 'acquire');
    }
  }

  /**
   * Records the process the runtime just spawned, before its open settles,
   * and removes the row once its exit is observed, never earlier: a close
   * that failed or timed out keeps the row for the next start's sweep.
   */
  private watchSpawn(
    profile: ProviderSessionProfileId,
    row: LedgerRow,
    { pid, exited }: ProviderSessionSpawnedProcess,
  ): void {
    if (profile === 'pi' || row.watched) return;
    row.watched = true;
    row.pid = pid;
    this.ledger(() =>
      this.deps.pidLedger.record({
        pid,
        profile,
        startedAt: Date.now(),
        atSpawn: true,
      }),
    );
    row.exited = exited.then(() => {
      this.ledger(() => this.deps.pidLedger.remove(pid));
      row.pid = undefined;
    });
  }

  /** One ledger call; the ledger is best effort, so a failure is only logged. */
  private ledger(update: () => void): void {
    try {
      update();
    } catch (error: unknown) {
      this.deps.logger.error(
        'Provider-session pid ledger update failed.',
        toError(error),
      );
    }
  }

  /** Takes one cap slot, evicting the least recently used idle entry if needed. */
  private async reserveSlot(): Promise<void> {
    if (this.entries.size + this.opening >= PROVIDER_SESSION_MAX_LIVE) {
      const victim = this.lruIdle();
      if (!victim)
        throw new ProviderSessionChatAdapterError('limit', 'acquire');
      this.opening += 1;
      try {
        await this.closeEntry(victim, 'evicted');
      } catch (error: unknown) {
        this.opening -= 1;
        throw error;
      }
      return;
    }
    this.opening += 1;
  }

  private lruIdle(): PoolEntry | undefined {
    for (const entry of this.entries.values()) {
      if (!this.locks.has(entry.sessionId) && !entry.session.isTurnRunning())
        return entry;
    }
    return undefined;
  }

  private touch(entry: PoolEntry): PoolEntry {
    entry.lastActiveAt = Date.now();
    this.entries.delete(entry.sessionId);
    this.entries.set(entry.sessionId, entry);
    this.recordPid(entry);
    return entry;
  }

  /**
   * For a runtime that reports no spawn: records the current pid; a
   * respawned process replaces the old one. A watched row is left alone.
   */
  private recordPid(entry: PoolEntry): void {
    const { profile, row } = entry;
    if (profile === 'pi') return;
    if (row.watched) return;
    const pid = entry.session.getPid();
    if (pid === row.pid) return;
    const previous = row.pid;
    this.ledger(() => {
      if (previous !== undefined) this.deps.pidLedger.remove(previous);
      if (pid !== undefined)
        this.deps.pidLedger.record({ pid, profile, startedAt: Date.now() });
    });
    row.pid = pid;
  }

  /**
   * Removes the entry first, so no operation sees a closing session. The
   * ledger row outlives a close whose exit is not confirmed (failed, or past
   * the bound), so the next start's orphan sweep can still stop the process.
   */
  private async closeEntry(
    entry: PoolEntry,
    reason: CloseReason,
  ): Promise<void> {
    if (this.entries.get(entry.sessionId) !== entry) return;
    this.entries.delete(entry.sessionId);
    entry.detachCommands?.();
    if (entry.profile === 'antigravity') this.invalidateCommands(entry);
    entry.history?.dispose();
    if (this.entries.size === 0) this.stopSweep();
    this.deps.logger.debug('Closing provider session.', {
      profile: entry.profile,
      reason,
    });
    const idle =
      entry.profile === 'pi' &&
      (reason === 'idle' ||
        reason === 'evicted' ||
        reason === 'options-changed');
    const confirmed = await this.closeSession(
      entry.credentialSubject,
      entry.session,
      idle,
    );
    const { profile, row } = entry;
    if (profile === 'pi') return;
    // A watched row goes when the exit is observed (`watchSpawn`).
    if (row.watched || row.pid === undefined) return;
    if (!confirmed) {
      this.deps.logger.warn(
        'Provider-session close was not confirmed; its pid stays in the ledger for the next start.',
        { profile: entry.profile, reason },
      );
      return;
    }
    const pid = row.pid;
    this.ledger(() => this.deps.pidLedger.remove(pid));
    row.pid = undefined;
  }

  /** Bounded close; the credential is revoked whatever the close does. */
  private async closeSession(
    credentialSubject: string | undefined,
    session: ProviderSession,
    idle = false,
  ): Promise<boolean> {
    try {
      return await this.closeProcess(session, idle);
    } finally {
      this.revokeCredential(credentialSubject);
    }
  }

  /**
   * Closes one process within the bound. True when the close settled in
   * time; a failure or the timeout is logged and answers false.
   */
  private async closeProcess(
    session: ProviderSession,
    idle = false,
  ): Promise<boolean> {
    return this.waitForClose(() =>
      idle ? session.close({ idle: true }) : session.close(),
    );
  }

  private async waitForClose(close: () => Promise<void>): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        close(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Provider-session close timed out')),
            PROVIDER_SESSION_CLOSE_TIMEOUT_MS,
          );
        }),
      ]);
      return true;
    } catch (error: unknown) {
      this.deps.logger.error('Provider-session close failed.', toError(error));
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Same binding as Codex chat (`codex-chat-host-ports.ts` issue call): a
   * privileged session token bound to the session id and the workspace. The
   * subject is per open (`<sessionId>#<n>`), so each process's token is
   * revoked alone. A port failure opens the session without Ptah tools, as
   * Codex does.
   */
  private issueCredential(
    sessionId: string,
    credentialSubject: string,
    request: ProviderSessionPoolRequest,
  ): string | undefined {
    const credentials = this.deps.credentials;
    if (!credentials) return undefined;
    try {
      return credentials.issue(
        {
          kind: 'session',
          sessionId,
          workspaceRoot: request.workspaceRoot,
          ...(request.toolProfile === 'apps'
            ? { toolProfile: 'apps' as const }
            : {}),
          capability: 'privileged',
        },
        credentialSubject,
        INTERACTIVE_MCP_CREDENTIAL_MAX_AGE_MS,
      );
    } catch (error: unknown) {
      // degradation-audit: reported - a missing credential opens the session
      // without Ptah tools (as Codex chat does); the warning names the cause.
      this.deps.logger.warn(
        'Ptah MCP credential is unavailable; the provider session starts without Ptah tools.',
        { error: toError(error).message },
      );
      return undefined;
    }
  }

  private revokeCredential(credentialSubject: string | undefined): void {
    if (!credentialSubject) return;
    try {
      this.deps.credentials?.revokeSubject(credentialSubject);
    } catch (error: unknown) {
      this.deps.logger.error(
        'Provider-session credential revoke failed.',
        toError(error),
      );
    }
  }

  private startSweep(): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(
      () => this.sweep(),
      PROVIDER_SESSION_SWEEP_INTERVAL_MS,
    );
    this.sweepTimer.unref?.();
  }

  private stopSweep(): void {
    if (!this.sweepTimer) return;
    clearInterval(this.sweepTimer);
    this.sweepTimer = undefined;
  }

  /** A retired entry skips the idle window once its admitted turn finishes. */
  private sweep(): void {
    const now = Date.now();
    for (const entry of [...this.entries.values()]) {
      if (this.locks.has(entry.sessionId)) continue;
      if (entry.session.isTurnRunning()) {
        entry.lastActiveAt = now;
        continue;
      }
      if (entry.retireAfterTurn) void this.closeEntry(entry, 'key-changed');
      else if (now - entry.lastActiveAt >= PROVIDER_SESSION_IDLE_CLOSE_MS)
        void this.closeEntry(entry, 'idle');
    }
  }

  /** Per-id async mutex: each call waits for the previous one on the same id. */
  private async withLock<T>(
    sessionId: string,
    run: () => Promise<T>,
  ): Promise<T> {
    const previous = this.locks.get(sessionId) ?? Promise.resolve();
    let unlock!: () => void;
    const held = new Promise<void>((resolve) => (unlock = resolve));
    const tail = previous.then(() => held);
    this.locks.set(sessionId, tail);
    await previous;
    try {
      return await run();
    } finally {
      unlock();
      if (this.locks.get(sessionId) === tail) this.locks.delete(sessionId);
    }
  }
}

/**
 * Credential changes invalidate even a warm process with no native id, and so
 * does any change to what a custom agent was started with: its key covers the
 * agent's entry and its secrets.
 */
function sameConnection(
  entry: PoolEntry,
  request: ProviderSessionPoolRequest,
): boolean {
  return (
    entry.profile === request.profile &&
    (entry.profile !== 'antigravity' ||
      sameWorkspaceRoot(entry.workspaceRoot, request.workspaceRoot)) &&
    (request.profile !== 'custom-acp' ||
      entry.openOptionsKey === request.openOptionsKey) &&
    (request.profile !== 'pi' ||
      (entry.openOptionsKey === request.openOptionsKey &&
        (!request.nativeSessionId ||
          request.nativeSessionId === entry.session.nativeSessionId))) &&
    entry.providerId === request.providerId &&
    entry.keyRevision === request.keyRevision
  );
}

/**
 * A live entry is reopened for `request` only when both name their options
 * and they differ, no turn runs on it, and the request can resume the same
 * native session (so the conversation carries over). Pi and custom agents are
 * stricter: `sameConnection` compares their key.
 */
function mustReopen(
  entry: PoolEntry,
  request: ProviderSessionPoolRequest,
): boolean {
  return (
    request.openOptionsKey !== undefined &&
    entry.openOptionsKey !== undefined &&
    entry.openOptionsKey !== request.openOptionsKey &&
    request.nativeSessionId !== undefined &&
    !entry.session.isTurnRunning()
  );
}

/** Rejects with the signal's reason when it aborts before `promise` settles. */
function raceAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortReason(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortReason(signal));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

function abortReason(signal: AbortSignal): unknown {
  return (
    signal.reason ?? new ProviderSessionChatAdapterError('cancelled', 'acquire')
  );
}

/** Waits for `promise` at most `ms`; never rejects. */
async function withinBound(
  promise: Promise<unknown>,
  ms: number,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promise.then(
        () => undefined,
        () => undefined,
      ),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Forwards the caller's abort to `target`; returns the release of the listener. */
function linkAbort(
  source: AbortSignal | undefined,
  target: AbortController,
): () => void {
  if (!source) return () => undefined;
  if (source.aborted) {
    target.abort(source.reason);
    return () => undefined;
  }
  const onAbort = () => target.abort(source.reason);
  source.addEventListener('abort', onAbort, { once: true });
  return () => source.removeEventListener('abort', onAbort);
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
