import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import type { BashOperations } from '@earendil-works/pi-coding-agent';
import { isSignalablePid, signalPid, signalProcessGroup } from '../safe-pid';

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
const VALID_OWNER = /^[\w/-]{1,256}$/;
const OWNER_ENV_NAME = 'PTAH_PI_OWNER';
const LSTART_LINE =
  /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d+\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/;
const PLAIN_LINE = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/;
const LSTART_VERIFY_LINE =
  /^\s*(\d+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d+\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/;
/** Each `ps` run also gives an exiting process time to finish. */
const MAC_STATE_READS = 3;
const MAC_STATE_LINE = /^\s*(\d+)\s+(\d+)\s+([A-Z?]\S*)\s*$/;

export class WorkerShellSurvivorError extends Error {
  constructor(readonly group: number) {
    super(
      `Pi shell process group ${group} survived cleanup: permission denied`,
    );
  }
}

/** Keep a recognizable shell group leader waiting for the approved command.
 * A late SDK spawn must observe the revoked directory before starting work. */
export function ownedBashOperations(
  local: BashOperations,
  owner: string,
  root: string,
  ledgerPath?: string,
): BashOperations {
  return {
    async exec(command, cwd, options) {
      options.signal?.throwIfAborted();
      const lease = mkdtempSync(join(root, 'command-'));
      const tag = owner + '/' + randomUUID();
      const fifo = join(lease, 'release');
      let release: number | undefined;
      let cleanupError: unknown;
      const stop = () => {
        try {
          try {
            revoke();
          } finally {
            stopWorkerShells(tag, ledgerPath ? { ledgerPath } : undefined);
          }
        } catch (error) {
          // The SDK kill is a fallback; the error is raised after exec.
          cleanupError = error;
        }
      };
      function revoke() {
        rmSync(lease, { recursive: true, force: true });
      }
      const timeout = options.timeout;
      let timedOut = false;
      const timer =
        timeout === undefined
          ? undefined
          : setTimeout(() => {
              timedOut = true;
              stop();
            }, timeout * 1000);
      options.signal?.addEventListener('abort', stop, { once: true });
      try {
        execFileSync('mkfifo', [fifo], {
          env: { PATH: '/usr/bin:/bin' },
          timeout: 1000,
          windowsHide: true,
        });
        release = openSync(fifo, constants.O_RDWR | constants.O_NONBLOCK);
        // A background writer can keep the SDK call alive after Bash exits.
        // Keep a member of this session identifiable until the SDK releases
        // the call. Its own read/write FIFO descriptor survives worker death.
        const marker = `: ptah-pi/${tag};`;
        const reader = quote(marker + ' IFS= read -r release <&3');
        const recordIds = ledgerPath
          ? `if _ptah_ids=$(LC_ALL=C /bin/ps -p $$ -o pgid=,sess= 2>/dev/null); then printf '%s\\n' "$_ptah_ids" >> ${quote(ledgerPath)}; else printf '%s 0\\n' "$$" >> ${quote(ledgerPath)}; fi
unset _ptah_ids
`
          : '';
        const script = `${marker}
export ${OWNER_ENV_NAME}=${quote(tag)}
exec 3<>${quote(fifo)} || exit 1
(/bin/sh -c ${reader} </dev/null >/dev/null 2>&1 &)
[ -p ${quote(fifo)} ] || exit 1
exec 3>&-
${recordIds}exec "\${BASH:-/bin/sh}" -c ${quote(command)}`;
        const result = await local.exec(script, cwd, options);
        if (cleanupError) throw cleanupError;
        if (timedOut) throw new Error('timeout:' + timeout);
        return result;
      } finally {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', stop);
        try {
          if (release !== undefined) writeSync(release, '\n');
        } finally {
          if (release !== undefined) closeSync(release);
          revoke();
        }
      }
    },
  };
}

export interface WorkerShellDeps {
  readonly platform: NodeJS.Platform;
  readonly hostPid: number;
  readonly listProcesses: (
    platform: NodeJS.Platform,
    includeEnv: boolean,
  ) => string;
  readonly readProcEnviron: (pid: number) => string | undefined;
  readonly readProcStartTime: (pid: number) => string | undefined;
  readonly readProcState?: (pid: number) => string | undefined;
  readonly verifyMacProcesses: (
    pids: readonly number[],
  ) => ReadonlyMap<number, { startTime?: string; args: string }>;
  /** macOS `ps` table with one `pid pgid state` line for each process. */
  readonly listMacProcessStates: () => string;
  readonly kill: (target: number, signal: NodeJS.Signals | 0) => void;
  readonly warn?: (message: string) => void;
  readonly recordedGroups?: ReadonlySet<number>;
  readonly recordedSessions?: ReadonlySet<string>;
  readonly ledgerPath?: string;
  readonly graceMs?: number;
}

interface ProcessRow {
  readonly parent: number;
  readonly group: number;
  readonly session: string;
  readonly startTime?: string;
  readonly args: string;
}

interface TargetEvidence {
  readonly pid: number;
  readonly kind: 'env' | 'cmd' | 'tree';
  readonly startTime?: string;
}

/** True for the owner itself and for each owner below it. */
export const ownerMatches = (value: string, owner: string) =>
  value === owner || value.startsWith(owner + '/');

function readProcEnvironDefault(pid: number): string | undefined {
  try {
    return readFileSync(`/proc/${pid}/environ`, 'utf8');
  } catch {
    // degradation-audit: optional-capability — other users' or exited processes are unreadable in procfs.
    return undefined;
  }
}

function readProcStatFields(pid: number): string[] | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const end = stat.lastIndexOf(')');
    if (end < 0) return undefined;
    return stat
      .slice(end + 2)
      .trim()
      .split(/\s+/);
  } catch {
    // degradation-audit: optional-capability — exited or inaccessible processes leave no procfs stat.
    return undefined;
  }
}

