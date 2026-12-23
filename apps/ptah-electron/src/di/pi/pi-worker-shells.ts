import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  mkdtempSync,
  openSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import type { BashOperations } from '@earendil-works/pi-coding-agent';

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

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
            stopWorkerShells(tag);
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
        const script = `${marker}
exec 3<>${quote(fifo)} || exit 1
(/bin/sh -c ${reader} </dev/null >/dev/null 2>&1 &)
[ -p ${quote(fifo)} ] || exit 1
exec 3>&-
exec "\${BASH:-/bin/sh}" -c ${quote(command)}`;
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

/** A worker PID selects its descendants for forced shutdown. An ownership tag
 * also identifies the detached command after its worker has died. */
export function stopWorkerShells(owner: number | string) {
  const stopped = new Set<number>();
  try {
    // Once the known groups are stopped, enumerate again to catch a child
    // that formed its group between the snapshot and SIGSTOP.
    for (;;) {
      const fresh = ownedGroups(owner).filter((group) => !stopped.has(group));
      if (!fresh.length) break;
      for (const group of fresh) {
        signalGroup(group, 'SIGSTOP');
        stopped.add(group);
      }
    }
  } finally {
    for (const group of stopped) signalGroup(group, 'SIGKILL');
  }
}

function signalGroup(group: number, signal: NodeJS.Signals) {
  try {
    process.kill(-group, signal);
  } catch (error) {
    // ESRCH means the group already exited.
    if ((error as NodeJS.ErrnoException).code === 'EPERM')
      throw new WorkerShellSurvivorError(group);
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
}

function ownedGroups(owner: number | string): number[] {
  const table = execFileSync(
    '/bin/ps',
    [
      process.platform === 'darwin' ? '-Aww' : '-A',
      '-o',
      'pid=,ppid=,pgid=,sess=,args=',
    ],
    {
      encoding: 'utf8',
      // Only the fixed command prefix is needed. Bound the width of each row.
      env: { COLUMNS: '256', LC_ALL: 'C' },
      timeout: 1000,
      maxBuffer: 16 * 1024 * 1024,
      killSignal: 'SIGKILL',
      windowsHide: true,
    },
  );
  const children = new Map<number, number[]>();
  const rows = new Map<number, { group: number; session: string }>();
  const descendants = new Set<number>();
  const tagged = new Set<number>();
  if (typeof owner === 'number') descendants.add(owner);
  for (const line of table.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]),
      parent = Number(match[2]),
      group = Number(match[3]);
    rows.set(pid, { group, session: match[4] });
    const siblings = children.get(parent);
    if (siblings) siblings.push(pid);
    else children.set(parent, [pid]);
    if (typeof owner === 'string') {
      const tag = /^\S+ -c : ptah-pi\/([\w/-]+);/.exec(match[5])?.[1];
      if (tag === owner || tag?.startsWith(owner + '/')) {
        tagged.add(pid);
      }
    }
  }
  const host = rows.get(process.pid);
  if (!host) return [];
  for (const pid of tagged) {
    const group = rows.get(pid)?.group;
    if (group && group !== host.group) {
      descendants.add(pid);
      descendants.add(group);
    }
  }
  const worker = typeof owner === 'number' ? rows.get(owner) : undefined;
  const groups = new Set<number>();
  const sessions = new Set<string>();
  for (const pid of descendants) {
    for (const child of children.get(pid) ?? []) descendants.add(child);
    const row = rows.get(pid);
    if (!row || pid === owner) continue;
    groups.add(row.group);
    // A detached POSIX shell owns its session. Its orphaned grandchildren
    // can still belong to that session after their immediate parent exits.
    if (
      (row.group === pid || tagged.has(pid)) &&
      /[1-9a-f]/i.test(row.session) &&
      row.session !== host.session &&
      row.session !== worker?.session &&
      !sessions.has(row.session)
    ) {
      sessions.add(row.session);
      for (const [member, other] of rows) {
        if (other.session === row.session) descendants.add(member);
      }
    }
  }
  return [...groups].filter(
    (group) => group > 1 && group !== host.group && group !== worker?.group,
  );
}
