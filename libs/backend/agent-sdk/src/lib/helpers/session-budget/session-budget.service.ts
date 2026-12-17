/**
 * SessionBudgetService (TASK_2026_597 N7, decision 13) — the session budget
 * stage machine.
 *
 * Maps the displayed stats figure (the SAME `SessionStatsEntry` the chat chip
 * renders; no second counter) to a stage. The budget is advisory: it never
 * refuses or holds a send. The UI renders the stage; at `handoff` it offers
 * the user a button that sends an ordinary chat message asking the agent to
 * write its own handoff.
 *
 * At `tighten`, session control receives an auto-compact window request
 * using `tightenWindowTokens`, which defaults to 200,000 tokens. An explicit
 * `null` keeps the stage advisory and records `reason: 'disabled'`.
 *
 * State is keyed by `snapshot.sessionId` (the real SDK id, F1), held in memory
 * (one entry per live session, released on session end) and never persisted:
 * after a restart the stage is recomputed from the resume snapshot, and
 * compactions start over.
 *
 * `observe` is synchronous because its result rides on the result-stats
 * broadcast. The tighten action runs after it returns, serialised per
 * session; its outcome (window) is carried by the next published state. No
 * timers, no polling.
 *
 * Fails open: no figure → `unknown`; an action failure sets its state field,
 * WARNs once per session and failure kind, and the stage still advances.
 */

import { inject, injectable } from 'tsyringe';
import { Logger, TOKENS } from '@ptah-extension/vscode-core';
import type {
  SessionBudgetConfig,
  SessionBudgetRotation,
  SessionBudgetStage,
  SessionBudgetState,
  SessionBudgetWindow,
  SessionId,
  SessionStatsEntry,
} from '@ptah-extension/shared';
import { SDK_TOKENS } from '../../di/tokens';
import type { SessionLifecycleManager } from '../session-lifecycle-manager';
import type { SessionStatsOwnerService } from '../../session-stats/session-stats-owner.service';
import { SessionBudgetConfigProvider } from './session-budget-config.provider';
import { SessionRotationAdvisor } from '../compaction/session-rotation-advisor';
import { MainThreadNoticeQueue } from '../main-thread-notice-queue';
import { SessionBudgetHandoff, type HandoffRoute } from './session-budget-handoff';
import {
  acceptsSessionBudgetSnapshot,
  evaluateSessionBudget,
  higherSessionBudgetStage,
  nextSessionBudgetStage,
  sessionBudgetStageRank,
  type SessionBudgetFigure,
} from './session-budget-stage';

/** Session-control surface the budget needs (the lifecycle manager). */
export type SessionBudgetSessionControl = Pick<
  SessionLifecycleManager,
  'applySessionAutoCompactWindow'
>;

export type SessionBudgetStatsSource = Pick<SessionStatsOwnerService, 'leaseOf'> &
  Partial<Pick<SessionStatsOwnerService, 'snapshot'>>;

type BoundaryPublisher = (
  snapshot: SessionStatsEntry,
  budget: SessionBudgetState,
) => Promise<void>;

export type SessionBudgetConfigSource = Pick<
  SessionBudgetConfigProvider,
  'getConfig'
>;

export type SessionBudgetRotationAdvisor = Pick<
  SessionRotationAdvisor,
  'evaluate' | 'current' | 'release'
>;

export type SessionBudgetNoticeQueue = Pick<MainThreadNoticeQueue, 'clear' | 'post' | 'withdraw'>;

/**
 * The display-only live stage `observeLive` reports (D25): `undefined` keeps
 * what the webview shows, `null` clears it, a value sets it.
 */
export type SessionBudgetLiveStage = 'handoff' | 'limit' | null | undefined;

/**
 * `window.target` when the tighten stage is advisory only
 * (`tightenWindowTokens` is explicitly `null`).
 */
export const SESSION_BUDGET_NO_WINDOW_TARGET = 0;

