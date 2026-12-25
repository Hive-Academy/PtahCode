import type {
  PiInferenceFailure,
  PiInferenceError,
  PiTokenCounts,
} from './pi-inference';

import { piBillingBasis, piUsageCounts } from './pi-billing';
import {
  safeShellErrorTag,
  stopWorkerShells,
  stopWorkerShellsAsync,
  WorkerShellSurvivorError,
} from './pi-worker-shells';
import { randomUUID } from 'node:crypto';
import type {
  ProviderSessionEvent,
  ProviderSessionEventBody,
  ProviderApprovalSink,
  PiProviderSessionOpenRequest,
  ProviderSessionError,
  ProviderUsage,
  ProviderTurnReceipt,
  ProviderTurnInput,
} from '@ptah-extension/provider-session-contracts';
import {
  PI_CHUNK_BYTES,
  PI_RECORD_BYTES,
  PI_TOOL_REASON_BYTES,
  PI_SHELL_PREFIX,
  piEnvironment,
  type PiWorkerMessage,
} from './pi-protocol';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { isAbsolute, join } from 'node:path';
import {
  defaultOrphanCleanupDependencies,
  scheduleWindowsOrphanCleanup,
  WindowsOrphanSurvivorError,
  type WindowsJobHandle,
} from '@ptah-extension/platform-core';
import type { UtilityProcess } from 'electron';
import { hostEnvAllowlist } from '@ptah-extension/agent-sdk';
import type { PiWorkerJobs } from './pi-worker-job';

export interface PiPreservedWindowsWorker {
  readonly pid: number;
  readonly startedAt: number;
  readonly exitedAt: number;
  /** Close it with the chat: it ends the background shells of this worker. */
  readonly job?: WindowsJobHandle;
}

export interface PiSpawnOptions {
  readonly shellOwner?: string;
  readonly shellLedgerPath?: string;
  readonly preserveOnCleanExit?: () => boolean;
  readonly warn?: (message: string) => void;
  readonly onPreserveWindowsWorker?: (worker: PiPreservedWindowsWorker) => void;
}

export interface PiProcess {
  readonly pid: number | undefined;
  readonly exited: Promise<void>;
  /** The OS exit event can precede completion of host-side cleanup. */
  readonly hasExited?: boolean;
  post(frame: unknown): void;
  listen(receive: (frame: unknown) => void): () => void;
  kill(options?: { readonly keepBackground?: boolean }): void;
}

export { piEnvironment } from './pi-protocol';

export function piBundleDir(dir: string, packaged: boolean): string {
  return packaged
    ? dir.replace(/(^|[\\/])app\.asar(?=[\\/]|$)/, '$1app.asar.unpacked')
    : dir;
}

// The worker sets PATH and the temporary folders. The Node settings are for
// this app: NODE_ENV=production, for example, changes what npm installs.
const NOT_FOR_SHELL = new Set([
  'PATH',
  'TMPDIR',
  'TEMP',
  'TMP',
  'NODE_OPTIONS',
  'NODE_PATH',
  'NODE_ENV',
]);
// Saved logins, settings files, and the usual lower-case proxy names of Linux
// and macOS. No name here holds a key.
const SHELL_NAMES = [
  'DBUS_SESSION_BUS_ADDRESS',
  'SSH_AUTH_SOCK',
  'GNUPGHOME',
  'XDG_STATE_HOME',
  'GH_CONFIG_DIR',
  'GH_HOST',
  'GIT_CONFIG_GLOBAL',
  'GIT_SSL_CAINFO',
  'npm_config_userconfig',
  'NPM_CONFIG_USERCONFIG',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
];
// With an empty HOME, homedir() is empty too. The account has the real folder.
const accountHome = () => homedir() || userInfo().homedir;

/**
 * What a shell command gets from the user's computer: the home folder, the
 * settings folders, language, proxy and certificates. Only listed names pass,
 * so API keys in the environment of the app do not reach the shell.
 */
