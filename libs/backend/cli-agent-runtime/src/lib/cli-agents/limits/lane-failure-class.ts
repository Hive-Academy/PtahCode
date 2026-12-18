import {
  LANE_USER_STOP_CLASS,
  type AgentStatus,
  type LaneCompletionVerdict,
  type LaneFailureClass,
} from '@ptah-extension/shared';

export const PROVIDER_CONNECTION_REFUSED_SEGMENT = 'API Error: Connection refused';

export const PROVIDER_CONNECTION_REFUSED_ERROR =
  /^API Error:[ \t]{1,8}(?:Connection refused(?:[ \t]{1,8}—[ \t]{1,8}a firewall or proxy may be blocking it)?(?:[ \t]{1,8}\(ECONNREFUSED\))?|ECONNREFUSED)[.!]?[ \t]{0,8}\r?$/i;

export interface LaneFailureClassInput {
  readonly verdict: LaneCompletionVerdict;
  readonly failureKind?: string | null;
  readonly status: AgentStatus;
  readonly authMatched: boolean;
  /** API rate-limit wording matched this turn's bounded output; not quota. */
  readonly rateLimited?: boolean;
  readonly infrastructureMatched?: boolean;
}

/**
 * Fixed precedence: successful evidence, a caller stop, quota, rate limit,
 * timeout, auth, infrastructure, crash, output. A caller stop (`stopped` verdict) is
 * `user-stop`, which routing statistics leave out.
 */
export function classifyLaneFailureClass(
  input: LaneFailureClassInput,
): LaneFailureClass | null {
  if (input.verdict === 'delivered' || input.verdict === 'unverified')
    return null;
  if (input.verdict === 'stopped') return LANE_USER_STOP_CLASS;
  if (input.failureKind === 'quota') return 'usage-limit';
  if (input.rateLimited) return 'usage-limit';
  if (input.status === 'timeout') return 'timeout';
  if (input.authMatched) return 'auth';
  if (input.infrastructureMatched) return 'infrastructure';
  if (input.status === 'failed') return 'crash';
  if (input.status === 'completed' && input.verdict === 'no-deliverable')
    return 'bad-output';
  return null;
}