function readProcStartTimeDefault(pid: number): string | undefined {
  return readProcStatFields(pid)?.[19];
}

function readProcStateDefault(pid: number): string | undefined {
  return readProcStatFields(pid)?.[0];
}

export function readShellLedger(ledgerPath: string): {
  groups: Set<number>;
  sessions: Set<string>;
} {
  const groups = new Set<number>();
  const sessions = new Set<string>();
  let raw: string;
  try {
    raw = readFileSync(ledgerPath, 'utf8');
  } catch {
    // degradation-audit: optional-capability — missing or unreadable ledger means no recorded shell groups/sessions yet.
    return { groups, sessions };
  }
  for (const line of raw.split('\n')) {
    const match = /^\s*(\d+)\s+(\S+)\s*$/.exec(line);
    if (!match) continue;
    const group = Number(match[1]);
    if (Number.isSafeInteger(group) && group > 1) groups.add(group);
    const session = match[2];
    if (/[1-9a-f]/i.test(session) && session !== '0') sessions.add(session);
  }
  return { groups, sessions };
}

function isTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as {
    code?: unknown;
    killed?: unknown;
    signal?: unknown;
  };
  return (
    record.code === 'ETIMEDOUT' ||
    (record.killed === true && record.signal === 'SIGKILL')
  );
}

function runPs(args: string[], unlimitedWidth: boolean): string {
  return execFileSync('/bin/ps', args, {
    encoding: 'utf8',
    env: unlimitedWidth ? { LC_ALL: 'C' } : { COLUMNS: '256', LC_ALL: 'C' },
    timeout: 1000,
    maxBuffer: 16 * 1024 * 1024,
    killSignal: 'SIGKILL',
    windowsHide: true,
  });
}

