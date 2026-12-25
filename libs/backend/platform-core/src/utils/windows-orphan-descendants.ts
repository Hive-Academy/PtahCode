import { z } from 'zod';

const processRow = z.object({
  ProcessId: z.number(),
  ParentProcessId: z.number(),
  CreationDate: z.string().nullable(),
});
const rows = z.union([processRow, z.array(processRow)]);
const QUERY_TIMEOUT_MS = 3_000;
export const ROOT_TIME_TOLERANCE_MS = 1_000;

export type ProcessRow = z.infer<typeof processRow>;
export type ProcessQuery = () => Promise<ProcessRow[]>;

/** A bounded CIM query. The command and timeout are explicit for test injection. */
export async function queryWindowsProcesses(
  run: (file: string, args: string[], timeoutMs: number) => Promise<string>,
): Promise<ProcessRow[]> {
  const script =
    'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CreationDate | ConvertTo-Json -Compress';
  const systemRoot = process.env['SystemRoot'] ?? process.env['windir'];
  const executable = systemRoot
    ? String.raw`${systemRoot}\System32\WindowsPowerShell\v1.0\powershell.exe`
    : 'powershell.exe';
  const output = await run(
    executable,
    ['-NoProfile', '-NonInteractive', '-Command', script],
    QUERY_TIMEOUT_MS,
  );
  if (!output.trim()) return [];
  const parsed = rows.parse(JSON.parse(output));
  return Array.isArray(parsed) ? parsed : [parsed];
}

