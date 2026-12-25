/**
 * Host side of the execution process of `execute_code`.
 *
 * One run = one short-lived process that holds no secret of the host: no
 * environment (see {@link buildSandboxEnv}), no file system access, no child
 * process, a temporary working directory, and only three pipes. The ptah API
 * stays in the host. The process asks for a call by a text frame and the host
 * decides: the method must be in the description this run was started with,
 * the arguments must be JSON of bounded size, and at most a bounded number of
 * calls run at the same time. A frame that breaks a rule ends the run.
 *
 * The host ends the process (hard kill) at the timeout, when the caller stops
 * waiting, when it sends too much, and when the host itself exits. The
 * process also ends itself when its input pipe closes or its deadline passes,
 * so a crashed host leaves no running process behind.
 *
 * There is no fallback: when the process cannot start (unsupported Node
 * version, blocked executable) the run fails with a clear message and the
 * code is never run in the host process.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { tmpdir } from 'node:os';
import { StringDecoder } from 'node:string_decoder';

import { buildSandboxMainSource, WORKER_HEAP_MB } from './sandbox-child-source';
import {
  MAX_ACTIVE_CALLS,
  MAX_LINE_BYTES,
  MAX_LOG_LINES,
  MAX_QUEUED_BYTES,
  MAX_QUEUED_CALLS,
  MAX_REPLY_BYTES,
  MAX_TOTAL_OUTPUT_BYTES,
  SandboxProtocolError,
  encodeReplyFrame,
  encodeStartFrame,
  parseJsonText,
  parseProcessFrame,
  type ProcessFrame,
  type SandboxLogLevel,
  type SandboxOutcome,
} from './sandbox-wire';

/** Runs that execute at the same time. Later runs wait in a fair queue. */
export const MAX_PARALLEL_RUNS = 4;
/** How long output may still arrive after the process exited. */
const EXIT_DRAIN_MS = 2000;
/** Wait before a second kill attempt, in ms. */
const KILL_RETRY_MS = 200;
/** Runs started from inside a ptah call of another run (never queued). */
export const MAX_NESTED_RUNS = 8;
/** Longest wait for a free run slot, in ms. */
export const MAX_QUEUE_WAIT_MS = 30_000;

/** First Node version with the `--permission` flag. */
const MIN_NODE = [23, 5, 0] as const;

/** Raised when the execution process cannot be used on this host. */
export class SandboxUnavailableError extends Error {
  constructor(reason: string) {
    super(`execute_code is unavailable: ${reason}`);
    this.name = 'SandboxUnavailableError';
  }
}

/** The pipes and lifecycle of one execution process. */
export interface SandboxProcess {
  readonly stdin: {
    write(chunk: string): unknown;
    end(): unknown;
    on(event: 'error', listener: () => void): unknown;
  } | null;
  readonly stdout: {
    on(event: 'data', listener: (chunk: Buffer | string) => void): unknown;
  } | null;
  readonly stderr?: {
    on(event: 'data', listener: (chunk: Buffer | string) => void): unknown;
  } | null;
  /** The process ended and its pipes are closed: no output is still in flight. */
  on(
    event: 'close',
    listener: (code: number | null, signal: string | null) => void,
  ): unknown;
  on(
    event: 'exit',
    listener: (code: number | null, signal: string | null) => void,
  ): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  kill(signal?: NodeJS.Signals): boolean;
}

export type SandboxLauncher = () => SandboxProcess;

export function nodeSupportsPermissionFlag(version: string): boolean {
  const parts = version.split('.').map((part) => Number.parseInt(part, 10));
  for (let i = 0; i < MIN_NODE.length; i++) {
    const have = parts[i] ?? 0;
    if (have > MIN_NODE[i]) return true;
    if (have < MIN_NODE[i]) return false;
  }
  return true;
}

/**
 * Environment of the execution process. Minimal on purpose: the only entry is
 * the one that makes an Electron executable behave as plain Node (ignored by
 * Node itself). The code of a run executes in a worker that starts with an
 * empty `env`. On Windows, `SystemRoot` is passed because Windows needs it
 * to start a process that loads system libraries; it names a system folder,
 * not a user path.
 */
export function buildSandboxEnv(
  platform: NodeJS.Platform = process.platform,
  source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env: Record<string, string> = { ELECTRON_RUN_AS_NODE: '1' };
  const systemRoot = source['SystemRoot'] ?? source['SYSTEMROOT'];
  if (platform === 'win32' && typeof systemRoot === 'string' && systemRoot) {
    env['SystemRoot'] = systemRoot;
  }
  return env;
}

