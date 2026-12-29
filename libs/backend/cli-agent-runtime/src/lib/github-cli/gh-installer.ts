import { createHash, randomUUID } from 'node:crypto';
import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { addPathDirectories } from '../cli-agents/cli-adapters/fix-path';
import { downloadGh } from './gh-download';
import { ghEnvironment } from './gh-environment';
import { executableGuard, ghPaths, pathRules } from './gh-paths';
import { confirmedEnd } from './gh-process';
import { GH_VERSION, ghRelease } from './gh-release-catalog';
import type {
  GhProcessPort,
  GhRequestPort,
  GhUseLockPort,
  OwnedProcess,
} from './github-ports';

type Failure =
  | 'integrity'
  | 'download'
  | 'extract'
  | 'policy-blocked'
  | 'cancelled'
  | 'not-found-after-install'
  | 'unsupported-platform'
  | 'stop-failed'
  | 'busy';
class Refused extends Error {
  constructor(readonly reason: Failure) {
    super(reason);
  }
}
function refuse(reason: Failure): never {
  throw new Refused(reason);
}

function hasCode(error: unknown, ...codes: string[]) {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    codes.includes(String(error.code))
  );
}

type Stat = ReturnType<typeof inspect>;
function inspect(path: string, directory = false) {
  const s = lstatSync(path, { bigint: true });
  if (
    (directory ? !s.isDirectory() : !s.isFile() || s.nlink !== 1n) ||
    (process.getuid &&
      (s.uid !== BigInt(process.getuid()) || (s.mode & 0o077n) !== 0n)) ||
    s.ino === 0n
  )
    refuse('policy-blocked');
  return s;
}
function same(a: Stat, b: Stat) {
  return a.dev === b.dev && a.ino === b.ino;
}
function checked<T>(
  path: string,
  action: (fd: number, stat: Stat) => T,
  directory = false,
) {
  const stat = inspect(path, directory);
  const fd = openSync(
    path,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
  );
  try {
    if (!same(stat, fstatSync(fd, { bigint: true }))) refuse('policy-blocked');
    const value = action(fd, stat);
    const end = inspect(path, directory);
    if (
      !same(stat, end) ||
      (!directory && (stat.ctimeNs !== end.ctimeNs || stat.size !== end.size))
    )
      refuse('policy-blocked');
    return value;
  } finally {
    closeSync(fd);
  }
}
function optional<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error;
    return undefined;
  }
}
function writeBytes(fd: number, bytes: Uint8Array) {
  let start = 0;
  while (start < bytes.length) {
    const count = writeSync(fd, bytes, start, bytes.length - start);
    if (!count) refuse('policy-blocked');
    start += count;
  }
}
const binaryLimit = 120 * 1024 * 1024;
function fingerprint(path: string, copyTo?: number, allowEmpty = false) {
  return checked(path, (fd, stat) => {
    if ((!stat.size && !allowEmpty) || stat.size > BigInt(binaryLimit))
      refuse('policy-blocked');
    const hash = createHash('sha256');
    const buffer = Buffer.alloc(64 * 1024);
    for (let left = Number(stat.size); left > 0;) {
      const count = readSync(
        fd,
        buffer,
        0,
        Math.min(left, buffer.length),
        null,
      );
      if (!count) refuse('policy-blocked');
      const bytes = buffer.subarray(0, count);
      hash.update(bytes);
      if (copyTo !== undefined) writeBytes(copyTo, bytes);
      left -= count;
    }
    return { stat, hash: hash.digest('hex') };
  });
}
type Snapshot = ReturnType<typeof fingerprint>;
function unchanged(path: string, expected?: Snapshot) {
  const actual =
    optional(() => inspect(path)) && checked(path, (_, stat) => stat);
  if (!expected && !actual) return;
  if (!expected || !actual || !same(actual, expected.stat))
    refuse('policy-blocked');
  if (
    actual.ctimeNs === expected.stat.ctimeNs &&
    actual.size === expected.stat.size
  )
    return;
  if (fingerprint(path).hash !== expected.hash) refuse('policy-blocked');
}

