/**
 * `OffThreadProcessSpawner` — the host-thread half of the SDK's process spawn.
 *
 * `child_process.spawn` is NOT asynchronous. libuv's `uv_spawn` runs
 * `CreateProcessW` inline on the calling thread and Windows scans the target
 * image while creating the process, so the cost tracks the executable's size:
 * `cmd.exe` 9 ms, `node.exe` ~700 ms, `claude.exe` (253 MB) 1850-1975 ms on the
 * reference machine. The Claude Agent SDK performs that spawn inside
 * `query()`'s SYNCHRONOUS prologue — `ProcessTransport`'s constructor calls
 * `initialize()` which calls `spawnLocalProcess()` — so every query launch
 * froze the Electron main process for ~1.6 s, ten times during boot alone
 * (TASK_2026_341, `tmp/logs/log.log` lines 693/698, 951/952, ...). No spawn flag
 * changes it; a different THREAD is the only lever, and
 * `Options.spawnClaudeCodeProcess` is the only public seam the SDK offers for
 * taking it.
 *
 * So `spawn()` here returns a SHIM immediately — an `EventEmitter` with a
 * `Writable` stdin and a `Readable` stdout — while the real
 * `child_process.spawn` happens on a `worker_threads` Worker. Measured: the
 * worker pays the same 2.7 s, the host loop's max delay stays at 29 ms.
 *
 * **Three rules this shim exists to keep:**
 *
 * 1. **`kill()` starts a direct stop from this thread.** The SDK
 *    registers a `process.on('exit')` sweep that SIGTERMs every live transport
 *    on host shutdown. That handler runs synchronously as the host dies, so a
 *    kill routed only through `postMessage` would never be drained by the
 *    worker and the CLI child would be orphaned. Windows starts `taskkill`
 *    synchronously; POSIX signals the pid directly. A kill arriving before the
 *    pid is known is queued and applied when `spawned` lands.
 * 2. **`exitCode` stays `null` until the child actually exits.** The SDK gates
 *    every stdin write on `process.exitCode !== null`; reporting an exit code
 *    early turns a live session into "Cannot write to terminated process".
 * 3. **The shim wires `options.stderr` itself, via `onStderr`.** The SDK only
 *    pipes and forwards stderr inside `spawnLocalProcess`. Once a custom
 *    spawner is supplied that code path is skipped entirely, so
 *    `SdkQueryRunner`'s stderr classifier would go silent unless the callback
 *    is handed down here.
 *
 * **Escape hatch.** `PTAH_SDK_INLINE_SPAWN=1`, or a `new Worker` that throws,
 * falls back to the inline `child_process.spawn` the SDK would have done
 * itself. The behaviour is then exactly today's — blocking, but working — so a
 * worker-hostile host can be recovered without a rebuild.
 *
 * **Two seams, one worker.** `spawn()` is the SDK's `spawnClaudeCodeProcess`
 * seam and its contract is the SDK's `SpawnedProcess`: no stderr stream, no
 * pid. `spawnProcess()` is the `IProcessSpawner` port (`platform-core`) that
 * the rival-CLI adapters spawn through, and it needs both — plus `detached`,
 * a visible console for ConPTY, and Windows `.cmd` resolution. Both build the
 * same `SpawnPlan` and share one worker body.
 *
 * **Workers are reused, not created per spawn (TASK_2026_437 C12).** A `new
 * Worker` is a whole V8 isolate, and in Electron every git child goes through
 * here, so a status storm used to mint and destroy one isolate per git call.
 * `SpawnWorkerPool` (`spawn-worker-pool.ts`, owned here as a collaborator)
 * lends one worker to one child at a time and owns the idle, soft-cap and
 * hard-cap bounds. This file decides reuse: a worker goes back only if its
 * child reported a real exit, was never killed, and drained without the grace
 * timer. At the hard cap the pool refuses and the child is spawned inline.
 */

import * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { Readable, Writable } from 'node:stream';
import crossSpawn from 'cross-spawn';
import { inject, injectable } from 'tsyringe';
import {
  Logger,
  TOKENS,
  type DegradationReporter,
} from '@ptah-extension/vscode-core';
import {
  LAUNCH_GUARD_REFUSED,
  shouldUseWindowsJob,
  WINDOWS_JOB_ENV_KEY,
  launchGuardRefusal,
} from '@ptah-extension/platform-core';
import type {
  IProcessSpawner,
  IWindowsJobAssigner,
  WindowsJobHandle,
  ProcessSpawnRequest,
  SpawnLaunchGuard,
  SpawnedProcessHandle,
} from '@ptah-extension/platform-core';
import type {
  SpawnOptions,
  SpawnedProcess,
} from '../types/sdk-types/claude-sdk.types';
import {
  SpawnWorkerPool,
  workerError,
  type HostMessage,
  type SpawnFailure,
  type SpawnWorkerLease,
  type StderrMode,
  type StdioMode,
  type WorkerErrorMessage,
  type WorkerMessage,
} from './spawn-worker-pool';
import {
  defaultOrphanCleanupDependencies,
  scheduleWindowsOrphanCleanup,
  type OrphanCleanupDependencies,
} from '@ptah-extension/platform-core';
import { redactEnvValues } from '@ptah-extension/shared';

const SERVICE_TAG = '[OffThreadProcessSpawner]';

