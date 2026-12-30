/**
 * Plan-limit text for the agent tools (TASK_2026_596, design §5).
 *
 * `ptah_agent_list` gets a `Limit state` column, a `### Plan limits` table and
 * an `### Alternatives by limit state` section; `ptah_agent_spawn` gets a
 * `**Limit state:**` line, an optional warning or estimate note, an optional
 * cooldown line and the alternatives section. Sentences follow design §5 and
 * the prototype's tool-text renderer. No static string names a vendor (R8).
 */
import {
  formatRelative,
  formatToolInstant,
  formatToolResetText,
  formatToolSourceText,
  formatToolUtc,
  formatUsed,
  groupAlternatives,
  windowObservedAt,
  type ClassifiedWindow,
  type LaneLimitState,
  type LanePoolState,
  type PlanWindowState,
  type UsageSourceLabel,
} from '@ptah-extension/shared';
import {
  activeCooldown,
  blockedColumn,
  effectiveLaneState,
  findAgentLimit,
  hasNoUsageSource,
  laneBlock,
  laneHealthBlock,
  ownerLimitEvidence,
  reasonText,
  resetPhrase,
  rowName,
  targetRowKey,
  unknownCause,
  type AgentLimit,
  type AgentLimitTarget,
  type LaneBlock,
} from './agent-limit.state';

// The lane state lives in `agent-limit.state.ts`; callers keep importing it
// from this module.
export {
  blockedColumn,
  effectiveLaneState,
  findAgentLimit,
  laneBlock,
  laneHealthBlock,
  resolveSpawnLimitTarget,
  rowName,
  spawnRequestTarget,
  targetRowKey,
  unknownCause,
} from './agent-limit.state';
export type {
  AgentLimit,
  AgentLimitTarget,
  LaneBlock,
} from './agent-limit.state';

/** `### Plan limits` State cell per window state (design §5.1). */
const WINDOW_STATE_CELL: Readonly<Record<PlanWindowState, string>> = {
  'limit-reached': 'LIMIT REACHED',
  'near-limit': 'near limit',
  aged: 'aged',
  'not-confirmed': 'not confirmed (last reset unknown)',
  'usage-unknown': 'unknown',
  'reset-usage-unknown': 'reset passed, usage unknown',
  'estimate-only': 'estimate',
  ok: 'ok',
};

/** The list's `Limit state` cell and the spawn's `**Limit state:**` value. */
const USAGE_SOURCE_LABELS: Readonly<Record<UsageSourceLabel, string>> = {
  'provider-api': 'provider API',
  'provider-cli': 'CLI command',
  'cli-command': 'CLI command',
  'local-state': 'local state',
  'session-sdk': 'session SDK',
  'local-rpc': 'local RPC',
};

function readingSourceText(limit: AgentLimit, now: number): string {
  const source = limit.snapshot?.source;
  if (source === undefined) return '';
  const readAt = limit.snapshot?.readAt;
  if (readAt === undefined) return ` [${USAGE_SOURCE_LABELS[source]}]`;
  const age = Math.max(0, now - readAt);
  const ageText =
    age < 60_000
      ? `${Math.floor(age / 1_000)}s ago`
      : formatRelative(readAt, now);
  return ` [${USAGE_SOURCE_LABELS[source]}, ${ageText}]`;
}

export function formatLimitColumn(limit: AgentLimit, now = Date.now()): string {
  return formatLimitStatusLines(limit, now).join(' · ');
}

export function formatLimitStatusLines(
  limit: AgentLimit,
  now = Date.now(),
): readonly string[] {
  const source = readingSourceText(limit, now);
  const health = laneHealthBlock(limit, now);
  // Health is lane-wide, so it follows every line, beside any AT LIMIT text.
  const unhealthy = health ? ` · ${blockedColumn(health)}` : '';
  const pools = limit.state.poolAlternatives;
  if (!pools) return [formatLimitColumnBase(limit, now) + unhealthy + source];

  return pools.map((pool) => {
    const scoped = { ...limit, state: pool };
    const state = formatLimitColumnBase(scoped, now);
    const resets = pool.windows.map(({ window }) =>
      resetPhrase(window.resetsAt, now),
    );
    const reset =
      effectiveLaneState(scoped, now) === 'at-limit' || resets.length === 0
        ? ''
        : ' (' + resets.join('; ') + ')';
    return pool.label + ': ' + state + reset + unhealthy + source;
  });
}