export function safeShellErrorTag(error: unknown): string {
  if (error && typeof error === 'object') {
    const record = error as { code?: unknown; name?: unknown };
    if (typeof record.code === 'string' && record.code) return record.code;
    if (typeof record.name === 'string' && record.name) return record.name;
  }
  return 'Error';
}

function listProcessesDefault(
  platform: NodeJS.Platform,
  includeEnv: boolean,
  warn: (message: string) => void,
): string {
  const cols = 'pid=,ppid=,pgid=,sess=,lstart=,args=';
  if (platform === 'darwin' && includeEnv) {
    try {
      return runPs(['-AEww', '-o', cols], true);
    } catch (error) {
      // Fall back to bounded args-only scan if environment output overflows maxBuffer.
      if (
        error instanceof Error &&
        'code' in error &&
        error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
      ) {
        warn(`PI_SHELL_PS_ENV_FALLBACK ${safeShellErrorTag(error)}`);
        try {
          return runPs(['-Aww', '-o', cols], false);
        } catch (fallbackError) {
          if (isTimeoutError(fallbackError))
            warn(`PI_SHELL_PS_TIMED_OUT ${safeShellErrorTag(fallbackError)}`);
          throw fallbackError;
        }
      }
      if (isTimeoutError(error))
        warn(`PI_SHELL_PS_TIMED_OUT ${safeShellErrorTag(error)}`);
      throw error;
    }
  }
  try {
    return runPs([platform === 'darwin' ? '-Aww' : '-A', '-o', cols], false);
  } catch (error) {
    if (isTimeoutError(error))
      warn(`PI_SHELL_PS_TIMED_OUT ${safeShellErrorTag(error)}`);
    throw error;
  }
}

function verifyMacProcessesDefault(
  pids: readonly number[],
  warn: (message: string) => void,
): ReadonlyMap<number, { startTime?: string; args: string }> {
  const verified = new Map<number, { startTime?: string; args: string }>();
  if (!pids.length) return verified;
  let table: string;
  try {
    table = runPs(
      ['-Eww', '-p', pids.join(','), '-o', 'pid=,lstart=,args='],
      true,
    );
  } catch (error) {
    // ps -p exits 1 when none of the target PIDs exist any longer.
    if (
      error &&
      typeof error === 'object' &&
      'status' in error &&
      error.status === 1
    )
      return verified;
    if (isTimeoutError(error))
      warn(`PI_SHELL_PS_TIMED_OUT ${safeShellErrorTag(error)}`);
    throw error;
  }
  for (const line of table.split('\n')) {
    const match = LSTART_VERIFY_LINE.exec(line);
    if (!match) continue;
    verified.set(Number(match[1]), {
      startTime: match[2],
      args: match[3],
    });
  }
  return verified;
}

function hasOwnerEnvInProc(rawEnv: string, owner: string): boolean {
  const prefix = `${OWNER_ENV_NAME}=`;
  for (const entry of rawEnv.split('\0')) {
    if (!entry.startsWith(prefix)) continue;
    if (ownerMatches(entry.slice(prefix.length), owner)) return true;
  }
  return false;
}

function hasOwnerEnvInArgs(args: string, owner: string): boolean {
  const pattern = /(?:^|\s)PTAH_PI_OWNER=([\w/-]+)(?=\s|$)/g;
  for (const match of args.matchAll(pattern)) {
    if (ownerMatches(match[1], owner)) return true;
  }
  return false;
}

/** The default signal sender: a negative target is a process group `-pgid`. The guard throws
 * before `process.kill`, so a bad target (0, ±1, NaN, fraction) never signals a wider set. */
export function guardedKill(target: number, signal: NodeJS.Signals | 0): void {
  if (target < 0) signalProcessGroup(-target, signal);
  else signalPid(target, signal);
}

