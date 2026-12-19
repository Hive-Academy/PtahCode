/** Held-out split by time and group (contract section 4). Pure. */
import type { LearningRow } from './build-rows';

export const HELDOUT_SHARE = 0.2;

export interface SplitItem {
  readonly splitGroup: string;
  readonly decidedAt: number;
  /** When the CI result became known. */
  readonly labelledAt: number;
}

export interface Split<T> {
  readonly cutoff: number | null;
  readonly train: T[];
  readonly heldout: T[];
  readonly lateGroups: number;
  readonly lateRows: number;
}

/** A group's time is its newest decision, so a group never spans the cut-off. */
export function splitByTime<T extends SplitItem>(items: readonly T[], storedCutoff?: number): Split<T> {
  const newest = new Map<string, number>();
  for (const { splitGroup, decidedAt } of items)
    newest.set(splitGroup, Math.max(newest.get(splitGroup) ?? 0, decidedAt));
  const times = [...newest.values()].sort((a, b) => b - a);
  const cutoff = storedCutoff ?? times[Math.ceil(times.length * HELDOUT_SHARE) - 1] ?? null;
  const isHeldout = ({ splitGroup }: T): boolean =>
    cutoff !== null && (newest.get(splitGroup) ?? 0) >= cutoff;
  const before = items.filter((item) => !isHeldout(item));
  // One late result drops its whole group: the group's work was still open.
  const late = new Set(
    before.filter((item) => cutoff !== null && item.labelledAt >= cutoff).map((item) => item.splitGroup),
  );
  const train = before.filter((item) => !late.has(item.splitGroup));
  return {
    cutoff,
    train,
    heldout: items.filter(isHeldout),
    lateGroups: late.size,
    lateRows: before.length - train.length,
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