export function piUserEnvironment(
  host: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: () => string = accountHome,
): Record<string, string> {
  const env = Object.fromEntries(
    Object.entries(hostEnvAllowlist(host, platform)).filter(
      ([name, value]) => value && !NOT_FOR_SHELL.has(name.toUpperCase()),
    ),
  );
  // Windows ignores the case of a name, so do not add a name twice there.
  const has = (name: string) =>
    Object.keys(env).some((key) =>
      platform === 'win32'
        ? key.toUpperCase() === name.toUpperCase()
        : key === name,
    );
  for (const name of SHELL_NAMES) {
    const value = host[name];
    if (value && !has(name)) env[name] = value;
  }
  // An app that starts without a terminal can miss the home folder. On Windows,
  // Git Bash finds HOME from the profile, as in the user's own terminal.
  const name = platform === 'win32' ? 'USERPROFILE' : 'HOME';
  if (!has(name)) env[name] = home();
  return env;
}

/** Pass Electron's utilityProcess at composition time. Only this factory owns the scratch tree. */
export function piProcessFactory(
  bundleDir: string,
  utility: Pick<typeof import('electron').utilityProcess, 'fork'>,
  assignJob?: PiWorkerJobs,
): (spawnOptions?: PiSpawnOptions) => PiProcess {
  const file = join(bundleDir, 'pi-worker.mjs');
  return (spawnOptions) => {
    if (!isAbsolute(file) || !existsSync(file))
      throw new Error('Pi worker bundle unavailable');
    const root = mkdtempSync(join(tmpdir(), 'ptah-pi-'));
    const shellOwner = spawnOptions?.shellOwner ?? randomUUID();
    const ledgerPath = spawnOptions?.shellLedgerPath ?? join(root, 'shells');
    const clean = () => {
      try {
        rmSync(root, { recursive: true, force: true });
      } catch {
        // degradation-audit: optional-capability — scratch cleanup cannot change the process exit or fork error.
      }
    };
    const startedAt = Date.now();
    let child: UtilityProcess;
    try {
      for (const name of ['tmp', 'config', 'cache', 'agent'])
        mkdirSync(join(root, name), { mode: 0o700 });
      child = utility.fork(file, [], {
        cwd: root,
        env: {
          ...piEnvironment(root),
          PTAH_PI_OWNER: shellOwner,
          ...(process.platform !== 'win32'
            ? { PTAH_PI_SHELL_LEDGER: ledgerPath }
            : {}),
          ...Object.fromEntries(
            Object.entries(piUserEnvironment()).map(([name, value]) => [
              PI_SHELL_PREFIX + name,
              value,
            ]),
          ),
        },
        execArgv: [],
        stdio: 'pipe',
        serviceName: 'ptah-pi',
      });
    } catch (error) {
      clean();
      throw error;
    }
    child.stdout?.resume();
    child.stderr?.resume();
    let pid = child.pid;
    let hasExited = false;
    let killedWithKeepBackground = false;
    let job: WindowsJobHandle | undefined;
    // The worker can start a shell only after a later host message.
    child.once('spawn', () => {
      pid = child.pid;
      if (pid !== undefined && !hasExited) job = assignJob?.(pid);
    });
    const exited = new Promise<void>((resolve, reject) => {
      const cleanupFailed = (error: unknown) => {
        const line = `PI_SHELL_CLEANUP_FAILED ${safeShellErrorTag(error)}`;
        if (spawnOptions?.warn) spawnOptions.warn(line);
        else console.warn(line);
        if (
          error instanceof WorkerShellSurvivorError ||
          error instanceof WindowsOrphanSurvivorError
        )
          reject(error);
      };
      child.once('exit', ((
        code?: number | null,
        signal?: NodeJS.Signals | null,
      ) => {
        hasExited = true;
        const cleanExit =
          killedWithKeepBackground ||
          ((code === 0 || code === undefined || code === null) && !signal);
        if (cleanExit && spawnOptions?.preserveOnCleanExit?.()) {
          if (
            process.platform === 'win32' &&
            typeof pid === 'number' &&
            Number.isSafeInteger(pid) &&
            pid > 0
          ) {
            // Without a chat that owns the shells, nothing else can end them.
            if (spawnOptions.onPreserveWindowsWorker)
              spawnOptions.onPreserveWindowsWorker({
                pid,
                startedAt,
                exitedAt: Date.now(),
                ...(job ? { job } : {}),
              });
            else job?.close();
          }
          clean();
          resolve();
          return;
        }
        job?.close();
        const windowsCleanup =
          process.platform === 'win32'
            ? scheduleWindowsOrphanCleanup(
                pid,
                startedAt,
                false,
                cleanupFailed,
                defaultOrphanCleanupDependencies,
              )
            : undefined;
        if (windowsCleanup) {
          void windowsCleanup.then(
            () => {
              clean();
              resolve();
            },
            (error) => {
              // An unavailable cleanup query must not break an exited worker's chat.
              clean();
              cleanupFailed(error);
              resolve();
            },
          );
          return;
        }
        void stopWorkerShellsAsync(shellOwner, {
          ledgerPath,
          ...(spawnOptions?.warn ? { warn: spawnOptions.warn } : {}),
        }).then(
          () => {
            clean();
            resolve();
          },
          (error) => {
            // Only a confirmed survivor changes the close outcome.
            clean();
            cleanupFailed(error);
            resolve();
          },
        );
      }) as (code: number) => void);
    });
    return {
      get hasExited() {
        return hasExited;
      },
      get pid() {
        return child.pid;
      },
      exited,
      post: (frame) => child.postMessage(frame),
      listen(receive) {
        child.on('message', receive);
        return () => {
          child.off('message', receive);
        };
      },
      kill(killOptions) {
        // Electron's graceful POSIX signal stays pending on a stopped worker.
        const pid = child.pid;
        if (hasExited) return;
        if (killOptions?.keepBackground) killedWithKeepBackground = true;
        if (process.platform === 'win32' || pid === undefined) {
          child.kill();
          return;
        }
        if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid)
          return;
        if (!killOptions?.keepBackground) {
          try {
            stopWorkerShells(pid, { ledgerPath });
          } catch (error) {
            // degradation-audit: reported — stop the worker even when descendant enumeration fails.
            console.warn(`PI_SHELL_CLEANUP_FAILED ${safeShellErrorTag(error)}`);
          }
        }
        try {
          process.kill(pid, 'SIGKILL');
        } catch (error) {
          // ESRCH confirms the worker has already exited.
          if (!(
            error instanceof Error &&
            'code' in error &&
            error.code === 'ESRCH'
          ))
            throw error;
        }
      },
    };
  };
}