function resolveDeps(overrides?: Partial<WorkerShellDeps>): WorkerShellDeps {
  const warn = overrides?.warn ?? ((message: string) => console.warn(message));
  return {
    platform: process.platform,
    hostPid: process.pid,
    listProcesses: (platform, includeEnv) =>
      listProcessesDefault(platform, includeEnv, warn),
    readProcEnviron: readProcEnvironDefault,
    readProcStartTime: readProcStartTimeDefault,
    readProcState: overrides?.readProcStartTime
      ? () => undefined
      : readProcStateDefault,
    verifyMacProcesses: (pids) => verifyMacProcessesDefault(pids, warn),
    listMacProcessStates: () => runPs(['-A', '-o', 'pid=,pgid=,state='], false),
    kill: guardedKill,
    warn,
    ...overrides,
  };
}

const DEFAULT_GRACE_MS = 200;
const GRACE_POLL_MS = 20;

interface StoppedTarget {
  readonly target: number;
  readonly survivorId: number;
  readonly evidence: readonly TargetEvidence[];
}

/** A group or pid parsed from `ps` output becomes a kill target only when it is above 1 and not the host. */
function isSignalableTarget(id: number, deps: WorkerShellDeps): boolean {
  return isSignalablePid(id) && id !== deps.hostPid;
}

function collectStoppedTargets(
  owner: number | string,
  deps: WorkerShellDeps,
): { stopped: StoppedTarget[]; detachedTaggedPids: number[] } {
  const attemptedGroups = new Set<number>();
  const attemptedPids = new Set<number>();
  const stoppedGroups = new Map<number, TargetEvidence[]>();
  const stoppedPids = new Map<number, TargetEvidence>();
  try {
    // Once the known groups are stopped, enumerate again to catch a child
    // that formed its group between the snapshot and SIGSTOP.
    for (;;) {
      const { groups, pids, detachedTaggedPids } = findOwnedTargets(
        owner,
        deps,
      );
      let progressed = false;
      for (const [group, evidence] of groups) {
        if (!isSignalableTarget(group, deps)) continue;
        if (attemptedGroups.has(group)) continue;
        attemptedGroups.add(group);
        progressed = true;
        if (signalTarget(-group, 'SIGSTOP', group, deps))
          stoppedGroups.set(group, evidence);
      }
      for (const [pid, evidence] of pids) {
        if (!isSignalableTarget(pid, deps)) continue;
        if (attemptedPids.has(pid)) continue;
        attemptedPids.add(pid);
        progressed = true;
        if (signalTarget(pid, 'SIGSTOP', pid, deps))
          stoppedPids.set(pid, evidence);
      }
      if (!progressed) {
        return {
          stopped: [
            ...[...stoppedGroups.entries()].map(([group, evidence]) => ({
              target: -group,
              survivorId: group,
              evidence,
            })),
            ...[...stoppedPids.entries()].map(([pid, evidence]) => ({
              target: pid,
              survivorId: pid,
              evidence: [evidence],
            })),
          ],
          detachedTaggedPids,
        };
      }
    }
  } catch (error) {
    // Never leave already-stopped targets paused if enumeration or EPERM fails.
    for (const group of stoppedGroups.keys()) {
      try {
        deps.kill(-group, 'SIGCONT');
      } catch {
        // degradation-audit: optional-capability — best-effort resume before rethrowing enumeration/EPERM failure.
      }
    }
    for (const pid of stoppedPids.keys()) {
      try {
        deps.kill(pid, 'SIGCONT');
      } catch {
        // degradation-audit: optional-capability — best-effort resume before rethrowing enumeration/EPERM failure.
      }
    }
    throw error;
  }
}

function warnDetachedTagged(
  pids: readonly number[],
  deps: WorkerShellDeps,
): void {
  if (!pids.length) return;
  const sorted = [...pids].sort((a, b) => a - b);
  deps.warn?.(
    `PI_SHELL_DETACHED_TAGGED_SURVIVED count=${sorted.length} pids=${sorted.join(',')}`,
  );
}