/** Flags of the execution process. */
export function buildSandboxFlags(): string[] {
  return [
    '--permission',
    // The agent code runs on a worker thread so that the main thread can
    // always watch the pipes and the deadline. A worker keeps the limits of
    // the process (no file system, no child process).
    '--allow-worker',
    '--no-warnings',
    // Lets the worker give a dynamic import() its own refusal (see the worker
    // source). The flag adds no module loader for agent code.
    '--experimental-vm-modules',
    `--max-old-space-size=${WORKER_HEAP_MB}`,
  ];
}

const liveProcesses = new Set<SandboxProcess>();
let exitHookInstalled = false;

function installExitHook(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once('exit', () => {
    for (const child of liveProcesses) {
      try {
        child.kill('SIGKILL');
      } catch {
        /* the host is exiting */
      }
    }
  });
}

/** Number of execution processes alive now (for tests and diagnostics). */
export function liveSandboxProcessCount(): number {
  return liveProcesses.size;
}

/** Start the real execution process. Throws {@link SandboxUnavailableError}. */
export function launchSandboxProcess(
  executable: string = process.execPath,
): SandboxProcess {
  if (
    executable === process.execPath &&
    !nodeSupportsPermissionFlag(process.versions.node)
  ) {
    throw new SandboxUnavailableError(
      `it needs Node ${MIN_NODE.join('.')} or newer (this host runs Node ${process.versions.node})`,
    );
  }
  let child: ChildProcess;
  try {
    child = spawn(
      executable,
      [...buildSandboxFlags(), '-e', buildSandboxMainSource()],
      {
        env: buildSandboxEnv(),
        cwd: tmpdir(),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false,
      },
    );
  } catch (error) {
    throw new SandboxUnavailableError(
      `the execution process could not start (${error instanceof Error ? error.message : 'unknown error'})`,
    );
  }
  installExitHook();
  liveProcesses.add(child);
  child.once('exit', () => liveProcesses.delete(child));
  // `close` is the last event of a process that ran. An `error` event alone
  // is not proof of exit: the failure can be a kill signal that did not
  // arrive. Only a process that never started is removed here.
  child.once('close', () => liveProcesses.delete(child));
  child.once('error', () => {
    if (child.pid === undefined) liveProcesses.delete(child);
  });
  return child;
}

// ---------------------------------------------------------------------------
// Run slots

/**
 * Set while a ptah method called by a run executes. A run that starts from
 * inside such a call never waits for a slot: the run that owns the call may
 * be holding the last slot.
 */
const insideSandboxCall = new AsyncLocalStorage<true>();

/** Run `fn` as the host side of a ptah call made by a run. */
export function runAsSandboxCall<T>(fn: () => T): T {
  return insideSandboxCall.run(true, fn);
}

interface SlotWaiter {
  grant: () => void;
  fail: (error: Error) => void;
}

let running = 0;
let nested = 0;
const waiting: SlotWaiter[] = [];

/** Runs holding a slot or waiting for one (for tests). */
export function sandboxSlotState(): {
  running: number;
  nested: number;
  waiting: number;
} {
  return { running, nested, waiting: waiting.length };
}

/**
 * Take a run slot. Resolves to a release function. Waits in arrival order
 * when {@link MAX_PARALLEL_RUNS} runs are active.
 */
