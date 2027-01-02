import {
  LOCALE_ID,
  computed,
  inject,
  linkedSignal,
  type Signal,
} from '@angular/core';
import {
  buildStatsLimitViewModel,
  sessionContextCue,
  sessionLimitSummary,
  type SessionStatsInputs,
  type StatsLimitLaneRun,
  type StatsLimitViewModel,
} from '@ptah-extension/chat-ui';
import {
  AgentMonitorStore,
  type MonitoredAgent,
} from '@ptah-extension/chat-streaming';
import type { TabState } from '@ptah-extension/chat-types';
import { TabManagerService, resolveTabModel } from '@ptah-extension/chat-state';
import { PlanLimitsStore } from '@ptah-extension/core';
import type {
  CliType,
  LocalTimeOptions,
  PlanLimitOwnerSnapshot,
  PlanLimitsSnapshot,
  SessionBudgetState,
  SessionStatsEntry,
} from '@ptah-extension/shared';
import {
  parseSessionStatsCache,
  planOwnerProviderId,
} from '@ptah-extension/shared';
import { usageTotalsFromSegments } from '../../components/molecules/agent-card/stats-bar.utils';
import { ChatStore } from '../chat.store';
import {
  injectMainProviderId,
  type MainProviderId,
} from '../vitals/usage-vitals.view';

/** What a stats host resolves; every getter is read reactively. */
export interface SessionStatsHost {
  /** Tab of a scoped view (SESSION_CONTEXT tile, Rail board); `null` in the main panel. */
  readonly tab: () => TabState | null;
  /** The host's resolved session id (main panel: ChatStore.currentSessionId()). */
  readonly sessionId: () => string | null;
  /** The host's budget (chat-view: resolvedSessionBudget; Rail: focusedTab()?.sessionBudget ?? null). */
  readonly budget: () => SessionBudgetState | null;
  /** When false, `inputs` is null (chat-view: the old strip mount rule, the view has messages). */
  readonly available: () => boolean;
}

export interface SessionStatsSource {
  /** The one set of session stats inputs; `null` only when `available()` is false. */
  readonly inputs: Signal<SessionStatsInputs | null>;
  /** Owner keys recorded at the session's lane runs, for the host's plan-limits scope. */
  readonly runOwnerKeys: Signal<readonly string[]>;
}

/**
 * Forward key: the system Claude lane joins `CliType` when its tuple member is
 * activated. Typed here first so the label exists before any run can carry it;
 * once `CliType` includes it, this union is just `CliType` again.
 */
type CliLabelKey = CliType | 'claude';

/** Product names of the lane CLIs, for runs that carry no display name. Exhaustive over `CliType`. */
const CLI_LABELS: Readonly<Record<CliLabelKey, string>> = {
  claude: 'Claude',
  codex: 'Codex',
  'codex-api': 'Codex',
  copilot: 'Copilot',
  cursor: 'Cursor',
  antigravity: 'Antigravity',
  opencode: 'OpenCode',
  pi: 'Pi',
  grok: 'Grok',
  kimi: 'Kimi Code',
  'ptah-cli': 'Ptah CLI',
};

/**
 * Map one lane run to the stats limit view-model input (TASK_2026_596,
 * Component 15). Every field comes from the run record; nothing is guessed.
 * - `restored` is the flag `loadCliSessions` sets, never inferred from status.
 * - `cliLabel` is the agent card's own display name; a run without one (a
 *   restored run) gets the CLI's product name, never the raw id.
 * - `modelScope` is the backend-resolved value; the UI never derives one from
 *   a model id string.
 * - `quotaOwner` and `usageTotals` pass through; absent or `null` reads
 *   unknown, never the current owner and never 0.
 */
export function toStatsLimitLaneRun(agent: MonitoredAgent): StatsLimitLaneRun {
  return {
    runId: agent.agentId,
    cli: agent.cli,
    ...(agent.cli === 'ptah-cli' && agent.ptahCliId
      ? { ptahCliId: agent.ptahCliId }
      : {}),
    cliLabel: agent.displayName || CLI_LABELS[agent.cli],
    ...(agent.displayName ? {} : { cliLabelSource: 'product' as const }),
    role: agent.role ?? null,
    model: agent.usageTotals?.model ?? agent.model ?? null,
    modelScope: agent.modelScope ?? null,
    status: agent.status,
    restored: agent.restored === true,
    startedAt: agent.startedAt,
    failureKind: agent.failureKind,
    quotaOwner: agent.quotaOwner,
    usageTotals:
      agent.usageTotals ?? usageTotalsFromSegments(agent.segments ?? []),
  };
}