function killStoppedTargets(
  owner: number | string,
  stopped: readonly StoppedTarget[],
  deps: WorkerShellDeps,
): unknown {
  let firstError: unknown;
  for (const entry of stopped) {
    try {
      const action = verifyBeforeKill(owner, entry.evidence, deps);
      signalTarget(
        entry.target,
        action === 'kill' ? 'SIGKILL' : 'SIGCONT',
        entry.survivorId,
        deps,
      );
    } catch (error) {
      firstError ??= error;
      try {
        deps.kill(entry.target, 'SIGCONT');
      } catch {
        // degradation-audit: optional-capability — best-effort resume when signal fails with EPERM.
      }
    }
  }
  return firstError;
}

/** A worker PID selects its descendants for forced shutdown. An ownership tag
 * also identifies the detached command and any inherited descendants when
 * linked by a recorded shell group/session or live parent/cmd evidence. */
export function stopWorkerShells(
  owner: number | string,
  overrides?: Partial<WorkerShellDeps>,
) {
  if (typeof owner === 'string' && !VALID_OWNER.test(owner)) return;
  const deps = resolveDeps(overrides);
  const { stopped } = collectStoppedTargets(owner, deps);
  const firstError = killStoppedTargets(owner, stopped, deps);
  if (firstError) throw firstError;
}

/** Non-blocking cleanup for async host exit/close paths: sends SIGTERM with a
 * short bounded grace before SIGKILL after verifying identity. */
export async function stopWorkerShellsAsync(
  owner: number | string,
  overrides?: Partial<WorkerShellDeps>,
): Promise<void> {
  if (typeof owner === 'string' && !VALID_OWNER.test(owner)) return;
  const deps = resolveDeps(overrides);
  const initial = collectStoppedTargets(owner, deps);
  if (!initial.stopped.length) {
    warnDetachedTagged(initial.detachedTaggedPids, deps);
    return;
  }
  const graceTargets: StoppedTarget[] = [];
  let firstError: unknown;
  for (const entry of initial.stopped) {
    try {
      const action = verifyBeforeKill(owner, entry.evidence, deps);
      if (action === 'kill') {
        const signalled = signalTarget(
          entry.target,
          'SIGTERM',
          entry.survivorId,
          deps,
        );
        // Deliver pending SIGTERM (or wake unverified targets) immediately.
        signalTarget(entry.target, 'SIGCONT', entry.survivorId, deps);
        if (signalled) graceTargets.push(entry);
      } else {
        signalTarget(entry.target, 'SIGCONT', entry.survivorId, deps);
      }
    } catch (error) {
      firstError ??= error;
      try {
        deps.kill(entry.target, 'SIGCONT');
      } catch {
        // degradation-audit: optional-capability — best-effort resume when SIGTERM/SIGCONT fails with EPERM.
      }
    }
  }
  let detachedTaggedPids = initial.detachedTaggedPids;
  if (graceTargets.length) {
    const graceMs = Math.max(0, deps.graceMs ?? DEFAULT_GRACE_MS);
    const deadline = Date.now() + graceMs;
    const isAlive = (target: number) => {
      try {
        deps.kill(target, 0);
        return true;
      } catch (error) {
        return (error as NodeJS.ErrnoException).code !== 'ESRCH';
      }
    };
    while (
      Date.now() < deadline &&
      graceTargets.some((target) => isAlive(target.target))
    ) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(GRACE_POLL_MS, remaining)),
      );
    }
    for (const entry of graceTargets) {
      if (!isAlive(entry.target)) continue;
      try {
        const action = verifyBeforeKill(owner, entry.evidence, deps);
        if (action === 'kill')
          signalTarget(entry.target, 'SIGKILL', entry.survivorId, deps);
      } catch (error) {
        firstError ??= error;
      }
    }
    // A process woken for SIGTERM grace may fork a child and exit before
    // the grace deadline; run a fresh verified kill pass for any newcomers.
    try {
      const followUp = collectStoppedTargets(owner, deps);
      detachedTaggedPids = followUp.detachedTaggedPids;
      if (followUp.stopped.length) {
        const followUpError = killStoppedTargets(owner, followUp.stopped, deps);
        firstError ??= followUpError;
      }
    } catch (error) {
      // An earlier survivor error must reach the caller, not the scan error.
      firstError ??= error;
    }
  }
  warnDetachedTagged(detachedTaggedPids, deps);
  if (firstError) throw firstError;
}