/**
 * Released ids remembered so a late result or compaction cannot recreate
 * their entry; the oldest is forgotten past this many.
 */
const RELEASED_IDS_CAP = 1024;

const UNKNOWN_RANK = sessionBudgetStageRank('unknown');
const TIGHTEN_RANK = sessionBudgetStageRank('tighten');
const HANDOFF_RANK = sessionBudgetStageRank('handoff');
const LIMIT_RANK = sessionBudgetStageRank('limit');

const TURN_TOOL_THRESHOLD = 60;
const TURN_TOOL_NOTICE =
  `At least ${TURN_TOOL_THRESHOLD} tool calls requested this turn. ` +
  'Consider delegating remaining edits or handing off at the next milestone.';

interface BudgetEntry {
  /** Drop the IDs on disable, but never post twice within a turn. */
  turnToolIds?: Set<string>;
  turnToolNoticePosted?: boolean;
  readonly sessionId: string;
  readonly handoff: SessionBudgetHandoff;
  /** Last accepted snapshot; re-evaluated on compaction. */
  snapshot: SessionStatsEntry | null;
  /** Figure and stage; `null` before the first figure or while disabled. */
  figure: SessionBudgetFigure | null;
  /** Only an active stream may raise the floor from provisional usage. */
  liveSnapshot: SessionStatsEntry | null;
  liveFigure: SessionBudgetFigure | null;
  floor: SessionBudgetStage;
  /** Before confirmation only a compaction trigger survives a change of measure. */
  provisionalMeasure?: SessionBudgetFigure['measure'];
  compactionFloor?: SessionBudgetStage;
  floorKey: string | null;
  /** Highest live stage rank already logged in this turn. */
  liveLoggedRank: number;
  /** Settings the figure was computed with (a change resets the stage). */
  configKey: string | null;
  compactions: number;
  pendingCompletion?: {
    readonly postCompactionContextTokens: number | null;
    readonly effectiveAutoCompactWindowTokens: number | null;
  };
  /** Highest stage rank whose action already ran (once per stage entry). */
  actedRank: number;
  window?: SessionBudgetWindow;
  /** Failure kinds already WARNed for this session. */
  readonly warned: Set<string>;
  /** Tail of the serialised stage-action chain; never rejects. */
  actions: Promise<void>;
}

type ObserveSource = 'live' | 'loaded';

