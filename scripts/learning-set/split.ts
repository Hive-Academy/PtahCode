/** Held-out split by time and group (contract section 4). Pure. */
import type { LearningRow } from './build-rows';

export const HELDOUT_SHARE = 0.2;

export interface Split {
  readonly cutoff: number | null;
  readonly train: readonly LearningRow[];
  readonly heldout: readonly LearningRow[];
  /** Training rows whose CI result came at or after the cut-off. */
  readonly droppedLateLabels: number;
}

/** A group's time is its newest decision, so a group never spans the cut-off. */
export function splitRows(rows: readonly LearningRow[], storedCutoff?: number): Split {
  const newest = new Map<string, number>();
  for (const row of rows)
    newest.set(
      row.splitGroup,
      Math.max(newest.get(row.splitGroup) ?? 0, row.record.decided_at),
    );
  const times = [...newest.values()].sort((a, b) => b - a);
  const cutoff = storedCutoff ?? times[Math.ceil(times.length * HELDOUT_SHARE) - 1] ?? null;
  const late = (row: LearningRow): boolean =>
    cutoff !== null && (newest.get(row.splitGroup) ?? 0) >= cutoff;
  const before = rows.filter((row) => !late(row));
  const train = before.filter((row) => cutoff === null || row.labelledAt < cutoff);
  const split: Split = {
    cutoff,
    train,
    heldout: rows.filter(late),
    droppedLateLabels: before.length - train.length,
  };
  assertDisjoint(split);
  return split;
}

export class LeakError extends Error {}

/** Independent of how the split was made: compares the rows themselves. */
export function assertDisjoint(split: Pick<Split, 'train' | 'heldout'>): void {
  const keys: ReadonlyArray<readonly [string, (row: LearningRow) => string | null]> = [
    ['row hash', (row) => row.hash],
    ['pull request', (row) => row.record.group_id],
    ['task', (row) => row.record.task_group_id],
    ['split group', (row) => row.splitGroup],
  ];
  for (const [name, keyOf] of keys) {
    const inTrain = new Set(split.train.map(keyOf));
    if (split.heldout.some((row) => keyOf(row) !== null && inTrain.has(keyOf(row))))
      throw new LeakError(`Split leak: the same ${name} is in both parts`);
  }
}
