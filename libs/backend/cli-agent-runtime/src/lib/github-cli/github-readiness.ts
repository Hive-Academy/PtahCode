import { LAUNCH_GUARD_REFUSED } from '@ptah-extension/platform-core';
import { ghEnvironment } from './gh-environment';
import type {
  GhProcessPort,
  GhResolution,
  GhResolverPort,
  GhUseLease,
  GhUseLockPort,
  GithubApiPort,
  OwnedProcess,
} from './github-ports';

type Tool = 'git' | 'gh';
export interface CommandOptions {
  signal: AbortSignal;
  cwd?: string;
  stdin?: string;
  timeoutMs?: number;
  beforeStart?: () => boolean;
  beforeDispatch?: AbortSignal;
  onStderr?: (text: string) => void;
  limit?: number;
  allowStdoutOverflow?: boolean;
}
export type CommandResult<T> =
  | { kind: 'ok'; value: T }
  | {
      kind:
        | 'not-started'
        | 'stale'
        | 'cancelled'
        | 'timeout'
        | 'stop-failed'
        | 'unreadable';
    };

interface CommandHost {
  lock: GhUseLockPort;
  processes: GhProcessPort;
  gh: GhResolverPort;
  git: GhResolverPort;
  cwd: string;
  env?: NodeJS.ProcessEnv;
}

async function readPipe(
  stream: AsyncIterable<Uint8Array>,
  limit: number,
  notify?: (text: string) => void,
  allowOverflow = false,
) {
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let overflow = false;
  let remaining = limit;
  for await (const bytes of stream) {
    if (bytes.length > remaining) overflow = true;
    const size = Math.min(bytes.length, remaining);
    if (size === 0) continue;
    remaining -= size;
    const part = decoder.decode(bytes.subarray(0, size), { stream: true });
    chunks.push(part);
    notify?.(part);
  }
  const tail = decoder.decode();
  if (tail) notify?.(tail);
  chunks.push(tail);
  return overflow && !allowOverflow ? null : chunks.join('');
}

export class GithubCommands {
  private readonly retained = new Map<OwnedProcess, GhUseLease>();
  private readonly unconfirmed = new Set<OwnedProcess>();
  constructor(private readonly host: CommandHost) {}

  async resolve(tool: Tool, signal: AbortSignal): Promise<GhResolution> {
    const lease = await this.host.lock.acquireShared(signal);
    try {
      return await this.host[tool].resolve({ signal });
    } finally {
      lease.release();
    }
  }

  private async stop(child: OwnedProcess) {
    const result = await child.stop().catch(() => 'unconfirmed' as const);
    if (result === 'confirmed') {
      this.retained.get(child)?.release();
      this.retained.delete(child);
      this.unconfirmed.delete(child);
    } else if (this.retained.has(child)) {
      this.unconfirmed.add(child);
    }
    return result;
  }

  hasUnconfirmed(): boolean {
    return this.unconfirmed.size > 0;
  }

  async retryStop(): Promise<boolean> {
    const results = await Promise.all(
      Array.from(this.unconfirmed, (child) => this.stop(child)),
    );
    return results.every((result) => result === 'confirmed');
  }

