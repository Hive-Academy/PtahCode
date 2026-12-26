import { planConnectionDisplayName } from '@ptah-extension/shared';
/**
 * Stats-grid limit view model (TASK_2026_596, Component 15; design §3 with
 * the Gate 1.7 amendments A1-A3).
 *
 * Pure: the clock (`now`), the time zone and the zone-name locale come in the
 * input, so the same snapshot renders the same text on every machine. Every
 * state decision is delegated to the shared plan-limit engine
 * (`classifyWindow` through `classifyLaneState`, `applicableLimits`,
 * `ownerRelation`); this file only arranges the results into tiles and text.
 *
 * Rules carried here:
 * - Unknown is never 0. A missing used value, token count or cost reads
 *   "unknown"; `usageTotals` that is `null` or absent is unknown.
 * - Lane usage never enters the session totals (Req 8.5): this model has no
 *   session token or cost field at all, only the lane tiles and their own
 *   subtotal.
 * - A lane run is judged on the owner recorded at its run (G3). A run with no
 *   valid recorded owner is "Unknown owner · owner not recorded" and never
 *   borrows the session's or any other owner's windows (R7).
 * - "Same account" only when `ownerRelation` says `same` (A1); "see plan
 *   tiles" replaces a window's detail only when a session plan tile renders
 *   that same window (A2).
 * - A snapshot listed from saved evidence alone arrives as
 *   `service-unavailable` (with `no-open-session` for a Claude account). It
 *   is shown as that owner's last-known evidence, by owner comparison, never
 *   as a live read failure. An Anthropic API-key owner arrives as
 *   `unsupported-auth` with no windows and is shown as unsupported.
 */
import type { PlanLimitWindow, QuotaOwnerRef } from '@ptah-extension/shared';
import {
  activeEstimatedExhaustion,
  activeWindowExhaustion,
  formatLocalAbsolute,
  formatRelative,
  formatToolUtc,
  FRESHNESS_MS,
  isActiveLimitEvidence,
  NEAR_LIMIT_PERCENT,
  ownerKeySuffix,
  resetPassage,
  usedPercent,
  windowModelScope,
  windowObservedAt,
} from '@ptah-extension/shared';
import {
  groupLaneRuns,
  laneGroupLabel,
  laneProviderKey,
  laneTile,
  runRow,
  subtotalTile,
} from './lane-tiles';
import { plainWindowLabel, sessionPlan, SPEND_TILE_PREFIX, type SessionPlan } from './plan-limit-tiles';
import { activePoolKeyFor, providerLimitCardVm, sharedActivePoolKey } from './provider-limit-card-vm';
import type {
  StatsLimitContext,
  StatsLimitViewModel,
  StatsLimitViewModelInput,
  OwnerLimitDetailRow,
  ProviderLaneLimitModel,
  PlanLimitTileModel,
  InspectorLaneRunDetail,
} from './stats-limit-view-model.types';

/**
 * The snapshot an unbound provider card may show. A `local-cli` reading
 * measures one CLI session on this machine, so a card that no run of this chat
 * binds cannot claim it. An account-level reading (`provider-api`, such as
 * Ollama Cloud's request meter) counts the whole account and stays.
 */
function unclaimedLocalUsage(
  snapshot: StatsLimitViewModelInput['owners'][number],
): StatsLimitViewModelInput['owners'][number] {
  if (snapshot.localUsage?.source !== 'local-cli') return snapshot;
  const { localUsage: _unclaimed, ...rest } = snapshot;
  return rest;
}

