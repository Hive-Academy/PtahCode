import {
  LAUNCH_GUARD_REFUSED,
  launchGuardRefusal,
  killProcessTree,
  preloadProcessTreeKill,
  type IProcessSpawner,
  type SpawnedProcessHandle,
} from '@ptah-extension/platform-core';
import { ghEnvironment } from './gh-environment';
import { executableGuard, fullyQualified } from './gh-paths';
import type { GhProcessPort, OwnedProcess } from './github-ports';

type Start = Parameters<GhProcessPort['start']>[0];
type End = Awaited<OwnedProcess['end']>;
type Stop = Awaited<ReturnType<OwnedProcess['stop']>>;

function codeOf(error: unknown) {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : undefined;
}

function absentGroup(pid: number) {
  try {
    process.kill(-pid, 0);
    return false;
  } catch (error) {
    return codeOf(error) === 'ESRCH';
  }
}

function notStarted(errorCode?: string): OwnedProcess {
  return {
    stdout: bytes(null),
    stderr: bytes(null),
    end: Promise.resolve({ kind: 'not-started', errorCode }),
    stop: async () => 'confirmed',
  };
}

const safeEnds = new WeakMap<OwnedProcess, Promise<End>>();

/** Wait for close and tree evidence before cleanup or lease release. */
export function confirmedEnd(child: OwnedProcess): Promise<End> {
  return safeEnds.get(child) ?? child.end;
}

async function* bytes(
  stream: NodeJS.ReadableStream | null,
): AsyncGenerator<Uint8Array> {
  if (!stream) return;
  for await (const chunk of stream) {
    if (!(chunk instanceof Uint8Array))
      throw new Error('Expected binary process output');
    yield chunk;
  }
}

export class GhProcess implements GhProcessPort {
  private readonly active = new Set<OwnedProcess>();
  private readonly fenced = new Set<OwnedProcess>();
  private readonly fenceListeners = new Set<() => void>();
  private shutdown = false;

  constructor(
    private readonly spawner: IProcessSpawner,
    private readonly options: {
      platform?: NodeJS.Platform;
      killTree?: typeof killProcessTree;
      groupAbsent?: typeof absentGroup;
      stopMs?: number;
      lock: { retain(): { release(): void } };
    },
  ) {
    // degradation-audit: reported - this only preloads; the stop loads the module
    // again and returns unconfirmed when that fails.
    void preloadProcessTreeKill().catch(() => undefined);
  }

  start(input: Start): OwnedProcess {
    const platform = this.options.platform ?? process.platform;
    if (this.shutdown || this.fenced.size || input.signal.aborted)
      return notStarted('ECANCELED');
    let child: SpawnedProcessHandle;
    try {
      if (!fullyQualified(input.cwd, platform))
        throw new Error('Invalid working directory');
      if (launchGuardRefusal(input.guard))
        return notStarted(LAUNCH_GUARD_REFUSED);
      const identity = executableGuard(input.path, platform);
      const env = ghEnvironment(input.env, platform);
      if (/(?:^|[\\/])git(?:\.exe)?$/i.test(input.path)) {
        env['GIT_ALLOW_PROTOCOL'] = 'https';
        // The sanitizer drops each GIT_* value. This one only narrows the search.
        const ceiling = input.env['GIT_CEILING_DIRECTORIES'];
        if (ceiling && fullyQualified(ceiling, platform))
          env['GIT_CEILING_DIRECTORIES'] = ceiling;
      }
      child = this.spawner.spawnProcess({
        command: input.path,
        args: [...input.args],
        cwd: input.cwd,
        env,
        detached: platform !== 'win32',
        launchGuard: {
          ...input.guard,
          fileIdentities: [
            ...(identity.fileIdentities ?? []),
            ...(input.guard?.fileIdentities ?? []),
          ],
        },
      });
    } catch (error) {
      return notStarted(codeOf(error));
    }
    const handle = this.own(child, input, platform);
    this.active.add(handle);
    const pin = this.options.lock.retain();
    void confirmedEnd(handle).then(() => pin.release());
    return handle;
  }

