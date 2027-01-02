/**
 * Which processes one remote work item owns, and the proof that they ended.
 *
 * The exit of the CLI does not prove that its work ended: a background child
 * survives it. Two forms of ownership give that proof:
 *
 * - **Container.** On Linux with a user systemd manager, a transient scope unit
 *   with the name that the worker persisted before the launch. On Windows, the
 *   kill-on-close job of the off-thread spawner.
 * - **Recorded tree.** Everywhere else, the PID and start time of the CLI and of
 *   each descendant, recorded at assignment, at each tool result and before each
 *   stop signal. A process that detached itself before a record can survive.
 *
 * A record that could not be synced is unverifiable: the stop still ends the
 * processes, and it then reports `unknown`.
 */

import { execFile, type ExecFileOptions } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { queryWindowsProcesses } from '@ptah-extension/platform-core';
import type { SpawnOptions } from '../../types/sdk-types/claude-sdk.types';
import { spawnedChildPid } from '../child-exit-proof';
import type { PtahSpawnedProcess } from '../off-thread-process-spawner';

/**
 * Built at the first call and not at import: a suite that mocks
 * `node:child_process` without `execFile` still loads this file, through the
 * remote admission module.
 */
function run(
  file: string,
  args: readonly string[],
  options: ExecFileOptions,
): Promise<{ stdout: string; stderr: string }> {
  return promisify(execFile)(file, args, { ...options, encoding: 'utf8' });
}

const COMMAND_TIMEOUT_MS = 5_000;
const POLL_MS = 100;
/** How long a new scope unit can take to become active. */
const SCOPE_START_MS = 5_000;
/** Time to end alone after the abort, then after each signal. */
const STOP_STEPS = [
  { signal: null, waitMs: 2_000 },
  { signal: 'SIGTERM', waitMs: 2_000 },
  { signal: 'SIGKILL', waitMs: 5_000 },
] as const;
const SCOPE_NAME = /^[A-Za-z0-9:_.-]+\.scope$/;

export type OwnershipForm = 'systemd' | 'windows-job' | 'tree';
export type StopSignal = 'SIGTERM' | 'SIGKILL';
export type EndProof = 'ended' | 'unknown';

/**
 * One process identity. `startedAt` is opaque and only ever compared for
 * equality with a value of the same host, see {@link linuxStartIdentity}.
 */
export interface OwnedProcess {
  readonly pid: number;
  readonly startedAt: number;
}

export interface ProcessRow {
  readonly pid: number;
  readonly parentPid: number;
  /** Null when the host does not report it: such a row can prove nothing. */
  readonly startedAt: number | null;
}

export type OwnershipItem =
  | { readonly kind: 'ownership'; readonly form: OwnershipForm }
  | { readonly kind: 'processes'; readonly records: readonly OwnedProcess[] };

/** The transient units of a user service manager. */
export interface ScopeManager {
  available(): Promise<boolean>;
  /** The launch of `options` inside a new scope unit called `unit`. */
  wrap(options: SpawnOptions, unit: string): SpawnOptions;
  /** `gone` proves that the unit holds no process. Rejects when unreadable. */
  state(unit: string): Promise<'active' | 'gone'>;
  signal(unit: string, signal: StopSignal): Promise<void>;
}

/** The operating system surface that ownership needs. */
export interface ProcessHost {
  /** Every live process, without zombies. Rejects when it cannot be read. */
  processes(): Promise<readonly ProcessRow[]>;
  signal(pid: number, signal: StopSignal): void;
  wait(ms: number): Promise<void>;
  /** Null when this platform has no scope units. */
  readonly scopes: ScopeManager | null;
}

export interface OwnershipRecord {
  readonly containerName: string;
  readonly form: OwnershipForm | null;
  readonly records: readonly OwnedProcess[];
}

/** The part of a spawned CLI that ownership reads. */
export type OwnedChild = Pick<
  PtahSpawnedProcess,
  'exitObserved' | 'windowsJob' | 'kill'
>;