export function buildStatsLimitViewModel(
  input: StatsLimitViewModelInput,
): StatsLimitViewModel {
  const ctx: StatsLimitContext = {
    now: input.now,
    time: input.time,
    lane: {
      now: input.now,
      nearLimitPercent: NEAR_LIMIT_PERCENT,
      freshnessMs: FRESHNESS_MS,
    },
  };
  // Before the session exists no model is resolved: show the whole account.
  const session = input.sessionId === null ? everyScopePlan(input, ctx) : sessionPlan(input, ctx);
  const laneTiles = groupLaneRuns(input.laneRuns).map((runs) =>
    laneTile(runs, input.owners, session, ctx),
  );
  const refreshNotice = refreshFailedNotice(input);
  const inspectorRuns: InspectorLaneRunDetail[] = input.laneRuns.map(run => {
    const tile = laneTile([run], input.owners, session, ctx);
    const subgroup = tile.subgroups[0];
    return {
      runId: run.runId,
      cliLabel: run.cliLabel,
      role: run.role ?? null,
      row: runRow(run, 0, ctx),
      ownerText: subgroup?.ownerText ?? 'Unknown owner',
      notes: subgroup?.notes.map(note => note.text) ?? [],
      evidenceLines: [
        ...(subgroup?.evidenceLines ?? []),
        ...(subgroup?.cooldownLine ? [subgroup.cooldownLine] : []),
        ...(subgroup?.planTileChips.map(ref => {
          const planTile = session.tiles.find(tile => tile.id === ref.planTileId);
          return planTile ? `${planTile.label}: ${planTile.value} · ${planTile.resetLine} · ${planTile.sourceChips.join(', ')}` : ref.chip.text;
        }) ?? []),
      ],
      windows: subgroup?.windows ?? [],
    };
  });
  const providers = new Map<string, StatsLimitViewModelInput['laneRuns'][number][]>();
  for (const run of input.laneRuns) {
    const key = laneProviderKey(run);
    const group = providers.get(key) ?? [];
    group.push(run);
    providers.set(key, group);
  }
  const represented = new Set([input.sessionOwnerKey]);
  const providerLimits: ProviderLaneLimitModel[] = [...providers].map(([providerKey, runs]) => {
    const ownerKeys = [...new Set(runs.map(run => run.quotaOwner?.key).filter((key): key is string => !!key))];
    const ownerDetails = ownerKeys.flatMap(key => {
      const owner = input.owners.find(snapshot => snapshot.owner.key === key);
      if (!owner) return [ownerNote(key, 'Usage unknown')];
      const name = planConnectionDisplayName(owner.owner) ?? owner.owner.label;
      const plan = sessionPlan({ ...input, sessionOwnerKey: key, sessionModelScope: null }, ctx);
      const windows = inspectorPlanTiles(plan, input.now).filter(tile => tile.kind === 'window');
      if (!windows.length) return [ownerNote(name, 'Limits not tracked')];
      return windows.map(tile => ({
        owner: name,
        group: tile.window?.group ?? '',
        label: plainWindowLabel(tile.label, tile.window?.group),
        value: tile.value,
        // With no known reset, the line still says why ("reset unknown").
        reset: tile.window?.reset?.short ?? tile.resetLine,
        source: tile.sourceChips[0] ?? '',
        note: '',
        full: [name, tile.label, tile.value, tile.resetLine, ...tile.sourceChips]
          .filter(part => part !== '').join(', '),
      }));
    });
    const hasUnownedRun = runs.some(run => !run.quotaOwner);
    if (ownerKeys.length !== 1 || hasUnownedRun) {
      const multiple = ownerKeys.length > 1 || ownerKeys.length > 0 && hasUnownedRun;
      const id = `provider:${providerKey}`;
      const label = laneGroupLabel(runs);
      // No single owner, so no snapshot and no windows: the card is the
      // header, its notice and its footer. The notice carries the line the
      // retired `.provider-card` branch printed in its place (C2); an
      // untracked provider said "Usage not tracked", not "Limits not tracked".
      const message = multiple ? 'Multiple accounts' : 'Limits not tracked';
      return {
        id, label,
        ownerState: multiple ? 'multiple' as const : 'untracked' as const,
        windows: [],
        message,
        ownerDetails: hasUnownedRun ? [...ownerDetails, ownerNote('Unknown owner', 'Limits not tracked')] : ownerDetails,
        card: providerLimitCardVm({
          id, title: label, snapshot: null, activePoolKey: null,
          now: input.now, time: input.time,
          notice: multiple ? message : 'Usage not tracked',
        }),
      };
    }
    const ownerKey = ownerKeys[0];
    // Only this single-owner card shows the account. A "Multiple accounts"
    // group above shows none, so its owners stay available for the
    // configured-owner pass (issue #1807).
    represented.add(ownerKey);
    const ownerSnapshot = input.owners.find(snapshot => snapshot.owner.key === ownerKey);
    const scopes = [...new Set(runs.filter(run => run.quotaOwner?.key === ownerKey).map(run => run.modelScope ?? null))];
    // Lanes of one owner on different models: each scope keeps its own
    // windows (a model-scoped window carries its model in its label), and the
    // account-wide windows render once.
    const ownerPlan = mergePlans(scopes.map(scope =>
      sessionPlan({ ...input, sessionOwnerKey: ownerKey, sessionModelScope: scope }, ctx)));
    represented.add(ownerKey);
    // TASK_2026_2537_175d: one reading, one place. The owner rows list every
    // window of the account, while the charts above draw the windows of the
    // scopes in use, so the two overlap. A window that is drawn is removed
    // here, in the model, and never filtered again while rendering: a view
    // draws every row it is handed. A window that no chart shows, such as a
    // model family that no running lane uses, is kept, because dropping it
    // would lose the only reading of that family.
    const drawn = new Set(inspectorPlanTiles(ownerPlan, input.now)
      .filter(tile => tile.kind === 'window')
      .map(tile => `${tile.window?.group ?? ''}\u0000${plainWindowLabel(tile.label, tile.window?.group)}`));
    const ownerRows = ownerDetails.filter(row =>
      row.note !== '' || !drawn.has(`${row.group}\u0000${row.label}`));
    return providerRow(`provider:${providerKey}`, laneGroupLabel(runs), ownerPlan, ownerSnapshot, ownerRows, runs);
  });
  // Plan limits belong to accounts, not to sessions: every configured account
  // with a reading gets a card from the start, as on the Analytics page. An
  // account without a reading has a card only when this session uses it.
  // Two connections can share one key (a Codex home reports its ChatGPT plan
  // and its API spend), so connections are compared, not bare keys.
  const shownConnections = new Set(input.owners
    .filter((snapshot, index, owners) => represented.has(snapshot.owner.key)
      && owners.findIndex(other => other.owner.key === snapshot.owner.key) === index)
    .map(connectionKey));
  const rowIds = new Set<string>();
  for (const snapshot of input.owners) {
    const { key, providerId } = snapshot.owner;
    const connection = connectionKey(snapshot);
    if (snapshot.configured === false || shownConnections.has(connection)) continue;
    // A `local-cli` reading measures one CLI session on this machine, and this
    // card has no attributed runs, so those totals can belong to another
    // chat. A `provider-api` reading counts the account on every machine
    // (Ollama Cloud's request meter), so the card keeps it.
    const shown = unclaimedLocalUsage(snapshot);
    // No run names a model here, so the card lists the windows of every scope.
    const plan = everyScopePlan({ ...input, owners: [shown], sessionOwnerKey: key }, ctx);
    if (!plan.tiles.some(isSpendTile) && !hasReading(shown, input.now)) continue;
    const base = `provider:owner:${key}`;
    const id = rowIds.has(base) ? `${base}:${providerId}` : base;
    const row = providerRow(id, sessionProviderLabel(shown.owner), plan, shown, [], []);
    rowIds.add(id);
    shownConnections.add(connection);
    providerLimits.push(row);
  }

  function providerRow(
    id: string,
    label: string,
    ownerPlan: SessionPlan,
    ownerSnapshot: StatsLimitViewModelInput['owners'][number] | undefined,
    ownerDetails: readonly OwnerLimitDetailRow[],
    runs: StatsLimitViewModelInput['laneRuns'],
  ): ProviderLaneLimitModel {
    const tiles = inspectorPlanTiles(ownerPlan, input.now);
    const hasWindowTile = tiles.some(tile => tile.kind === 'window');
    const windows = tiles.filter(tile =>
      tile.kind === 'window' || tile.kind === 'cooldown' || tile.kind === 'evidence'
      // An account-level meter (Ollama Cloud's request count) describes the
      // whole account, so the card shows it when the provider reports no
      // allowance window. A `local-cli` tile measures one CLI session, and
      // the lane subtotal already carries that for this chat.
      || tile.kind === 'local-usage' && ownerSnapshot?.localUsage?.source === 'provider-api'
      // Credits and allowances are the reading of an account without windows.
      || !hasWindowTile && isAllowanceTile(tile)
      || tile.kind === 'status' && tile.id.startsWith('plan-status:') && ownerSnapshot?.status !== 'no-usage-source');
    const accountId = ownerAccountId(ownerPlan.owner);
    // Usage values the lane tiles already format, reused for a usage-only card.
    const usage = runs.length ? subtotalTile(runs, 1) : null;
    const card = providerLimitCardVm({
      id, title: label, snapshot: ownerSnapshot ?? null,
      activePoolKey: ownerSnapshot
        ? sharedActivePoolKey(ownerSnapshot.owner.providerId, runs)
        : null,
      now: input.now, time: input.time, accountId: accountId ?? undefined,
      usage,
      hasValueTile: windows.some(isValueTile),
      notice: cardNotice(windows) ?? (ownerSnapshot ? null : 'Usage unknown'),
      ...planApplicable(ownerPlan),
    });
    return {
      id, label,
      ownerState: 'single' as const, windows,
      ...(accountId && { accountId }),
      ...(ownerPlan.source && { source: ownerPlan.source }),
      ...(ownerPlan.indicator && { indicator: ownerPlan.indicator }),
      message: ownerSnapshot?.status === 'no-usage-source'
        ? card.usageOnly?.reason ?? 'No usage source'
        : windows.length > 0 ? '' : 'Usage unknown',
      ownerDetails,
      card,
    };
  }
  const sessionProviderAccountId = ownerAccountId(session.owner);
  const sessionSnapshot = input.owners.find(snapshot => snapshot.owner.key === input.sessionOwnerKey);
  const sessionPlanTiles = inspectorPlanTiles(session, input.now);
  // Built for every session, with or without a snapshot (C2): the rail has one
  // card anatomy, so an unresolved account renders the same card with its
  // reason as the notice instead of a second, hand-written block.
  const sessionProviderCard = providerLimitCardVm({
    id: 'session-provider',
    title: session.owner ? sessionProviderLabel(session.owner) : 'Session',
    snapshot: sessionSnapshot ?? null,
    // The backend resolves no scope for a main-chat session, so the session's
    // own model picks the pool (TASK_2026_2402 V1); a resolved scope still wins.
    activePoolKey: sessionSnapshot
      ? activePoolKeyFor(sessionSnapshot.owner.providerId, null, input.sessionModelScope)
        ?? activePoolKeyFor(sessionSnapshot.owner.providerId, input.sessionModel, null)
      : null,
    now: input.now, time: input.time, accountId: sessionProviderAccountId ?? undefined,
    hasValueTile: sessionPlanTiles.some(isValueTile),
    notice: sessionSnapshot
      ? cardNotice(sessionPlanTiles)
      : unreadableStatusNotice(sessionPlanTiles) ?? cardNotice(sessionPlanTiles),
    ...planApplicable(session),
  });
  return {
    ...(session.indicator && { indicator: session.indicator }),
    ...(refreshNotice !== undefined && { refreshNotice }),
    planTiles: sessionPlanTiles,
    ...(sessionProviderAccountId && { sessionProviderAccountId }),
    ...(session.source && { sessionProviderSource: session.source }),
    sessionProviderCard,
    ...(session.owner && {
      sessionProviderLabel: sessionProviderLabel(session.owner),
    }),
    laneTiles,
    inspectorRuns,
    providerLimits,
    ...(input.laneRuns.length > 0 && {
      subtotal: subtotalTile(input.laneRuns, laneTiles.length),
    }),
    lanesCount: input.laneRuns.length,
  };
}

