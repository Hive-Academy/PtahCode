/**
 * Lane limit state for the agent tools (TASK_2026_596, design §5): the lane
 * key, the spawn block, the effective state and the short unknown cause. The
 * text renderers in `agent-limit.formatter.ts` and the `ptah_lane_usage`
 * report build on these. No static string names a vendor (R8).
 */
import {
  currentLaneLimitVerdict,
  deriveLaneHealth,
  formatToolInstant,
  formatToolUtc,
  formatUsed,
  usedPercent,
  type ProviderAccountSelection,
  type ClassifiedWindow,
  type CliDetectionResult,
  type LaneLimitState,
  type LaneLimitVerdict,
  type LanePoolState,
  type LaneStateReason,
  type OwnerLimitEvidence,
  type PlanLimitCooldown,
  type PlanLimitStatusReason,
  type PlanWindowBlockingState,
  type QuotaOwnerRef,
} from '@ptah-extension/shared';
import type { AgentLimitWithEvidence } from '../agent-limit-evidence.types';
import type { ResumeLaneRecord } from '../types';

/**
 * A lane's limit lookup, with the local evidence `ptah.agent.limits` attaches
 * when a caller opts in. The spawn gate never opts in, so it never sees one.
 */
export type AgentLimit = AgentLimitWithEvidence;
export type AgentLimitTarget = Pick<CliDetectionResult, 'cli' | 'ptahCliId'> & {
  readonly accountSelection?: ProviderAccountSelection;
  readonly quotaOwner?: QuotaOwnerRef;
  readonly accountBinding?: unknown;
  readonly accountBindingId?: unknown;
  readonly resumeState?: 'known' | 'unknown';
};

/** Stable lane key: two Ptah CLI agents differ by `ptahCliId`. */
export function targetRowKey(target: AgentLimitTarget): string {
  return `${target.cli}:${target.ptahCliId ?? ''}`;
}

export function findAgentLimit(
  limits: readonly AgentLimit[],
  target: AgentLimitTarget,
): AgentLimit | undefined {
  const key = targetRowKey(target);
  return limits.find((limit) => targetRowKey(limit.row) === key);
}

/**
 * The lane a spawn request names. A Ptah CLI id wins over `cli`, as it does in
 * `agent.spawn`; `undefined` when the CLI is auto-detected. On a Claude resume,
 * forwards the session record's owner or account binding and marks unknown
 * sessions so the lookup fails open without reading the stored workspace row.
 */
export function spawnRequestTarget(
  request: {
    readonly cli?: CliDetectionResult['cli'];
    readonly ptahCliId?: string;
    readonly accountSelection?: ProviderAccountSelection;
    readonly resume_session_id?: string;
    readonly resumeSessionId?: string;
  },
  resumeRecord?: ResumeLaneRecord | null,
): AgentLimitTarget | undefined {
  if (request.ptahCliId) {
    return { cli: 'ptah-cli', ptahCliId: request.ptahCliId };
  }
  if (!request.cli) return undefined;
  if (request.cli !== 'claude') {
    return { cli: request.cli };
  }
  const isResume = Boolean(
    request.resume_session_id ?? request.resumeSessionId,
  );
  if (!isResume) {
    return {
      cli: 'claude',
      ...(request.accountSelection && {
        accountSelection: request.accountSelection,
      }),
    };
  }
  if (!resumeRecord || resumeRecord.cli !== 'claude') {
    return {
      cli: 'claude',
      resumeState: 'unknown',
      ...(request.accountSelection && {
        accountSelection: request.accountSelection,
      }),
    };
  }
  const hasBinding =
    'accountBinding' in resumeRecord &&
    resumeRecord.accountBinding !== undefined;
  const hasBindingId =
    'accountBindingId' in resumeRecord &&
    resumeRecord.accountBindingId !== undefined;
  // Only a bound lane keeps the account it ran on. An unbound lane resumes on
  // the login that is current now, so its recorded owner would be stale.
  const keepRecordedOwner = resumeRecord.quotaOwner !== undefined && hasBinding;
  return {
    cli: 'claude',
    resumeState: 'known',
    ...(keepRecordedOwner && { quotaOwner: resumeRecord.quotaOwner }),
    ...(hasBinding && { accountBinding: resumeRecord.accountBinding }),
    ...(hasBindingId && { accountBindingId: resumeRecord.accountBindingId }),
    ...(request.accountSelection && {
      accountSelection: request.accountSelection,
    }),
  };
}

/**
 * Resolve the limit target for a spawn request, reading the session's resume
 * record when gating a Claude resume. A missing or throwing reader fails open
 * as an unknown resume.
 */
