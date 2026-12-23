import { execFileSync } from 'node:child_process';

export function stopWorkerShells(workerPid: number) {
  // Pi launches each POSIX shell as a detached process-group leader.
  const table = execFileSync('/bin/ps', ['-A', '-o', 'pid=,ppid=,pgid='], {
    encoding: 'utf8',
    timeout: 500,
    killSignal: 'SIGKILL',
    windowsHide: true,
  });
  const rows = table
    .trim()
    .split('\n')
    .map((row) => row.trim().split(/\s+/).map(Number));
  const appGroup = rows.find(([pid]) => pid === process.pid)?.[2];
  if (!appGroup || !rows.some(([pid]) => pid === workerPid)) return;
  const children = new Map<number, number[]>();
  for (const [pid, parent] of rows) {
    const siblings = children.get(parent);
    if (siblings) siblings.push(pid);
    else children.set(parent, [pid]);
  }
  const descendants = new Set([workerPid]);
  for (const parent of descendants) {
    for (const pid of children.get(parent) ?? []) descendants.add(pid);
  }
  // A group belongs to the worker when its listed leader does, also when the
  // leader has just exited: its ID stays in use while the table lists it. The
  // members can have another parent: `(server &)` leaves the server without
  // its subshell.
  // A command can lead a group of its own, as `timeout` does.
  for (const [pid, , group] of rows) {
    if (
      pid !== group ||
      pid === workerPid ||
      !descendants.has(pid) ||
      !Number.isSafeInteger(pid) ||
      pid <= 1 ||
      group === appGroup
    )
      continue;
    // The stop keeps `a; b` from starting `b` when only `a` is gone.
    for (const signal of ['SIGSTOP', 'SIGKILL'] as const) {
      try {
        process.kill(-group, signal);
      } catch {
        // A shell can exit between enumeration and signalling.
      }
    }
  }
}
