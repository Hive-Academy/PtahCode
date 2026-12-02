import type { ReviewRun, StageRecord } from '@ptah-extension/review-contracts';

export type AttemptDuration =
  | { kind: 'known' | 'elapsed'; durationMs: number }
  | { kind: 'unknown'; durationMs: null };
export type LensOutcome = 'succeeded' | 'partial' | 'failed' | 'inProgress';
export type LensOutcomeCounts = Record<LensOutcome, number>;
export interface LensDonutSegment { outcome: LensOutcome; label: string; value: number }
export interface LensDurationRow {
  label: string; durationMs: number | null; max: number | null; valueText: string; running: boolean;
}

/** `now` is supplied by the caller so this calculation remains deterministic. */
export function attemptDuration(run: ReviewRun, now: number): AttemptDuration {
  const start = run.startedAt ? Date.parse(run.startedAt) : NaN;
  const end = run.status === 'running' ? now : run.completedAt ? Date.parse(run.completedAt) : NaN;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return { kind: 'unknown', durationMs: null };
  return { kind: run.status === 'running' ? 'elapsed' : 'known', durationMs: end - start };
}

export function lensStages(run: ReviewRun): StageRecord[] {
  return (run.stages ?? []).filter(stage => stage.name === 'lenses' && !!stage.scope);
}

export function lensCount(run: ReviewRun): { completed: number; total: number } | null {
  const lenses = lensStages(run);
  if (!lenses.length || (run.stages?.length ?? 0) >= 16) return null;
  return { completed: lenses.filter(stage => stage.status === 'succeeded').length, total: lenses.length };
}

export function lensOutcomeCounts(run: ReviewRun): LensOutcomeCounts {
  const counts: LensOutcomeCounts = { succeeded: 0, partial: 0, failed: 0, inProgress: 0 };
  for (const lens of lensStages(run)) {
    if (lens.status === 'succeeded') counts.succeeded++;
    else if (lens.status === 'failed') counts.failed++;
    else if (lens.status === 'running' || lens.status === 'queued') counts.inProgress++;
    else counts.partial++;
  }
  return counts;
}

export function lensDonutSegments(run: ReviewRun): LensDonutSegment[] {
  const counts = lensOutcomeCounts(run);
  const labels: Record<LensOutcome, string> = { succeeded: 'Succeeded', partial: 'Partial or interrupted', failed: 'Failed', inProgress: 'In progress' };
  return (Object.keys(labels) as LensOutcome[]).filter(key => counts[key] > 0)
    .map(outcome => ({ outcome, label: labels[outcome], value: counts[outcome] }));
}

export function lensDurationRows(run: ReviewRun): LensDurationRow[] {
  const lenses = lensStages(run);
  const durations = lenses.map(lens => lens.durationMs).filter((value): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0);
  const max = durations.length ? Math.max(...durations) : null;
  return lenses.map(lens => {
    const durationMs = typeof lens.durationMs === 'number' && Number.isFinite(lens.durationMs) && lens.durationMs >= 0 ? lens.durationMs : null;
    return { label: lens.scope ?? '', durationMs, max, valueText: durationMs === null ? 'unknown' : `${Math.round(durationMs / 1000)} seconds`, running: lens.status === 'running' };
  });
}