/** The windows and owner-level evidence a plan applies, for the dense card. */
function planApplicable(plan: SessionPlan) {
  return {
    applicableWindows: [...plan.renderedWindows.values()].map(entry => entry.window),
    evidence: [...plan.renderedEvidence],
  };
}

/** One connection of one account, as the Analytics page tells them apart. */
function connectionKey({ owner, apiKeyUsage }: StatsLimitViewModelInput['owners'][number]): string {
  const id = owner.providerId === 'openai-codex' && apiKeyUsage ? 'codex-api' : owner.providerId;
  return `${id}:${owner.key}`;
}

/**
 * True when an account reports usage, a balance or an active limit, not only
 * a status: the rule that groups the accounts of the Analytics page
 * (`groupProviderAccounts`). API spend is read from its tile instead, because
 * an API account without recorded spend has nothing to show here. Token
 * history (`activity`) does not count either: this section has no tile for it.
 */
function hasReading(
  snapshot: StatsLimitViewModelInput['owners'][number],
  now: number,
): boolean {
  return !!snapshot.localUsage
    || snapshot.windows.some(window =>
      usedPercent(window.used) !== undefined
      || (window.used?.kind === 'amount' && Number.isFinite(window.used.amount))
      || activeWindowExhaustion(window, now) !== undefined
      || activeEstimatedExhaustion(window, now) !== undefined)
    || [snapshot, ...(snapshot.allowances ?? [])].some(entry => !!entry.credits)
    || !!snapshot.individualAllowance || !!snapshot.allowances?.some(entry => entry.individual)
    || snapshot.ownerEvidence.some(evidence => isActiveLimitEvidence(evidence, now))
    || (snapshot.cooldown?.until ?? 0) > now;
}