export interface ProcessOwnership {
  /** Finds out whether this host can contain the launch. Call it before one. */
  prepare(): Promise<void>;
  /** Puts a launch into the container, when this host has one. */
  wrap(options: SpawnOptions): SpawnOptions;
  /** Takes ownership of the CLI and syncs the form and the first record. */
  assign(child: OwnedChild): Promise<void>;
  /** Syncs the current tree. Rejects when it cannot be read or synced. */
  record(): Promise<void>;
  /** Ends what is left and proves it. Never rejects. */
  terminate(): Promise<EndProof>;
}

export interface ProcessOwnershipOptions {
  readonly containerName: string;
  readonly host: ProcessHost;
  /** Resolves after the item is durable. */
  readonly sync: (item: OwnershipItem) => Promise<void>;
  readonly onError: (error: unknown) => void;
}

function processKey({ pid, startedAt }: OwnedProcess): string {
  return `${pid}:${startedAt}`;
}

/** The processes of one owner that still run, with their descendants. */
class ProcessTree {
  private readonly tracked = new Map<string, OwnedProcess>();
  private seeded: { readonly pid: number; readonly child: OwnedChild } | null =
    null;

  constructor(
    private readonly host: ProcessHost,
    records: readonly OwnedProcess[] = [],
  ) {
    for (const record of records) this.add(record);
  }

  /**
   * The next read finds the start time of this freshly spawned process. Only
   * that one read can prove the PID: it can name another process later.
   */
  seed(pid: number, child: OwnedChild): void {
    this.seeded = { pid, child };
  }

  /**
   * Reads the process table once. A tracked process that is not in it ended,
   * and its identity never comes back, so it is dropped here.
   */
  async refresh(): Promise<readonly OwnedProcess[]> {
    let rows: readonly ProcessRow[];
    try {
      rows = await this.host.processes();
    } catch (error) {
      this.seeded = null;
      throw error;
    }
    const { seeded } = this;
    this.seeded = null;
    const byPid = new Map(rows.map((row) => [row.pid, row]));
    for (const [key, known] of this.tracked) {
      const row = byPid.get(known.pid);
      if (row && row.startedAt === null)
        throw new Error('An owned process has no readable start time');
      if (row?.startedAt !== known.startedAt) this.tracked.delete(key);
    }
    // After the exit of the child, its PID can already name another process.
    if (seeded && !seeded.child.exitObserved) {
      const root = byPid.get(seeded.pid);
      if (root && root.startedAt === null)
        throw new Error('The engine process has no readable start time');
      if (root?.startedAt != null)
        this.add({ pid: root.pid, startedAt: root.startedAt });
    }
    this.addDescendants(rows);
    return [...this.tracked.values()];
  }