  async run<T>(
    tool: Tool,
    args: readonly string[],
    options: CommandOptions,
    parse: (stdout: string, stderr: string, code: number | null) => T,
  ): Promise<CommandResult<T>> {
    const prepareDeadline = AbortSignal.timeout(options.timeoutMs ?? 60_000);
    const preparing = AbortSignal.any([
      options.signal,
      prepareDeadline,
      ...(options.beforeDispatch ? [options.beforeDispatch] : []),
    ]);
    for (let attempt = 0; attempt < 2; attempt++) {
      let lease: GhUseLease | undefined;
      let executable: GhResolution;
      try {
        lease = await this.host.lock.acquireShared(preparing);
        executable = await this.host[tool].resolve({ signal: preparing });
      } catch {
        lease?.release();
        return this.preflightFailure(options, prepareDeadline);
      }
      if (executable.kind !== 'ready' || preparing.aborted) {
        lease.release();
        return this.preflightFailure(options, prepareDeadline);
      }
      const deadline = options.beforeDispatch
        ? AbortSignal.timeout(options.timeoutMs ?? 60_000)
        : prepareDeadline;
      const running = AbortSignal.any([options.signal, deadline]);
      const input = {
        path: executable.path,
        guard: executable.guard,
        cwd: options.cwd ?? this.host.cwd,
        args,
        env: {
          ...ghEnvironment(this.host.env),
          ...(tool === 'git' ? { GIT_ALLOW_PROTOCOL: 'https' } : {}),
        },
        stdin: options.stdin,
        signal: running,
      };
      if (options.beforeStart && !options.beforeStart()) {
        lease.release();
        return { kind: 'stale' };
      }
      if (preparing.aborted) {
        lease.release();
        return this.preflightFailure(options, prepareDeadline);
      }
      const child = this.host.processes.start(input);
      this.retained.set(child, lease);
      const result = await this.collect(
        child,
        options,
        running,
        deadline,
        parse,
      );
      if (result.kind !== 'guard-refused') return result;
      this.host[tool].invalidate();
      if (options.beforeDispatch) return { kind: 'not-started' };
    }
    return { kind: 'not-started' };
  }

  private preflightFailure(
    options: CommandOptions,
    deadline: AbortSignal,
  ): CommandResult<never> {
    if (options.beforeDispatch?.aborted || options.signal.aborted)
      return { kind: 'cancelled' };
    if (deadline.aborted && !options.beforeDispatch) return { kind: 'timeout' };
    return { kind: 'not-started' };
  }

  private async collect<T>(
    child: OwnedProcess,
    options: CommandOptions,
    running: AbortSignal,
    deadline: AbortSignal,
    parse: (stdout: string, stderr: string, code: number | null) => T,
  ): Promise<CommandResult<T> | { kind: 'guard-refused' }> {
    const limit = options.limit ?? 4 * 1024 * 1024;
    const pipes = Promise.all([
      readPipe(child.stdout, limit, undefined, options.allowStdoutOverflow),
      readPipe(child.stderr, limit, options.onStderr),
    ]);
    let abort!: () => void;
    const stopped = new Promise<CommandResult<T>>((resolve) => {
      abort = () => {
        void this.stop(child).then((result) =>
          resolve({
            kind:
              result === 'unconfirmed'
                ? 'stop-failed'
                : deadline.aborted
                  ? 'timeout'
                  : 'cancelled',
          }),
        );
      };
      running.addEventListener('abort', abort, { once: true });
      if (running.aborted) abort();
    });
    const finished = async (): Promise<
      CommandResult<T> | { kind: 'guard-refused' }
    > => {
      const [end, [stdout, stderr]] = await Promise.all([child.end, pipes]);
      // A raw close alone does not prove a stop: the command ends as `stop-failed`,
      // also when the process layer lifts its fence later.
      if (
        this.unconfirmed.has(child) ||
        (await this.stop(child)) !== 'confirmed'
      )
        return { kind: 'stop-failed' };
      if (end.kind === 'not-started')
        return {
          kind:
            end.errorCode === LAUNCH_GUARD_REFUSED
              ? 'guard-refused'
              : 'not-started',
        };
      if (running.aborted)
        return { kind: deadline.aborted ? 'timeout' : 'cancelled' };
      if (stdout === null || stderr === null) return { kind: 'unreadable' };
      return { kind: 'ok', value: parse(stdout, stderr, end.code) };
    };
    try {
      return await Promise.race([finished(), stopped]);
    } catch {
      if (
        this.unconfirmed.has(child) ||
        (await this.stop(child)) !== 'confirmed'
      )
        return { kind: 'stop-failed' };
      return { kind: 'unreadable' };
    } finally {
      running.removeEventListener('abort', abort);
    }
  }
}

type Actor = { login: string; nodeId: string };
export class GithubAccount {
  private epoch = 0;
  private current: Actor | null = null;
  get generation() {
    return this.epoch;
  }
  get actor(): Readonly<Actor> | null {
    return this.current;
  }