interface Options {
  processes: GhProcessPort;
  request: GhRequestPort;
  lock: GhUseLockPort;
  resolver: { invalidate(): void; setManagedBlocked(blocked: boolean): void };
  operationActive(): boolean;
  paths?: ReturnType<typeof ghPaths>;
  platform?: NodeJS.Platform;
  arch?: NodeJS.Architecture;
  addPath?: typeof addPathDirectories;
  lockTimeoutMs?: number;
}
type Marker = { next: string; prior: string | null };
type Resources = {
  directories: Map<string, Stat>;
  cleanup: (() => void)[];
  child?: OwnedProcess;
  uncertain?: boolean;
  /** Why the last command proves nothing about its file. Absent after a normal exit. */
  unproven?: 'no-exit-code' | 'host-stopped';
  retained?: boolean;
  exclusive?: boolean;
  retrying?: Promise<boolean>;
  committing?: boolean;
  recovered?: boolean;
};
type Staged = { path: string; snapshot: Snapshot; signal: AbortSignal };
type Pending = {
  marker: Marker;
  markerIdentity: Stat;
  live?: Snapshot;
  backup?: Snapshot;
};
const freshSignal = () => new AbortController().signal;

export class GhInstaller {
  private readonly paths;
  private readonly platform;
  private readonly backup;
  private readonly marker;
  private active?: Resources;

  constructor(private readonly options: Options) {
    this.platform = options.platform ?? process.platform;
    this.paths = options.paths ?? ghPaths(this.platform);
    this.backup = join(this.paths.root, 'gh.previous');
    this.marker = join(this.paths.root, 'gh.pending');
  }

