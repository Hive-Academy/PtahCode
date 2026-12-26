import {
  AgentCapacityError,
  AgentRoleError,
  CliCommandLineTooLongError,
  LaneModelBlockedError,
  LaneSpawnPolicyError,
} from '@ptah-extension/cli-agent-runtime';
import type { SpawnFailureCause } from '@ptah-extension/agent-sdk';
import type { Logger } from '@ptah-extension/vscode-core';
import { SpawnRouteRefusal } from './spawn-route-resolver';

export type NoteSpawnFailure = (
  callerSessionId: string,
  cause: SpawnFailureCause,
) => void;

/** Node's system error codes: `ENOENT`, `EACCES`, `E2BIG`, ... */
const SYSTEM_ERROR_CODE = /^E[A-Z0-9]+$/;

/**
 * `AgentProcessManager` throws plain errors when no CLI can start, so these
 * two message texts are the only sign of them.
 */
const NO_CLI_MESSAGE_START = 'No CLI agent available.';
const CLI_MISSING_MESSAGE_PART = ' CLI is not installed.';

/** Failures the agent can correct itself, or that end when a lane ends. */
function isCorrectable(failure: unknown): boolean {
  return (
    failure instanceof SpawnRouteRefusal ||
    failure instanceof AgentCapacityError ||
    failure instanceof LaneSpawnPolicyError ||
    failure instanceof AgentRoleError ||
    failure instanceof CliCommandLineTooLongError ||
    failure instanceof LaneModelBlockedError
  );
}

function isProcessStartFailure(failure: unknown): boolean {
  if (!(failure instanceof Error)) return false;
  const code = 'code' in failure ? failure.code : undefined;
  return (
    (typeof code === 'string' && SYSTEM_ERROR_CODE.test(code)) ||
    failure.message.startsWith(NO_CLI_MESSAGE_START) ||
    failure.message.includes(CLI_MISSING_MESSAGE_PART)
  );
}

/**
 * Why a failed spawn leaves the session without a lane, or `null` when the
 * failure is no reason to let the session edit by itself.
 */
export function spawnFailureCause(
  failure: unknown,
  refusedAtLimit: boolean,
): SpawnFailureCause | null {
  if (refusedAtLimit) return 'at-limit';
  if (failure instanceof SpawnRouteRefusal) {
    if (failure.refusal.code === 'ranking-unavailable') return 'no-ranked-lane';
    if (failure.refusal.code === 'unknown-lane') return 'unknown-lane';
  }
  if (isCorrectable(failure)) return null;
  return isProcessStartFailure(failure) ? 'process-start' : null;
}

/**
 * Report a failed spawn of a session. A lane caller reports nothing: the gate
 * covers the session, not its lanes. Never throws, so the tool answer stays
 * the spawn's own.
 */
export function reportSpawnFailure(
  failure: unknown,
  refusedAtLimit: boolean,
  context: {
    readonly callerAgentId: string | undefined;
    readonly callerSessionId: string | undefined;
    readonly note: NoteSpawnFailure | undefined;
    readonly logger: Pick<Logger, 'info' | 'warn'>;
  },
): void {
  const { callerAgentId, callerSessionId, note, logger } = context;
  if (callerAgentId !== undefined || !callerSessionId || !note) return;
  const cause = spawnFailureCause(failure, refusedAtLimit);
  if (cause === null) {
    if (!isCorrectable(failure)) {
      logger.info('[MCP] unclassified spawn failure', 'CodeExecutionMCP', {
        errorName: errorName(failure),
      });
    }
    return;
  }
  try {
    note(callerSessionId, cause);
  } catch (error: unknown) {
    // degradation-audit: reported - the spawn answer must not change.
    logger.warn('[MCP] spawn failure report failed', 'CodeExecutionMCP', {
      errorName: errorName(error),
    });
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
