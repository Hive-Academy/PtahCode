import { routeSurfaceRequest } from '@ptah-extension/agent-sdk';
import {
  REMINDER_PHASES,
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
  if (!route) return `${heading} No roster available.`;
  const phases = REMINDER_PHASES.map(([id, kind]) => {
    const lane = route.phases.find((phase) => phase.phaseId === id)?.laneLabel;
    return `${id} ${kind}=${lane?.slice(0, 32) ?? 'unavailable'}`;
  });
  const mandatory = `${heading} Use this roster directly: pass route {routeId:"${route.routeId}", phaseId} to ptah_agent_spawn. Roster: ${phases.join('; ')}.`;
  const kept: string[] = [];
  let reminder = mandatory;
  for (const lane of route.lanes) {
    kept.push(lane.slice(0, 32));
    const remaining = route.lanes.length - kept.length;
    const tail = remaining ? ` +${remaining} more` : '';
    const candidate = `${mandatory} Lanes: ${kept.join(', ')}${tail}.`;
    if (candidate.length > ROUTING_REMINDER_MAX_LENGTH) break;
    reminder = candidate;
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