  async install(signal: AbortSignal) {
    return this.run(async (run) => {
      const asset = ghRelease(this.platform, this.options.arch);
      if (!asset) refuse('unsupported-platform');
      if (this.options.operationActive()) refuse('busy');
      this.directories(true);
      let archiveSnapshot: Snapshot;
      let temp: string;
      let staged: Snapshot;
      try {
        const archive = join(this.paths.root, 'download-' + randomUUID());
        const handle = await open(archive, 'wx', 0o600);
        try {
          this.ownScratch(run, archive, await handle.stat({ bigint: true }));
          await downloadGh(asset, handle, signal, this.options.request).catch(
            (error: unknown) => {
              if (signal.aborted) refuse('cancelled');
              refuse(
                error instanceof Error && error.message === 'integrity'
                  ? 'integrity'
                  : 'download',
              );
            },
          );
        } finally {
          await handle.close();
        }
        archiveSnapshot = fingerprint(archive);
        if (
          archiveSnapshot.hash !== asset.sha256 ||
          archiveSnapshot.stat.size !== BigInt(asset.bytes)
        )
          refuse('integrity');
        temp = join(
          this.paths.bin,
          'gh-' + randomUUID() + (this.platform === 'win32' ? '.exe' : ''),
        );
        const fd = openSync(temp, 'wx', 0o700);
        try {
          this.ownScratch(run, temp, fstatSync(fd, { bigint: true }));
          const tar = this.tar();
          const listing = await this.command(
            run,
            tar,
            ['-tvf', archive, asset.member],
            signal,
            'extract',
            undefined,
            { path: archive, snapshot: archiveSnapshot },
          );
          const entry = String(listing).trimEnd();
          if (
            !entry.startsWith('-') ||
            entry.includes('\n') ||
            !entry.endsWith(' ' + asset.member)
          )
            refuse('extract');
          unchanged(archive, archiveSnapshot);
          const extracted = await this.command(
            run,
            tar,
            [
              this.platform === 'linux' ? '-xzOf' : '-xOf',
              archive,
              asset.member,
            ],
            signal,
            'extract',
            fd,
            { path: archive, snapshot: archiveSnapshot },
          );
          if (!extracted) refuse('extract');
          unchanged(archive, archiveSnapshot);
          fsyncSync(fd);
          staged = fingerprint(temp);
          if (
            !same(fstatSync(fd, { bigint: true }), staged.stat) ||
            staged.hash !== extracted
          )
            refuse('integrity');
        } finally {
          closeSync(fd);
        }
        if (this.platform === 'darwin')
          await this.command(
            run,
            '/usr/bin/codesign',
            ['--verify', '--strict', temp],
            signal,
            'integrity',
            undefined,
            { path: temp, snapshot: staged },
          );
        if ((await this.version(run, temp, signal, staged)) !== GH_VERSION)
          refuse('integrity');
      } catch (error) {
        if (!run.uncertain && !signal.aborted && !(error instanceof Refused)) {
          await this.exclusive(run, signal);
          await this.recoverLocked(run);
          run.recovered = true;
        }
        throw error;
      }
      await this.exclusive(run, signal);
      if (this.options.operationActive()) refuse('busy');
      const staging: Staged = { path: temp, snapshot: staged, signal };
      const recovered = await this.recoverLocked(run, false, staging);
      // The recovery used the staged copy to finish the pending installation.
      if (run.committing) return this.installed(recovered);
      const live = this.paths.executable;
      const old = optional(() => fingerprint(live));
      if (old) await this.version(run, live, signal, old);
      signal.throwIfAborted();
      unchanged(temp, staged);
      unchanged(live, old);
      this.directories(false);
      const marker: Marker = { next: staged.hash, prior: old?.hash ?? null };
      this.blockManaged();
      let markerIdentity: Stat;
      try {
        markerIdentity = this.writeMarker(marker);
      } catch (error) {
        if (!hasCode(error, 'EEXIST')) {
          this.directories(false);
          if (!optional(() => inspect(this.marker))) {
            unchanged(live, old);
            await this.recoverLocked(run);
            run.recovered = true;
          }
        }
        throw error;
      }
      let verifiedBackup: Snapshot | undefined;
      if (old) {
        let backupIdentity: Stat | undefined;
        try {
          const backup = openSync(this.backup, 'wx', 0o700);
          backupIdentity = fstatSync(backup, { bigint: true });
          try {
            if (fingerprint(live, backup).hash !== old.hash)
              refuse('policy-blocked');
            fsyncSync(backup);
          } finally {
            closeSync(backup);
          }
        } catch (error) {
          this.directories(false);
          if (backupIdentity) {
            if (!same(backupIdentity, inspect(this.backup)))
              refuse('policy-blocked');
          } else if (optional(() => inspect(this.backup))) {
            refuse('policy-blocked');
          }
          if (!same(markerIdentity, inspect(this.marker)))
            refuse('policy-blocked');
          this.readMarker(marker);
          unchanged(live, old);
          if (backupIdentity) unlinkSync(this.backup);
          unlinkSync(this.marker);
          await this.recoverLocked(run);
          run.recovered = true;
          throw error;
        }
        verifiedBackup = fingerprint(this.backup);
        if (verifiedBackup.hash !== old.hash) refuse('policy-blocked');
      }
      await this.commit(run, staging, {
        marker,
        markerIdentity,
        live: old,
        backup: verifiedBackup,
      });
      return this.installed(await this.recoverLocked(run));
    }, signal);
  }

  private installed(state: 'pinned' | 'previous' | 'absent') {
    if (state !== 'pinned') refuse('not-found-after-install');
    return 'installed' as const;
  }