  async signal(signal: StopSignal): Promise<void> {
    const failures: unknown[] = [];
    // Read again: a PID that another process took must not get the signal.
    for (const { pid } of await this.refresh()) {
      try {
        this.host.signal(pid, signal);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0)
      throw new AggregateError(failures, 'Some owned processes got no signal');
  }

  private add(process: OwnedProcess): void {
    this.tracked.set(processKey(process), process);
  }

  private addDescendants(rows: readonly ProcessRow[]): void {
    const selected = new Map(
      [...this.tracked.values()].map((item) => [item.pid, item]),
    );
    let frontier = [...selected.values()];
    while (frontier.length > 0) {
      const found: OwnedProcess[] = [];
      for (const { pid, parentPid, startedAt } of rows) {
        const parent = selected.get(parentPid);
        // Windows keeps the parent PID of an orphan, so a child that is older
        // than its parent belongs to an earlier process with the same PID.
        if (!parent || selected.has(pid)) continue;
        if (startedAt === null)
          throw new Error('An owned child has no readable start time');
        if (startedAt < parent.startedAt) continue;
        found.push({ pid, startedAt });
      }
      for (const item of found) {
        selected.set(item.pid, item);
        this.add(item);
      }
      frontier = found;
    }
  }
}

/**
 * Waits for an end, then signals and waits again, with more force each time.
 * A check that fails counts as "still alive", so the signals go on and the
 * result stays unproved.
 */
async function drain(
  host: ProcessHost,
  alive: () => Promise<boolean>,
  signal: (signal: StopSignal) => Promise<void>,
  onError: (error: unknown) => void,
): Promise<boolean> {
  for (const step of STOP_STEPS) {
    if (step.signal !== null) {
      try {
        await signal(step.signal);
      } catch (error) {
        // degradation-audit: reported - the liveness check below decides.
        onError(error);
      }
    }
    for (let waited = 0; ; waited += POLL_MS) {
      try {
        if (!(await alive())) return true;
      } catch (error) {
        // degradation-audit: reported - an unreadable state is never an end.
        onError(error);
        break;
      }
      if (waited >= step.waitMs) break;
      await host.wait(POLL_MS);
    }
  }
  return false;
}

function drainScope(
  host: ProcessHost,
  scopes: ScopeManager,
  unit: string,
  onError: (error: unknown) => void,
): Promise<boolean> {
  return drain(
    host,
    async () => (await scopes.state(unit)) === 'active',
    (signal) => scopes.signal(unit, signal),
    onError,
  );
}

function drainTree(
  host: ProcessHost,
  tree: ProcessTree,
  onError: (error: unknown) => void,
): Promise<boolean> {
  return drain(
    host,
    async () => (await tree.refresh()).length > 0,
    (signal) => tree.signal(signal),
    onError,
  );
}

function requireScopeName(name: string): string {
  if (!SCOPE_NAME.test(name))
    throw new Error('The container name is not a scope unit name');
  return name;
}

export function createProcessOwnership(
  options: ProcessOwnershipOptions,
): ProcessOwnership {
  const { host, sync, onError } = options;
  const unit = requireScopeName(options.containerName);
  const tree = new ProcessTree(host);
  let scopes: ScopeManager | null = null;
  let child: OwnedChild | null = null;
  let form: OwnershipForm | null = null;
  /** The journal holds an identity of the engine process. */
  let recorded = false;
  let synced = true;
  let tail: Promise<void> = Promise.resolve();

  const publish = async (item: OwnershipItem): Promise<void> => {
    try {
      await sync(item);
    } catch (error) {
      // The journal misses this record for good, even if a later one succeeds.
      synced = false;
      throw error;
    }
  };

  const snapshot = async (): Promise<void> => {
    const records = await tree.refresh();
    if (records.length === 0) {
      if (recorded) return;
      throw new Error('The engine process has no proven identity');
    }
    await publish({ kind: 'processes', records });
    recorded = true;
  };

  const record = (): Promise<void> => {
    if (!child) return Promise.resolve();
    const next = tail.then(snapshot);
    // One caller's failure must not fail the next record; it has its own result.
    tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  /** True when the launch runs, or ran and ended, inside its own scope. */
  const isScoped = async (
    manager: ScopeManager,
    owned: OwnedChild,
  ): Promise<boolean> => {
    for (let waited = 0; waited <= SCOPE_START_MS; waited += POLL_MS) {
      if ((await manager.state(unit)) === 'active') return true;
      if (owned.exitObserved) return true;
      await host.wait(POLL_MS);
    }
    return false;
  };

  const detectForm = async (owned: OwnedChild): Promise<OwnershipForm> => {
    if (scopes) {
      try {
        if (await isScoped(scopes, owned)) return 'systemd';
        onError(new Error('The engine did not enter its scope unit'));
      } catch (error) {
        // degradation-audit: reported - the recorded tree owns the launch.
        onError(error);
      }
    }
    return owned.windowsJob === 'none' ? 'tree' : 'windows-job';
  };

  return {
    async prepare() {
      scopes =
        host.scopes && (await host.scopes.available()) ? host.scopes : null;
    },
    wrap: (launch) => (scopes ? scopes.wrap(launch, unit) : launch),
    async assign(owned) {
      if (child) throw new Error('This work already owns a process');
      child = owned;
      const pid = await spawnedChildPid(owned);
      if (pid === null) throw new Error('The engine process did not start');
      tree.seed(pid, owned);
      // Read the tree first: finding the form can take seconds.
      await tree.refresh();
      form = await detectForm(owned);
      await publish({ kind: 'ownership', form });
      await record();
    },
    record,
    async terminate() {
      const owned = child;
      // The spawn is refused after a stop, so no process can appear later.
      if (!owned) return 'ended';
      let ended: boolean;
      if (form === 'systemd' && scopes) {
        ended = await drainScope(host, scopes, unit, onError);
      } else if (form === 'windows-job') {
        await drain(
          host,
          async () => owned.windowsJob === 'assigned',
          async (signal) => {
            owned.kill(signal);
          },
          onError,
        );
        // A descendant created before the assignment is outside the job, so
        // the recorded tree drains as well, also when the job failed.
        const drained = await drainTree(host, tree, onError);
        ended = owned.windowsJob === 'closed' && drained && recorded;
      } else {
        ended = (await drainTree(host, tree, onError)) && recorded;
      }
      return ended && synced ? 'ended' : 'unknown';
    },
  };
}

/**
 * Ends the processes of a worker that died, and proves it. Call it only after
 * the new worker holds the exclusive worker directory lock: that lock is the
 * proof that the old worker, and so its Windows job, is gone.
 */
export async function recoverProcessOwnership(
  owner: OwnershipRecord,
  host: ProcessHost,
  onError: (error: unknown) => void,
): Promise<EndProof> {
  const { form, records } = owner;
  if (form === 'systemd' || form === null) {
    const unit = requireScopeName(owner.containerName);
    const { scopes } = host;
    if (!scopes || !(await scopes.available())) return 'unknown';
    const ended = await drainScope(host, scopes, unit, onError);
    // Without a form nothing proves that the launch used the scope at all.
    return ended && form !== null ? 'ended' : 'unknown';
  }
  if (records.length === 0) return 'unknown';
  return (await drainTree(host, new ProcessTree(host, records), onError))
    ? 'ended'
    : 'unknown';
}

/**
 * Start ticks count from the boot, so the same PID and ticks can come back
 * after one. The upper 20 bits hold a digest of the boot ID; the lower 33 bits
 * hold the ticks. A wall-clock time would move with each clock correction.
 */
export function linuxStartIdentity(bootId: string, ticks: number): number {
  const digest = createHash('sha256').update(bootId).digest();
  const boot = digest.readUInt32BE(0) >>> 12;
  if (!Number.isSafeInteger(ticks) || ticks < 0 || ticks >= 2 ** 33)
    throw new Error('Unreadable process start time');
  return boot * 2 ** 33 + ticks;
}

/** Null for a zombie: it runs nothing and only waits for its parent. */
export function parseLinuxStat(
  pid: number,
  stat: string,
  bootId: string,
): ProcessRow | null {
  // The command name can hold spaces and parentheses, so start after the last.
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  if (fields[0] === 'Z' || fields[0] === 'X') return null;
  const parentPid = Number(fields[1]);
  if (!Number.isSafeInteger(parentPid) || !/^\d+$/.test(fields[19] ?? ''))
    throw new Error('Unreadable process entry');
  return {
    pid,
    parentPid,
    startedAt: linuxStartIdentity(bootId, Number(fields[19])),
  };
}

/** One line of `ps -A -o pid=,ppid=,stat=,lstart=` with `LC_ALL=C TZ=UTC`. */
export function parsePsLine(line: string): ProcessRow | null {
  const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
  if (!match) throw new Error('Unreadable process entry');
  if (match[3].startsWith('Z')) return null;
  const startedAt = Date.parse(`${match[4]} UTC`);
  return {
    pid: Number(match[1]),
    parentPid: Number(match[2]),
    startedAt: Number.isFinite(startedAt) ? startedAt : null,
  };
}

function hasCode(error: unknown, ...codes: string[]): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    codes.includes(String(error.code))
  );
}