function isAllowanceTile(tile: PlanLimitTileModel): boolean {
  return tile.id.startsWith('plan-allowance:');
}

/** A tile that shows spend or a balance, so the card is not "not tracked". */
function isValueTile(tile: PlanLimitTileModel): boolean {
  return isSpendTile(tile) || isAllowanceTile(tile);
}

function isSpendTile(tile: PlanLimitTileModel): boolean {
  return tile.id.startsWith(SPEND_TILE_PREFIX);
}

/**
 * Every status line a dense card keeps visible: the read failure, a stale
 * "refresh failed" status, the retry cooldown and estimate-only limit hits.
 * The card replaces these tiles, so their text must survive here. Active
 * limit hits are not repeated: the card adds its own hit notice.
 */
function cardNotice(tiles: readonly PlanLimitTileModel[]): string | null {
  const lines: string[] = [];
  const failure = tiles.find(tile => tile.unavailableReason)?.unavailableReason;
  if (failure) lines.push(failure);
  for (const tile of tiles) {
    if (tile.kind === 'status' && tile.id.startsWith('plan-status:')
      && !isSpendTile(tile) && !tile.unavailableReason) {
      lines.push(`${tile.value}: ${tile.resetLine}`);
    } else if (tile.kind === 'cooldown') {
      lines.push(`${tile.label}: ${tile.value}`);
    } else if (tile.kind === 'evidence' && tile.chip?.text === 'Estimate only') {
      lines.push(`${tile.label} (unconfirmed estimate) · ${tile.resetLine}`);
    }
  }
  return lines.length > 0 ? lines.join('. ') : null;
}