export function acquireSandboxSlot(
  signal: AbortSignal | undefined,
  cancelledMessage: string,
): Promise<() => void> {
  if (signal?.aborted) return Promise.reject(new Error(cancelledMessage));
  if (insideSandboxCall.getStore() === true) {
    if (nested >= MAX_NESTED_RUNS) {
      return Promise.reject(
        new Error('Execution refused: too many nested executions'),
      );
    }
    nested++;
    let released = false;
    return Promise.resolve(() => {
      if (!released) {
        released = true;
        nested--;
      }
    });
  }
  const makeRelease = (): (() => void) => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = waiting.shift();
      if (next) next.grant();
      else running--;
    };
  };
  if (running < MAX_PARALLEL_RUNS && waiting.length === 0) {
    running++;
    return Promise.resolve(makeRelease());
  }
  return new Promise<() => void>((resolve, reject) => {
    const queued: { timer?: NodeJS.Timeout } = {};
    const waiter: SlotWaiter = {
      grant: () => {
        cleanup();
        resolve(makeRelease());
      },
      fail: (error) => {
        cleanup();
        reject(error);
      },
    };
    const onAbort = (): void => {
      const at = waiting.indexOf(waiter);
      if (at >= 0) waiting.splice(at, 1);
      waiter.fail(new Error(cancelledMessage));
    };
    const cleanup = (): void => {
      if (queued.timer) clearTimeout(queued.timer);
      signal?.removeEventListener('abort', onAbort);
    };
    queued.timer = setTimeout(() => {
      const at = waiting.indexOf(waiter);
      if (at >= 0) waiting.splice(at, 1);
      waiter.fail(
        new Error(
          'Execution refused: too many executions are running, try again shortly',
        ),
      );
    }, MAX_QUEUE_WAIT_MS);
    signal?.addEventListener('abort', onAbort, { once: true });
    waiting.push(waiter);
  });
}

// ---------------------------------------------------------------------------
// One run

export interface SandboxRunOptions {
  /** Code to run (already wrapped). */
  readonly source: string;
  /** JSON text describing the ptah tree (see `describeApi`). */
  readonly shapeJson: string;
  /** Exact set of dotted ptah paths the process may call in this run. */
  readonly scope: ReadonlySet<string>;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
  readonly timeoutMessage: string;
  readonly cancelledMessage: string;
  /** Run the ptah method; resolves to the JSON envelope text, never rejects. */
  readonly invoke: (path: string, args: unknown[]) => Promise<string>;
  readonly onLog: (level: SandboxLogLevel, message: string) => void;
  readonly onDiagnostic?: (text: string) => void;
  /**
   * Called once when the process failed before it sent a valid frame: the
   * launch threw, the process reported an error, the output was not valid, or
   * the process ended without a result. A stop by the host (result, abort,
   * time limit) after a valid frame never calls it. The process guard that
   * ends the process before the first frame counts as a failed start: the
   * cost is one more probe, and a broken runtime is not kept.
   */
  readonly onStartupFailure?: () => void;
  /** Lower limits than the defaults (for tests). */
  readonly limits?: Partial<SandboxRunLimits>;
}

export interface SandboxRunLimits {
  readonly maxTotalOutputBytes: number;
  readonly maxLineBytes: number;
  readonly maxActiveCalls: number;
  readonly maxQueuedCalls: number;
  readonly maxQueuedBytes: number;
}

class SandboxArgumentError extends Error {}

/**
 * Rebuild the call arguments from their envelope: the count `n`, the
 * positions `u` of the undefined values and the list `a` of the other values.
 * The result holds plain data only.
 */
function decodeCallArguments(raw: unknown): unknown[] {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SandboxArgumentError('The call arguments must be an envelope');
  }
  const own = (key: string): unknown =>
    Object.prototype.hasOwnProperty.call(raw, key)
      ? (raw as Record<string, unknown>)[key]
      : undefined;
  const count = own('n');
  const holes = own('u');
  const values = own('a');
  if (
    typeof count !== 'number' ||
    !Number.isInteger(count) ||
    count < 0 ||
    !Array.isArray(holes) ||
    !Array.isArray(values) ||
    values.length !== count ||
    holes.length > count
  ) {
    throw new SandboxArgumentError('The call arguments are not valid');
  }
  const args: unknown[] = [...(values as unknown[])];
  const seen = new Set<number>();
  for (const hole of holes as unknown[]) {
    if (
      typeof hole !== 'number' ||
      !Number.isInteger(hole) ||
      hole < 0 ||
      hole >= count ||
      seen.has(hole)
    ) {
      throw new SandboxArgumentError('The call arguments are not valid');
    }
    seen.add(hole);
    args[hole] = undefined;
  }
  return args;
}

/**
 * Send SIGKILL. When the signal call fails, the child stays in the live set
 * and the kill is tried once more after a short delay.
 */
function killChild(child: SandboxProcess): void {
  let ended = false;
  const retries: NodeJS.Timeout[] = [];
  const stop = (): void => {
    ended = true;
    retries.forEach((timer) => clearTimeout(timer));
  };
  child.on('exit', stop);
  child.on('close', stop);
  let sent = false;
  try {
    sent = child.kill('SIGKILL');
  } catch {
    sent = false;
  }
  // `kill` returns false when the signal did not arrive (for example EPERM).
  if (sent || ended) return;
  const retry = setTimeout(() => {
    try {
      child.kill('SIGKILL');
    } catch {
      /* the next exit or close event removes the child, or the exit hook kills it */
    }
  }, KILL_RETRY_MS);
  retry.unref?.();
  retries.push(retry);
}