async function linuxProcesses(): Promise<ProcessRow[]> {
  const bootId = (
    await readFile('/proc/sys/kernel/random/boot_id', 'utf8')
  ).trim();
  const pids = (await readdir('/proc')).filter((name) => /^\d+$/.test(name));
  const rows = await Promise.all(
    pids.map(async (pid) => {
      let stat: string;
      try {
        stat = await readFile(`/proc/${pid}/stat`, 'utf8');
      } catch (error) {
        // The process ended between the two reads.
        if (hasCode(error, 'ENOENT', 'ESRCH')) return null;
        throw error;
      }
      return parseLinuxStat(Number(pid), stat, bootId);
    }),
  );
  return rows.filter((row) => row !== null);
}

async function posixProcesses(): Promise<ProcessRow[]> {
  const { stdout } = await run('ps', ['-A', '-o', 'pid=,ppid=,stat=,lstart='], {
    timeout: COMMAND_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
  });
  return stdout
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map(parsePsLine)
    .filter((row) => row !== null);
}

async function windowsProcesses(): Promise<ProcessRow[]> {
  const rows = await queryWindowsProcesses(async (file, args, timeout) => {
    const { stdout } = await run(file, args, {
      timeout,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    });
    return stdout;
  });
  // An empty table is a failed query: this process itself must be in it.
  if (rows.length === 0) throw new Error('The process table is empty');
  return rows.map((row) => {
    const epoch = /^\/Date\((-?\d+)/.exec(row.CreationDate ?? '');
    const startedAt = epoch
      ? Number(epoch[1])
      : Date.parse(row.CreationDate ?? '');
    return {
      pid: row.ProcessId,
      parentPid: row.ParentProcessId,
      startedAt: Number.isFinite(startedAt) ? startedAt : null,
    };
  });
}

const SERVICE_MANAGER_ENV = [
  'XDG_RUNTIME_DIR',
  'DBUS_SESSION_BUS_ADDRESS',
] as const;

/** The first version with `--expand-environment`. An older one refuses it. */
const EXPANSION_OPTION_VERSION = 254;
/** Set by `available()`, which runs before each launch. */
let systemdVersion: number | null = null;

const systemdUserScopes: ScopeManager = {
  async available() {
    try {
      const { stdout } = await run('systemd-run', ['--version'], {
        timeout: COMMAND_TIMEOUT_MS,
      });
      const version = /^systemd (\d+)/.exec(stdout)?.[1];
      // Without the version nothing proves that the arguments stay as they are.
      if (version === undefined) return false;
      systemdVersion = Number(version);
      await run('systemctl', ['--user', 'show', '--property=Version'], {
        timeout: COMMAND_TIMEOUT_MS,
      });
      return true;
    } catch {
      // degradation-audit: optional-capability - without a user service manager
      // the recorded tree owns the launch, and the work shows that form.
      return false;
    }
  },
  wrap(options, unit) {
    // `systemd-run --scope` executes the command in its own process, so the
    // PID, the pipes and the working directory stay those of the launch.
    const env = { ...options.env };
    for (const key of SERVICE_MANAGER_ENV) env[key] ??= process.env[key];
    // Newer versions replace variable names in the arguments with their values,
    // and every local user can read the arguments. A version without the option
    // never does that for a scope.
    const keepArguments =
      systemdVersion === null || systemdVersion >= EXPANSION_OPTION_VERSION
        ? ['--expand-environment=no']
        : [];
    return {
      ...options,
      env,
      command: 'systemd-run',
      args: [
        '--user',
        '--scope',
        '--quiet',
        '--collect',
        `--unit=${unit}`,
        // The default is the whole command line, which also reaches the journal.
        '--description=Ptah remote chat',
        ...keepArguments,
        '--',
        options.command,
        ...options.args,
      ],
    };
  },
  async state(unit) {
    const { stdout } = await run(
      'systemctl',
      ['--user', 'show', '--property=LoadState,ActiveState', '--', unit],
      { timeout: COMMAND_TIMEOUT_MS },
    );
    const load = /^LoadState=(.+)$/m.exec(stdout)?.[1];
    const active = /^ActiveState=(.+)$/m.exec(stdout)?.[1];
    if (!load || !active) throw new Error('Unreadable scope unit state');
    // A `failed` scope can still hold a process that no signal could end.
    return load === 'not-found' || active === 'inactive' ? 'gone' : 'active';
  },
  async signal(unit, signal) {
    await run(
      'systemctl',
      ['--user', 'kill', `--signal=${signal}`, '--', unit],
      { timeout: COMMAND_TIMEOUT_MS },
    );
  },
};

export function createProcessHost(
  platform: NodeJS.Platform = process.platform,
): ProcessHost {
  return {
    processes:
      platform === 'linux'
        ? linuxProcesses
        : platform === 'win32'
          ? windowsProcesses
          : posixProcesses,
    signal(pid, signal) {
      try {
        process.kill(pid, signal);
      } catch (error) {
        // The process ended first, which is the wanted result.
        if (!hasCode(error, 'ESRCH')) throw error;
      }
    },
    wait: (ms) => delay(ms),
    scopes: platform === 'linux' ? systemdUserScopes : null,
  };
}