type QueuedEvent = Omit<ProviderSessionEvent, 'sequence'> &
  ProviderSessionEventBody;
export class PiEventSubscription {
  private warnedTurn?: string;
  private items: { event: QueuedEvent; bytes: number }[] = [];
  private bytes = 0;
  private lastDeltaBytes = 0;
  private wake?: () => void;
  private ended = false;
  constructor(
    private readonly release: () => void,
    private readonly nextSequence: () => number,
  ) {}
  get full() {
    return this.items.length >= 256 || this.bytes >= PI_RECORD_BYTES;
  }
  push(event: QueuedEvent) {
    if (this.ended) return;
    const tail = this.items.at(-1);
    const last = tail?.event;
    const delta =
      event.type === 'textDelta'
        ? event.delta
        : event.type === 'reasoning' && event.phase === 'delta'
          ? event.text
          : undefined;
    const deltaBytes = delta === undefined ? 0 : Buffer.byteLength(delta);
    if (
      tail &&
      last &&
      delta !== undefined &&
      last.turnId === event.turnId &&
      this.lastDeltaBytes + deltaBytes <= 64 * 1024 &&
      this.bytes + Buffer.byteLength(JSON.stringify(delta)) <= PI_RECORD_BYTES
    ) {
      let merged: QueuedEvent | undefined;
      if (
        last.type === 'textDelta' &&
        event.type === 'textDelta' &&
        last.itemId === event.itemId
      )
        merged = { ...last, delta: last.delta + delta };
      if (
        last.type === 'reasoning' &&
        last.phase === 'delta' &&
        event.type === 'reasoning' &&
        last.itemId === event.itemId
      )
        merged = { ...last, text: last.text + delta };
      if (merged) {
        tail.event = merged;
        const extra = Buffer.byteLength(JSON.stringify(delta)) - 2;
        tail.bytes += extra;
        this.lastDeltaBytes += deltaBytes;
        this.bytes += extra;
        return;
      }
    }
    let size = Buffer.byteLength(JSON.stringify(event));
    // Preserve terminal and final usage. Shed display updates under sustained pressure.
    if (event.type !== 'terminal' && event.type !== 'usage') {
      while (this.items.length >= 256 || this.bytes + size > PI_RECORD_BYTES) {
        // Prefer the answer over intermediate display-only updates.
        if (event.type !== 'textDelta') return;
        const index = this.items.findIndex(
          ({ event: item }) =>
            item.type !== 'terminal' &&
            item.type !== 'usage' &&
            item.type !== 'textDelta',
        );
        if (index < 0) {
          if (this.warnedTurn === event.turnId) return;
          this.warnedTurn = event.turnId;
          // Flat chat ignores info events. Reserve one short visible notice per turn.
          event = {
            ...event,
            delta: '\n\n[Some answer text could not be displayed.]\n\n',
          };
          size = Buffer.byteLength(JSON.stringify(event));
          break;
        }
        this.bytes -= this.items.splice(index, 1)[0].bytes;
      }
    }
    this.lastDeltaBytes =
      event.type === 'textDelta' ? Buffer.byteLength(event.delta) : deltaBytes;
    this.items.push({ event, bytes: size });
    this.bytes += size;
    this.wake?.();
  }
  end() {
    this.ended = true;
    this.release();
    this.wake?.();
  }
  async *read(): AsyncGenerator<ProviderSessionEvent> {
    try {
      for (;;) {
        const event = this.items.shift();
        if (event) {
          this.bytes -= event.bytes;
          yield { ...event.event, sequence: this.nextSequence() };
          continue;
        }
        if (this.ended) return;
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
      }
    } finally {
      this.end();
    }
  }
}
// Approval dialogs share a capped allowance. A host question suspends only the
// requesting call and its turn until the user answers or the host cancels it.
export class PiOperationDeadline {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private expires: number;
  private approvals = 0;
  private pausedAt = 0;
  private allowance = 120_000;
  private questions = 0;
  private questionStart = 0;
  private questionTime = 0;
  private cleared = false;
  constructor(
    ms: number,
    private readonly expire: () => void,
  ) {
    this.expires = Date.now() + ms;
    this.arm();
  }
  private now() {
    return (
      (this.questions ? this.questionStart : Date.now()) - this.questionTime
    );
  }
  private arm() {
    clearTimeout(this.timer);
    if (this.cleared || this.questions) return;
    const end = this.expires + (this.approvals ? this.allowance : 0);
    this.timer = setTimeout(this.expire, Math.max(0, end - this.now()));
  }
  renew(ms: number) {
    this.expires = this.now() + ms;
    this.arm();
  }
  enterQuestion() {
    if (++this.questions !== 1) return;
    this.questionStart = Date.now();
    this.arm();
  }
  leaveQuestion() {
    if (--this.questions !== 0) return;
    this.questionTime += Date.now() - this.questionStart;
    this.arm();
  }
  enterApproval() {
    if (this.cleared || ++this.approvals !== 1) return;
    this.pausedAt = this.now();
    this.arm();
  }
  leaveApproval() {
    if (this.cleared || --this.approvals !== 0) return;
    const used = Math.min(
      this.allowance,
      Math.max(0, this.now() - this.pausedAt),
    );
    this.allowance -= used;
    this.expires += used;
    this.arm();
  }
  clear() {
    this.cleared = true;
    clearTimeout(this.timer);
  }
}

