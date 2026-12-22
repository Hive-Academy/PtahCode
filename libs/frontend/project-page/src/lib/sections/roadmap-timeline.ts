import {
  filterRoadmapByPath,
  isCostlyDecision,
  selectBuildPath,
  type ProjectRoadmapItem,
} from '@ptah-extension/shared';
import type { ProjectView } from '../state/apply-outbox';
import { pathOptions, plainTitle, removedPartIds } from './section-labels';
import { isWaitingOnUser } from './waiting-on-user';

export interface TimelineRow {
  item: ProjectRoadmapItem;
  /** Whole weeks for the bar; null when the file has only the text. */
  startWeek: number | null;
  endWeek: number | null;
  /** The step belongs to an optional feature that is off. */
  optional: boolean;
  /** "only on A, B" when the step fits some paths and not all. */
  pathOnly: string | null;
  /** Titles of the open decisions this step waits for. */
  waitingFor: string[];
  /** A waiting decision is costly, so the step also waits for the user's confirmation. */
  waitsForCostly: boolean;
}

export interface Timeline {
  rows: TimelineRow[];
  /** Length of the week axis. */
  weeks: number;
  /** At least one row has a bar. */
  hasBars: boolean;
  deadlineWeeks: number | null;
  deadlineLabel: string | null;
  /** One sentence about the optional features, when there are some. */
  optionalSummary: string | null;
  /** Said while the build path is still open and some steps fit only one path. */
  pathNote: string | null;
}

const MIN_WEEKS = 4;

/**
 * Rows for the plan by week. Steps for another build path than the chosen one
 * are filtered by `filterRoadmapByPath`; steps of a removed part are hidden;
 * steps of an optional feature stay, marked optional while the feature is off.
 */
export function buildTimeline(view: ProjectView): Timeline {
  const { state } = view;
  const removed = removedPartIds(view);
  const waiting = new Map(
    view.decisions
      .filter(isWaitingOnUser)
      .map((d) => [d.decision.id, d.decision] as const),
  );
  const offFeatureItems = new Set(
    (state.features ?? [])
      .filter((f) => !f.included)
      .flatMap((f) => f.roadmapItemIds),
  );
  const options = pathOptions(state);
  const chosen = selectBuildPath(state);

  const rows = filterRoadmapByPath(state)
    .filter((item) => !item.dependsOnParts.some((id) => removed.has(id)))
    .map((item): TimelineRow => {
      const pending = item.dependsOnDecisions.flatMap((id) => {
        const decision = waiting.get(id);
        return decision ? [decision] : [];
      });
      const only =
        item.paths !== undefined && item.paths.length < options.length
          ? options
              .filter((o) => item.paths?.includes(o.id))
              .map((o) => o.label)
              .join(', ')
          : null;
      return {
        item,
        startWeek: item.startWeek ?? null,
        endWeek: item.endWeek ?? null,
        optional: offFeatureItems.has(item.id),
        pathOnly: only ? `only on ${only}` : null,
        waitingFor: pending.map((d) => plainTitle(d.title)),
        waitsForCostly: pending.some((d) => isCostlyDecision(d)),
      };
    });

  const deadlineWeeks = state.deadline?.weeks ?? null;
  const ends = rows.flatMap((r) => (r.endWeek !== null ? [r.endWeek] : []));
  const weeks = Math.max(MIN_WEEKS, deadlineWeeks ?? 0, ...ends);

  const optionalEnds = rows
    .filter((r) => r.optional && r.endWeek !== null)
    .map((r) => r.endWeek as number);
  const optionalCount = (state.features ?? []).filter((f) => !f.included).length;
  let optionalSummary: string | null = null;
  if (optionalCount > 0 && optionalEnds.length > 0) {
    const end = Math.max(...optionalEnds);
    const all = optionalCount === 1 ? 'the optional feature is' : `all ${optionalCount} optional features are`;
    if (deadlineWeeks !== null && end > deadlineWeeks) {
      const late = end - deadlineWeeks;
      optionalSummary = `If ${all} turned on, the plan ends in week ${end}, ${late} ${late === 1 ? 'week' : 'weeks'} past the deadline (estimate).`;
    } else {
      optionalSummary = `If ${all} turned on, the plan ends in week ${end} (estimate).`;
    }
  }

  return {
    rows,
    weeks,
    hasBars: rows.some((r) => r.startWeek !== null && r.endWeek !== null),
    deadlineWeeks,
    deadlineLabel:
      deadlineWeeks === null ? null : `Deadline: week ${deadlineWeeks} (estimate)`,
    optionalSummary,
    pathNote:
      chosen === null && rows.some((r) => r.item.paths !== undefined)
        ? 'Depends on how you build it. Steps for one option only show until you choose.'
        : null,
  };
}
