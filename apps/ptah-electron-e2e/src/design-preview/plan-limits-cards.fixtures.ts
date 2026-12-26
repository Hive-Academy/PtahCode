/**
 * Fixtures for the TASK_2026_2482_d8c6 visual review: six plan-limit owner
 * states (at-limit, stale, usage-only-with-evidence, no-source/Grok,
 * missing-key, families) used to screenshot both redesigned surfaces (Analytics
 * `layout="rings"` grid and the dense rail `layout="bars"`).
 *
 * `owner`/`windowOf` copy the pattern already used by
 * `usage-dashboard.fixtures.ts` (`planLimitsSnapshot`). The usage-only and
 * missing-key shapes are ported from real fixtures already validated
 * elsewhere in the repo:
 * - usage-only-with-evidence: `provider-limit-card.view-model.spec.ts`
 *   (`apiKey`/`spend` helpers, ~L410-434) — `providerId: 'codex-api'`,
 *   `windows: []`, a populated `apiKeyUsage: ApiLaneSpend`.
 * - missing-key: `plan-limits-panel.component.spec.ts` (~L106-124) pattern,
 *   `unknownReason: 'missing-api-key'` merge site
 *   `plan-limits-snapshot.service.ts:340-352`.
 */
import type {
  ApiLaneSpend,
  LaneSpendPeriod,
  PlanLimitOwnerSnapshot,
  PlanLimitsSnapshot,
  PlanLimitWindow,
} from '@ptah-extension/shared';

function windowOf(
  now: number,
  w: Partial<PlanLimitWindow> & Pick<PlanLimitWindow, 'key' | 'kind' | 'label'>,
  percent: number,
  resetInMs: number,
): PlanLimitWindow {
  return {
    used: { kind: 'percent', percent },
    usedSource: 'provider-api',
    usedObservedAt: now,
    resetsAt: now + resetInMs,
    resetSource: 'provider-api',
    observedAt: now,
    ...w,
  };
}

/**
 * PTAH_SHOT_LONG_NAME=1 gives the Codex owner a long placeholder name, to check
 * how a long provider name wraps in the rail. Unset, the fixture is unchanged.
 */
const LONG_NAME_OWNER_PROVIDER = 'codex';
const LONG_OWNER_LABEL =
  'Codex Pro (long placeholder account name for layout checks only, example.invalid)';

function owner(
  now: number,
  key: string,
  providerId: string,
  label: string,
  windows: readonly PlanLimitWindow[],
  extra: Partial<PlanLimitOwnerSnapshot> = {},
): PlanLimitOwnerSnapshot {
  const shownLabel =
    process.env['PTAH_SHOT_LONG_NAME'] === '1' && providerId === LONG_NAME_OWNER_PROVIDER
      ? LONG_OWNER_LABEL
      : label;
  return {
    owner: { key, providerId, identityKind: 'account', label: shownLabel },
    status: 'available',
    fetchedAt: now,
    source: 'provider-api',
    readAt: now,
    windowSetEstablished: windows.length > 0,
    windows,
    ownerEvidence: [],
    ...extra,
  };
}

function period(now: number, overrides: Partial<LaneSpendPeriod> = {}): LaneSpendPeriod {
  return {
    startAt: now - 86_400_000,
    endAt: now,
    knownCostMicroUsd: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    pricedEvents: 0,
    unpricedEvents: 0,
    ...overrides,
  };
}

function spend(now: number, overrides: Partial<ApiLaneSpend> = {}): ApiLaneSpend {
  const priced = period(now, {
    knownCostMicroUsd: 1_234_000,
    inputTokens: 12_000,
    outputTokens: 3_400,
    cacheReadTokens: 250_000,
    cacheCreationTokens: 8_100,
    pricedEvents: 4,
  });
  return {
    kind: 'api-spend',
    availability: 'available',
    revision: 3,
    asOf: now,
    periods: { today: priced, '7d': priced, '30d': priced },
    cumulative: priced,
    coverage: 'complete',
    budget: null,
    creditEvidence: [],
    ...overrides,
  };
}

/**
 * The `fiveStateSnapshot` owners, by their `owner.key` and a filename
 * slug, in the same order they are built below. Lets a caller bind a fake
 * session to each owner in turn (see `fiveStateSnapshotForSession`) without
 * hardcoding the keys a second time.
 */
export const PREVIEW_STATE_OWNERS = [
  { key: 'codex:pro', slug: 'at-limit' },
  { key: 'anthropic:max', slug: 'stale' },
  { key: 'codex-api:key', slug: 'usage-only' },
  { key: 'grok:cli', slug: 'no-source' },
  { key: 'gemini:nokey', slug: 'missing-key' },
  { key: 'antigravity:7855', slug: 'families' },
] as const;

function familyWindows(now: number, group: string, weekly: number, hourly: number): PlanLimitWindow[] {
  const common = { group, usedSource: 'provider-unofficial', resetSource: 'provider-unofficial' } as const;
  return [
    windowOf(now, {
      ...common, key: 'weekly', kind: 'weekly', label: group + ' · Weekly', durationMins: 10_080,
    }, weekly, 80 * 3_600_000),
    windowOf(now, {
      ...common, key: 'five_hour', kind: 'five_hour', label: group + ' · 5 Hour', durationMins: 300,
    }, hourly, 2 * 3_600_000),
  ];
}