/**
 * The session has no owner snapshot: its plan tiles are one status tile whose
 * detail lines said why ("account not resolved", "no usage data"). The retired
 * `.provider-card` branch showed those lines in a tooltip; the card prints its
 * notice as plain text, so they join the notice here instead of being lost
 * (C2: no message disappears).
 */
function unreadableStatusNotice(
  tiles: readonly PlanLimitTileModel[],
): string | null {
  const tile = tiles.find(entry => entry.unavailableReason);
  const reason = tile?.unavailableReason;
  if (!tile || reason === undefined) return null;
  return [reason, ...tile.detailLines.filter(line => line !== reason)].join(' ');
}

/**
 * One plan from the per-scope plans of a single owner: tiles deduplicated by
 * id in first-seen order, and the most severe indicator (at-limit over near).
 */
function mergePlans(plans: readonly SessionPlan[]): SessionPlan {
  const [first, ...rest] = plans;
  if (rest.length === 0) return first;
  const tiles = new Map<string, PlanLimitTileModel>();
  const renderedWindows = new Map(first.renderedWindows);
  const renderedEvidence = new Set(first.renderedEvidence);
  const hasWindows = (plan: SessionPlan) => plan.tiles.some(tile => tile.kind === 'window');
  const anyWindows = plans.some(hasWindows);
  for (const plan of plans) {
    // A scope with no windows of its own reports "usage unavailable"; that
    // status is wrong for the owner when another scope rendered windows.
    const skipStatus = anyWindows && !hasWindows(plan);
    for (const tile of plan.tiles) {
      if (skipStatus && tile.kind === 'status') continue;
      if (!tiles.has(tile.id)) tiles.set(tile.id, tile);
    }
    for (const [key, entry] of plan.renderedWindows) renderedWindows.set(key, entry);
    for (const evidence of plan.renderedEvidence) renderedEvidence.add(evidence);
  }
  const indicator = plans.find(plan => plan.indicator?.state === 'at-limit')?.indicator
    ?? plans.find(plan => plan.indicator)?.indicator;
  return {
    ...first,
    tiles: [...tiles.values()],
    renderedWindows,
    renderedEvidence,
    ...(indicator && { indicator }),
  };
}