function failureEnvelope(message: string): string {
  return JSON.stringify({ ok: false, error: message });
}

/**
 * Run the code in an execution process and resolve to its outcome. Rejects
 * with an `Error` (message `timeoutMessage` / `cancelledMessage` for those two
 * ends) for everything that is not an outcome of the code.
 */
export function runInSandbox(
  options: SandboxRunOptions,
  launcher: SandboxLauncher = () => launchSandboxProcess(),
): Promise<SandboxOutcome> {
  return new Promise<SandboxOutcome>((resolve, reject) => {
    let sawFrame = false;
    let startupReported = false;
    const startupFailed = (): void => {
      if (sawFrame || startupReported) return;
      startupReported = true;
      try {
        options.onStartupFailure?.();
      } catch {
        /* a failing callback must not change the result of the run */
      }
    };
    let child: SandboxProcess;
    try {
      child = launcher();
    } catch (error) {
      // degradation-audit: reported - the run rejects with a clear
      // "unavailable" error; the code never runs in the host process.
      startupFailed();
      reject(
        error instanceof SandboxUnavailableError
          ? error
          : new SandboxUnavailableError(
              error instanceof Error ? error.message : 'unknown error',
            ),
      );
      return;
    }

    const limits: SandboxRunLimits = {
      maxTotalOutputBytes: MAX_TOTAL_OUTPUT_BYTES,
      maxLineBytes: MAX_LINE_BYTES,
      maxActiveCalls: MAX_ACTIVE_CALLS,
      maxQueuedCalls: MAX_QUEUED_CALLS,
      maxQueuedBytes: MAX_QUEUED_BYTES,
      ...options.limits,
    };
    let settled = false;
    let lastId = 0;
    let parts: string[] = [];
    let partsLength = 0;
    let totalBytes = 0;
    let logLines = 0;
    let active = 0;
    let queuedBytes = 0;
    const queue: Array<{
      id: number;
      path: string;
      args: unknown[];
      bytes: number;
    }> = [];
    let stderrTail = '';
    const decoder = new StringDecoder('utf8');

    const finish = (settle: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      queue.length = 0;
      try {
        child.stdin?.end();
      } catch {
        /* the pipe is already closed */
      }
      killChild(child);
      settle();
    };
    const fail = (error: Error): void => finish(() => reject(error));

    const timer = setTimeout(
      () => fail(new Error(options.timeoutMessage)),
      options.timeoutMs,
    );
    const onAbort = (): void => fail(new Error(options.cancelledMessage));
    options.signal?.addEventListener('abort', onAbort, { once: true });
    // An abort that came before the listener existed would never fire.
    if (options.signal?.aborted) onAbort();

    const reply = (id: number, envelope: string): void => {
      if (settled) return;
      const text =
        Buffer.byteLength(envelope, 'utf8') > MAX_REPLY_BYTES
          ? failureEnvelope('The result of the ptah call is too large')
          : envelope;
      try {
        child.stdin?.write(encodeReplyFrame(id, text));
      } catch {
        /* the process is gone; the exit handler settles the run */
      }
    };

    const pump = (): void => {
      while (!settled && active < limits.maxActiveCalls && queue.length > 0) {
        const call = queue.shift();
        if (!call) return;
        queuedBytes -= call.bytes;
        active++;
        void options
          .invoke(call.path, call.args)
          .catch((error: unknown) =>
            failureEnvelope(
              error instanceof Error ? error.message : 'The ptah call failed',
            ),
          )
          .then((envelope) => {
            active--;
            reply(call.id, envelope);
            pump();
          });
      }
    };

    const onCall = (frame: Extract<ProcessFrame, { type: 'call' }>): void => {
      if (frame.id <= lastId) {
        throw new SandboxProtocolError('call id out of order');
      }
      lastId = frame.id;
      if (!options.scope.has(frame.path)) {
        reply(
          frame.id,
          failureEnvelope(`ptah.${frame.path} is not a function`),
        );
        return;
      }
      let args: unknown[];
      try {
        args = decodeCallArguments(parseJsonText(frame.argsJson));
      } catch (error) {
        // degradation-audit: reported - the code receives an error answer
        // for this call.
        reply(
          frame.id,
          failureEnvelope(
            error instanceof SandboxArgumentError
              ? error.message
              : 'The call arguments are not valid JSON',
          ),
        );
        return;
      }
      if (
        queue.length >= limits.maxQueuedCalls ||
        queuedBytes + Buffer.byteLength(frame.argsJson, 'utf8') >
          limits.maxQueuedBytes
      ) {
        throw new SandboxProtocolError('too many pending calls');
      }
      queue.push({
        id: frame.id,
        path: frame.path,
        args,
        bytes: Buffer.byteLength(frame.argsJson, 'utf8'),
      });
      queuedBytes += Buffer.byteLength(frame.argsJson, 'utf8');
      pump();
    };

    const onLine = (line: string): void => {
      const frame = parseProcessFrame(line);
      sawFrame = true;
      if (frame.type === 'call') {
        onCall(frame);
      } else if (frame.type === 'log') {
        if (logLines < MAX_LOG_LINES) {
          logLines++;
          try {
            options.onLog(frame.level, frame.message);
          } catch {
            /* logging must never end a run */
          }
        }
      } else {
        finish(() => resolve(frame.outcome));
      }
    };

    const onData = (chunk: Buffer | string): void => {
      if (settled) return;
      totalBytes +=
        typeof chunk === 'string'
          ? Buffer.byteLength(chunk, 'utf8')
          : chunk.length;
      if (totalBytes > limits.maxTotalOutputBytes) {
        fail(new SandboxProtocolError('too much output'));
        return;
      }
      // Only the new text is searched for a line break, and a line that
      // spans many chunks is joined once: a long result stays linear.
      let text = typeof chunk === 'string' ? chunk : decoder.write(chunk);
      try {
        let at = text.indexOf('\n');
        while (at >= 0 && !settled) {
          const head = text.slice(0, at);
          // The limit counts UTF-8 bytes, also for a line that ends in this
          // chunk. The text is not joined before the check.
          if (
            partsLength + Buffer.byteLength(head, 'utf8') >
            limits.maxLineBytes
          ) {
            throw new SandboxProtocolError('line too long');
          }
          const line = parts.length ? parts.join('') + head : head;
          parts = [];
          partsLength = 0;
          text = text.slice(at + 1);
          onLine(line);
          at = text.indexOf('\n');
        }
        if (!settled && text.length > 0) {
          parts.push(text);
          partsLength += Buffer.byteLength(text, 'utf8');
          if (partsLength > limits.maxLineBytes) {
            throw new SandboxProtocolError('line too long');
          }
        }
      } catch (error) {
        if (!settled) startupFailed();
        fail(
          error instanceof Error
            ? error
            : new SandboxProtocolError('invalid frame'),
        );
      }
    };

    child.stdout?.on('data', onData);
    child.stderr?.on('data', (chunk: Buffer | string) => {
      if (stderrTail.length < 2048) {
        stderrTail += chunk.toString().slice(0, 2048 - stderrTail.length);
      }
    });
    child.stdin?.on('error', () => undefined);
    child.on('error', (error: Error) => {
      if (!settled) startupFailed();
      fail(
        new SandboxUnavailableError(
          `the execution process could not start (${error.message})`,
        ),
      );
    });
    // The outcome frame can still be in the pipe when `exit` fires, so the
    // run only counts as lost once the pipes are closed (`close`). `exit`
    // arms a bound for a pipe that never closes.
    const ended = (code: number | null, signal: string | null): void => {
      if (settled) return;
      startupFailed();
      try {
        if (stderrTail) options.onDiagnostic?.(stderrTail);
      } catch {
        /* a failing logger must not stop the run from ending */
      }
      fail(
        new Error(
          `Execution ended: the execution process stopped unexpectedly (${
            signal ?? `code ${code ?? 'unknown'}`
          })`,
        ),
      );
    };
    child.on('close', ended);
    child.on('exit', (code, signal) => {
      if (settled) return;
      const drain = setTimeout(() => ended(code, signal), EXIT_DRAIN_MS);
      drain.unref?.();
    });

    try {
      child.stdin?.write(
        encodeStartFrame({
          src: options.source,
          shape: options.shapeJson,
          timeoutMs: options.timeoutMs,
        }),
      );
    } catch {
      fail(
        new SandboxUnavailableError(
          'the execution process did not accept input',
        ),
      );
    }
  });
}