const failures = {
  'no-consent': ['auth-required', 'Model access needs consent'],
  'source-changed': ['request-failed', 'The selected model source changed'],
  'key-too-short': [
    'auth-required',
    'Anthropic keys must be at least 16 characters',
  ],
  'key-missing': ['auth-required', 'The selected source has no key'],
  'key-rejected': ['auth-required', 'The model server refused the key'],
  'rate-limited': ['request-failed', 'The model server rate limit was reached'],
  'over-capacity': [
    'request-failed',
    'The request exceeds the 4 MiB limit, including stored images. Start a new chat or compact this one.',
  ],
  'server-unreachable': [
    'request-failed',
    'The model server could not be reached',
  ],
  'server-error': ['request-failed', 'The model server returned an error'],
  'invalid-request': ['request-failed', 'The model request is invalid'],
  timeout: ['prompt-timeout', 'The model request timed out'],
  aborted: ['cancelled', 'The model request was cancelled'],
  'response-invalid': [
    'request-failed',
    'The model server returned an invalid response',
  ],
  'response-too-large': [
    'request-failed',
    'The model response exceeded the size limit',
  ],
  'key-echo': [
    'request-failed',
    'The model response was withheld to protect the key',
  ],
} as const satisfies Record<
  PiInferenceFailure,
  readonly [ProviderSessionError['code'], string]