/** A configured owner with no run in the session: the rail adds a card for it. */
export function nearLimitOwner(now: number): PlanLimitOwnerSnapshot {
  return owner(now, 'ollama-cloud:pro', 'ollama-cloud', 'Ollama Cloud', [
    windowOf(now, { key: 'five_hour', kind: 'five_hour', label: '5 Hour', durationMins: 300 }, 12, 3 * 3_600_000),
    windowOf(now, { key: 'weekly', kind: 'weekly', label: 'Weekly', durationMins: 10_080 }, 88, 30 * 3_600_000),
  ], {
    localUsage: {
      kind: 'local-usage', label: 'Ollama Cloud requests', tokens: 0, estimatedCostUsd: 0,
      requests: 927, observedAt: now, source: 'provider-api',
    },
  });
}

export function fiveStateSnapshot(now: number): PlanLimitsSnapshot {
  const H = 3_600_000;
  return {
    generatedAt: now,
    sessionOwners: {},
    owners: [
      // 1. At-limit: a 5-hour window pinned at 100% -> tone 'err', limit-reached state.
      owner(now, 'codex:pro', 'codex', 'Codex Pro', [
        windowOf(now, { key: 'five_hour', kind: 'five_hour', label: '5 hour', durationMins: 300 }, 100, 10 * 60_000),
        windowOf(now, { key: 'weekly', kind: 'weekly', label: 'Weekly', durationMins: 10_080 }, 55, 80 * H),
      ]),
      // 2. Stale: a service-unavailable read that keeps the last observed window.
      owner(
        now,
        'anthropic:max',
        'anthropic',
        'Claude Max (work)',
        [
          windowOf(
            now,
            { key: 'five_hour', kind: 'five_hour', label: '5 hour', durationMins: 300, observedAt: now - 55 * 60_000 },
            72,
            2 * H,
          ),
        ],
        { status: 'stale', statusReason: 'cli-timeout', fetchedAt: now - 55 * 60_000 },
      ),
      // 3. Usage-only-with-evidence: an API-key owner, no plan windows, real spend figure.
      owner(now, 'codex-api:key', 'codex-api', 'Codex (API)', [], {
        apiKeyUsage: spend(now),
        status: 'available',
      }),
      // 4. No-source: Grok CLI not signed in, reused verbatim from usage-dashboard.fixtures.ts.
      // PTAH_SHOT_GROK_OVERAGE=1: a Grok plan at 100% with paid overage, to check
      // that the card shows the real percent and the owner is not blocked.
      process.env['PTAH_SHOT_GROK_OVERAGE'] === '1'
        ? owner(now, 'grok:cli', 'grok', 'Grok CLI', [
            windowOf(now, {
              key: 'weekly', kind: 'weekly', label: 'Weekly', durationMins: 10_080,
              overageAllowed: true,
            }, 100, 3 * 3_600_000),
          ], { status: 'available', windowSetEstablished: true })
        : owner(now, 'grok:cli', 'grok', 'Grok CLI', [], {
            status: 'cli-unavailable',
            windowSetEstablished: false,
            statusReason: 'cli-not-signed-in',
          }),
      // 5. Missing-key: configured provider with no credential (plan-limits-snapshot.service.ts merge site).
      owner(now, 'gemini:nokey', 'gemini-api', 'Gemini (API key unavailable)', [], {
        status: 'service-unavailable',
        unavailableReason: 'no-open-session',
        unknownReason: 'missing-api-key',
        windowSetEstablished: false,
      }),
      // 6. Two subscription pools with unofficial readings and no last reset.
      owner(now, 'antigravity:7855', 'antigravity', 'Antigravity (subscription)', [
        ...familyWindows(now, 'Gemini Models', 72, 1),
        ...familyWindows(now, 'Claude and GPT models', 0, 0),
      ], { source: 'provider-unofficial' }),
    ],
  };
}

/**
 * `fiveStateSnapshot` plus a session-owner binding, for a surface (the
 * canvas rail's `ptah-inspector-limits-lanes`) that renders one "session"
 * provider tile resolved via `PlanLimitsSnapshot.sessionOwners[sessionId]`
 * (`plan-limits.store.ts` `sessionOwner()`, consumed by
 * `session-stats-source.ts`'s `limits` computed) rather than a flat owner
 * list like the Analytics grid. Reuses the same owners verbatim — only
 * `sessionOwners` changes, so a caller renders each owner's state one at a
 * time by binding the same fake session id to a different `ownerKey` in
 * `PREVIEW_STATE_OWNERS`.
 */
export function fiveStateSnapshotForSession(
  now: number,
  sessionId: string,
  ownerKey: string,
  extraOwners: readonly PlanLimitOwnerSnapshot[] = [],
): PlanLimitsSnapshot {
  const snapshot = fiveStateSnapshot(now);
  return {
    ...snapshot,
    owners: [...snapshot.owners, ...extraOwners],
    sessionOwners: { [sessionId]: { ownerKey, modelScope: null } },
  };
}
