import {
  LAUNCH_GUARD_REFUSED,
  launchGuardRefusal,
} from '@ptah-extension/platform-core';
import type {
  GhProcessPort,
  GhResolution,
  GhResolverPort,
  GhUseLease,
  GhUseLockPort,
} from './github-ports';
import { executableDirectories, ghEnvironment } from './gh-environment';
import { executableGuard, ghPaths, pathRules } from './gh-paths';
import { confirmedEnd } from './gh-process';

type Waiter = { exclusive: boolean; grant(): void };

export class GhUseLock implements GhUseLockPort {
  private readers = 0;
  private writers = 0;
  private readonly queue: Waiter[] = [];

  acquireShared(signal: AbortSignal) {
    return this.acquire(false, signal);
  }
  acquireExclusive(signal: AbortSignal) {
    return this.acquire(true, signal);
  }

  /** Extend the caller's current lease across a child whose deadline can expire first. */
  retain(): GhUseLease {
    return this.lease(this.writers > 0);
  }

  private lease(exclusive: boolean): GhUseLease {
    if (exclusive) this.writers++;
    else this.readers++;
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        if (exclusive) this.writers--;
        else this.readers--;
        this.drain();
      },
    };
  }

  private acquire(
    exclusive: boolean,
    signal: AbortSignal,
  ): Promise<GhUseLease> {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted();
      const cancel = () => {
        this.queue.splice(this.queue.indexOf(waiter), 1);
        reject(signal.reason);
        this.drain();
      };
      const waiter = {
        exclusive,
        grant: () => {
          signal.removeEventListener('abort', cancel);
          resolve(this.lease(exclusive));
        },
      };
      this.queue.push(waiter);
      signal.addEventListener('abort', cancel, { once: true });
      this.drain();
    });
  }

  private drain() {
    while (
      this.queue.length &&
      !this.writers &&
      !(this.queue[0].exclusive && this.readers)
    )
      this.queue.shift()?.grant();
  }
}

export interface ExecutableResolverOptions {
  processes: GhProcessPort;
  lock: GhUseLock;
  cwd: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  managedPath?: string;
  timeoutMs?: number;
}

async function collect(stream: AsyncIterable<Uint8Array>, limit: number) {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of stream) {
    const keep = Math.min(chunk.length, limit - length);
    if (keep > 0) {
      chunks.push(Buffer.from(chunk.subarray(0, keep)));
      length += keep;
    }
  }
  return Buffer.concat(chunks).toString('utf8');
}

type Probe = GhResolution | { kind: 'guard-refused' };

export class GhExecutableResolver implements GhResolverPort {
  private cached?: GhResolution;
  private generation = 0;
  private managedBlocked = false;
  private readonly platform: NodeJS.Platform;
  private readonly env: NodeJS.ProcessEnv;

  constructor(
    private readonly options: ExecutableResolverOptions,
    private readonly tool: 'git' | 'gh' = 'gh',
  ) {
    this.platform = options.platform ?? process.platform;
    this.env = options.env ?? process.env;
  }

  invalidate() {
    this.generation++;
    this.cached = undefined;
  }

  setManagedBlocked(blocked: boolean) {
    this.managedBlocked = blocked;
    this.invalidate();
  }

  async resolve({
    signal,
  }: Parameters<GhResolverPort['resolve']>[0]): Promise<GhResolution> {
    signal.throwIfAborted();
    if (this.cached) {
      if (!('guard' in this.cached) || !launchGuardRefusal(this.cached.guard))
        return this.cached;
      this.invalidate();
    }
    const epoch = this.generation;
    let result = await this.scan(signal);
    if (result.kind === 'guard-refused') result = await this.scan(signal);
    signal.throwIfAborted();
    const final: GhResolution =
      result.kind === 'guard-refused'
        ? { kind: 'failed', reason: 'spawn-failed' }
        : result;
    if (
      epoch === this.generation &&
      (final.kind === 'ready' ||
        final.kind === 'too-old' ||
        final.kind === 'missing')
    )
      this.cached = final;
    return final;
  }