  private own(
    child: SpawnedProcessHandle,
    input: Start,
    platform: NodeJS.Platform,
  ): OwnedProcess {
    let finish!: (result: End) => void;
    let ended: End | undefined;
    let rootExited = false;
    child.once('exit', () => {
      rootExited = true;
    });
    let errorCode: string | undefined;
    let safe = false;
    let stopping = false;
    let hostStopped = false;
    let kill: Promise<boolean> | undefined;
    let killRequested = false;
    let knownPid: number | null | undefined;
    void child.whenSpawned.then(
      (pid) => {
        knownPid = pid;
        // Refused handles emit the detailed spawn error on the next turn.
        if (pid === null)
          setImmediate(() => {
            if (!ended) void complete(null);
          });
      },
      () => undefined,
    );
    let attempt: Promise<Stop> | undefined;
    const end = new Promise<End>((resolve) => {
      finish = resolve;
    });
    let close!: (result: End) => void;
    const closed = new Promise<End>((resolve) => {
      close = resolve;
    });
    const gone = (pid: number) =>
      platform === 'win32' || (this.options.groupAbsent ?? absentGroup)(pid);
    const release = () => {
      if (!ended || safe) return;
      safe = true;
      this.active.delete(handle);
      const lastFence = this.fenced.delete(handle) && !this.fenced.size;
      input.signal.removeEventListener('abort', abort);
      finish(ended);
      if (lastFence) this.notifyFenceChange();
    };
    const killOwned = (pid: number) => {
      // A numeric Windows PID cannot identify the old tree after root exit.
      if (
        (platform === 'win32' || killRequested) &&
        (rootExited || ended || child.exitCode !== null)
      )
        return Promise.resolve(false);
      killRequested = true;
      let ok = true;
      return (this.options.killTree ?? killProcessTree)(
        pid,
        'SIGTERM',
        () => {
          ok = false;
        },
        { groupOnly: platform !== 'win32' },
      ).then(
        () => ok,
        () => false,
      );
    };
    const hasClosed = () => ended?.kind === 'closed';
    const confirm = async (until: number): Promise<Stop> => {
      const pid = knownPid === undefined ? await child.whenSpawned : knownPid;
      if (pid !== null) {
        if (!Number.isSafeInteger(pid) || pid <= 0) return 'unconfirmed';
        if (!hasClosed()) {
          // Reuse successful tree evidence. Never send another signal to a recycled PID.
          if (!kill) kill = killOwned(pid);
          if (!(await kill)) {
            if (!rootExited && !ended && child.exitCode === null) {
              kill = undefined;
              return 'unconfirmed';
            }
            if (!hasClosed()) {
              await closed;
            }
          }
        }
      }
      await closed;
      while (pid !== null && !gone(pid)) {
        const left = until - performance.now();
        if (left <= 0) return 'unconfirmed';
        await new Promise<void>((resolve) =>
          setTimeout(resolve, Math.min(50, left)),
        );
      }
      return performance.now() <= until ? 'confirmed' : 'unconfirmed';
    };
    const stop = (): Promise<Stop> => {
      if (safe) return Promise.resolve('confirmed');
      if (attempt) return attempt;
      stopping = true;
      // After the exit, a stop only confirms the end. The exit code is then still evidence.
      if (!rootExited && child.exitCode === null) hostStopped = true;
      this.fenced.add(handle);
      const limit = this.options.stopMs ?? 10000;
      let timer: ReturnType<typeof setTimeout>;
      const deadline = new Promise<Stop>((resolve) => {
        timer = setTimeout(() => resolve('unconfirmed'), limit);
      });
      attempt = Promise.race([
        // degradation-audit: reported - unconfirmed keeps the process fenced and visible.
        confirm(performance.now() + limit).catch((): Stop => 'unconfirmed'),
        deadline,
      ])
        .then((result) => {
          if (result === 'confirmed') release();
          else this.notifyFenceChange();
          return result;
        })
        .finally(() => {
          clearTimeout(timer);
          attempt = undefined;
        });
      return attempt;
    };
    const abort = () => {
      void stop();
    };
    const handle: OwnedProcess = {
      stdout: bytes(child.stdout),
      stderr: bytes(child.stderr),
      end: closed,
      stop,
    };
    safeEnds.set(handle, end);
    input.signal.addEventListener('abort', abort, { once: true });
    const complete = async (code: number | null) => {
      rootExited = true;
      let pid: number | null;
      try {
        pid = await child.whenSpawned;
      } catch {
        // degradation-audit: reported - the stop decides the end of a child without a
        // known process ID, and a failed stop stays fenced.
        void stop();
        return;
      }
      if (ended) return;
      // Worker loss can synthesize close without observing the OS child exit.
      if (
        'exitObserved' in child &&
        child.exitObserved === false &&
        (pid !== null || child.killed)
      ) {
        void stop();
        return;
      }
      ended =
        pid === null
          ? { kind: 'not-started', errorCode }
          : { kind: 'closed', code, ...(hostStopped && { hostStopped }) };
      close(ended);
      if (!stopping) {
        if (pid === null || (Number.isSafeInteger(pid) && pid > 0 && gone(pid)))
          release();
        else void stop();
      } else if (!attempt) {
        // The child ended after a failed stop. This confirms the end without a new signal.
        void stop();
      }
    };
    child.on('error', (error) => {
      errorCode = codeOf(error);
      void child.whenSpawned.then((pid) => {
        if (pid === null) void complete(null);
      }, abort);
    });
    child.once('close', (code) => {
      void complete(code);
    });
    child.stdin?.on('error', abort);
    try {
      child.stdin?.end(input.stdin ?? '');
    } catch {
      abort();
    }
    if (input.signal.aborted) abort();
    return handle;
  }

  onFenceChange(listener: () => void): () => void {
    this.fenceListeners.add(listener);
    return () => {
      this.fenceListeners.delete(listener);
    };
  }

  private notifyFenceChange(): void {
    for (const listener of [...this.fenceListeners]) {
      try {
        listener();
      } catch {
        // A listener error must not change the stop result.
      }
    }
  }

  hasFenced(): boolean {
    return this.fenced.size > 0;
  }

  async retryFenced(): Promise<Stop> {
    if (this.fenced.size === 0) return 'confirmed';
    const results = await Promise.all(Array.from(this.fenced, (h) => h.stop()));
    return results.includes('unconfirmed') ? 'unconfirmed' : 'confirmed';
  }

  async terminateAll(): Promise<Stop> {
    this.shutdown = true;
    const results = await Promise.all(Array.from(this.active, (h) => h.stop()));
    return results.includes('unconfirmed') ? 'unconfirmed' : 'confirmed';
  }
}