function formatLimitColumnBase(limit: AgentLimit, now: number): string {
  const { state, reasons, windows } = limit.state;
  if (state === 'at-limit') {
    const evidence = ownerLimitEvidence(limit);
    if (evidence) {
      const noSource = hasNoUsageSource(limit) ? ' · no usage source' : '';
      return `AT LIMIT (window unknown, ${resetPhrase(evidence.resetsAt, now)}) [${evidence.source}]${noSource}`;
    }
    const hits = reasons.flatMap((reason) =>
      reason.kind === 'window-limit' ? [reason] : [],
    );
    return `AT LIMIT (${hits
      .map(({ window, evidence }) => {
        const resetsAt = window.resetsAt ?? evidence.resetsAt;
        return `${window.label}, ${resetsAt === undefined ? 'reset unknown' : `resets ${formatToolUtc(resetsAt)}`}`;
      })
      .join('; ')})`;
  }
  const block = laneBlock(limit, now);
  if (block) {
    const noSource =
      block.kind === 'recent-failure' && hasNoUsageSource(limit)
        ? ' · no usage source'
        : '';
    return blockedColumn(block) + noSource;
  }
  if (state === 'near-limit') {
    const near = windows.find((entry) => entry.state === 'near-limit');
    return near
      ? `near limit (${near.window.label} ${formatUsed(near.window.used)})`
      : 'near limit';
  }
  if (state === 'confirmed-room') return 'confirmed room';
  if (hasNoUsageSource(limit)) return 'no usage source';
  return `unknown (${unknownCause(limit)})`;
}

function table(headers: readonly string[], rows: readonly string[][]): string {
  const cell = (value: string): string =>
    value
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('\\', '\\\\')
      .replaceAll('|', '\\|')
      .replaceAll('`', '\\`')
      .replace(/[\r\n]+/g, ' ');
  return [
    `| ${headers.map(cell).join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.map(cell).join(' | ')} |`),
  ].join('\n');
}

function planLimitRows(
  limit: AgentLimit,
  now: number,
  pool?: LanePoolState,
): string[][] {
  const name = pool ? rowName(limit) + ' · ' + pool.label : rowName(limit);
  const { windows, reasons } = limit.state;
  const allowances = limit.snapshot?.allowances ?? [
    {
      label: 'Plan',
      credits: limit.snapshot?.credits,
      individual: limit.snapshot?.individualAllowance,
    },
  ];
  const allowanceRows = (pool ? [] : allowances).flatMap((allowance) => {
    const rows: string[][] = [];
    if (allowance.credits) {
      const credits = allowance.credits;
      rows.push([
        name,
        `${allowance.label} credits`,
        credits.unlimited
          ? 'unlimited'
          : credits.balance === undefined
            ? credits.hasCredits
              ? 'available'
              : 'no credits'
            : `${credits.balance} remaining`,
        credits.unlimited
          ? 'unlimited'
          : credits.hasCredits
            ? 'available'
            : 'none',
        '-',
        '-',
      ]);
    }
    if (allowance.individual) {
      const individual = allowance.individual;
      rows.push([
        name,
        `${allowance.label} allowance`,
        `${individual.used} of ${individual.limit} used`,
        `${Math.min(100, Math.max(0, individual.remainingPercent))}% remaining`,
        individual.resetsAt === undefined
          ? 'reset unknown'
          : `resets ${formatToolUtc(individual.resetsAt)}`,
        '-',
      ]);
    }
    return rows;
  });
  if (limit.state.poolAlternatives) {
    return [
      ...limit.state.poolAlternatives.flatMap((entry) =>
        planLimitRows({ ...limit, state: entry }, now, entry),
      ),
      ...allowanceRows,
    ];
  }
  const block = laneBlock(limit, now);
  const recent = block?.kind === 'recent-failure' ? block : undefined;
  // F1: a recent usage-limit failure is its own row, never an `unknown` State.
  const recentRow = (window: string, used: string): string[] => [
    name,
    window,
    used,
    'AT LIMIT (recent usage-limit failure)',
    resetPhrase(recent?.resetsAt, now),
    'error-derived',
  ];
  if (windows.length > 0) {
    return [
      ...windows.map(({ window, state }) => [
        name,
        window.label,
        window.used === undefined || state === 'reset-usage-unknown'
          ? 'unknown'
          : formatUsed(window.used),
        WINDOW_STATE_CELL[state],
        formatToolResetText(window, now),
        formatToolSourceText(window),
      ]),
      // Measured windows keep their own states; the evidence adds one row.
      ...(recent ? [recentRow('(recent failure)', '-')] : []),
      ...allowanceRows,
    ];
  }
  const evidence = ownerLimitEvidence(limit);
  const noSource = hasNoUsageSource(limit);
  if (recent) {
    return [
      recentRow('(none)', noSource ? 'no usage source' : 'unknown'),
      ...allowanceRows,
    ];
  }
  if (evidence || noSource) {
    return [
      [
        name,
        '(none)',
        noSource ? 'no usage source' : 'no windows reported',
        evidence ? 'AT LIMIT (owner level, window unknown)' : 'unknown',
        evidence ? resetPhrase(evidence.resetsAt, now) : '-',
        evidence ? evidence.source : '-',
      ],
      ...allowanceRows,
    ];
  }
  if (allowanceRows.length > 0) return allowanceRows;
  return [
    [
      name,
      '(none)',
      'unknown',
      reasons[0] ? reasonText(reasons[0]) : 'unknown',
      '-',
      '-',
    ],
  ];
}