/** Launch taskkill before returning, including from the SDK's exit sweep. */
function stopWindowsTree(
  pid: number,
  logger: Logger,
  fallback?: (timedOut: boolean) => void,
  onComplete?: () => void,
): void {
  const fail = (error: Error, timedOut = false): void => {
    logger.error(`${SERVICE_TAG} Process tree kill failed`, error);
    fallback?.(timedOut);
  };
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    fail(new Error(`Invalid process id for tree kill: ${pid}`));
    onComplete?.();
    return;
  }
  const systemRoot = process.env['SystemRoot'] ?? process.env['windir'];
  const executable = systemRoot
    ? String.raw`${systemRoot}\System32\taskkill.exe`
    : 'taskkill';
  try {
    childProcess.execFile(
      executable,
      ['/PID', String(pid), '/T', '/F'],
      { windowsHide: true, timeout: 3_000 },
      (error, stdout, stderr) => {
        try {
          if (!error) return;
          if (
            error.code === 128 ||
            /not found|no running instance of the task/i.test(
              `${stdout}\n${stderr}`,
            )
          )
            return;
          fail(
            new Error(
              `taskkill failed: ${String(stderr).trim() || error.message}`,
              { cause: error },
            ),
            error.killed === true,
          );
        } finally {
          onComplete?.();
        }
      },
    );
  } catch (error: unknown) {
    fail(error instanceof Error ? error : new Error(String(error)));
    onComplete?.();
  }
}

/** Set to `1` to bypass the worker and spawn inline (the SDK's own behaviour). */
const INLINE_SPAWN_ENV_KEY = 'PTAH_SDK_INLINE_SPAWN';

/**
 * How long to wait for `stdout-end` after a terminal event before tearing the
 * worker down anyway. A consumer that stops reading stdout would otherwise
 * strand one thread per launch. Unref'd: it must never hold the host open.
 */
const STDOUT_DRAIN_GRACE_MS = 10_000;

export interface OffThreadSpawnHooks {
  /**
   * Receives the child's stderr, decoded as UTF-8. Supplying it is what makes
   * the worker pipe stderr at all — see rule 3 in the file header.
   */
  readonly onStderr?: (data: string) => void;
}

/**
 * Which thread actually created the child.
 *
 * Reported on every handle because the two paths are behaviourally identical
 * from the SDK's side and differ only in what they cost the caller's loop —
 * which is precisely the thing that regresses silently. It is what the fallback
 * warning names, and what `off-thread-process-spawner.spec.ts` asserts on.
 */
export type SpawnTransport = 'worker' | 'inline';

/**
 * The kill-on-close job of one child. `none`: no job holds it (another
 * platform, the setting is off, or the assignment failed). `closed` is the only
 * state that proves the job tree ended: Windows offers no query, so the proof is
 * a close that raised no error. A lost worker thread leaves `assigned`.
 */
export type WindowsJobState = 'none' | 'assigned' | 'closed' | 'failed';

/** A `SpawnedProcess` that also says which thread spawned it. */
export interface PtahSpawnedProcess extends SpawnedProcess {
  readonly transport: SpawnTransport;
  /**
   * True once the child's own `exit` was observed, including a signal death
   * after `kill()`. Never true for the exit a worker handle synthesizes after
   * losing its worker: that child may still be running. Read by
   * `isChildExitProved` as termination proof for a named-account lease.
   */
  readonly exitObserved: boolean;
  /** Known once the pid is; read by the process ownership of a remote session. */
  readonly windowsJob: WindowsJobState;
}

/**
 * One resolved launch, in the exact terms the worker needs.
 *
 * Both public seams normalise into this, so the worker sees one message shape
 * and neither seam can drift from the other.
 */
interface SpawnPlan {
  readonly command: string;
  readonly args: readonly string[];
  readonly rootKind: 'claude' | 'process';
  readonly windowsJobPolicy?: 'job' | 'no-job';
  readonly windowsJobBinaryPath?: string;
  readonly cwd?: string;
  readonly env: Record<string, string>;
  /** Only the SDK seam forwards a signal; the port has no equivalent. */
  readonly signal?: AbortSignal;
  readonly detached: boolean;
  readonly cleanupOrphanDescendants: boolean;
  readonly windowsHide: boolean;
  readonly windowsVerbatimArguments: boolean;
  /** `'ignore'` creates no pipe at all; the handle's streams are then `null`. */
  readonly stdioMode: StdioMode;
  readonly stderrMode: StderrMode;
  /** Re-checked on the creating thread right before the child is created. */
  readonly launchGuard?: SpawnLaunchGuard;
}

/** What `cross-spawn`'s parser returns. It is not in `@types/cross-spawn`. */
interface ParsedCommand {
  readonly command: string;
  readonly args: string[];
  readonly options: { windowsVerbatimArguments?: boolean };
}

/**
 * `cross-spawn`'s command parser, reached through its documented `_parse`
 * export.
 *
 * It is a PURE function: it resolves the command against PATH and rewrites a
 * Windows `.cmd`/`.bat` wrapper into `cmd.exe /d /s /c "..."` with
 * `windowsVerbatimArguments`, and it creates no process. Running it HERE, on
 * the host, is what lets the worker keep using a plain `child_process.spawn`
 * and still launch an npm-installed CLI on Windows.
 */
const parseCommand = (
  crossSpawn as unknown as {
    _parse: (
      command: string,
      args: string[],
      options: Record<string, unknown>,
    ) => ParsedCommand;
  }
)._parse;

/**
 * Rebuild a worker's flattened error, with every provider credential value
 * from the spawn's own env removed from its text (#1715, B15 / R4). Node's
 * spawn validation can quote an env value in its message (the null-byte
 * check does), and this error is logged and handed to the SDK.
 */