export async function resolveSpawnLimitTarget(
  request: Parameters<typeof spawnRequestTarget>[0],
  readResumeRecord?: (cliSessionId: string) => Promise<ResumeLaneRecord | null>,
): Promise<AgentLimitTarget | undefined> {
  const resumeId = request.resume_session_id ?? request.resumeSessionId;
  if (!resumeId || request.ptahCliId || request.cli !== 'claude') {
    return spawnRequestTarget(request);
  }
  let record: ResumeLaneRecord | null | undefined;
  try {
    record = await readResumeRecord?.(resumeId);
  } catch {
    record = undefined;
  }
  return spawnRequestTarget(request, record);
}

/** Design §2.2 reason labels for a window that blocks confirmed room. */
const WINDOW_STATE_REASON: Readonly<Record<PlanWindowBlockingState, string>> = {
  'reset-usage-unknown': 'reset passed, usage unknown',
  'usage-unknown': 'usage unknown',
  'estimate-only': 'estimate only',
  aged: 'aged value',
  'not-confirmed': 'last reset unknown',
};

export function reasonText(reason: LaneStateReason): string {
  switch (reason.kind) {
    case 'lookup-failed':
      return reason.failure === 'timed-out'
        ? 'limit lookup timed out'
        : 'limit lookup failed';
    case 'owner-limit':
      return 'at limit, window unknown';
    case 'window-limit':
      return `${reason.window.label}: limit reached`;
    case 'window-near-limit':
      return `${reason.window.label} ${formatUsed(reason.window.used)}`;
    case 'window-state':
      return `${reason.window.label}: ${WINDOW_STATE_REASON[reason.state]}`;
    case 'model-scope-unknown':
      return 'model scope unknown';
    case 'estimated-limit':
      return 'estimated limit';
    case 'cooldown-active':
      return 'cooldown active';
    case 'stale':
      return 'aged value';
    case 'no-usage-source':
      return 'no usage source';
    case 'no-snapshot':
      return 'limits not tracked';
    case 'no-windows':
      return 'no windows reported';
    case 'window-set-not-established':
      return 'window set not established, partial data';
    case 'status':
      return reason.status.replaceAll('-', ' ');
  }
}

/** The lane name the tool text uses: the agent name for a Ptah CLI lane. */
export function rowName(limit: AgentLimit): string {
  return limit.row.cli === 'ptah-cli'
    ? (limit.row.ptahCliName ?? 'Unknown')
    : limit.row.cli;
}

export function resetPhrase(resetsAt: number | undefined, now: number): string {
  return resetsAt === undefined
    ? 'reset unknown'
    : `resets ${formatToolInstant(resetsAt, now)}`;
}

/** Active, non-estimated owner-level evidence that put the lane at its limit. */
export function ownerLimitEvidence(
  limit: AgentLimit,
): OwnerLimitEvidence | undefined {
  for (const reason of limit.state.reasons) {
    if (reason.kind === 'owner-limit') return reason.evidence;
  }
  return undefined;
}

export function hasNoUsageSource(limit: AgentLimit): boolean {
  return limit.snapshot?.status === 'no-usage-source';
}

export function activeCooldown(
  limit: AgentLimit,
  now: number,
): PlanLimitCooldown | undefined {
  const cooldown = limit.snapshot?.cooldown;
  return cooldown !== undefined && cooldown.until > now ? cooldown : undefined;
}

/**
 * Why a lane blocks a spawn. `window` and `owner` are the engine's own
 * at-limit hits; `cooldown` is an active retry delay; `full-window` is a fresh
 * reading of 100 % or more, which the engine files as near limit because it
 * carries no exhaustion evidence. `resetsAt` is absent when any hit has no
 * known reset. `recent-failure` is the shared evidence verdict (R21.1): an
 * unmeasured engine with a recent usage-limit failure, or a parsed future
 * reset overriding a `confirmed-room`/`near-limit` engine; it only exists
 * when the caller attached local evidence, and an estimated reset is dropped.
 */
export interface LaneBlock {
  readonly kind:
    | 'window'
    | 'owner'
    | 'cooldown'
    | 'full-window'
    | 'recent-failure'
    | 'health';
  readonly resetsAt?: number;
  readonly detail: string;
}

/** The latest reset of every hit, or `undefined` when any reset is unknown. */
function latestReset(
  resets: readonly (number | undefined)[],
): number | undefined {
  if (resets.length === 0) return undefined;
  let latest = -Infinity;
  for (const resetsAt of resets) {
    if (resetsAt === undefined) return undefined;
    latest = Math.max(latest, resetsAt);
  }
  return latest;
}