  observe(actor: Actor | null) {
    if (
      this.current?.nodeId !== actor?.nodeId ||
      this.current?.login !== actor?.login
    ) {
      this.epoch++;
      this.current = actor ? { ...actor } : null;
    }
  }
  transition() {
    this.epoch++;
    this.current = null;
  }
}

export function manualSignIn(path: string) {
  const args = ' auth login --hostname github.com --web';
  return {
    posix: "'" + path.replace(/'/g, "'\\''") + "'" + args,
    powershell: "& '" + path.replace(/'/g, "''") + "'" + args,
  };
}

export function credentialStorage(
  text: string,
): 'system' | 'plain-text' | 'unknown' {
  if (/hosts\.yml\b|saved in plain text/i.test(text)) return 'plain-text';
  return /\b(?:keyring|kwallet)\b/i.test(text) ? 'system' : 'unknown';
}

type AccountState =
  | {
      state: 'signed-in';
      login: string;
      storage: ReturnType<typeof credentialStorage>;
    }
  | { state: 'signed-out' | 'check-failed' | 'not-checked' };
function toolState(value: GhResolution) {
  switch (value.kind) {
    case 'ready':
    case 'too-old':
      return { state: value.kind, version: value.version };
    case 'missing':
      return { state: 'missing' as const };
    case 'failed':
      return { state: 'check-failed' as const };
  }
}

export class GithubReadiness {
  constructor(
    private readonly commands: Pick<GithubCommands, 'resolve' | 'run'>,
    private readonly api: Pick<GithubApiPort, 'identity'>,
    readonly account: GithubAccount,
    private readonly installSupported: boolean,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  /** Only the command that works in the terminal of this computer. */
  private platformSignIn(path: string) {
    const { posix, powershell } = manualSignIn(path);
    return this.platform === 'win32' ? { powershell } : { posix };
  }

  async check(signal: AbortSignal) {
    const generation = this.account.generation;
    const failure: GhResolution = { kind: 'failed', reason: 'spawn-failed' };
    const [git, gh] = await Promise.all([
      this.commands.resolve('git', signal).catch(() => failure),
      this.commands.resolve('gh', signal).catch(() => failure),
    ]);
    let state: AccountState = { state: 'not-checked' };
    let actor: Actor | null = null;
    if (gh.kind === 'ready') {
      const identity = await this.api.identity(signal);
      const status = await this.commands.run(
        'gh',
        ['auth', 'status', '--hostname', 'github.com', '--active'],
        { signal },
        (out, err) => ({
          storage: credentialStorage(out + '\n' + err),
          noAccount:
            /not logged into any GitHub hosts|not logged in to any GitHub hosts/i.test(
              out + '\n' + err,
            ),
        }),
      );
      if (identity.kind === 'ok') {
        actor = identity.value;
        state = {
          state: 'signed-in',
          login: actor.login,
          storage: status.kind === 'ok' ? status.value.storage : 'unknown',
        };
      } else {
        const signedOut =
          identity.kind === 'http'
            ? identity.status === 401
            : identity.kind === 'network' &&
              status.kind === 'ok' &&
              status.value.noAccount;
        state = { state: signedOut ? 'signed-out' : 'check-failed' };
      }
    }
    const superseded = this.account.generation !== generation;
    if (signal.aborted || superseded) state = { state: 'check-failed' };
    else this.account.observe(actor);
    return {
      accountGeneration: superseded ? generation : this.account.generation,
      checkedAt: new Date().toISOString(),
      git: toolState(git),
      cli: {
        ...toolState(gh),
        installSupported: this.installSupported,
        ...(gh.kind === 'ready'
          ? { origin: gh.origin, manualSignIn: this.platformSignIn(gh.path) }
          : {}),
      },
      account: state,
    };
  }

  async signOut(signal: AbortSignal) {
    const login = this.account.actor?.login;
    if (!login || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/.test(login)) return false;
    this.account.transition();
    const generation = this.account.generation;
    const result = await this.commands.run(
      'gh',
      ['auth', 'logout', '--hostname', 'github.com', '--user', login],
      { signal, beforeStart: () => generation === this.account.generation },
      (_out, _err, code) => code === 0,
    );
    return result.kind === 'ok' && result.value;
  }
}