function rebuildError(
  message: WorkerErrorMessage,
  env: Readonly<Record<string, string | undefined>>,
): Error {
  const error: SpawnFailure = new Error(redactEnvValues(message.message, env));
  if (message.code !== undefined) error.code = message.code;
  if (message.errno !== undefined) error.errno = message.errno;
  if (message.syscall !== undefined) error.syscall = message.syscall;
  if (message.path !== undefined)
    error.path = redactEnvValues(message.path, env);
  return error;
}

/**
 * The inline counterpart of {@link rebuildError}: scrub an error raised by
 * `child_process.spawn` in place, so its `code` and identity survive for the
 * SDK's spawn-failure classifier.
 */
function scrubSpawnError(
  error: unknown,
  env: Readonly<Record<string, string | undefined>>,
): unknown {
  if (typeof error !== 'object' || error === null || !('message' in error))
    return error;
  const target = error as SpawnFailure;
  if (typeof target.message !== 'string') return error;
  const message = redactEnvValues(target.message, env);
  const stack =
    typeof target.stack === 'string'
      ? redactEnvValues(target.stack, env)
      : undefined;
  try {
    target.message = message;
    if (stack !== undefined) target.stack = stack;
    return error;
  } catch {
    const copy: SpawnFailure = new Error(message);
    if (stack !== undefined) copy.stack = stack;
    copy.code = target.code;
    copy.errno = target.errno;
    copy.syscall = target.syscall;
    if (target.path) copy.path = redactEnvValues(target.path, env);
    return copy;
  }
}

/**
 * Drop keys whose value is `undefined`.
 *
 * `child_process` already skips them, but the env crosses a structured clone
 * first and an explicit strip keeps the key SET the child sees identical on the
 * worker and inline paths.
 */
function stripUndefinedEnv(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) result[key] = value;
  }
  return result;
}

/**
 * The shim handed to the SDK in place of a `ChildProcess`, backed by a Worker.
 *
 * Extends `EventEmitter` for the same reason `ChildProcess` does: the SDK
 * attaches `on('exit')` / `on('error')` and calls `off` on teardown.
 */
class WorkerBackedProcess extends EventEmitter implements SpawnedProcessHandle {
  readonly transport = 'worker' as const;
  /** `null` for `stdioMode: 'ignore'`; see {@link hasStdioPipes}. */
  readonly stdin: Writable | null;
  readonly stdout: Readable | null;
  /** Present only for `stderrMode: 'stream'`; the SDK seam never asks for it. */
  readonly stderr: Readable | null;
  readonly whenSpawned: Promise<number | null>;

  /** `null` once the worker has been handed back; nothing posts after that. */
  private lease: SpawnWorkerLease | null;
  private childPid: number | null = null;
  private resolveSpawned: ((pid: number | null) => void) | null = null;
  private pendingKill: NodeJS.Signals | null = null;
  orphanCleanupDone?: Promise<void>;
  private killedFlag = false;
  private code: number | null = null;
  private exitSignal: NodeJS.Signals | null = null;
  private settled = false;
  /** Settled by a real `exit` message, as opposed to an error. */
  private exitReported = false;
  /**
   * The worker's state is no longer trustworthy for another child: the drain
   * grace expired, the handle was force-terminated, or the thread was lost.
   */
  private abandoned = false;
  private closed = false;
  private jobState: WindowsJobState = 'none';
  private stdoutEnded: boolean;
  private stderrEnded: boolean;
  private graceTimer: NodeJS.Timeout | null = null;
  private readonly onAbort: () => void;
  private rootStartedAt: number | null = null;

  constructor(
    private readonly plan: SpawnPlan,
    private readonly hooks: OffThreadSpawnHooks,
    pool: SpawnWorkerPool,
    private readonly onReleased: (target: WorkerBackedProcess) => void,
    private readonly logger: Logger,
    private readonly orphanCleanup: OrphanCleanupDependencies,
  ) {
    super();
    // An EventEmitter with no 'error' listener THROWS on emit. The SDK attaches
    // its own listener in the same synchronous block that calls us, so this
    // only covers the gap — and the gap is exactly where a spawn failure lands.
    this.on('error', () => undefined);

    const piped = plan.stdioMode === 'pipe';
    this.stdin = piped ? this.createStdin() : null;
    this.stdout = piped
      ? new Readable({
          read: () => {
            this.post({ type: 'resume' });
          },
        })
      : null;

    // No `read` implementation: nothing on the host can ask the child for more
    // stderr, and stderr is small enough that back-pressure is not worth a
    // second pause/resume channel.
    this.stderr =
      piped && plan.stderrMode === 'stream'
        ? new Readable({ read: () => undefined })
        : null;
    // A stream that does not exist has nothing to drain.
    this.stdoutEnded = this.stdout === null;
    this.stderrEnded = this.stderr === null;

    this.whenSpawned = new Promise<number | null>((resolve) => {
      this.resolveSpawned = resolve;
    });

    this.onAbort = () => {
      this.kill('SIGTERM');
    };

    // Acquired last among the fields a message handler reads: an idle worker
    // delivers nothing until `spawn` is posted, and `spawn` is posted below.
    this.lease = pool.acquire({
      onMessage: (message) => this.onWorkerMessage(message),
      onWorkerLost: (error) => this.onWorkerLost(error),
    });

    this.post({
      type: 'spawn',
      command: plan.command,
      ...(plan.windowsJobBinaryPath
        ? {
            windowsJobBinaryPath: plan.windowsJobBinaryPath,
            windowsJobPolicy: 'job' as const,
          }
        : {}),
      args: [...plan.args],
      cwd: plan.cwd,
      env: plan.env,
      stdioMode: plan.stdioMode,
      stderrMode: plan.stderrMode,
      detached: plan.detached,
      windowsHide: plan.windowsHide,
      windowsVerbatimArguments: plan.windowsVerbatimArguments,
      ...(plan.launchGuard !== undefined
        ? { launchGuard: plan.launchGuard }
        : {}),
    });

    const signal = plan.signal;
    if (signal) {
      if (signal.aborted) this.onAbort();
      else signal.addEventListener('abort', this.onAbort, { once: true });
    }
  }