/**
 * The `### Plan limits` rows, one per lane per window (or one `(none)` row),
 * in list order. Cells: Agent, Window, Used, State, Reset, Source. The list's
 * table and the `$limits` host read both use this one implementation, so the
 * two never drift; missing values keep the list's own words ("unknown",
 * "reset unknown", "-").
 */
export function formatPlanLimitRows(
  limits: readonly AgentLimit[],
  now = Date.now(),
): string[][] {
  return limits.flatMap((limit) => planLimitRows(limit, now));
}

export function formatPlanLimitsSection(
  limits: readonly AgentLimit[],
  now = Date.now(),
): string {
  const rows = formatPlanLimitRows(limits, now);
  return `### Plan limits\n\n${table(['Agent', 'Window', 'Used', 'State', 'Reset', 'Source'], rows)}`;
}

function windowFlag({ window, state }: ClassifiedWindow, now: number): string {
  switch (state) {
    case 'aged':
      return ` (aged, observed ${formatRelative(windowObservedAt(window), now)})`;
    case 'near-limit':
      return ' (near limit)';
    case 'limit-reached':
      return ' (LIMIT REACHED)';
    case 'not-confirmed':
      return ' (not confirmed, last reset unknown)';
    case 'estimate-only':
      return ' (estimate)';
    default:
      return '';
  }
}

/** One window inside an alternatives line: every known reset is printed. */
function windowLine(entry: ClassifiedWindow, now: number): string {
  const { window, state } = entry;
  const source = formatToolSourceText(window);
  const tag = source === '-' ? '' : ` [${source}]`;
  const reset = formatToolResetText(window, now);
  if (state === 'reset-usage-unknown') {
    return `${window.label} usage unknown, ${reset}${tag}`;
  }
  const used =
    window.used === undefined ? 'used unknown' : formatUsed(window.used);
  return `${window.label} ${used}${windowFlag(entry, now)}, ${reset}${tag}`;
}

/** What an alternatives line says for a lane with no applicable window. */
function noWindowsDetail(limit: AgentLimit): string {
  const first = limit.state.reasons[0];
  if (first?.kind === 'lookup-failed') {
    return `${reasonText(first)}; no windows known`;
  }
  if (limit.lookup === 'no-owner' || first?.kind === 'no-snapshot') {
    return 'limits not tracked, no limit recorded';
  }
  if (hasNoUsageSource(limit)) {
    return 'no usage source, no limit recorded';
  }
  if (first === undefined || first.kind === 'no-windows') {
    return 'no windows reported';
  }
  return `${unknownCause(limit)}; no windows reported`;
}