  private async scan(signal: AbortSignal): Promise<Probe> {
    const path = pathRules(this.platform);
    const name = this.tool + (this.platform === 'win32' ? '.exe' : '');
    let managed: string | undefined;
    let fallback: GhResolution = { kind: 'missing' };
    if (this.tool === 'gh') {
      try {
        managed =
          this.options.managedPath ??
          ghPaths(this.platform, this.env).executable;
      } catch {
        fallback = { kind: 'failed', reason: 'spawn-failed' };
      }
    }
    const same = (a: string, b: string) => path.relative(a, b) === '';
    const candidates = executableDirectories(this.env, this.platform)
      .map((dir) => path.join(dir, name))
      .filter((file) => !managed || !same(file, managed));
    if (managed && !this.managedBlocked) candidates.push(managed);
    let foundUser = false;
    for (const file of new Set(candidates)) {
      signal.throwIfAborted();
      const isManaged = !!managed && same(file, managed);
      if (isManaged ? this.managedBlocked : foundUser) continue;
      let guard;
      try {
        guard = executableGuard(file, this.platform);
      } catch (error) {
        if (
          !(
            typeof error === 'object' &&
            error !== null &&
            'code' in error &&
            ['ENOENT', 'ENOTDIR'].includes(String(error.code))
          ) &&
          fallback.kind === 'missing'
        )
          fallback = { kind: 'failed', reason: 'spawn-failed' };
        continue;
      }
      const real = guard.fileIdentities?.[0]?.realpath;
      if (this.managedBlocked && managed && real && same(real, managed))
        continue;
      if (!isManaged) foundUser = true;
      const result = await this.probe(file, guard, isManaged, signal);
      if (result.kind === 'ready' || result.kind === 'guard-refused')
        return result;
      if (
        fallback.kind === 'missing' ||
        (result.kind === 'too-old' && fallback.kind !== 'too-old')
      )
        fallback = result;
    }
    return fallback;
  }

  private async probe(
    path: string,
    guard: ReturnType<typeof executableGuard>,
    managed: boolean,
    signal: AbortSignal,
  ): Promise<Probe> {
    const child = this.options.processes.start({
      path,
      guard,
      args: ['--version'],
      env: ghEnvironment(this.env, this.platform),
      cwd: this.options.cwd,
      signal,
    });
    const lease = this.options.lock.retain();
    void confirmedEnd(child).then(() => lease.release());
    const completed = Promise.all([
      confirmedEnd(child),
      collect(child.stdout, 4096),
      collect(child.stderr, 0),
    ]).then(
      ([end, stdout]): Probe => {
        if (
          end.kind === 'not-started' &&
          end.errorCode === LAUNCH_GUARD_REFUSED
        )
          return { kind: 'guard-refused' };
        if (end.kind !== 'closed' || end.code !== 0)
          return { kind: 'failed', reason: 'spawn-failed' };
        const version = (
          this.tool === 'git'
            ? /^git version (\d+\.\d+(?:\.\d+)?)(?:[.\s]|$)/
            : /^gh version (\d+\.\d+\.\d+)(?:\s|$)/
        ).exec(stdout)?.[1];
        if (!version) return { kind: 'failed', reason: 'unparseable' };
        const [major, minor] = version.split('.').map(Number);
        return major > 2 ||
          (major === 2 && minor >= (this.tool === 'git' ? 24 : 63))
          ? {
              kind: 'ready',
              path,
              guard,
              version,
              origin: managed ? 'ptah' : 'user',
            }
          : { kind: 'too-old', path, guard, version };
      },
      (): Probe => {
        void child.stop();
        return { kind: 'failed', reason: 'spawn-failed' };
      },
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<Probe>((resolve) => {
      timer = setTimeout(() => {
        void child.stop();
        resolve({ kind: 'failed', reason: 'timeout' });
      }, this.options.timeoutMs ?? 10000);
    });
    try {
      return await Promise.race([timeout, completed]);
    } finally {
      clearTimeout(timer);
    }
  }

  async resolveForPr(signal = new AbortController().signal) {
    const lease = await this.options.lock.acquireShared(signal);
    try {
      const result = await this.resolve({ acceptOld: true, signal });
      if (result.kind === 'ready' || result.kind === 'too-old') {
        const env = ghEnvironment(this.env, this.platform);
        for (const key of [
          'GH_TOKEN',
          'GITHUB_TOKEN',
          'GH_ENTERPRISE_TOKEN',
          'GH_HOST',
        ]) {
          const value = this.env[key];
          if (value !== undefined) env[key] = value;
        }
        return {
          command: result.path,
          env,
          launchGuard: result.guard,
          release: lease.release,
        };
      }
    } catch (error) {
      lease.release();
      throw error;
    }
    lease.release();
    return null;
  }
}