  private async commit(run: Resources, staged: Staged, pending: Pending) {
    const until = performance.now() + 2000;
    for (;;) {
      if (run.committing && performance.now() >= until) {
        await this.recoverLocked(run);
        run.recovered = true;
        refuse('policy-blocked');
      }
      this.directories(false);
      this.readMarker(pending.marker);
      if (!same(pending.markerIdentity, inspect(this.marker)))
        refuse('policy-blocked');
      unchanged(this.backup, pending.backup);
      unchanged(staged.path, staged.snapshot);
      unchanged(this.paths.executable, pending.live);
      try {
        run.committing = true;
        renameSync(staged.path, this.paths.executable);
        break;
      } catch (error) {
        if (
          !hasCode(error, 'EPERM', 'EACCES', 'EBUSY') ||
          performance.now() >= until
        ) {
          await this.recoverLocked(run);
          run.recovered = true;
          refuse('policy-blocked');
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
  }

  async recoverAtBoot(signal: AbortSignal) {
    return this.run(async (run) => {
      await this.exclusive(run, signal);
      return await this.recoverLocked(run);
    }, signal);
  }

  retryStop(): Promise<boolean> {
    const run = this.active;
    if (!run) return Promise.resolve(false);
    if (run.retrying) return run.retrying;
    if (!run.retained) return Promise.resolve(false);
    return (run.retrying = this.completeRetained(run).finally(() => {
      run.retrying = undefined;
    }));
  }

  private async completeRetained(run: Resources): Promise<boolean> {
    if (run.child) {
      const stopped = await run.child
        .stop()
        .catch(() => 'unconfirmed' as const);
      if (stopped !== 'confirmed') return false;
      run.uncertain = false;
      run.child = undefined;
    }
    try {
      if (!(await this.exclusiveWithTimeout(run))) {
        this.blockManaged();
        return false;
      }
      await this.recoverLocked(run);
      run.retained = false;
      if (this.active === run) this.finish(run);
      return true;
    } catch {
      // degradation-audit: reported - blockManaged stops the use of the managed copy,
      // so readiness shows it as missing. A new install runs the same recovery first and
      // stays refused while the file state is uncertain (ruling X1).
      this.blockManaged();
      if (run.uncertain && run.child) {
        run.retained = true;
        return false;
      }
      run.retained = false;
      if (this.active === run) this.finish(run);
      return true;
    }
  }

  private async run<T>(
    work: (run: Resources) => Promise<T>,
    signal: AbortSignal,
  ): Promise<T | Failure> {
    if (this.active) return 'busy';
    const run: Resources = { cleanup: [], directories: new Map() };
    this.active = run;
    try {
      signal.throwIfAborted();
      return await work(run);
    } catch (error) {
      // degradation-audit: reported - the caller gets a failure reason and shows it.
      if (run.uncertain) return 'stop-failed';
      if (!run.committing && signal.aborted) return 'cancelled';
      if (
        !run.recovered &&
        (!(error instanceof Refused) || error.reason === 'policy-blocked')
      )
        this.blockManaged();
      return error instanceof Refused ? error.reason : 'policy-blocked';
    } finally {
      if (!run.uncertain) this.finish(run);
      else {
        this.blockManaged();
        run.retained = true;
      }
    }
  }

  private blockManaged() {
    this.options.resolver.setManagedBlocked(true);
    const rules = pathRules(this.platform);
    const path = process.env['PATH'];
    if (!path) return;
    const entries = path.split(rules.delimiter);
    const safe = entries.filter(
      (entry) =>
        !rules.isAbsolute(entry) ||
        rules.relative(this.paths.bin, entry) !== '',
    );
    if (safe.length !== entries.length)
      process.env['PATH'] = safe.join(rules.delimiter);
  }

  private finish(run: Resources) {
    try {
      for (const cleanup of run.cleanup.reverse()) cleanup();
    } finally {
      this.active = undefined;
    }
  }

  private ownScratch(run: Resources, path: string, stat: Stat) {
    run.cleanup.push(() => {
      try {
        this.directories(false);
        if (
          same(
            stat,
            checked(path, (_, s) => s),
          )
        )
          unlinkSync(path);
      } catch {
        /* Preserve a missing or changed scratch entry. */
      }
    });
  }

  private async exclusiveWithTimeout(run: Resources): Promise<boolean> {
    if (run.exclusive) return true;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(
      () => {
        timedOut = true;
        controller.abort(new Refused('busy'));
      },
      Math.max(0, this.options.lockTimeoutMs ?? 2000),
    );
    try {
      await this.exclusive(run, controller.signal);
      return true;
    } catch (error) {
      if (timedOut || controller.signal.aborted) return false;
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  private async exclusive(run: Resources, signal: AbortSignal) {
    if (run.exclusive) return;
    const lease = await this.options.lock.acquireExclusive(signal);
    if (signal.aborted) {
      lease.release();
      throw signal.reason;
    }
    run.exclusive = true;
    run.cleanup.unshift(() => {
      run.exclusive = false;
      lease.release();
    });
  }

  private directories(create: boolean) {
    for (const path of [this.paths.root, this.paths.bin]) {
      if (create) mkdirSync(path, { recursive: true, mode: 0o700 });
      const identity = checked(path, (_, stat) => stat, true);
      const previous = this.active?.directories.get(path);
      if (previous && !same(previous, identity)) refuse('policy-blocked');
      this.active?.directories.set(path, identity);
    }
  }

  private tar() {
    const paths =
      this.platform === 'win32'
        ? [join(process.env['SystemRoot'] ?? '', 'System32', 'tar.exe')]
        : this.platform === 'darwin'
          ? ['/usr/bin/tar']
          : ['/usr/bin/tar', '/bin/tar'];
    for (const path of paths) {
      try {
        accessSync(path, constants.X_OK);
        return path;
      } catch {
        /* Try next fixed location. */
      }
    }
    return refuse('extract');
  }

  private async command(
    run: Resources,
    path: string,
    args: string[],
    signal: AbortSignal,
    failure: Failure,
    fd?: number,
    input?: { path: string; snapshot: Snapshot },
  ): Promise<string> {
    signal.throwIfAborted();
    run.unproven = undefined;
    const controller = new AbortController();
    let guard;
    try {
      guard = executableGuard(path, this.platform);
      if (input) {
        unchanged(input.path, input.snapshot);
        const stat = lstatSync(input.path);
        guard = {
          ...guard,
          fileIdentities: [
            ...(guard.fileIdentities ?? []),
            {
              path: input.path,
              realpath: realpathSync.native(input.path),
              size: stat.size,
              mtimeMs: stat.mtimeMs,
              devIno:
                String(input.snapshot.stat.dev) +
                ':' +
                String(input.snapshot.stat.ino),
            },
          ],
        };
      }
    } catch {
      return refuse(failure);
    }
    const child = this.options.processes.start({
      path,
      args,
      signal: controller.signal,
      cwd: this.paths.root,
      env: {
        ...ghEnvironment(undefined, this.platform),
        ...(failure === 'extract'
          ? {
              PATH:
                this.platform === 'win32'
                  ? join(process.env['SystemRoot'] ?? '', 'System32')
                  : '/usr/bin:/bin',
            }
          : {}),
      },
      guard,
    });
    run.child = child;
    // Only a normal end gives evidence. A stop, a timeout or a broken stream does not.
    let unproven: Resources['unproven'] = 'no-exit-code';
    const abort = () => controller.abort();
    const timer = setTimeout(abort, 60_000);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    let stopping: ReturnType<OwnedProcess['stop']> | undefined;
    const stopChild = () =>
      (stopping ??= child.stop().catch(() => 'unconfirmed' as const));
    const stopped = new Promise<never>((_, reject) => {
      const stop = () => {
        void stopChild().then((result) => {
          if (result !== 'confirmed') run.uncertain = true;
          reject(new Refused(run.uncertain ? 'stop-failed' : failure));
        });
      };
      if (controller.signal.aborted) stop();
      else controller.signal.addEventListener('abort', stop, { once: true });
    });
    const consume = async (
      stream: AsyncIterable<Uint8Array>,
      stdout: boolean,
    ) => {
      let size = 0;
      const chunks: Buffer[] = [];
      const hash =
        fd !== undefined && stdout ? createHash('sha256') : undefined;
      for await (const chunk of stream) {
        size += chunk.length;
        if (controller.signal.aborted) continue;
        if (size > (stdout && fd !== undefined ? binaryLimit : 64 * 1024)) {
          abort();
          continue;
        }
        if (stdout && fd !== undefined) {
          hash?.update(chunk);
          writeBytes(fd, chunk);
        } else if (stdout) chunks.push(Buffer.from(chunk));
      }
      return hash
        ? size
          ? hash.digest('hex')
          : ''
        : Buffer.concat(chunks).toString('utf8');
    };
    try {
      const done = Promise.all([
        consume(child.stdout, true),
        consume(child.stderr, false),
        child.end,
      ]).then(async ([out, , end]) => {
        if ((await stopChild()) !== 'confirmed') {
          run.uncertain = true;
          refuse('stop-failed');
        }
        // The own limit of this command counts as no exit code. A quit or a refused start is the host.
        if (!controller.signal.aborted) {
          if (end.kind === 'closed')
            unproven = end.hostStopped
              ? 'host-stopped'
              : end.code === null
                ? 'no-exit-code'
                : undefined;
          else if (end.errorCode === 'ECANCELED') unproven = 'host-stopped';
        }
        if (unproven || end.kind !== 'closed' || end.code !== 0)
          refuse(failure);
        await confirmedEnd(child);
        return out;
      });
      return await Promise.race([done, stopped]);
    } catch {
      abort();
      if ((await stopChild()) !== 'confirmed') run.uncertain = true;
      return refuse(run.uncertain ? 'stop-failed' : failure);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      run.unproven = unproven;
      if (!run.uncertain) run.child = undefined;
    }
  }

  private async version(
    run: Resources,
    path: string,
    signal: AbortSignal,
    snapshot: Snapshot,
  ) {
    const output = await this.command(
      run,
      path,
      ['--version'],
      signal,
      'not-found-after-install',
      undefined,
      { path, snapshot },
    );
    const match = /^gh version (\d+\.\d+\.\d+)(?:\s|$)/.exec(String(output));
    if (!match) refuse('not-found-after-install');
    return match[1];
  }

  private writeMarker(marker: Marker) {
    const fd = openSync(this.marker, 'wx', 0o600);
    let identity: Stat | undefined;
    let completed = false;
    try {
      identity = fstatSync(fd, { bigint: true });
      writeBytes(fd, Buffer.from(JSON.stringify(marker)));
      fsyncSync(fd);
      const end = fstatSync(fd, { bigint: true });
      completed = true;
      return end;
    } finally {
      closeSync(fd);
      if (!completed && identity) {
        this.directories(false);
        const current = optional(() => inspect(this.marker));
        if (current && !same(identity, current)) refuse('policy-blocked');
        if (current) unlinkSync(this.marker);
      }
    }
  }

  private readMarker(expected?: Marker): Marker {
    return checked(this.marker, (fd, stat) => {
      if (stat.size > 256n) refuse('policy-blocked');
      const buf = Buffer.alloc(Number(stat.size));
      if (readSync(fd, buf) !== buf.length) refuse('policy-blocked');
      const data: unknown = JSON.parse(buf.toString());
      if (
        !data ||
        typeof data !== 'object' ||
        !('next' in data) ||
        !('prior' in data) ||
        typeof data.next !== 'string' ||
        !/^[a-f0-9]{64}$/.test(data.next) ||
        !(
          data.prior === null ||
          (typeof data.prior === 'string' && /^[a-f0-9]{64}$/.test(data.prior))
        )
      )
        refuse('policy-blocked');
      if (
        expected &&
        (expected.next !== data.next || expected.prior !== data.prior)
      )
        refuse('policy-blocked');
      return { next: data.next, prior: data.prior };
    });
  }

  private async recoverLocked(
    run: Resources,
    publish = true,
    staged?: Staged,
  ): Promise<'pinned' | 'previous' | 'absent'> {
    if (publish) this.blockManaged();
    else this.options.resolver.setManagedBlocked(true);
    if (!optional(() => inspect(this.paths.root, true))) return 'absent';
    this.directories(false);
    const live = this.paths.executable;
    const markerIdentity = optional(() =>
      checked(this.marker, (_, stat) => stat),
    );
    const marker = markerIdentity && this.readMarker();
    let backup = optional(() => fingerprint(this.backup, undefined, true));
    const current = optional(() => fingerprint(live));
    if (backup && backup.hash !== marker?.prior) {
      if (
        !marker ||
        !markerIdentity ||
        !current ||
        current.hash !== marker.prior
      )
        refuse('policy-blocked');
      this.directories(false);
      if (!same(markerIdentity, inspect(this.marker))) refuse('policy-blocked');
      this.readMarker(marker);
      unchanged(live, current);
      unchanged(this.backup, backup);
      renameSync(
        this.backup,
        join(this.paths.root, 'gh-rejected-' + randomUUID()),
      );
      backup = undefined;
    }
    const recheck = () => {
      this.directories(false);
      if (marker && markerIdentity) {
        if (!same(markerIdentity, inspect(this.marker)))
          refuse('policy-blocked');
        this.readMarker(marker);
      } else if (optional(() => inspect(this.marker))) refuse('policy-blocked');
      unchanged(this.backup, backup);
      unchanged(live, current);
    };
    let state: 'pinned' | 'previous' | 'absent' = 'absent';
    let replacement: Staged | undefined;
    if (current) {
      if (
        marker &&
        current.hash !== marker.next &&
        current.hash !== marker.prior
      )
        refuse('policy-blocked');
      const version = await this.version(
        run,
        live,
        freshSignal(),
        current,
      ).catch((error: unknown) => {
        if (
          staged &&
          !staged.signal.aborted &&
          !run.uncertain &&
          run.unproven === 'no-exit-code' &&
          current.hash === marker?.next
        ) {
          // The staged copy passed the same probe, so a repair is possible here.
          replacement = staged;
          return undefined;
        }
        if (!marker || run.uncertain || run.unproven) {
          this.blockManaged();
          throw error;
        }
        return undefined;
      });
      recheck();
      if (
        replacement &&
        marker &&
        markerIdentity &&
        replacement.snapshot.hash === marker.next
      ) {
        // The marker and the backup already describe this commit. Keep both until the last probe.
        this.blockManaged();
        await this.commit(run, replacement, {
          marker,
          markerIdentity,
          live: current,
          backup,
        });
        return this.recoverLocked(run);
      }
      if (version === GH_VERSION) state = 'pinned';
      else if (version && (!marker || current.hash === marker.prior))
        state = 'previous';
      else if (marker && current.hash === marker.next) {
        if (backup) {
          renameSync(this.backup, live);
          await this.version(run, live, freshSignal(), backup);
          unchanged(live, backup);
          state = 'previous';
        } else if (marker.prior === null) {
          renameSync(
            live,
            join(this.paths.root, 'gh-rejected-' + randomUUID()),
          );
        } else refuse('policy-blocked');
      } else refuse('policy-blocked');
    } else if (backup || marker?.prior) refuse('policy-blocked');
    if (marker && markerIdentity) {
      this.directories(false);
      if (!same(markerIdentity, inspect(this.marker))) refuse('policy-blocked');
      this.readMarker(marker);
      if (optional(() => inspect(this.backup))) {
        unchanged(this.backup, backup);
        unlinkSync(this.backup);
      }
      unlinkSync(this.marker);
    }
    if (publish && state !== 'absent')
      (this.options.addPath ?? addPathDirectories)([this.paths.bin]);
    this.options.resolver.setManagedBlocked(false);
    this.options.resolver.invalidate();
    return state;
  }
}