>;
type ModelFailure = {
  reason?: PiInferenceFailure;
  error: ProviderSessionError;
};
export function inferenceFailure(error: unknown): ModelFailure {
  const fallback: ProviderSessionError = {
    code: 'request-failed',
    message: 'The model request failed',
  };
  if (
    !(error instanceof Error) ||
    error.name !== 'PiInferenceError' ||
    !('code' in error) ||
    typeof error.code !== 'string' ||
    !Object.hasOwn(failures, error.code)
  )
    return { error: fallback };
  const reason = error as PiInferenceError;
  const [code, message] = failures[reason.code];
  if (
    reason.code === 'over-capacity' &&
    Number.isSafeInteger(reason.estimatedTokens) &&
    Number.isSafeInteger(reason.window) &&
    Number(reason.estimatedTokens) >= 0 &&
    Number.isSafeInteger(reason.shortfall) &&
    Number(reason.window) > 0 &&
    Number(reason.shortfall) > 0
  )
    return {
      reason: reason.code,
      error: {
        code,
        // The reserve for the answer and a tool result can cause the refusal.
        message: `The request needs about ${Number(reason.window) + Number(reason.shortfall)} tokens with space for the answer, and the model window is ${reason.window}`,
      },
    };
  return { reason: reason.code, error: { code, message } };
}