function alternativeLine(
  limit: AgentLimit,
  now: number,
  pool?: LanePoolState,
): string {
  const { windows } = limit.state;
  const parts: string[] = [];
  const evidence = ownerLimitEvidence(limit);
  const block = laneBlock(limit, now);
  const recent = block?.kind === 'recent-failure' ? block : undefined;
  if (evidence) {
    parts.push(
      `at limit, window unknown, ${resetPhrase(evidence.resetsAt, now)} [${evidence.source}]`,
    );
  } else if (recent) {
    const noSource = hasNoUsageSource(limit) ? ' · no usage source' : '';
    parts.push(
      `at limit, recent usage-limit failure, ${resetPhrase(recent.resetsAt, now)} [error-derived]${noSource}`,
    );
  }
  if (windows.length > 0) {
    parts.push(windows.map((entry) => windowLine(entry, now)).join('; '));
  } else if (!evidence && !recent) {
    parts.push(noWindowsDetail(limit));
  } else if (evidence && hasNoUsageSource(limit)) {
    // A recent-failure part already carries this suffix (code review F1).
    parts[0] += ' · no usage source';
  }
  const cooldown = activeCooldown(limit, now);
  if (cooldown) {
    parts.push(
      `cooldown until ${formatToolInstant(cooldown.until, now)}, a retry delay, not a plan reset`,
    );
  }
  if (effectiveLaneState(limit, now) === 'unknown' && windows.length > 0) {
    parts.unshift(`not confirmed: ${unknownCause(limit)}`);
  }
  // A spawn of an unhealthy lane is refused, so say so beside its limit data.
  const unhealthy = laneHealthBlock(limit, now);
  if (unhealthy)
    parts.unshift(
      `UNHEALTHY (${unhealthy.detail}), a spawn is refused unless forced`,
    );
  const name = pool ? rowName(limit) + ' · ' + pool.label : rowName(limit);
  return `- ${name}: ${parts.join('. ')}`;
}

/**
 * The group an alternative is listed under. An unhealthy lane with room is
 * refused by the spawn gate, so it never reads as confirmed room.
 */
function alternativeState(limit: AgentLimit, now: number): LaneLimitState {
  const state = effectiveLaneState(limit, now);
  return state === 'confirmed-room' && laneHealthBlock(limit, now)
    ? 'at-limit'
    : state;
}

const NO_LANES_GROUPS = [
  '**Confirmed room:** none',
  '**Near limit:** none',
  '**Unknown:** none',
  '**At limit:** none',
];

export function formatAlternatives(
  limits: readonly AgentLimit[],
  options: { targetRowKey?: string; now?: number } = {},
): string {
  const now = options.now ?? Date.now();
  const hasTarget = options.targetRowKey !== undefined;
  const rows = hasTarget
    ? limits.filter((limit) => targetRowKey(limit.row) !== options.targetRowKey)
    : limits;
  if (rows.length === 0) {
    const who = hasTarget ? 'No other lanes are' : 'No lanes are';
    return [
      `### Alternatives by limit state\n${who} available to list. This does not mean any lane is at its limit.`,
      ...NO_LANES_GROUPS,
    ].join('\n\n');
  }
  const groups = groupAlternatives(
    rows.flatMap<{
      limit: AgentLimit;
      pool?: LanePoolState;
      state: LaneLimitState;
    }>((limit) => {
      const pools = limit.state.poolAlternatives;
      return (
        pools?.map((pool) => {
          const scoped = { ...limit, state: pool };
          return { limit: scoped, pool, state: alternativeState(scoped, now) };
        }) ?? [{ limit, pool: undefined, state: alternativeState(limit, now) }]
      );
    }),
  );
  const who = hasTarget ? 'other lane' : 'lane';
  const intro =
    groups.confirmedRoom.length > 0
      ? undefined
      : groups.nearLimit.length === 0 && groups.unknown.length === 0
        ? `No ${who} has room: every ${who} is at its limit. Known resets are listed below.`
        : `No ${who} has confirmed room. Near-limit and unknown lanes may still work; every known reset is listed below.`;
  const section = (
    name: string,
    entries: readonly {
      readonly limit: AgentLimit;
      readonly pool?: LanePoolState;
    }[],
  ): string =>
    entries.length === 0
      ? `**${name}:** none`
      : `**${name}:**\n${entries.map(({ limit, pool }) => alternativeLine(limit, now, pool)).join('\n')}`;
  return [
    `### Alternatives by limit state${intro ? `\n${intro}` : ''}`,
    section('Confirmed room', groups.confirmedRoom),
    section('Near limit', groups.nearLimit),
    section('Unknown', groups.unknown),
    section('At limit', groups.atLimit),
  ].join('\n\n');
}