function creationTime(value: string | null): number | undefined {
  if (value === null) return undefined;
  const epoch = /^\/Date\((-?\d+)(?:[+-]\d{4})?\)\/$/.exec(value);
  const parsed = epoch ? Number(epoch[1]) : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

interface TimedRow {
  pid: number;
  parentPid: number;
  createdAtMs: number;
}

interface FailedKill {
  row: TimedRow;
  error: unknown;
}

function timedRows(live: readonly ProcessRow[]): TimedRow[] {
  return live.flatMap((row) => {
    const createdAtMs = creationTime(row.CreationDate);
    return createdAtMs === undefined
      ? []
      : [
          {
            pid: row.ProcessId,
            parentPid: row.ParentProcessId,
            createdAtMs,
          },
        ];
  });
}

/** Windows keeps the parent PID of an orphan, so the identity stays comparable. */
function isSame(a: TimedRow, b: TimedRow): boolean {
  return (
    a.pid === b.pid &&
    a.parentPid === b.parentPid &&
    a.createdAtMs === b.createdAtMs
  );
}

function isLive(row: TimedRow, live: readonly ProcessRow[]): boolean {
  return timedRows(live).some((item) => isSame(item, row));
}

function isReused(row: TimedRow, live: readonly ProcessRow[]): boolean {
  return live.some((item) => item.ProcessId === row.pid) && !isLive(row, live);
}

/** The first rows and their descendants, each parent before its children. */
function withDescendants(first: TimedRow[], timed: TimedRow[]): TimedRow[] {
  const selected = new Map<number, TimedRow>();
  let frontier = first;
  while (frontier.length > 0) {
    for (const row of frontier) selected.set(row.pid, row);
    frontier = timed.filter((row) => {
      const parent = selected.get(row.parentPid);
      return (
        parent !== undefined &&
        !selected.has(row.pid) &&
        row.createdAtMs >= parent.createdAtMs
      );
    });
  }
  return [...selected.values()];
}

export class WindowsOrphanSurvivorError extends Error {
  constructor(readonly pid: number) {
    super(`Windows orphan process ${pid} survived cleanup`);
  }
}

/** Finds live descendants of a root that exited within the supplied clock window.
 * A snapshot cannot link a grandchild once its intermediate parent has exited.
 */
export class WindowsOrphanDescendants {
  constructor(
    private readonly rootPid: number,
    private readonly rootStartedAtMs: number,
    private readonly rootExitedAtMs: number,
    private readonly query: ProcessQuery,
    private readonly kill: (pid: number) => Promise<void>,
    private readonly onError: (error: Error) => void,
    private readonly now: () => number = Date.now,
  ) {}

  async stop(): Promise<void> {
    const live = await this.snapshot();
    if (live === undefined) return;

    const timed = this.candidates(live);
    const selected = withDescendants(
      timed.filter(
        (row) =>
          row.parentPid === this.rootPid &&
          // Allow clock rounding at start; after exit, a reused root PID is unsafe.
          row.createdAtMs >= this.rootStartedAtMs - ROOT_TIME_TOLERANCE_MS &&
          row.createdAtMs <= this.rootExitedAtMs,
      ),
      timed,
    );
    if (selected.length === 0) return;
    const current = await this.snapshot();
    if (current === undefined) return;

    // The last moment at which each selected process can have made a child.
    const endedAtMs = new Map<TimedRow, number>();
    const checkedAtMs = this.now();
    for (const row of selected)
      if (!isLive(row, current) && !isReused(row, current))
        endedAtMs.set(row, checkedAtMs);
    // A race remains between this query and taskkill; a Windows job object is the complete fix.
    const failed = await this.killEach(
      selected.filter((row) => isLive(row, current)),
      endedAtMs,
    );

    const swept = await this.snapshot();
    this.reportFailedKills(failed, swept);
    if (swept === undefined) return;
    const sweptAtMs = this.now();
    // A process whose kill failed could make children until this snapshot.
    for (const { row } of failed) endedAtMs.set(row, sweptAtMs);
    const late = this.createdDuringCleanup(selected, endedAtMs, swept);
    const failedLate = await this.killEach(late);
    if (failedLate.length > 0)
      this.reportFailedKills(failedLate, await this.snapshot());
  }

  private candidates(live: readonly ProcessRow[]): TimedRow[] {
    return timedRows(live).filter((row) => row.pid !== this.rootPid);
  }

  /** New children of the selected processes, with their descendants. A process
   * that took over the PID of a selected parent keeps its own children. */
  private createdDuringCleanup(
    selected: readonly TimedRow[],
    endedAtMs: ReadonlyMap<TimedRow, number>,
    live: readonly ProcessRow[],
  ): TimedRow[] {
    const unseen = this.candidates(live).filter(
      (row) => !selected.some((known) => isSame(known, row)),
    );
    const parents = selected.filter((row) => !isReused(row, live));
    return withDescendants(
      unseen.filter((row) =>
        parents.some((parent) => {
          const endedAt = endedAtMs.get(parent);
          return (
            endedAt !== undefined &&
            row.parentPid === parent.pid &&
            row.createdAtMs >= parent.createdAtMs &&
            row.createdAtMs <= endedAt
          );
        }),
      ),
      unseen,
    );
  }

  /** Parents go first: a shell whose child died would run its next command. */
  private async killEach(
    rows: readonly TimedRow[],
    endedAtMs?: Map<TimedRow, number>,
  ): Promise<FailedKill[]> {
    const failed: FailedKill[] = [];
    for (const row of rows) {
      try {
        await this.kill(row.pid);
      } catch (error: unknown) {
        // degradation-audit: reported — reportFailedKills reports it unless the process is gone.
        failed.push({ row, error });
      }
      endedAtMs?.set(row, this.now());
    }
    return failed;
  }

  /** The tree kill of a parent can make the kill of its child fail. Only a
   * process that still runs, or that cannot be checked, is a failure. */
  private reportFailedKills(
    failed: readonly FailedKill[],
    live: readonly ProcessRow[] | undefined,
  ): void {
    for (const { row, error } of failed) {
      if (live === undefined) this.report(error);
      else if (isLive(row, live)) {
        this.report(error);
        this.report(new WindowsOrphanSurvivorError(row.pid));
      }
    }
  }

  /** One query. A failure is reported and gives no rows, so no process is selected. */
  private snapshot(): Promise<ProcessRow[] | undefined> {
    return this.query().catch((error: unknown) => {
      // degradation-audit: reported — a failed query is logged and cannot safely select processes.
      this.report(error);
      return undefined;
    });
  }

  private report(error: unknown): void {
    this.onError(error instanceof Error ? error : new Error(String(error)));
  }
}