export function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
export function requireState(value: unknown): asserts value {
  if (!value) throw failure('protocol-unsupported');
}
export function turnText(input: ProviderTurnInput) {
  return [
    input.text,
    ...(input.files ?? []).map((file) =>
      JSON.stringify({ file: file.path, name: file.name }),
    ),
  ].join('\n');
}
export function failure(code = 'process-exited') {
  return Object.assign(new Error('Pi session request failed'), { code });
}
export interface PiToolResult {
  outcome: 'completed' | 'failed' | 'denied' | 'cancelled';
  output: string;
  exitCode?: number;
  errorText?: string;
  /** Aborts when the mode that allowed a running Pi tool changes. */
  modeSignal?: AbortSignal;
}
export function toolFailureReason(result: PiToolResult): string {
  if (result.outcome === 'cancelled') return 'Approval cancelled';
  if (result.outcome === 'denied') return 'The user denied this action';
  const error =
    result.errorText ||
    (result.exitCode === undefined
      ? 'Tool execution failed'
      : `Command exited with code ${result.exitCode}`);
  const text = [
    error.slice(0, PI_TOOL_REASON_BYTES),
    result.output.slice(0, PI_TOOL_REASON_BYTES),
  ]
    .filter(Boolean)
    .join('\n');
  const bytes = Buffer.alloc(PI_TOOL_REASON_BYTES);
  const length = bytes.write(text);
  return bytes.toString('utf8', 0, length);
}
export function toolStarted(msg: Extract<PiWorkerMessage, { type: 'invoke' }>) {
  const serialized = JSON.stringify(msg.args);
  return {
    type: 'toolStarted' as const,
    toolId: msg.requestId,
    toolName: msg.name,
    input:
      Buffer.byteLength(serialized) <= PI_CHUNK_BYTES
        ? msg.args
        : { truncated: true, preview: serialized.slice(0, 4096) },
  };
}
export interface PiOperation {
  readonly waitForUser?: <T>(wait: () => Promise<T>) => Promise<T>;
  readonly request: PiProviderSessionOpenRequest;
  readonly nativeId: string;
  readonly processGeneration: number;
  readonly turnId: string;
  readonly requestId: string;
  readonly kind: 'prompt' | 'compact';
  readonly effort?: import('@ptah-extension/shared').EffortLevel;
  readonly signal: AbortSignal;
}
export type Call = {
  abort: AbortController;
  toolName?: string;
  toolInput?: unknown;
  running?: boolean;
  deadline: PiOperationDeadline;
  credit?: {
    index: number;
    end: boolean;
    ack: ReturnType<typeof deferred<void>>;
  };
};
export class Turn {
  readonly id = randomUUID();
  readonly abort = new AbortController();
  readonly admission = deferred<ProviderTurnReceipt>();
  readonly completion = deferred<void>();
  readonly expiredCredits = new Map<string, number>();
  readonly calls = new Map<string, Call>();
  revokedCalls = 0;
  readonly revokedFinalCredits = new Set<string>();
  readonly requestIds = new Set<string>();
  receivedBytes = 0;
  idle?: ReturnType<typeof setTimeout>;
  pending?: { id: string; op: PiOperation };
  entries = 0;
  writes = Promise.resolve();
  ending = false;
  journalFailed = false;
  prompted = false;
  promptText = '';
  lastAssistantItemId?: string;
  lastAssistantText = '';
  typedCommand?: string;
  userIdentities: Array<{ clientMessageId?: string; peerLabel?: string }> = [];
  /** The model writes an automatic history summary now. */
  compacting?: boolean;
  modelFailure?: ModelFailure;
  usage?: ProviderUsage;
  usageIncomplete = false;
  summaryReceived = false;
  summaryStored = false;
  effort?: import('@ptah-extension/shared').EffortLevel;
  inferred = false;
  admitted = false;
  cancelling = false;
  steer?: {
    id: string;
    receipt: ReturnType<typeof deferred<ProviderTurnReceipt>>;
    identity: { clientMessageId?: string; peerLabel?: string };
  };
  readonly timer?: PiOperationDeadline;
  constructor(
    readonly kind: 'prompt' | 'compact',
    timeoutMs: number | undefined,
    expire: () => void,
  ) {
    if (timeoutMs !== undefined)
      this.timer = new PiOperationDeadline(timeoutMs, expire);
    // degradation-audit: reported — PiLiveSession.complete signals failure via admission, terminal event or compact().
    void this.completion.promise.catch(() => undefined);
  }
  overCapacity() {
    const [code, message] = failures['over-capacity'];
    this.modelFailure = { reason: 'over-capacity', error: { code, message } };
  }
  terminalError(broken: boolean, code: string): ProviderSessionError {
    if (code === 'turn-traffic-limit')
      return {
        code: 'request-failed',
        message: 'Chat history is too large for this turn. Start a new chat.',
      };
    if (code === 'journal-failed')
      return {
        code: 'request-failed',
        message:
          'Pi could not save chat history (journal-failed). Reopen the chat.',
      };
    if (!broken && this.modelFailure) return this.modelFailure.error;
    return {
      code:
        code === 'prompt-timeout'
          ? 'prompt-timeout'
          : broken
            ? 'process-exited'
            : 'turn-failed',
      message: 'Pi turn failed',
    };
  }
  expireCall(id: string, call: Call, inference: boolean) {
    call.deadline.clear();
    if (call.credit) this.expiredCredits.set(id, call.credit.index);
    call.abort.abort();
    call.credit?.ack.reject(failure('prompt-timeout'));
    this.calls.delete(id);
    if (inference)
      this.modelFailure = {
        reason: 'timeout',
        error: { code: 'prompt-timeout', message: failures.timeout[1] },
      };
  }
  approvals(
    sink: ProviderApprovalSink,
    call: Call,
    signal: AbortSignal,
  ): ProviderApprovalSink {
    return {
      request: async (prompt, approvalSignal) => {
        const live = AbortSignal.any([signal, approvalSignal]);
        live.throwIfAborted();
        call.deadline.enterApproval();
        this.timer?.enterApproval();
        try {
          return await sink.request(prompt, live);
        } finally {
          this.timer?.leaveApproval();
          call.deadline.leaveApproval();
        }
      },
    };
  }
  recordUsage(
    request: PiProviderSessionOpenRequest,
    counts: PiTokenCounts,
  ): ProviderUsage {
    const usage = {
      model: request.model,
      billingBasis: piBillingBasis(request.source.sourceId),
      ...piUsageCounts(counts),
    };
    this.usage = { ...usage, ...piUsageCounts(counts, this.usage) };
    return usage;
  }
  revoke() {
    this.abort.abort();
    for (const [id, call] of this.calls) {
      if (this.cancelling) {
        this.revokedCalls++;
        if (call.credit) {
          this.expiredCredits.set(id, call.credit.index);
          if (call.credit.end) this.revokedFinalCredits.add(id);
        }
      }
      call.deadline.clear();
      call.credit?.ack.reject(failure('cancelled'));
    }
    this.calls.clear();
    this.steer?.receipt.reject(failure('cancelled'));
  }
}