function atLimitBlock(limit: AgentLimit): LaneBlock {
  const evidence = ownerLimitEvidence(limit);
  const resets: (number | undefined)[] = [];
  const labels: string[] = [];
  for (const reason of limit.state.reasons) {
    if (reason.kind === 'owner-limit') resets.push(reason.evidence.resetsAt);
    if (reason.kind === 'window-limit') {
      resets.push(reason.window.resetsAt ?? reason.evidence.resetsAt);
      labels.push(reason.window.label);
    }
  }
  return {
    kind: evidence ? 'owner' : 'window',
    resetsAt: latestReset(resets),
    detail: evidence
      ? 'usage limit hit, window unknown'
      : `${labels.join(', ')} limit reached`,
  };
}

/** A fresh applicable window that reads 100 % used and has not reset yet. */
function fullWindow(
  limit: AgentLimit,
  now: number,
): ClassifiedWindow | undefined {
  return limit.state.windows.find(
    ({ window, state }) =>
      (state === 'near-limit' || state === 'ok') &&
      window.overageAllowed !== true &&
      (usedPercent(window.used) ?? 0) >= 100 &&
      (window.resetsAt === undefined || window.resetsAt > now),
  );
}

/**
 * The evidence verdict for this lane or, when `limit.state` is one pool's
 * state, for that pool. `undefined` with no evidence attached.
 */
function evidenceVerdict(
  limit: AgentLimit,
  now: number,
): LaneLimitVerdict | undefined {
  const evidence = limit.localEvidence;
  if (!evidence || 'unavailable' in evidence) return undefined;
  const verdict =
    'poolKey' in limit.state
      ? (evidence.pools?.[(limit.state as LanePoolState).poolKey] ??
        evidence.lane)
      : evidence.lane;
  // Re-read at `now`: a known reset may have passed since the evidence was
  // derived (PR #1680 review).
  return verdict && currentLaneLimitVerdict(verdict, now);
}

/** A block from a recent usage-limit failure (the shared evidence verdict). */
function recentFailureBlock(
  limit: AgentLimit,
  now: number,
): LaneBlock | undefined {
  const verdict = evidenceVerdict(limit, now);
  if (verdict?.verdict !== 'at-limit' || verdict.basis !== 'recent-failure') {
    return undefined;
  }
  return {
    kind: 'recent-failure',
    resetsAt: verdict.resetEstimated ? undefined : verdict.resetsAt,
    detail: 'recent usage-limit failure',
  };
}

/**
 * Whether the lane is at its limit for a spawn, and why. Pure: a lane with no
 * snapshot only blocks on the engine's own at-limit state or on attached
 * recent-failure evidence.
 */
export function laneBlock(
  limit: AgentLimit,
  now: number,
): LaneBlock | undefined {
  // Evidence first: cursor, pi and owner-less lanes have no snapshot. Under
  // the three-way rule (R21.1 / TASK_2026_2408_b61a): a parsed future reset
  // overrides and blocks until that reset, so recent-failure can now also
  // fire on a confirmed-room or near-limit engine, not only an unknown one;
  // with no parse, a known engine state stands untouched; with no parse and
  // an unknown engine, local evidence alone decides. So evidence-first here
  // still never hides an engine at-limit, cooldown or full-window block: an
  // at-limit engine always keeps its own basis and block (R3/R4), and a
  // parsed reset only ever lowers the reported reset, never the basis.
  const recent = recentFailureBlock(limit, now);
  if (recent) return recent;
  if (!limit.snapshot) return undefined;
  if (limit.state.state === 'at-limit') return atLimitBlock(limit);
  const cooldown = activeCooldown(limit, now);
  if (cooldown) {
    return {
      kind: 'cooldown',
      resetsAt: cooldown.until,
      detail: 'cooldown active',
    };
  }
  const full = fullWindow(limit, now);
  if (full) {
    return {
      kind: 'full-window',
      resetsAt: full.window.resetsAt,
      detail: `${full.window.label} ${formatUsed(full.window.used)}`,
    };
  }
  return undefined;
}

const HEALTH_CAUSE_WORDS = {
  crash: 'crashes',
  auth: 'auth failures',
  'fast-failure': 'fast failures',
} as const;

/**
 * The health-breaker block (item 3): the lane's recent outcome rows show a
 * streak of crash, auth or fast failures still inside its cooldown. Separate
 * from `laneBlock` on purpose: an unhealthy lane is not at its plan limit, so
 * `effectiveLaneState` and the router's limit state must not change. Absent
 * without attached local evidence (the spawn gate and plain list do not read
 * outcomes).
 */
