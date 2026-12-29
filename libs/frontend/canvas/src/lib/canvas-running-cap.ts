import type {
  MonitoredAgent,
  SubagentRecord,
} from '@ptah-extension/chat-streaming';
import { isLiveAgentStatus } from '@ptah-extension/shared';

/** The `canvas.maxRunningSessions` advanced setting (`~/.ptah/settings.json`). */
export const RUNNING_CAP_SETTING_KEY = 'canvas.maxRunningSessions';
/** Used when the setting is unset, unreadable or invalid. */
export const DEFAULT_MAX_RUNNING_SESSIONS = 15;
/** The largest value the setting accepts; mirrors its shared descriptor. */
export const MAX_RUNNING_SESSIONS_LIMIT = 50;

/**
 * Turn a stored setting value into a running limit. A whole number from 0 to
 * 50 is kept (0 means no limit); anything else falls back to the default.
 */
export function normalizeRunningLimit(value: unknown): number {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_RUNNING_SESSIONS_LIMIT
    ? value
    : DEFAULT_MAX_RUNNING_SESSIONS;
}

/** True when `count` running sessions fill `limit`; a limit of 0 never does. */
export function isRunningLimitReached(count: number, limit: number): boolean {
  return limit > 0 && count >= limit;
}

/** Shown for a start that arrives before the first read of the limit ends. */
export const RUNNING_LIMIT_PENDING_MESSAGE =
  'Checking the session limit. Try again in a moment.';

/**
 * The message for a refused start. `running` is the real count of running
 * sessions: it can be above the limit when the limit was lowered while
 * sessions run. Below the limit the text uses the limit.
 */
export function runningCapMessage(limit: number, running = limit): string {
  const count = Math.max(running, limit);
  if (count > limit) {
    return `${count} sessions are running and the limit is ${limit}. Wait for sessions to finish to start another.`;
  }
  return limit === 1
    ? '1 session is running. Wait for it to finish to start another.'
    : `${limit} sessions are running. Wait for one to finish to start another.`;
}

/** The rail footer count: "3 / 15 running", or "3 running" with no limit. */
export function runningCountLabel(count: number, limit: number): string {
  return limit > 0 ? `${count} / ${limit} running` : `${count} running`;
}

const TERMINAL_SUBAGENT_STATUSES: readonly SubagentRecord['status'][] = [
  'completed',
  'failed',
  'killed',
  'stopped',
];

/**
 * Count distinct canvas tile sessions with a turn or agent still active.
 *
 * Ownership is strict: an agent whose parent session is not resolved yet
 * counts for no session. `agentVisibleInSession` would count it for every
 * session and could block the cap for no reason.
 */
export function countRunningSessions(
  tabs: readonly { id: string; claudeSessionId: string | null }[],
  isTabTurnInFlight: (key: string) => boolean,
  agents: readonly MonitoredAgent[],
  subagents: readonly SubagentRecord[],
): number {
  return runningSessionKeys(tabs, isTabTurnInFlight, agents, subagents).size;
}

/** Session keys counted by the running cap, shared with the send guard. */
export function runningSessionKeys(
  tabs: readonly { id: string; claudeSessionId: string | null }[],
  isTabTurnInFlight: (key: string) => boolean,
  agents: readonly MonitoredAgent[],
  subagents: readonly SubagentRecord[],
): ReadonlySet<string> {
  const running = new Set<string>();
  const sessions = new Map(
    tabs.map((tab) => [tab.claudeSessionId ?? tab.id, tab.claudeSessionId]),
  );
  for (const [key, sessionId] of sessions) {
    if (
      isTabTurnInFlight(key) ||
      agents.some(
        (agent) =>
          sessionId !== null &&
          isLiveAgentStatus(agent.status) &&
          agent.parentSessionId === sessionId,
      ) ||
      subagents.some(
        (agent) =>
          sessionId !== null &&
          !TERMINAL_SUBAGENT_STATUSES.includes(agent.status) &&
          agent.parentSessionId === sessionId,
      )
    ) {
      running.add(key);
    }
  }
  return running;
}
