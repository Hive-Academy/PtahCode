/** Held-out split by time and group (contract section 4). Pure. */
import type { LearningRow } from './build-rows';

export const HELDOUT_SHARE = 0.2;

export interface SplitItem {
  readonly splitGroup: string;
  /** Newest start of any run in the group, also of a dropped one. */
  readonly groupTime: number;
  /** Newest CI completion in the group, also of a dropped pull request. */
  readonly groupLastCi: number;
  /** An earlier build held out a part of this group. It stays held out. */
  readonly reserved: boolean;
}

export interface Split<T> {
  readonly cutoff: number | null;
  readonly train: T[];
  readonly heldout: T[];
  readonly lateGroups: number;
  readonly lateRows: number;
}

/** All rows of a group share its facts, so a group never spans the cut-off. */
export function splitByTime<T extends SplitItem>(
  items: readonly T[],
  storedCutoff?: number,
): Split<T> {
  const times = [...new Map(items.map((item) => [item.splitGroup, item.groupTime])).values()].sort(
    (a, b) => b - a,
  );
  const cutoff = storedCutoff ?? times[Math.ceil(times.length * HELDOUT_SHARE) - 1] ?? null;
  const isHeldout = (item: T): boolean =>
    item.reserved || (cutoff !== null && item.groupTime >= cutoff);
  const before = items.filter((item) => !isHeldout(item));
  // One late result drops its whole group: the group's work was still open.
  const late = before.filter((item) => cutoff !== null && item.groupLastCi >= cutoff);
  return {
    cutoff,
    train: before.filter((item) => !late.includes(item)),
    heldout: items.filter(isHeldout),
    lateGroups: new Set(late.map((item) => item.splitGroup)).size,
    lateRows: late.length,
  };
}

export class LeakError extends Error {}

/** Independent of how the split was made: compares the rows themselves. */
export function assertDisjoint(parts: {
  readonly train: readonly LearningRow[];
  readonly heldout: readonly LearningRow[];
}): void {
  const keys: ReadonlyArray<readonly [string, (row: LearningRow) => string | null]> = [
    ['row hash', (row) => row.hash],
    ['pull request', (row) => row.record.group_id],
    ['task', (row) => row.record.task_group_id],
    ['split group', (row) => row.splitGroup],
  ];
  for (const [name, keyOf] of keys) {
    const inTrain = new Set(parts.train.map(keyOf));
    if (parts.heldout.some((row) => keyOf(row) !== null && inTrain.has(keyOf(row))))
      throw new LeakError(`Split leak: the same ${name} is in both parts`);
  }
}