function configKeyOf(config: SessionBudgetConfig): string {
  // Auto handoff controls routing, not the measured stage.
  const { autoHandoffAtLimit: _autoHandoff, ...measured } = config;
  return JSON.stringify(measured);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Display rank of a stage: `handoff`, `limit`, or none (`unknown`). */
function displayRankOf(stage: SessionBudgetStage | undefined): number {
  if (!stage) return UNKNOWN_RANK;
  const rank = sessionBudgetStageRank(stage);
  if (rank >= LIMIT_RANK) return LIMIT_RANK;
  return rank >= HANDOFF_RANK ? HANDOFF_RANK : UNKNOWN_RANK;
}

@injectable()
export class SessionBudgetService {
  private readonly entries = new Map<string, BudgetEntry>();
  private boundaryPublisher?: BoundaryPublisher;
  /**
   * Ids released in this process (insertion order, capped). A figure or
   * compaction for one of them is dropped until a new run owns the session
   * again (its stats owner exists) or the user loads it.
   */
  private readonly released = new Map<string, HandoffRoute>();

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(SessionBudgetConfigProvider)
    private readonly configSource: SessionBudgetConfigSource,
    @inject(SDK_TOKENS.SDK_SESSION_STATS_OWNER)
    private readonly statsOwner: SessionBudgetStatsSource,
    @inject(SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER)
    private readonly sessionControl: SessionBudgetSessionControl,
    @inject(SessionRotationAdvisor)
    private readonly rotationAdvisor: SessionBudgetRotationAdvisor,
    /** Absent in callers that construct the service without one: nothing to clear. */
    @inject(MainThreadNoticeQueue)
    private readonly noticeQueue?: SessionBudgetNoticeQueue,
  ) {}

  /**
   * Live result snapshot. `undefined` (no snapshot this result) returns
   * `undefined`: the consumer keeps the last state it has (F5).
   */
  observe(
    snapshot: SessionStatsEntry | undefined,
  ): SessionBudgetState | null | undefined {
    if (!snapshot) return undefined;
    return this.accept(snapshot, 'live');
  }

  /**
   * Resume snapshot. `null` (no stats on resume) keeps the state. A snapshot
   * without `revision` is accepted only when the session has no state yet.
   * Stage actions are not run here; the first live figure runs them.
   */
  observeLoaded(
    snapshot: SessionStatsEntry | null,
  ): SessionBudgetState | null | undefined {
    if (!snapshot) return undefined;
    return this.accept(snapshot, 'loaded');
  }

  setBoundaryPublisher(publisher: BoundaryPublisher | undefined): void {
    this.boundaryPublisher = publisher;
  }

  /** Read the freshest budget without publishing it as a turn result. */
  current(sessionId: string): SessionBudgetFigure | undefined {
    const entry = this.entries.get(sessionId);
    return entry?.liveFigure ?? entry?.figure ?? undefined;
  }

  /** Independent of token stages and automatic handoff routing. */
  observeToolUses(sessionId: string, ids: readonly string[]): void {
    if (!this.noticeQueue || !ids.length) return;
    const entry = this.trackedEntry(sessionId, 'live');
    if (!entry) return;
    try {
      if (!this.configSource.getConfig().enabled) {
        this.clearToolUses(entry);
        return;
      }
    } catch (error: unknown) {
      // degradation-audit: reported — skip this frame and retry config on the next tool request.
      this.warnOnce(entry, sessionId, 'observe-tool-uses', error);
      return;
    }
    if (entry.turnToolNoticePosted) return;
    const seen = (entry.turnToolIds ??= new Set<string>());
    for (const id of ids) {
      seen.add(id);
      if (seen.size === TURN_TOOL_THRESHOLD) {
        entry.turnToolNoticePosted = true;
        entry.turnToolIds = undefined;
        this.noticeQueue.post(sessionId, TURN_TOOL_NOTICE);
        return;
      }
    }
  }

  /** Synchronous per-message path. Never advances rotation or the window. */
  observeInTurn(snapshot: SessionStatsEntry): SessionBudgetFigure | undefined {
    return this.estimate(snapshot, true) ?? undefined;
  }

  /** The throttled display callback must never initiate a stage action. */
  observeLive(snapshot: SessionStatsEntry): SessionBudgetLiveStage {
    const figure = this.estimate(snapshot, false);
    if (!figure) return figure;
    const rank = displayRankOf(figure.stage);
    if (rank === LIMIT_RANK) return 'limit';
    return rank === HANDOFF_RANK ? 'handoff' : null;
  }

  private estimate(
    snapshot: SessionStatsEntry,
    active: boolean,
  ): SessionBudgetFigure | null | undefined {
    if (snapshot.provisional !== true) return undefined;
    const sessionId = snapshot.sessionId;
    try {
      const config = this.configSource.getConfig();
      if (!config.enabled) {
        const stale = this.entries.get(sessionId);
        if (stale) this.resetBudget(stale);
        return null;
      }
      const entry = this.trackedEntry(sessionId, 'live');
      if (!entry) return undefined;
      const revision = snapshot.revision ?? -1;
      if (revision < (entry.figure?.revision ?? -1) ||
          revision < (entry.liveFigure?.revision ?? -1)) return undefined;
      this.prepareFloor(entry, config);
      if (entry.liveFigure && entry.liveFigure.revision === snapshot.revision) {
        return active ? undefined : entry.liveFigure;
      }
      return this.evaluateEstimate(entry, snapshot, config, active);
    } catch (error: unknown) {
      // degradation-audit: reported - leave the result and display paths intact.
      this.warnOnce(this.entries.get(sessionId), sessionId, 'observe-live', error);
      return undefined;
    }
  }

  private evaluateEstimate(
    entry: BudgetEntry,
    snapshot: SessionStatsEntry,
    config: SessionBudgetConfig,
    active: boolean,
  ): SessionBudgetFigure | undefined {
    const previous = entry.figure && entry.configKey === entry.floorKey
      ? this.composeState(entry, entry.figure, config)
      : null;
    const measured = evaluateSessionBudget({
      snapshot,
      config,
      previous,
      compactions: entry.compactions,
      resetStage: true,
      resetMeasure: false,
      ...(active && entry.pendingCompletion),
    });
    if (previous && measured.measure !== previous.measure) {
      this.logger.debug(
        `[SessionBudget] Ignored a live estimate measured as ${measured.measure} (authoritative ${previous.measure}) for ${entry.sessionId}`,
      );
      return undefined;
    }
    const from = this.compatibleFloor(entry, measured);
    const figure = { ...measured, stage: higherSessionBudgetStage(from, measured.stage) };
    if (active) {
      if (!previous) entry.provisionalMeasure = measured.measure;
      entry.liveSnapshot = snapshot;
      entry.liveFigure = figure;
      entry.floor = figure.stage;
      entry.handoff.consider(from, figure, config);
      entry.pendingCompletion = undefined;
    }
    this.logLiveStage(entry, from, figure);
    return figure;
  }

  private compatibleFloor(
    entry: BudgetEntry,
    measured: SessionBudgetFigure,
  ): SessionBudgetStage {
    return entry.provisionalMeasure && entry.provisionalMeasure !== measured.measure
      ? entry.compactionFloor ?? 'unknown'
      : entry.floor;
  }

  private clearEstimate(entry: BudgetEntry): void {
    entry.liveSnapshot = null;
    entry.liveFigure = null;
    entry.liveLoggedRank = UNKNOWN_RANK;
  }

  private clearToolUses(entry: BudgetEntry): void {
    entry.turnToolIds = undefined;
    if (entry.turnToolNoticePosted) {
      this.noticeQueue?.withdraw(entry.sessionId, TURN_TOOL_NOTICE);
    }
  }

  private resetBudget(entry: BudgetEntry): void {
    this.clearToolUses(entry);
    entry.handoff.settle();
    this.clearEstimate(entry);
    entry.figure = null;
    entry.configKey = null;
    entry.floorKey = null;
    entry.floor = 'unknown';
    entry.provisionalMeasure = undefined;
    entry.compactionFloor = undefined;
    entry.pendingCompletion = undefined;
    entry.actedRank = UNKNOWN_RANK;
  }

  private prepareFloor(entry: BudgetEntry, config: SessionBudgetConfig): void {
    const key = configKeyOf(config);
    if (!config.autoHandoffAtLimit) entry.handoff.settle();
    if (entry.floorKey !== null && entry.floorKey !== key) {
      entry.handoff.settle();
      this.clearEstimate(entry);
      entry.floor = 'unknown';
      entry.provisionalMeasure = undefined;
      entry.compactionFloor = undefined;
      entry.pendingCompletion = undefined;
    }
    entry.floorKey = key;
  }

  /** Stream teardown targets only budget work, preserving other producers. */
  onBudgetStreamEnd(sessionId: string): void {
    const entry = this.entries.get(sessionId);
    if (!entry) return;
    this.clearToolUses(entry);
    entry.turnToolNoticePosted = false;
    // A result already cleared its estimate and settled its notice. Consume
    // this signal before publishing so overlapping teardown paths send once.
    const unsettled =
      entry.liveFigure !== null || entry.handoff.hasPendingNotice;
    const route = entry.handoff.settle();
    this.clearEstimate(entry);
    if (unsettled && route === 'boundary') void this.publishBoundary(entry);
  }

  /** Repaint eligibility using confirmed totals at the owner's current revision. */
  private async publishBoundary(entry: BudgetEntry): Promise<void> {
    if (!this.boundaryPublisher) return;
    try {
      const config = this.configSource.getConfig();
      if (
        !config.enabled ||
        !entry.handoff.allowsBoundary(config.autoHandoffAtLimit) ||
        entry.floorKey !== configKeyOf(config)
      ) {
        return;
      }
      const snapshot =
        this.statsOwner.snapshot?.(entry.sessionId) ?? entry.snapshot;
      if (!snapshot || snapshot.provisional) return;
      const figure = this.confirmedFigure(entry, snapshot, config);
      if (sessionBudgetStageRank(figure.stage) < HANDOFF_RANK) return;
      await this.boundaryPublisher(
        snapshot,
        this.composeState(entry, figure, config),
      );
    } catch (error: unknown) {
      this.warnOnce(entry, entry.sessionId, 'boundary publication', error);
    }
  }

  /** Also clear notices from other producers before releasing the pump. */
  onTurnTerminal(sessionId: string): void {
    this.onBudgetStreamEnd(sessionId);
    this.noticeQueue?.clear(sessionId);
  }

  /**
   * One main-loop `compact_boundary` (F8). Counts toward the
   * `handoffAfterCompactions` trigger; in memory only.
   */
  recordCompaction(
    sessionId: string,
    completion?: {
      readonly postCompactionContextTokens: number | null;
      readonly effectiveAutoCompactWindowTokens: number | null;
    },
  ): void {
    const entry = this.trackedEntry(sessionId, 'live');
    if (!entry) return;
    entry.compactions += 1;
    const config = this.configSource.getConfig();
    if (!config.enabled) {
      this.resetBudget(entry);
      return;
    }
    this.prepareFloor(entry, config);
    entry.pendingCompletion = completion;
    if (completion && entry.configKey !== entry.floorKey) {
      // A simultaneous spend limit can hide a qualifying compaction.
      entry.compactionFloor = nextSessionBudgetStage({
        ...completion,
        compactions: entry.compactions,
        handoffAfterCompactions: config.handoffAfterCompactions,
        band: 'unknown',
        previous: entry.compactionFloor ?? null,
        resetStage: false,
      });
    }
    if (entry.liveSnapshot) {
      this.evaluateEstimate(entry, entry.liveSnapshot, config, true);
    } else if (entry.snapshot && entry.figure) {
      const from = entry.floor;
      const figure = this.applyEvaluation(entry, config, true, completion);
      if (figure) entry.handoff.consider(from, figure, config);
    }
  }

  /**
   * Session end: drop its state, rotation advisory and pending main-thread
   * notices included, and remember the id so a late result or compaction does
   * not bring the entry back.
   */
  release(sessionId: string): void {
    const route = this.entries.get(sessionId)?.handoff.settle() ??
      this.released.get(sessionId) ?? 'available';
    this.entries.delete(sessionId);
    this.rotationAdvisor.release(sessionId);
    this.noticeQueue?.clear(sessionId);
    this.released.delete(sessionId);
    this.released.set(sessionId, route);
    if (this.released.size > RELEASED_IDS_CAP) {
      const oldest = this.released.keys().next();
      if (!oldest.done) this.released.delete(oldest.value);
    }
  }

  /** Disposal: drop every session's state and pending notices. */
  clearAll(): void {
    for (const sessionId of this.entries.keys()) {
      this.rotationAdvisor.release(sessionId);
      this.noticeQueue?.clear(sessionId);
    }
    this.entries.clear();
    this.released.clear();
  }

  // ---------------------------------------------------------------------------
  // Evaluation
  // ---------------------------------------------------------------------------

  private accept(
    snapshot: SessionStatsEntry,
    source: ObserveSource,
  ): SessionBudgetState | null | undefined {
    try {
      // Track first so a failed config read can be warned once per session.
      const entry = this.trackedEntry(snapshot.sessionId, source);
      if (!entry) return null;
      const config = this.configSource.getConfig();
      if (!config.autoHandoffAtLimit) entry.handoff.settle();
      // A reconnect can stamp old confirmed totals with the live revision.
      // It must neither replace the estimate nor claim the boundary route.
      if (
        source === 'loaded' &&
        config.enabled &&
        (entry.liveFigure || entry.handoff.hasPendingNotice) &&
        entry.floorKey === configKeyOf(config)
      ) {
        return entry.figure
          ? {
              ...this.composeState(entry, entry.figure, config),
              autoHandoff: entry.handoff.allowsBoundary(config.autoHandoffAtLimit),
            }
          : undefined;
      }
      const state = this.acceptOrThrow(entry, snapshot, source, config);
      if (!state) return state;
      const autoHandoff = entry.handoff.canQueue(state.stage, state.autoHandoff);
      return autoHandoff === state.autoHandoff ? state : { ...state, autoHandoff };
    } catch (error: unknown) {
      // degradation-audit: reported - an observe failure must never break the
      // result-stats broadcast; the consumer keeps its last state (F5).
      this.warnOnce(
        this.entries.get(snapshot.sessionId),
        snapshot.sessionId,
        'observe',
        error,
      );
      return undefined;
    }
  }

  private acceptOrThrow(
    entry: BudgetEntry,
    snapshot: SessionStatsEntry,
    source: ObserveSource,
    config: SessionBudgetConfig,
  ): SessionBudgetState | null | undefined {
    if (!config.enabled) {
      // Disabled: no stage, no budget banner on this figure (the rotation
      // advisory still rides it). The next enabled figure starts the stage
      // over (the settings changed).
      this.evaluateRotation(snapshot);
      entry.snapshot = snapshot;
      this.resetBudget(entry);
      return this.disabledState(snapshot, config, entry);
    }

    if (
      !acceptsSessionBudgetSnapshot(entry.figure, snapshot.revision, source)
    ) {
      return entry.figure
        ? this.composeState(entry, entry.figure, config)
        : undefined;
    }

    this.evaluateRotation(snapshot);
    entry.snapshot = snapshot;
    // Only amounts are replaced. The highest observed stage survives settlement.
    if ((snapshot.revision ?? -1) >= (entry.liveFigure?.revision ?? -1)) {
      this.clearEstimate(entry);
    }
    return this.applyEvaluation(entry, config, source === 'live', entry.pendingCompletion);
  }

  /** Compute without committing spend or triggering stage actions. */
  private confirmedFigure(
    entry: BudgetEntry,
    snapshot: SessionStatsEntry,
    config: SessionBudgetConfig,
    completion?: BudgetEntry['pendingCompletion'],
  ): SessionBudgetFigure {
    const configChanged =
      entry.configKey !== null && entry.configKey !== entry.floorKey;
    const previous = entry.figure
      ? this.composeState(entry, entry.figure, config)
      : null;

    const measured = evaluateSessionBudget({
      snapshot,
      config,
      previous,
      compactions: entry.compactions,
      resetStage: true,
      resetMeasure: configChanged,
      postCompactionContextTokens: completion?.postCompactionContextTokens ?? null,
      effectiveAutoCompactWindowTokens:
        completion?.effectiveAutoCompactWindowTokens ?? null,
    });
    return {
      ...measured,
      stage: higherSessionBudgetStage(
        this.compatibleFloor(entry, measured),
        measured.stage,
      ),
    };
  }

  /** Evaluate the entry's snapshot, store the figure, schedule actions. */
  private applyEvaluation(
    entry: BudgetEntry,
    config: SessionBudgetConfig,
    runActions: boolean,
    completion?: BudgetEntry['pendingCompletion'],
  ): SessionBudgetState | undefined {
    const snapshot = entry.snapshot;
    if (!snapshot) return undefined;
    this.prepareFloor(entry, config);
    const previous = entry.figure;
    const figure = this.confirmedFigure(entry, snapshot, config, completion);
    entry.provisionalMeasure = undefined;
    entry.compactionFloor = undefined;
    entry.floor = figure.stage;
    entry.figure = figure;
    entry.pendingCompletion = undefined;
    entry.configKey = entry.floorKey;

    const rank = sessionBudgetStageRank(figure.stage);
    if (rank < entry.actedRank) {
      // The stage fell (a settings change): re-entering a stage runs its
      // action again.
      entry.actedRank = rank;
    }
    if (previous && previous.stage !== figure.stage) {
      this.logStageChange(entry.sessionId, previous.stage, figure);
    } else if (!previous && figure.stage !== 'unknown') {
      this.logStageChange(entry.sessionId, 'unknown', figure);
    }
    if (runActions && rank > entry.actedRank) {
      if (entry.actedRank < TIGHTEN_RANK && rank >= TIGHTEN_RANK) {
        entry.actions = entry.actions.then(() => this.tighten(entry, config));
      }
      entry.actedRank = rank;
    }
    return this.composeState(entry, figure, config);
  }

  // ---------------------------------------------------------------------------
  // Stage action
  // ---------------------------------------------------------------------------

  private async tighten(
    entry: BudgetEntry,
    config: SessionBudgetConfig,
  ): Promise<void> {
    const target = config.tightenWindowTokens;
    if (target === null) {
      // An explicit null opts out of the window request at tighten.
      entry.window = {
        target: SESSION_BUDGET_NO_WINDOW_TARGET,
        applied: false,
        reason: 'disabled',
      };
      return;
    }
    try {
      const window = await this.sessionControl.applySessionAutoCompactWindow(
        entry.sessionId as SessionId,
        target,
      );
      if (!this.isCurrent(entry)) return;
      entry.window = window;
      if (window && !window.applied) {
        this.logger.info(
          `[SessionBudget] Tighten window not applied for ${entry.sessionId}`,
          { target, reason: window.reason },
        );
        if (window.reason === 'not-honoured' || window.reason === 'failed') {
          this.warnOnce(
            entry,
            entry.sessionId,
            `tighten:${window.reason}`,
            new Error(`window ${window.reason}`),
          );
        }
      } else if (window) {
        this.logger.info(
          `[SessionBudget] Tighten window applied for ${entry.sessionId}`,
          { target },
        );
      }
    } catch (error: unknown) {
      // The stage still advances; the window reports `failed` and the
      // failure is WARNed once for the session.
      entry.window = { target, applied: false, reason: 'failed' };
      this.warnOnce(entry, entry.sessionId, 'tighten:failed', error);
    }
  }

  // ---------------------------------------------------------------------------
  // State helpers
  // ---------------------------------------------------------------------------

  /**
   * The entry an observed figure or compaction updates, created on first use.
   * `undefined` for an id released in this process that no new run owns yet:
   * a result or compaction arriving after `release` is late and must not
   * bring the entry back. A new run (its stats owner exists) or a user load
   * tracks the id again.
   */
  private trackedEntry(
    sessionId: string,
    source: ObserveSource,
  ): BudgetEntry | undefined {
    const existing = this.entries.get(sessionId);
    if (existing) return existing;
    const route = this.released.get(sessionId);
    if (route) {
      if (source === 'live' && this.statsOwner.leaseOf(sessionId) === null) {
        this.logger.debug(
          `[SessionBudget] Ignored a late figure for released session ${sessionId}`,
        );
        return undefined;
      }
      this.released.delete(sessionId);
    }
    const entry: BudgetEntry = {
      sessionId,
      handoff: new SessionBudgetHandoff(sessionId, this.noticeQueue, this.logger, route),
      snapshot: null,
      figure: null,
      liveFigure: null,
      liveSnapshot: null,
      floor: 'unknown',
      floorKey: null,
      liveLoggedRank: UNKNOWN_RANK,
      configKey: null,
      compactions: 0,
      actedRank: UNKNOWN_RANK,
      warned: new Set<string>(),
      actions: Promise.resolve(),
    };
    this.entries.set(sessionId, entry);
    return entry;
  }

  /** False once the session was released (or released and re-created). */
  private isCurrent(entry: BudgetEntry): boolean {
    return this.entries.get(entry.sessionId) === entry;
  }

  private composeState(
    entry: BudgetEntry,
    figure: SessionBudgetFigure,
    config: SessionBudgetConfig,
  ): SessionBudgetState {
    return {
      sessionId: entry.sessionId,
      ...figure,
      autoHandoff: config.autoHandoffAtLimit,
      ...(entry.window ? { window: entry.window } : {}),
      ...this.rotationField(entry.sessionId),
    };
  }

  /**
   * Re-read the rotation advisory for an accepted snapshot: the port's last
   * context reading, else the snapshot's last-turn context.
   */
  private evaluateRotation(snapshot: SessionStatsEntry): void {
    this.rotationAdvisor.evaluate(
      snapshot.sessionId,
      snapshot.contextSnapshot?.contextTokens,
    );
  }

  private rotationField(sessionId: string): {
    readonly rotation?: SessionBudgetRotation;
  } {
    const rotation = this.rotationAdvisor.current(sessionId);
    return rotation ? { rotation } : {};
  }

  /** The state published while `sessionBudget.enabled` is off. */
  private disabledState(
    snapshot: SessionStatsEntry,
    config: SessionBudgetConfig,
    entry: BudgetEntry,
  ): SessionBudgetState {
    const tokens = config.unit === 'tokens';
    return {
      sessionId: snapshot.sessionId,
      autoHandoff: config.autoHandoffAtLimit,
      stage: 'unknown',
      unit: config.unit,
      measure: tokens ? 'tokens' : 'cost',
      used: null,
      limit: tokens ? config.tokens : config.usd,
      percent: null,
      lowerBound: false,
      revision: snapshot.revision ?? null,
      compactions: entry.compactions,
      ...this.rotationField(snapshot.sessionId),
    };
  }

  private logStageChange(
    sessionId: string,
    from: SessionBudgetStage,
    figure: SessionBudgetFigure,
  ): void {
    this.logger.info(
      `[SessionBudget] Stage ${from} -> ${figure.stage} for ${sessionId}`,
      {
        measure: figure.measure,
        used: figure.used,
        limit: figure.limit,
        percent: figure.percent,
        compactions: figure.compactions,
      },
    );
  }

  /**
   * Log the estimate's first arrival at `handoff`, and again at `limit`,
   * unless the authoritative stage already reached it; once per rank per
   * turn.
   */
  private logLiveStage(
    entry: BudgetEntry,
    from: SessionBudgetStage,
    figure: SessionBudgetFigure,
  ): void {
    const rank = displayRankOf(figure.stage);
    if (rank <= Math.max(entry.liveLoggedRank, entry.actedRank)) return;
    entry.liveLoggedRank = rank;
    this.logger.info(
      `[SessionBudget] Live stage ${from} -> ${figure.stage} for ${entry.sessionId}`,
      { measure: figure.measure, used: figure.used, percent: figure.percent },
    );
  }

  /** WARN once per session and failure kind. */
  private warnOnce(
    entry: BudgetEntry | undefined,
    sessionId: string,
    kind: string,
    error: unknown,
  ): void {
    if (entry) {
      if (entry.warned.has(kind)) return;
      entry.warned.add(kind);
    }
    this.logger.warn(`[SessionBudget] ${kind} failed for ${sessionId}`, {
      error: errorMessage(error),
    });
  }
}