/** A WARNING for an at-limit or near-limit lane; never for an estimate. */
function spawnWarning(
  limit: AgentLimit,
  outcome: string,
  now: number,
): string | undefined {
  const evidence = ownerLimitEvidence(limit);
  if (evidence) {
    return `> WARNING: ${rowName(limit)} hit a usage limit at ${formatToolUtc(evidence.observedAt)} [${evidence.source}]. Window unknown, ${resetPhrase(evidence.resetsAt, now)}. ${outcome}`;
  }
  const { state, windows } = limit.state;
  if (state !== 'at-limit' && state !== 'near-limit') return undefined;
  const flagged = state === 'at-limit' ? 'limit-reached' : 'near-limit';
  const details = windows
    .filter((entry) => entry.state === flagged)
    .map(({ window, state: windowState }) => {
      const used = window.used
        ? `${formatUsed(window.used)} used`
        : 'at its limit';
      const reached = windowState === 'limit-reached' ? ' (limit reached)' : '';
      return `${window.label} is ${used}${reached}; ${formatToolResetText(window, now)} [${formatToolSourceText(window)}]`;
    });
  return `> WARNING: ${details.join('. ')}. ${outcome}`;
}

/** A WARNING for a lane the gate blocks but the engine did not file at limit. */
function blockWarning(
  limit: AgentLimit,
  block: LaneBlock,
  outcome: string,
  now: number,
): string {
  const detail =
    block.kind === 'cooldown'
      ? 'is in a cooldown, a retry delay'
      : `is at its plan limit (${block.detail}); ${resetPhrase(block.resetsAt, now)}`;
  return `> WARNING: ${rowName(limit)} ${detail}. ${outcome}`;
}

/**
 * The estimate note for a lane that is neither at nor near its limit. Every
 * window and reason is checked: `classifyLaneState` lists estimated limits
 * after the lookup, status, window-set, scope and cooldown reasons.
 */
function estimateNote(limit: AgentLimit, now: number): string | undefined {
  const estimated = limit.state.windows.find(
    (entry) => entry.state === 'estimate-only',
  );
  if (estimated) {
    const { window } = estimated;
    return `> Note (estimate, not a warning): ${window.label} estimated at ${formatUsed(window.used)} used [estimated]; no provider confirmation.`;
  }
  for (const reason of limit.state.reasons) {
    if (reason.kind === 'estimated-limit') {
      return `> Note (estimate, not a warning): estimated limit reached, ${resetPhrase(reason.evidence.resetsAt, now)} [estimated]; no provider confirmation.`;
    }
  }
  return undefined;
}

/**
 * The spawn's limit block. `target` is the lane the spawn ran on (success) or
 * the lane the request named (failure, `attempted`); both resolve to the same
 * row, so a failed spawn shows the same `Limit state` as a successful one.
 */
export function formatSpawnLimitBlock(
  limits: readonly AgentLimit[],
  target: AgentLimitTarget | undefined,
  attempted: boolean,
  now = Date.now(),
  options: { readonly forced?: boolean } = {},
): string {
  const alternatives = formatAlternatives(limits, {
    targetRowKey: target ? targetRowKey(target) : undefined,
    now,
  });
  const limit = target ? findAgentLimit(limits, target) : undefined;
  if (!limit) {
    return [
      '**Limit state:** unknown (limit lookup failed)',
      alternatives,
    ].join('\n\n');
  }
  let outcome = 'The spawn was still started.';
  if (options.forced) outcome = 'The spawn was forced past the limit gate.';
  else if (attempted) outcome = 'The spawn was still attempted.';
  const lines = [`**Limit state:** ${formatLimitColumn(limit, now)}`];
  const block = laneBlock(limit, now);
  let notice: string | undefined;
  if (limit.state.state === 'at-limit' || limit.state.state === 'near-limit') {
    notice = spawnWarning(limit, outcome, now);
  } else if (block) {
    notice = blockWarning(limit, block, outcome, now);
  } else {
    notice = estimateNote(limit, now);
  }
  if (notice) lines.push(notice);
  const unhealthy = laneHealthBlock(limit, now);
  if (unhealthy) {
    lines.push(
      `> WARNING: ${rowName(limit)} is unhealthy (${unhealthy.detail}). ${outcome}`,
    );
  }
  if (!block && limit.state.state === 'unknown') {
    lines.push(
      `> Note: limit state unknown (${unknownCause(limit)}); ${attempted ? 'attempted' : 'spawned'} without a limit check.`,
    );
  }
  const cooldown = activeCooldown(limit, now);
  if (cooldown) {
    lines.push(
      `**Cooldown:** retrying after ${formatToolInstant(cooldown.until, now)}. This is a retry delay, not a plan reset.`,
    );
  }
  return [...lines, alternatives].join('\n\n');
}