function verifyBeforeKill(
  owner: number | string,
  evidence: readonly TargetEvidence[],
  deps: WorkerShellDeps,
): 'kill' | 'resume' {
  if (typeof owner === 'number') return 'kill';
  if (!evidence.length) return 'resume';
  if (deps.platform === 'linux') {
    let hasVerifiedLive = false;
    for (const item of evidence) {
      const currentStart = deps.readProcStartTime(item.pid);
      const currentState = deps.readProcState?.(item.pid);
      const isZombie = currentState === 'Z' || currentState === 'X';
      if (item.kind === 'env') {
        const currentEnv = deps.readProcEnviron(item.pid);
        if (currentStart === undefined && currentEnv === undefined) continue;
        if (isZombie) continue;
        const startOk =
          item.startTime === undefined || currentStart === item.startTime;
        const envOk =
          currentEnv !== undefined && hasOwnerEnvInProc(currentEnv, owner);
        if (startOk && envOk) {
          hasVerifiedLive = true;
          break;
        }
      } else {
        if (currentStart === undefined || isZombie) continue;
        const startOk =
          item.startTime === undefined || currentStart === item.startTime;
        if (startOk) {
          hasVerifiedLive = true;
          break;
        }
      }
    }
    return hasVerifiedLive ? 'kill' : 'resume';
  }
  if (deps.platform === 'darwin') {
    let verified: ReadonlyMap<number, { startTime?: string; args: string }>;
    try {
      verified = deps.verifyMacProcesses(evidence.map((item) => item.pid));
    } catch (error) {
      // degradation-audit: reported — fail safe by resuming rather than killing an unverified PID on macOS ps error.
      deps.warn?.(`PI_SHELL_MAC_RECHECK_FAILED ${safeShellErrorTag(error)}`);
      return 'resume';
    }
    if (!verified.size) return 'resume';
    for (const item of evidence) {
      const row = verified.get(item.pid);
      if (!row) continue;
      if (!row.args.trim() || row.args.includes('<defunct>')) continue;
      const startOk =
        item.startTime === undefined || row.startTime === item.startTime;
      if (item.kind === 'env') {
        if (startOk && hasOwnerEnvInArgs(row.args, owner)) return 'kill';
      } else if (startOk) {
        return 'kill';
      }
    }
    return 'resume';
  }
  return 'kill';
}

/** macOS answers EPERM, not ESRCH, for a group whose members are all zombies.
 * An exiting member is still live, so read again for one that is about to become
 * a zombie. An unknown state counts as live: a survivor is never hidden. */
function hasLiveMacMember(target: number, deps: WorkerShellDeps): boolean {
  try {
    for (let read = 0; read < MAC_STATE_READS; read++)
      if (!readLiveMacMember(target, deps.listMacProcessStates())) return false;
  } catch (error) {
    // degradation-audit: reported — without a state table the target counts as a survivor.
    deps.warn?.(`PI_SHELL_MAC_STATE_FAILED ${safeShellErrorTag(error)}`);
  }
  return true;
}

function readLiveMacMember(target: number, table: string): boolean {
  const lines = table.split('\n').filter((line) => line.trim());
  if (!lines.length) throw new Error('Empty process state table');
  let live = false;
  for (const line of lines) {
    const match = MAC_STATE_LINE.exec(line);
    if (!match) throw new Error('Unexpected process state line');
    const member =
      target < 0 ? Number(match[2]) === -target : Number(match[1]) === target;
    if (member && !match[3].startsWith('Z')) live = true;
  }
  return live;
}

