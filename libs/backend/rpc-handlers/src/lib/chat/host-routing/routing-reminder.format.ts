import { routeSurfaceRequest } from '@ptah-extension/agent-sdk';
import {
  type ChosenEntry,
  type PreflightResult,
  type RankReminderInput,
  type RouteRef,
  type RuleClassification,
} from '@ptah-extension/lane-routing';

export const ROUTING_REMINDER_MAX_LENGTH = 600;

type GateReminderRow = {
  readonly phaseId: string;
  readonly kind: string;
} & (
  | { readonly status: 'unavailable' }
  | { readonly status: 'chosen'; readonly executor: Pick<ChosenEntry['executor'], 'kind' | 'id' | 'role' | 'phaseKind'> }
);

export function formatGateReminder(routeId: string, rows: readonly GateReminderRow[]): string {
  const heading = `Routing: Gate 0.1 route for the approved plan. Pass route {routeId:"${routeId}", phaseId} to ptah_agent_spawn.`;
  const kept: string[] = [];
  let reminder = rows.length ? `${heading} +${rows.length} more` : heading;
  for (const [index, row] of rows.entries()) {
    let label = 'unavailable';
    if (row.status === 'chosen') {
      const executor = row.executor;
      switch (executor.kind) {
        case 'lane': label = executor.id.slice(0, 32); break;
        case 'subagent': label = `subagent:${executor.role ?? executor.phaseKind}`; break;
        case 'child-session': label = 'child-session'; break;
      }
    }
    kept.push(`${row.phaseId} ${row.kind}=${label}`);
    const remaining = rows.length - index - 1;
    const tail = remaining ? ` +${remaining} more` : '';
    const candidate = `${heading} Roster: ${kept.join('; ')}${tail}`;
    if (candidate.length > ROUTING_REMINDER_MAX_LENGTH) break;
    reminder = candidate;
  }
  return reminder;
}
export const ROUTING_NUDGE_TEXT =
  'Routing: the engineering scope does not look settled yet. Confirm the goal and boundaries with the user before planning.';

export interface ReminderLabel<T extends string = string> {
  readonly value: T;
  readonly source: 'model' | 'rules';
  readonly confidence: number | null;
}

export interface ReminderLabels {
  readonly taskType: ReminderLabel<RankReminderInput['taskType']>;
  readonly depth: ReminderLabel<RankReminderInput['depth']>;
}

function label<T extends string>(
  answer: { value: T | null; source: string; confidence: number | null } | undefined,
  fallback: T | null,
): ReminderLabel<T> | null {
  if (answer?.source === 'model' && answer.value !== null) {
    return { value: answer.value, source: 'model', confidence: answer.confidence };
  }
  return fallback === null ? null : { value: fallback, source: 'rules', confidence: null };
}

export function reminderLabels(result: PreflightResult | null, rules: RuleClassification): ReminderLabels | null {
  const taskType = label(result?.taskType, rules.taskType);
  const depth = label(result?.depth, rules.depth);
  return taskType && depth ? { taskType, depth } : null;
}

function answerText(answer: ReminderLabel): string {
  const confidence = answer.confidence === null ? '' : `, ${answer.confidence.toFixed(2)}`;
  return `${answer.value} (${answer.source}${confidence})`;
}

export function formatRoutingReminder(labels: ReminderLabels, route: RouteRef | null): string {
  const heading = `Routing: taskType=${answerText(labels.taskType)}; depth=${answerText(labels.depth)}.`;
  if (!route || route.phases.length === 0) {
    return `${heading} Call ptah_route_decide with real phases before spawning lanes.`;
  }
  const intro = `${heading} Use this roster directly: pass route {routeId:"${route.routeId}", phaseId} to ptah_agent_spawn.`;
  const omitTail = (remaining: number) =>
    remaining > 0 ? ` +${remaining} more (call ptah_route_decide for omitted phases)` : '';
  const keptPhases: string[] = [];
  let rosterText = ` Roster:${omitTail(route.phases.length)}.`;
  for (const [index, phase] of route.phases.entries()) {
    const entry = `${phase.phaseId} ${phase.kind}=${phase.laneLabel ?? 'unavailable'}`;
    const nextKept = [...keptPhases, entry];
    const remaining = route.phases.length - index - 1;
    const candidateRoster = ` Roster: ${nextKept.join('; ')}${omitTail(remaining)}.`;
    if (`${intro}${candidateRoster}`.length > ROUTING_REMINDER_MAX_LENGTH) break;
    keptPhases.push(entry);
    rosterText = candidateRoster;
  }
  let reminder = `${intro}${rosterText}`;
  if (keptPhases.length === route.phases.length && route.lanes.length > 0) {
    const keptLanes: string[] = [];
    for (const lane of route.lanes) {
      const nextLanes = [...keptLanes, lane];
      const remaining = route.lanes.length - nextLanes.length;
      const tail = remaining ? ` +${remaining} more` : '';
      const candidate = `${reminder} Lanes: ${nextLanes.join(', ')}${tail}.`;
      if (candidate.length > ROUTING_REMINDER_MAX_LENGTH) break;
      keptLanes.push(lane);
    }
    if (keptLanes.length > 0) {
      const remaining = route.lanes.length - keptLanes.length;
      const tail = remaining ? ` +${remaining} more` : '';
      reminder = `${reminder} Lanes: ${keptLanes.join(', ')}${tail}.`;
    }
  }
  return reminder;
}

/**
 * Current-turn surface reminder for a user prompt. Separate from
 * {@link formatRoutingReminder}, which is the next-turn lane reminder and
 * does not choose a display skill. `skillLookup` is false for a host that
 * must not be told to open a skill file. Compact prompts return null.
 */
export function formatSurfaceRouteReminder(
  prompt: string,
  skillLookup: boolean,
): string | null {
  const route = routeSurfaceRequest(prompt, { skillLookup });
  return route.kind === 'report' ? route.guidance : null;
}