  private createStdin(): Writable {
    const stdin = new Writable({
      write: (chunk: Buffer, _encoding, callback) => {
        const view = new Uint8Array(chunk);
        this.post({ type: 'stdin', chunk: view }, [view.buffer]);
        callback();
      },
      final: (callback) => {
        this.post({ type: 'stdin-end' });
        callback();
      },
    });
    // Defence in depth: stdin is destroyed when the worker is lost, and a
    // Writable 'error' with no listener would throw on the host's main loop.
    // A failed write already reaches its caller through the write callback.
    stdin.on('error', () => undefined);
    return stdin;
  }

  get killed(): boolean {
    return this.killedFlag;
  }

  get exitCode(): number | null {
    return this.code;
  }

  /** Mirrors `ChildProcess.signalCode`: the signal the child ended by, if any. */
  get signalCode(): NodeJS.Signals | null {
    return this.exitSignal;
  }

  /** Set only by a real `exit` message from the worker, never by {@link endAbnormally}. */
  get exitObserved(): boolean {
    return this.exitReported;
  }

  get windowsJob(): WindowsJobState {
    return this.jobState;
  }

  get pid(): number | undefined {
    return this.childPid ?? undefined;
  }

  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    if (this.settled) return false;
    this.killedFlag = true;
    if (this.childPid !== null) this.signalDirectly(this.childPid, signal);
    else this.pendingKill = signal;
    this.post({ type: 'kill', signal });
    return true;
  }

  /** Terminate the worker now, whatever state the child is in. For dispose. */
  forceTerminate(): void {
    this.kill('SIGKILL');
    this.endAbnormally('SIGKILL', null);
  }

  /**
   * The thread died under this child. Nothing more can arrive from it, so fail
   * now and close out instead of waiting the drain grace for an end that will
   * never come — and signal the child directly, since no worker is left to.
   *
   * On Windows the direct stop starts taskkill before the worker is released.
   */
  private onWorkerLost(error: Error): void {
    // SIGTERM when there is a live child to send it to; with no pid the thread
    // vanished before a child existed, and SIGKILL is the honest description.
    let signal: NodeJS.Signals = 'SIGKILL';
    if (!this.settled && this.childPid !== null) {
      this.signalDirectly(this.childPid, 'SIGTERM', true);
      signal = 'SIGTERM';
    }
    this.endAbnormally(signal, error);
  }

  /**
   * End a handle whose real exit status will never arrive.
   *
   * Emits in `ChildProcess` order — `error` (when there is one), then `exit`,
   * then `close` — because the SDK's `ProcessTransport` needs BOTH: its `error`
   * listener records `exitError`, while `onExit` callbacks, `waitForExit`'s
   * resolution and `close()`'s live-transport sweep only ever listen to `exit`.
   * Reported the way Node reports a signal death — `exitCode` null,
   * `signalCode` set, `killed` true — because `killed` alone satisfies the SDK's
   * write gate (`killed || exitCode !== null`), and the rival-CLI adapters'
   * `code ?? (signal ? 1 : 0)` idiom then reads a failure as `1`, never as a
   * made-up exit code. stdin is destroyed so a later `write()` returns `false`
   * and calls back with `ERR_STREAM_DESTROYED` instead of silently succeeding.
   * A child that already reported a real exit keeps its real code.
   */
  private endAbnormally(signal: NodeJS.Signals, error: Error | null): void {
    this.abandoned = true;
    this.stdin?.destroy();
    if (!this.settled) {
      this.settled = true;
      this.markSignalDeath(signal);
      this.detachAbort();
      this.settleSpawned(this.childPid);
      if (error) this.emit('error', error);
      this.emit('exit', null, signal);
    }
    this.endStdout();
    this.endStderr();
    this.emitClose();
    this.teardown();
  }

  private onWorkerMessage(message: WorkerMessage): void {
    switch (message.type) {
      case 'spawned': {
        // A future value can only shrink the cleanup window: a missed cleanup, never a wrong kill.
        if (Number.isSafeInteger(message.startedAt) && message.startedAt > 0) {
          this.rootStartedAt = message.startedAt;
        }
        this.childPid = message.pid;
        if (message.job?.ok === true) this.jobState = 'assigned';
        if (message.job?.ok === true && message.pid !== null)
          this.logger.debug(
            `[WindowsJob] assigned pid=${message.pid} root=${this.plan.rootKind}`,
          );
        if (message.job?.ok === false && message.pid !== null) {
          const error = new Error(message.job.message);
          if (message.job.stack) error.stack = message.job.stack;
          this.logger.error(
            `[WindowsJob] assignment failed pid=${message.pid} root=${this.plan.rootKind}; snapshot cleanup active`,
            error,
          );
        }
        this.settleSpawned(message.pid);
        if (this.pendingKill !== null && this.childPid !== null) {
          const signal = this.pendingKill;
          this.pendingKill = null;
          this.signalDirectly(this.childPid, signal);
        }
        return;
      }
      case 'job-close-error': {
        this.jobState = 'failed';
        this.logger.error(
          `[WindowsJob] close failed pid=${this.pid} root=${this.plan.rootKind}`,
          new Error(message.message),
        );
        return;
      }
      case 'stdout': {
        if (this.stdout && !this.stdout.push(Buffer.from(message.chunk))) {
          this.post({ type: 'pause' });
        }
        return;
      }
      case 'stderr': {
        this.hooks.onStderr?.(message.text);
        return;
      }
      case 'stderr-chunk': {
        this.stderr?.push(Buffer.from(message.chunk));
        return;
      }
      case 'stdout-end': {
        this.endStdout();
        this.maybeTeardown();
        return;
      }
      case 'stderr-end': {
        this.endStderr();
        this.maybeTeardown();
        return;
      }
      case 'exit': {
        // The worker closes the job before it reports the exit, and a close
        // error is posted ahead of this message.
        if (this.jobState === 'assigned') this.jobState = 'closed';
        if (
          !this.settled &&
          !this.killedFlag &&
          this.plan.cleanupOrphanDescendants &&
          this.rootStartedAt !== null
        ) {
          this.orphanCleanupDone = scheduleWindowsOrphanCleanup(
            this.childPid,
            this.rootStartedAt,
            this.plan.detached,
            (error) =>
              this.logger.error(`${SERVICE_TAG} Orphan cleanup failed`, error),
            this.orphanCleanup,
          );
        }
        this.finish(message.code, message.signal);
        return;
      }
      case 'error': {
        if (message.code === 'TREE_KILL_FAILED') {
          this.logger.error(
            `${SERVICE_TAG} Worker process tree kill failed`,
            rebuildError(message, this.plan.env),
          );
          return;
        }
        this.fail(rebuildError(message, this.plan.env));
        return;
      }
      default:
        return;
    }
  }

  /** Emit the terminal 'exit' exactly once and start the teardown clock. */
  private finish(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.settled) return;
    this.settled = true;
    this.exitReported = true;
    this.code = code;
    this.exitSignal = signal;
    this.detachAbort();
    this.settleSpawned(this.childPid);
    this.emit('exit', code, signal);
    this.armGrace();
    this.maybeTeardown();
  }

  private fail(error: Error): void {
    if (this.settled) return;
    this.settled = true;
    this.detachAbort();
    this.settleSpawned(this.childPid);
    this.emit('error', error);
    this.armGrace();
    this.maybeTeardown();
  }

  /**
   * Resolve `whenSpawned` exactly once.
   *
   * A launch that never produced a child still has to settle it, or a tree-kill
   * site awaiting the pid would wait for ever.
   */
  private settleSpawned(pid: number | null): void {
    const resolve = this.resolveSpawned;
    if (!resolve) return;
    this.resolveSpawned = null;
    resolve(pid);
  }

  /** Record a death by `signal` with no exit status, as `ChildProcess` does. */
  private markSignalDeath(signal: NodeJS.Signals): void {
    this.killedFlag = true;
    this.code = null;
    this.exitSignal = signal;
  }

  /** Push EOF at most once — a second `push(null)` throws ERR_STREAM_PUSH_AFTER_EOF. */
  private endStdout(): void {
    if (this.stdoutEnded) return;
    this.stdoutEnded = true;
    this.stdout?.push(null);
  }

  private endStderr(): void {
    if (this.stderrEnded) return;
    this.stderrEnded = true;
    this.stderr?.push(null);
  }

  private detachAbort(): void {
    this.plan.signal?.removeEventListener('abort', this.onAbort);
  }

  private armGrace(): void {
    if (this.graceTimer || (this.stdoutEnded && this.stderrEnded)) return;
    this.graceTimer = setTimeout(() => {
      this.graceTimer = null;
      // The child's pipes may still be open inside the worker; do not lend it on.
      this.abandoned = true;
      this.stdin?.destroy();
      if (!this.exitReported) {
        // Settled by an error, never by an exit: the worker is terminated
        // below, so report it as the forced end it is.
        this.markSignalDeath('SIGKILL');
        this.emit('exit', null, 'SIGKILL');
      }
      this.endStdout();
      this.endStderr();
      this.emitClose();
      this.teardown();
    }, STDOUT_DRAIN_GRACE_MS);
    this.graceTimer.unref?.();
  }

  private maybeTeardown(): void {
    if (!this.settled || !this.stdoutEnded || !this.stderrEnded) return;
    this.emitClose();
    this.teardown();
  }

  /**
   * `close` means "the child ended AND its stdio drained", which is the event
   * every stdout consumer must wait on — `exit` can arrive with output still in
   * flight. The SDK reads only `exit`, so this is additive for that seam.
   */
  private emitClose(): void {
    if (this.closed) return;
    this.closed = true;
    this.emit('close', this.code, this.exitSignal);
  }

  /**
   * Hand the worker back exactly once.
   *
   * Reusable only for a child that reported a real exit, was never killed, and
   * drained without the grace timer — a killed child may leave a process tree
   * or open pipes behind inside the worker, and an errored spawn is rare enough
   * that a fresh thread is the cheaper certainty.
   */
  private teardown(): void {
    if (this.graceTimer) {
      clearTimeout(this.graceTimer);
      this.graceTimer = null;
    }
    const lease = this.lease;
    if (!lease) return;
    this.lease = null;
    lease.release(this.exitReported && !this.killedFlag && !this.abandoned);
    this.onReleased(this);
  }

  /**
   * Signal the child from THIS thread. See rule 1 in the file header: the SDK's
   * exit sweep runs as the host process dies, and a worker round trip does not
   * survive that.
   *
   * `rootFallback` is for a lost worker only: no thread is left to kill the
   * root when taskkill fails, so the host does it. A live worker runs its own
   * fallback. A taskkill that timed out proves nothing about the PID 3 s later,
   * and the host cannot see the exit of this child, so that case only logs: a
   * signal then could reach an unrelated process that reused the PID.
   */
  private signalDirectly(
    pid: number,
    signal: NodeJS.Signals,
    rootFallback = false,
  ): void {
    if (process.platform === 'win32') {
      if (this.exitReported || this.settled) return;
      stopWindowsTree(
        pid,
        this.logger,
        rootFallback
          ? (timedOut) => {
              if (!timedOut && !this.exitReported) this.killRoot(pid, signal);
            }
          : undefined,
      );
      return;
    }
    this.killRoot(pid, signal);
  }

  private killRoot(pid: number, signal: NodeJS.Signals): void {
    try {
      process.kill(pid, signal);
    } catch (error: unknown) {
      // ESRCH means the child is already gone, which is the outcome we wanted.
      // Anything else is equally unactionable here — the 'exit'/'error' event
      // is what the caller reads.
      if (
        typeof error !== 'object' ||
        error === null ||
        !('code' in error) ||
        error.code !== 'ESRCH'
      ) {
        this.logger.error(
          `${SERVICE_TAG} Process kill failed`,
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    }
  }

  private post(message: HostMessage, transfer?: ArrayBuffer[]): void {
    const lease = this.lease;
    if (!lease) return;
    try {
      lease.post(message, transfer);
    } catch (error: unknown) {
      this.fail(
        workerError(
          `Failed to reach the spawn worker: ${
            error instanceof Error ? error.message : String(error)
          }`,
        ),
      );
    }
  }
}

/** The inline (blocking) path — exactly what the SDK's own spawner does. */
class InlineProcess extends EventEmitter implements SpawnedProcessHandle {
  readonly transport = 'inline' as const;
  /** `null` for `stdioMode: 'ignore'`; see {@link hasStdioPipes}. */
  readonly stdin: Writable | null;
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  /** An inline spawn already has its pid, so the port's promise is settled. */
  readonly whenSpawned: Promise<number | null>;
  orphanCleanupDone?: Promise<void>;
  private observedExit = false;
  /** Windows stops the tree with taskkill, so `child.killed` stays false. */
  private killRequested = false;
  private finished = false;
  private jobState: WindowsJobState;

  constructor(
    private readonly child: childProcess.ChildProcess,
    stdioMode: StdioMode,
    env: SpawnPlan['env'],
    private readonly logger: Logger,
    private readonly detached: boolean,
    private readonly cleanupOrphanDescendants: boolean,
    private readonly rootStartedAt: number,
    private readonly orphanCleanup: OrphanCleanupDependencies,
    private readonly rootKind: SpawnPlan['rootKind'],
    private job?: WindowsJobHandle,
    private readonly onFinished?: () => void,
  ) {
    super();
    this.jobState = job ? 'assigned' : 'none';
    this.on('error', () => undefined);
    if (stdioMode === 'pipe' && (!child.stdin || !child.stdout)) {
      throw new Error('Inline spawn produced a child without stdio pipes.');
    }
    this.stdin = child.stdin;
    this.stdout = child.stdout;
    this.stderr = child.stderr;
    this.whenSpawned = Promise.resolve(child.pid ?? null);
    child.on('exit', (code, signal) => {
      if (this.observedExit) return;
      // Node's own child: every `exit` it emits is the child's real exit.
      this.observedExit = true;
      this.closeJob();
      this.finish();
      if (this.cleanupOrphanDescendants && !this.killRequested) {
        this.orphanCleanupDone = scheduleWindowsOrphanCleanup(
          child.pid,
          this.rootStartedAt,
          this.detached,
          (error) =>
            this.logger.error(`${SERVICE_TAG} Orphan cleanup failed`, error),
          this.orphanCleanup,
        );
      }
      this.emit('exit', code, signal);
    });
    child.on('close', (code, signal) => {
      this.closeJob();
      this.finish();
      this.emit('close', code, signal);
    });
    child.on('error', (error: Error) => {
      this.emit('error', scrubSpawnError(error, env));
    });
  }

  private finish(): void {
    if (this.finished) return;
    this.finished = true;
    this.onFinished?.();
  }

  closeJob(): void {
    const job = this.job;
    if (!job) return;
    this.job = undefined;
    try {
      job.close();
      this.jobState = 'closed';
    } catch (error: unknown) {
      this.jobState = 'failed';
      this.logger.error(
        `[WindowsJob] close failed pid=${this.child.pid} root=${this.rootKind}`,
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  }

  get killed(): boolean {
    return this.child.killed || this.killRequested;
  }

  get exitCode(): number | null {
    return this.child.exitCode;
  }

  get exitObserved(): boolean {
    return this.observedExit;
  }

  get windowsJob(): WindowsJobState {
    return this.jobState;
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    if (
      this.observedExit ||
      this.child.exitCode !== null ||
      this.child.signalCode !== null
    )
      return false;
    if (process.platform === 'win32' && this.child.pid !== undefined) {
      this.killRequested = true;
      // Enumerate pre-assignment descendants before closing the job kills the root.
      stopWindowsTree(
        this.child.pid,
        this.logger,
        () => {
          if (
            !this.observedExit &&
            this.child.exitCode === null &&
            this.child.signalCode === null
          ) {
            try {
              this.child.kill(signal);
            } catch (error: unknown) {
              this.logger.error(
                `${SERVICE_TAG} Fallback process kill failed`,
                error instanceof Error ? error : new Error(String(error)),
              );
            }
          }
        },
        () => this.closeJob(),
      );
      return true;
    }
    this.closeJob();
    return this.child.kill(signal);
  }
}

/**
 * A request this platform cannot honour: no child, no stream, one `error`.
 *
 * Reported the way a failed worker spawn is — `error`, then `close` with no
 * exit status, and `whenSpawned` resolving `null` — and on a later turn, so a
 * caller that attaches its listeners after `spawnProcess` returns still sees
 * both events.
 */
class RefusedProcess extends EventEmitter implements SpawnedProcessHandle {
  readonly stdin = null;
  readonly stdout = null;
  readonly stderr = null;
  readonly whenSpawned = Promise.resolve(null);
  readonly pid = undefined;
  readonly killed = false;
  readonly exitCode = null;

  constructor(error: Error) {
    super();
    this.on('error', () => undefined);
    setImmediate(() => {
      this.emit('error', error);
      this.emit('close', null, null);
    });
  }

  kill(): boolean {
    return false;
  }
}

/** The `error.code` of a `userConsole` request on a platform other than win32. */
const USER_CONSOLE_UNSUPPORTED = 'ENOTSUP';

/**
 * The SDK seam's handles always pipe stdio; this proves it to the compiler
 * instead of casting. Only `stdioMode: 'ignore'` (the port's `userConsole` or
 * `ignoreStdio`) produces a handle without pipes, and `spawn()` never asks for it.
 */
function hasStdioPipes(target: WorkerBackedProcess | InlineProcess): target is (
  WorkerBackedProcess | InlineProcess
) & {
  readonly stdin: Writable;
  readonly stdout: Readable;
} {
  return target.stdin !== null && target.stdout !== null;
}

@injectable()
export class OffThreadProcessSpawner implements IProcessSpawner {
  private readonly live = new Set<WorkerBackedProcess>();
  private readonly pool: SpawnWorkerPool;
  private warnedInline = false;
  private readonly inline = new Set<InlineProcess>();
  private orphanCleanup: OrphanCleanupDependencies =
    defaultOrphanCleanupDependencies;
  private windowsJobAssigner?: IWindowsJobAssigner;
  private windowsJobBinaryPath?: string;
  private windowsJobSetting: () => boolean = () => false;

  configureWindowsJobs(
    assigner: IWindowsJobAssigner,
    binaryPath: string,
    setting: () => boolean,
  ): void {
    this.windowsJobAssigner = assigner;
    this.windowsJobBinaryPath = binaryPath;
    this.windowsJobSetting = setting;
  }

  private jobPath(policy?: 'job' | 'no-job'): string | undefined {
    if (
      process.platform !== 'win32' ||
      process.arch !== 'x64' ||
      policy !== 'job'
    )
      return undefined;
    try {
      return shouldUseWindowsJob({
        policy,
        settingEnabled: this.windowsJobSetting(),
        env: process.env[WINDOWS_JOB_ENV_KEY],
        platform: process.platform,
        arch: process.arch,
      })
        ? this.windowsJobBinaryPath
        : undefined;
    } catch (error: unknown) {
      // degradation-audit: reported - a setting failure must not fail the spawn.
      this.logger.error(
        '[WindowsJob] setting read failed; switch off',
        error instanceof Error ? error : new Error(String(error)),
      );
      return undefined;
    }
  }

  /** Test seam. The DI constructor only accepts registered services. */
  setOrphanCleanupDependencies(dependencies: OrphanCleanupDependencies): void {
    this.orphanCleanup = dependencies;
  }

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    /**
     * Optional because `registerSdkServices` does not register it — the
     * reporter is bound by `vscode-core`'s platform-agnostic registration,
     * which a bare test container will not have run.
     */
    @inject(TOKENS.DEGRADATION_REPORTER, { isOptional: true })
    degradation: DegradationReporter | null = null,
  ) {
    this.pool = new SpawnWorkerPool(logger, degradation);
  }

  /**
   * Spawn the Claude Code CLI without blocking this thread.
   *
   * Returns synchronously. The child is created on a worker; its stdio is
   * bridged back over the worker's message port.
   */
  spawn(
    options: SpawnOptions,
    hooks: OffThreadSpawnHooks = {},
  ): PtahSpawnedProcess {
    // The SDK resolves the CLI path itself and reads only `exit`, so this seam
    // does no command parsing, asks for no console and pipes stderr only when a
    // hook wants it. Unchanged from before `spawnProcess` existed.
    const spawned = this.launch(
      {
        command: options.command,
        rootKind: 'claude',
        windowsJobPolicy: 'job',
        windowsJobBinaryPath: this.jobPath('job'),
        args: options.args,
        cwd: options.cwd,
        env: stripUndefinedEnv(options.env),
        signal: options.signal,
        detached: false,
        // Also covers the short model probes on this seam; a probe pays one query only on a crash.
        cleanupOrphanDescendants: true,
        windowsHide: true,
        windowsVerbatimArguments: false,
        stdioMode: 'pipe',
        stderrMode: hooks.onStderr ? 'callback' : 'ignore',
      },
      hooks,
    );
    if (!hasStdioPipes(spawned)) {
      // Unreachable: both handle classes create pipes for `stdioMode: 'pipe'`.
      throw new Error('SDK spawn produced a child without stdio pipes.');
    }
    return spawned;
  }

  /**
   * `IProcessSpawner` — spawn an arbitrary command off this thread.
   *
   * The rival-CLI adapters spawn through here. Three things separate it from
   * `spawn()`: the command is resolved with `cross-spawn`'s parser so a Windows
   * `.cmd` wrapper works, `stderr` comes back as a real stream, and
   * `detached` / `needsConsole` reach the child.
   */
  spawnProcess(request: ProcessSpawnRequest): SpawnedProcessHandle {
    const userConsole = request.userConsole === true;
    if (userConsole && process.platform !== 'win32') {
      const refused: SpawnFailure = new Error(
        'a user console is available only on Windows',
      );
      refused.code = USER_CONSOLE_UNSUPPORTED;
      return new RefusedProcess(refused);
    }
    // A user console's input and output belong to the user; an ignore-stdio
    // request asks for no pipe on its own. Neither creates one.
    const noStdio = userConsole || request.ignoreStdio === true;
    const env = stripUndefinedEnv(request.env);
    const parsed = parseCommand(request.command, [...request.args], {
      cwd: request.cwd,
      env,
    });

    return this.launch(
      {
        command: parsed.command,
        rootKind: 'process',
        windowsJobPolicy: request.windowsJobPolicy,
        windowsJobBinaryPath: this.jobPath(request.windowsJobPolicy),
        args: parsed.args,
        cwd: request.cwd,
        env,
        detached: request.detached === true,
        cleanupOrphanDescendants: request.cleanupOrphanDescendants === true,
        // ConPTY's AttachConsole() fails without a console of its own, which is
        // what breaks shell execution inside the rival CLIs on Windows. A user
        // console is a visible one by definition.
        windowsHide: !userConsole && request.needsConsole !== true,
        windowsVerbatimArguments:
          parsed.options.windowsVerbatimArguments === true,
        stdioMode: noStdio ? 'ignore' : 'pipe',
        stderrMode: noStdio ? 'ignore' : 'stream',
        ...(request.launchGuard !== undefined
          ? { launchGuard: request.launchGuard }
          : {}),
      },
      {},
    );
  }

  private launch(
    plan: SpawnPlan,
    hooks: OffThreadSpawnHooks,
  ): WorkerBackedProcess | InlineProcess {
    if (process.env[INLINE_SPAWN_ENV_KEY] === '1') {
      this.warnInlineOnce(`${INLINE_SPAWN_ENV_KEY}=1`);
      return this.spawnInline(plan, hooks);
    }

    // At the hard cap the pool refuses (and reports it); this child blocks the
    // calling thread rather than adding one more isolate to a runaway storm.
    if (!this.pool.admit()) return this.spawnInline(plan, hooks);

    try {
      const spawned = new WorkerBackedProcess(
        plan,
        hooks,
        this.pool,
        (target) => this.live.delete(target),
        this.logger,
        this.orphanCleanup,
      );
      this.live.add(spawned);
      return spawned;
    } catch (error: unknown) {
      this.warnInlineOnce(
        error instanceof Error ? error.message : String(error),
      );
      return this.spawnInline(plan, hooks);
    }
  }

  /**
   * Terminate every worker — busy or idle — and resolve once all threads are gone.
   *
   * Nothing in production calls this — idle workers are unref'd and expire on
   * their own — but a host shutting down, and every spec, needs a join point
   * that proves no thread is left behind.
   */
  async dispose(): Promise<void> {
    for (const target of [...this.inline]) target.closeJob();
    for (const target of [...this.live]) target.forceTerminate();
    this.live.clear();
    await this.pool.dispose();
  }

  private warnInlineOnce(reason: string): void {
    if (this.warnedInline) return;
    this.warnedInline = true;
    this.logger.warn(
      `${SERVICE_TAG} Falling back to inline spawn — query launch will block this thread`,
      { reason },
    );
  }

  private spawnInline(
    plan: SpawnPlan,
    hooks: OffThreadSpawnHooks,
  ): InlineProcess {
    // Same instant-of-creation check the worker makes (launch-guard.ts).
    const refusal = launchGuardRefusal(plan.launchGuard);
    if (refusal !== null) {
      const refused: SpawnFailure = new Error(
        `launch guard refused the spawn (${refusal})`,
      );
      refused.code = LAUNCH_GUARD_REFUSED;
      throw refused;
    }
    const rootStartedAt = this.orphanCleanup.now();
    let child: childProcess.ChildProcess;
    try {
      child = childProcess.spawn(plan.command, [...plan.args], {
        cwd: plan.cwd,
        env: plan.env,
        stdio:
          plan.stdioMode === 'ignore'
            ? ['ignore', 'ignore', 'ignore']
            : [
                'pipe',
                'pipe',
                plan.stderrMode === 'ignore' ? 'ignore' : 'pipe',
              ],
        signal: plan.signal,
        windowsHide: plan.windowsHide,
        detached: plan.detached,
        windowsVerbatimArguments: plan.windowsVerbatimArguments,
      });
    } catch (error: unknown) {
      throw scrubSpawnError(error, plan.env);
    }

    let job: WindowsJobHandle | undefined;
    if (
      plan.windowsJobBinaryPath &&
      this.windowsJobAssigner &&
      child.pid !== undefined
    ) {
      try {
        job = this.windowsJobAssigner.assignToNewJob(child.pid);
        this.logger.debug(
          `[WindowsJob] assigned pid=${child.pid} root=${plan.rootKind}`,
        );
      } catch (error: unknown) {
        this.logger.error(
          `[WindowsJob] assignment failed pid=${child.pid} root=${plan.rootKind}; snapshot cleanup active`,
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    }
    const onStderr = hooks.onStderr;
    if (plan.stderrMode === 'callback' && onStderr && child.stderr) {
      child.stderr.on('data', (data: Buffer) => {
        onStderr(data.toString('utf8'));
      });
    }

    const inline = new InlineProcess(
      child,
      plan.stdioMode,
      plan.env,
      this.logger,
      plan.detached,
      plan.cleanupOrphanDescendants,
      rootStartedAt,
      this.orphanCleanup,
      plan.rootKind,
      job,
      () => this.inline.delete(inline),
    );
    this.inline.add(inline);
    return inline;
  }
}