function signalTarget(
  target: number,
  signal: NodeJS.Signals | 0,
  survivorId: number,
  deps: WorkerShellDeps,
): boolean {
  try {
    deps.kill(target, signal);
    return true;
  } catch (error) {
    // ESRCH means the process or group already exited.
    if ((error as NodeJS.ErrnoException).code === 'EPERM') {
      if (deps.platform === 'darwin' && !hasLiveMacMember(target, deps))
        return false;
      throw new WorkerShellSurvivorError(survivorId);
    }
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    return false;
  }
}

function captureStartTime(
  pid: number,
  rowStartTime: string | undefined,
  deps: WorkerShellDeps,
): string | undefined {
  return deps.platform === 'linux' ? deps.readProcStartTime(pid) : rowStartTime;
}

function findOwnedTargets(owner: number | string, deps: WorkerShellDeps) {
  const table = deps.listProcesses(deps.platform, deps.platform === 'darwin');
  const children = new Map<number, number[]>();
  const rows = new Map<number, ProcessRow>();
  for (const line of table.split('\n')) {
    const timed = LSTART_LINE.exec(line);
    const match = timed ?? PLAIN_LINE.exec(line);
    if (!match) continue;
    const pid = Number(match[1]),
      parent = Number(match[2]),
      group = Number(match[3]);
    rows.set(pid, {
      parent,
      group,
      session: match[4],
      startTime: timed ? match[5] : undefined,
      args: timed ? match[6] : match[5],
    });
    const siblings = children.get(parent);
    if (siblings) siblings.push(pid);
    else children.set(parent, [pid]);
  }
  const host = rows.get(deps.hostPid);
  const groups = new Map<number, TargetEvidence[]>();
  const pids = new Map<number, TargetEvidence>();
  const detachedTaggedPids: number[] = [];
  if (!host) return { groups, pids, detachedTaggedPids };

  const ancestors = new Set<number>([0, 1, deps.hostPid]);
  for (let cur = host.parent; cur > 1 && !ancestors.has(cur);) {
    ancestors.add(cur);
    const row = rows.get(cur);
    if (!row) break;
    cur = row.parent;
  }
  const protectedGroups = new Set<number>([0, 1, host.group]);
  const protectedSessions = new Set<string>(['0', host.session]);
  for (const ancestor of ancestors) {
    const row = rows.get(ancestor);
    if (!row) continue;
    protectedGroups.add(row.group);
    protectedSessions.add(row.session);
  }
  const worker = typeof owner === 'number' ? rows.get(owner) : undefined;
  if (worker) {
    protectedGroups.add(worker.group);
    protectedSessions.add(worker.session);
  }

  const recordedGroups = new Set<number>(deps.recordedGroups ?? []);
  const recordedSessions = new Set<string>(deps.recordedSessions ?? []);
  if (deps.ledgerPath) {
    const ledger = readShellLedger(deps.ledgerPath);
    for (const group of ledger.groups) recordedGroups.add(group);
    for (const session of ledger.sessions) recordedSessions.add(session);
  }
  for (const group of protectedGroups) recordedGroups.delete(group);
  for (const session of protectedSessions) recordedSessions.delete(session);

  const descendants = new Set<number>();
  const tagged = new Set<number>();
  const evidenceByPid = new Map<number, TargetEvidence>();
  const envCandidates = new Map<number, TargetEvidence>();
  if (typeof owner === 'number') descendants.add(owner);
  else {
    for (const [pid, row] of rows) {
      if (pid <= 1 || ancestors.has(pid)) continue;
      const cmdTag = /^\S+ -c : ptah-pi\/([\w/-]+);/.exec(row.args)?.[1];
      if (cmdTag && ownerMatches(cmdTag, owner)) {
        tagged.add(pid);
        evidenceByPid.set(pid, {
          pid,
          kind: 'cmd',
          startTime: captureStartTime(pid, row.startTime, deps),
        });
        continue;
      }
      let envEvidence: TargetEvidence | undefined;
      if (deps.platform === 'linux') {
        if (row.args.startsWith('[') && row.args.endsWith(']')) continue;
        const startBefore = deps.readProcStartTime(pid);
        const rawEnv = deps.readProcEnviron(pid);
        const startAfter = deps.readProcStartTime(pid);
        if (
          rawEnv &&
          startBefore === startAfter &&
          hasOwnerEnvInProc(rawEnv, owner)
        ) {
          envEvidence = {
            pid,
            kind: 'env',
            startTime: startAfter,
          };
        }
      } else if (
        deps.platform === 'darwin' &&
        hasOwnerEnvInArgs(row.args, owner)
      ) {
        envEvidence = {
          pid,
          kind: 'env',
          startTime: row.startTime,
        };
      }
      if (!envEvidence) continue;
      envCandidates.set(pid, envEvidence);
      // Conservative rule: env tag alone never selects a process; require a
      // session or process group created by one of this chat's command shells
      // (or verified parent/cmd link discovered below).
      if (recordedGroups.has(row.group) || recordedSessions.has(row.session)) {
        tagged.add(pid);
        evidenceByPid.set(pid, envEvidence);
      }
    }
  }

  for (const pid of tagged) {
    descendants.add(pid);
    const group = rows.get(pid)?.group;
    // Only follow a group leader when that PID still leads the same group.
    if (
      group &&
      !protectedGroups.has(group) &&
      !ancestors.has(group) &&
      rows.get(group)?.group === group
    )
      descendants.add(group);
  }

  const sessions = new Set<string>();
  for (const pid of descendants) {
    for (const child of children.get(pid) ?? []) {
      if (child > 1 && !ancestors.has(child) && child !== owner) {
        descendants.add(child);
        if (!evidenceByPid.has(child)) {
          const env = envCandidates.get(child);
          if (env) evidenceByPid.set(child, env);
        }
      }
    }
    const row = rows.get(pid);
    if (!row || pid === owner || ancestors.has(pid)) continue;
    const item = evidenceByPid.get(pid) ?? {
      pid,
      kind: 'tree' as const,
      startTime: captureStartTime(pid, row.startTime, deps),
    };
    if (!protectedGroups.has(row.group)) {
      const list = groups.get(row.group);
      if (list) list.push(item);
      else groups.set(row.group, [item]);
    } else {
      // Never signal a protected process group; target only the proven PID.
      pids.set(pid, item);
    }
    // A detached POSIX shell owns its session. Its orphaned grandchildren
    // can still belong to that session after their immediate parent exits.
    if (
      (row.group === pid || tagged.has(pid)) &&
      /[1-9a-f]/i.test(row.session) &&
      !protectedSessions.has(row.session) &&
      !sessions.has(row.session)
    ) {
      sessions.add(row.session);
      for (const [member, other] of rows) {
        if (
          other.session === row.session &&
          member > 1 &&
          !ancestors.has(member) &&
          member !== owner
        ) {
          descendants.add(member);
          if (!evidenceByPid.has(member)) {
            const env = envCandidates.get(member);
            if (env) evidenceByPid.set(member, env);
          }
        }
      }
    }
  }
  for (const pid of envCandidates.keys()) {
    if (descendants.has(pid) || pid === owner) continue;
    const row = rows.get(pid);
    if (!row) continue;
    if (deps.platform === 'linux') {
      const state = deps.readProcState?.(pid);
      if (state === 'Z' || state === 'X') continue;
    } else if (deps.platform === 'darwin') {
      if (!row.args.trim() || row.args.includes('<defunct>')) continue;
    }
    detachedTaggedPids.push(pid);
  }
  return { groups, pids, detachedTaggedPids };
}