/**
 * The session owner's plan with the windows of every model scope (Claude's
 * Opus week), as the Analytics page lists them.
 */
function everyScopePlan(input: StatsLimitViewModelInput, ctx: StatsLimitContext): SessionPlan {
  const snapshot = input.owners.find(entry => entry.owner.key === input.sessionOwnerKey);
  const scopes = new Set<string | null>([
    null,
    ...(snapshot?.windows ?? []).map(window => windowModelScope(window) ?? null),
    ...(snapshot?.ownerEvidence ?? []).map(evidence => evidence.modelScope ?? null),
  ]);
  return mergePlans([...scopes].map(sessionModelScope => sessionPlan({ ...input, sessionModelScope }, ctx)));
}

function ownerNote(owner: string, note: string): OwnerLimitDetailRow {
  return { owner, note, group: '', label: '', value: '', reset: '', source: '' };
}

/** The sibling producer may supply a group on newer snapshots. */
function windowGroupOf(window: PlanLimitWindow): string | undefined {
  if ('group' in window && typeof window.group === 'string') {
    return window.group.trim() || undefined;
  }
  return undefined;
}

function inspectorPlanTiles(plan: SessionPlan, now: number): PlanLimitTileModel[] {
  return plan.tiles.map(tile => {
    if (!tile.window) return tile;
    const window = plan.renderedWindows.get(tile.id)?.window;
    if (!window) return tile;
    const reset = tile.window.state === 'limit-reached'
      ? activeWindowExhaustion(window, now)?.resetsAt ?? window.resetsAt
      : tile.window.state === 'reset-usage-unknown'
        ? resetPassage(window, now)?.nextResetAt
        : window.resetsAt;
    const resetTime = reset === undefined ? undefined : {
      short: formatRelative(reset, now).replace(/^in /, ''),
      full: formatToolUtc(reset),
    };
    return {
      ...tile,
      window: {
        ...tile.window,
        group: windowGroupOf(window) ?? null,
        ...(resetTime && resetTime.full !== 'unknown' && { reset: resetTime }),
      },
    };
  });
}

function ownerAccountId(owner: QuotaOwnerRef | undefined): string | null {
  return owner && owner.identityKind !== 'unknown' ? ownerKeySuffix(owner.key) : null;
}

/** Provider names of plan-limit owners, as the host labels them. */
const OWNER_PROVIDER_NAMES: Readonly<Record<string, string>> = {
  anthropic: 'Claude',
  'ollama-cloud': 'Ollama Cloud',
  opencode: 'OpenCode',
  'opencode-go': 'OpenCode',
  'opencode-zen': 'OpenCode',
  grok: 'Grok',
};

/**
 * The provider name of the session's owner. An unlisted provider shows the
 * owner's own label: the name is never assumed to be Claude.
 */
function sessionProviderLabel(owner: QuotaOwnerRef): string {
  const connection = planConnectionDisplayName(owner);
  if (connection) return connection;
  return Object.hasOwn(OWNER_PROVIDER_NAMES, owner.providerId)
    ? OWNER_PROVIDER_NAMES[owner.providerId]
    : owner.label;
}

/**
 * "Refresh failed — showing last observed data", with the newest host
 * observation among the held owners when there is one. Absent when the pull
 * succeeded or nothing is held (the empty placeholder has no owners). The
 * window states keep their own age-based classification.
 */
function refreshFailedNotice(
  input: StatsLimitViewModelInput,
): string | undefined {
  if (input.refreshFailed !== true || input.owners.length === 0) {
    return undefined;
  }
  const observedAt = newestObservation(input.owners);
  return observedAt === undefined
    ? 'Refresh failed — showing last observed data'
    : `Refresh failed — showing last observed data (observed ${formatLocalAbsolute(observedAt, input.now, input.time)})`;
}

function newestObservation(
  owners: StatsLimitViewModelInput['owners'],
): number | undefined {
  let newest: number | undefined;
  for (const owner of owners) {
    const instants = [
      ...owner.windows.map(windowObservedAt),
      ...owner.ownerEvidence.map((evidence) => evidence.observedAt),
    ];
    for (const instant of instants) {
      if (Number.isFinite(instant) && (newest === undefined || instant > newest)) {
        newest = instant;
      }
    }
  }
  return newest;
}