export function laneHealthBlock(
  limit: AgentLimit,
  now: number,
): LaneBlock | undefined {
  if (limit.healthBreakerEnabled === false) return undefined;
  const evidence = limit.localEvidence;
  if (!evidence || 'unavailable' in evidence) return undefined;
  const health = deriveLaneHealth({ outcomes: evidence.recentOutcomes, now });
  if (health.state !== 'unhealthy') return undefined;
  const cause =
    health.cause === undefined ? 'failures' : HEALTH_CAUSE_WORDS[health.cause];
  return {
    kind: 'health',
    ...(health.until === undefined ? {} : { resetsAt: health.until }),
    detail: `${health.failures} ${cause}`,
  };
}

/**
 * The lane state the tool text and the spawn gate share: a lane that blocks a
 * spawn reads as at its limit even when the engine filed it otherwise.
 */
export function effectiveLaneState(
  limit: AgentLimit,
  now: number,
): LaneLimitState {
  return laneBlock(limit, now) ? 'at-limit' : limit.state.state;
}

/** Status words for a snapshot whose reader could not measure the lane. */
const UNKNOWN_STATUS_CAUSE: Readonly<
  Partial<Record<NonNullable<AgentLimit['snapshot']>['status'], string>>
> = {
  'no-usage-source': 'no usage source',
  stale: 'reader failed, aged value',
  'provider-unsupported': 'no reader for provider',
  'unsupported-config': 'credential missing',
  'unsupported-auth': 'API key, no plan',
  'cli-unavailable': 'cli unavailable',
  'cli-version-unsupported': 'cli version unsupported',
};

const UNAVAILABLE_REASON_CAUSE: Partial<Record<PlanLimitStatusReason, string>> =
  {
    'account-unverified': 'account could not be verified',
    'cli-unavailable': 'usage reader unavailable',
    'cli-not-found': 'usage reader unavailable',
    'cli-timeout': 'usage reader timed out',
    'cli-not-signed-in': 'sign in required',
    'cli-exit-error': 'usage reader failed',
    'cli-parse-failed': 'usage response unreadable',
    'cli-backoff': 'usage read paused after a failure',
    'usage-budget-exhausted': 'usage read timed out',
  };

/**
 * The one short cause of an unknown lane state: why the limit could not be
 * read. It wins over the first engine reason for the column and the
 * alternatives detail.
 */
export function unknownCause(limit: AgentLimit): string {
  switch (limit.lookup) {
    case 'no-owner':
      return 'limits not tracked';
    case 'timeout':
      return 'limit lookup timed out';
    case 'failed':
      return 'limit lookup failed';
    default:
      break;
  }
  const snapshot = limit.snapshot;
  if (snapshot?.status === 'service-unavailable') {
    if (snapshot.unavailableReason === 'no-open-session')
      return 'no open session';
    return snapshot.statusReason
      ? (UNAVAILABLE_REASON_CAUSE[snapshot.statusReason] ?? 'reader failed')
      : 'reader failed';
  }
  // A signed-out CLI reports no usage source, but the lane still needs its sign-in cause.
  if (
    snapshot?.status === 'no-usage-source' &&
    snapshot.statusReason === 'cli-not-signed-in'
  )
    return UNAVAILABLE_REASON_CAUSE['cli-not-signed-in'] ?? 'sign in required';
  const statusCause = snapshot && UNKNOWN_STATUS_CAUSE[snapshot.status];
  if (statusCause) return statusCause;
  const first = limit.state.reasons[0];
  return first ? reasonText(first) : 'limits not tracked';
}

/** The `AT LIMIT (...)` text of a lane block, as the list's column prints it. */
export function blockedColumn(block: LaneBlock): string {
  if (block.kind === 'health') {
    const retry =
      block.resetsAt === undefined
        ? 'retry time unknown'
        : `retry ${formatToolUtc(block.resetsAt).slice(11)}`;
    return `UNHEALTHY (${block.detail}, ${retry})`;
  }
  if (block.kind === 'cooldown') {
    return `AT LIMIT (cooldown, retry after ${block.resetsAt === undefined ? 'an unknown time' : formatToolUtc(block.resetsAt)})`;
  }
  const reset =
    block.resetsAt === undefined
      ? 'reset unknown'
      : 'resets ' + formatToolUtc(block.resetsAt);
  const tag = block.kind === 'recent-failure' ? ' [error-derived]' : '';
  return `AT LIMIT (${block.detail}, ${reset})${tag}`;
}