/** Sorted, de-duplicated recorded owner keys; a run with no owner adds none. */
function recordedOwnerKeys(agents: readonly MonitoredAgent[]): string[] {
  const keys = new Set<string>();
  for (const agent of agents) {
    const key = agent.quotaOwner?.key;
    if (key) keys.add(key);
  }
  return [...keys].sort((a, b) => a.localeCompare(b));
}

function sameStrings(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

type SessionStatsCache = NonNullable<SessionStatsEntry['cache']>;

/** Structural equality, so an equal parse keeps the previous object (and its consumers idle). */
function sameSessionStatsCache(
  a: SessionStatsCache | null,
  b: SessionStatsCache | null,
): boolean {
  if (a === b) return true;
  return (
    a !== null &&
    b !== null &&
    a.ttl === b.ttl &&
    a.lastRequestAt === b.lastRequestAt &&
    a.expiresAt === b.expiresAt &&
    a.idleCompactAt === b.idleCompactAt
  );
}

/**
 * The owner a view shows for a session the host has not resolved yet.
 *
 * With a known main provider: the owner this view last showed while it is
 * still listed and belongs to the main provider, else the first listed owner
 * of the main provider (the same account the plan ring draws), else `null`.
 * An account of another provider is never kept: with Codex as the main
 * provider, a view that last showed a Claude session must not keep the Claude
 * limits for a Codex session.
 *
 * With an unknown main provider (`undefined` or `null`): the last shown owner
 * while it is still listed, else `null`.
 */
export function unresolvedSessionOwnerKey(
  last: string | null,
  owners: readonly PlanLimitOwnerSnapshot[],
  mainProviderId: MainProviderId,
): string | null {
  const lastOwner =
    last === null
      ? undefined
      : owners.find((entry) => entry.owner.key === last);
  if (mainProviderId === undefined || mainProviderId === null) {
    return lastOwner?.owner.key ?? null;
  }
  if (
    lastOwner?.owner.providerId === mainProviderId &&
    lastOwner.configured !== false
  ) {
    return lastOwner.owner.key;
  }
  // A retired account (known from saved evidence only) is the last choice.
  const accounts = owners.filter(
    (entry) => entry.owner.providerId === mainProviderId,
  );
  return (
    (accounts.find((entry) => entry.configured !== false) ?? accounts[0])?.owner
      .key ?? null
  );
}

/**
 * The one source of a session view's stats (SESSION, PLAN LIMITS, LANES).
 * A scoped view reads its tab's values; the main panel (no tab) reads the
 * ChatStore, so it shows the active session's figures. Registers no
 * plan-limits scope and starts no timer: the host keeps its own scope and
 * feeds it `runOwnerKeys`, and the clock is the store's shared tick.
 *
 * Call in an injection context.
 */
export function injectSessionStatsSource(
  host: SessionStatsHost,
): SessionStatsSource {
  const chatStore = inject(ChatStore);
  const planLimits = inject(PlanLimitsStore);
  const agentMonitorStore = inject(AgentMonitorStore);

  /** Explicit zone and zone-name locale for reset times; never a fixed UTC. */
  const limitTime: LocalTimeOptions = {
    timeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
    zoneNameLocale: inject(LOCALE_ID),
  };

  /** The backend session snapshot every stats figure comes from. */
  const snapshot = computed(() => {
    const tab = host.tab();
    return tab !== null ? (tab.sessionStats ?? null) : chatStore.sessionStats();
  });

  const liveModelStats = computed(() => {
    const tab = host.tab();
    return tab !== null
      ? (tab.liveModelStats ?? null)
      : chatStore.liveModelStats();
  });

  const compactionCount = computed(() => {
    const tab = host.tab();
    return tab !== null
      ? (tab.compactionCount ?? 0)
      : chatStore.compactionCount();
  });

  /**
   * Lane runs belong only to this view's own session (F58). A view with no
   * session gets none; a lane whose parent session is not resolved yet is in
   * no session's quota or lane tiles (exact parent match only).
   */
  const laneRuns = computed<readonly MonitoredAgent[]>(() => {
    const sessionId = host.sessionId();
    return sessionId ? agentMonitorStore.agentsOwnedBySession(sessionId) : [];
  });

  /**
   * Owner keys recorded at this session's runs, so the host also returns the
   * snapshots of past owners. Structural equality keeps streaming deltas from
   * re-triggering a load; only a changed key set does.
   */
  const runOwnerKeys = computed<readonly string[]>(
    () => recordedOwnerKeys(laneRuns()),
    { equal: sameStrings },
  );

  /** The provider that serves the main agent (`undefined`/`null` = unknown). */
  const mainProviderId = injectMainProviderId();
  const tabManager = inject(TabManagerService);

  /**
   * The provider whose account an unresolved session may show: the session's
   * own stored provider when the tab knows it, else the main provider. A
   * Codex session never borrows the Antigravity account because Antigravity
   * serves the main agent.
   */
  const ownerProviderId = computed<MainProviderId>(() => {
    const providerId = (host.tab() ?? tabManager.activeTab())?.providerId;
    return providerId ? planOwnerProviderId(providerId) : mainProviderId();
  });

  /**
   * The plan-limit owner this view shows. Plan limits are account-wide, and
   * the host resolves a session's owner only after that session's first turn
   * in this run. A session the host resolves always shows its own owner. A
   * session it has not resolved yet shows an owner of its own provider (the
   * main provider when unknown) only (see {@link unresolvedSessionOwnerKey}),
   * never the account of another provider that this view showed before.
   */
  const sessionOwnerKey = linkedSignal<
    {
      resolved: string | null;
      snapshot: PlanLimitsSnapshot | null;
      mainProviderId: MainProviderId;
    },
    string | null
  >({
    source: () => {
      const sessionId = host.sessionId();
      return {
        resolved: sessionId
          ? (planLimits.sessionOwner(sessionId)?.ownerKey ?? null)
          : null,
        snapshot: planLimits.snapshot(),
        mainProviderId: ownerProviderId(),
      };
    },
    computation: (source, previous) =>
      source.resolved ??
      unresolvedSessionOwnerKey(
        previous?.value ?? null,
        source.snapshot?.owners ?? [],
        source.mainProviderId,
      ),
  });

  /**
   * The session's own model, by the pill's rule (`resolveTabModel`): the tab
   * override, then the session's model. The global pick is left out on
   * purpose: reading it would construct `ModelStateService` here, whose
   * model-list RPC on construction kept hosts without it (the rail board)
   * unstable. Without an own model the inspector falls back to the latest
   * turn's model, which is what such a session last ran.
   */
  const currentModel = computed(
    () => resolveTabModel(host.tab() ?? tabManager.activeTab(), null).model,
  );

  /**
   * Plan-limit tiles and lane tiles; `null` before the first snapshot. Plan
   * limits belong to accounts, so they show before the session has an id.
   */
  const limits = computed<StatsLimitViewModel | null>(() => {
    const sessionId = host.sessionId();
    const limitsSnapshot = planLimits.snapshot();
    if (!limitsSnapshot) return null;
    const sessionOwner = sessionId ? planLimits.sessionOwner(sessionId) : null;
    return buildStatsLimitViewModel({
      sessionId,
      sessionOwnerKey: sessionOwnerKey(),
      // Backend-resolved scope only; the UI never parses the model id.
      sessionModelScope: sessionOwner?.modelScope ?? null,
      // The model this session runs, for the active pool when the backend
      // resolved no scope (TASK_2026_2402 V1).
      sessionModel: liveModelStats()?.model ?? currentModel() ?? null,
      owners: limitsSnapshot.owners,
      laneRuns: laneRuns().map(toStatsLimitLaneRun),
      now: planLimits.now(),
      time: limitTime,
      refreshFailed: planLimits.loadError(),
    });
  });

  /** Parsed once per snapshot change; a plan-limit clock tick keeps the same object. */
  const cache = computed(() => parseSessionStatsCache(snapshot()?.cache), {
    equal: sameSessionStatsCache,
  });

  const inputs = computed<SessionStatsInputs | null>(() => {
    if (!host.available()) return null;
    const live = liveModelStats();
    const limitView = limits();
    return {
      sessionId: host.sessionId(),
      snapshot: snapshot(),
      cache: cache(),
      liveModelStats: live,
      currentModel: currentModel(),
      compactionCount: compactionCount(),
      limits: limitView,
      budget: host.budget(),
      context: sessionContextCue(live),
      limitSummary: sessionLimitSummary(limitView),
    };
  });

  return { inputs, runOwnerKeys };
}
