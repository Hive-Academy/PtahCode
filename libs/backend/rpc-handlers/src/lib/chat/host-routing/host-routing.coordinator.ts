/**
 * HostRoutingCoordinator — host-side pre-flight routing for the main
 * conversation (TASK_2026_857, Component 16; Req 4 and 5).
 *
 * Per admitted user turn the coordinator runs one background scope check,
 * moves a per-tab scope revision through the state machine below, runs at
 * most one `route_decide` pre-flight per revision once the scope is agreed,
 * and queues one `Routing:` reminder (or at most one nudge per revision) for
 * the NEXT turn's `UserPromptSubmit` context. Nothing on the reply path waits
 * for it: `admitUserTurn` is synchronous and every stage fails open.
 *
 * Concurrency guards:
 *  - `generation` (bumped per admission): only the newest admission's scope
 *    answer may mutate state.
 *  - A write-time configuration generation discards work admitted before
 *    either routing key was written, even when writes restore the old value.
 *    A late event cannot cancel work admitted under the latest generation.
 *  - The queue gate checks the reminder's generation at drain and again
 *    after the hook's awaited handoff pointer.
 *  - `inFlight` is cleared only by the pre-flight that owns it (promise
 *    identity), so an old settle never clears a newer request.
 *  - The tab state object itself: a tab evicted from the LRU while work is
 *    pending is never recreated by a settle.
 *
 * Privacy: turn, scope, assistant and reminder text live only in memory.
 * Logs carry the tab id, the stage and an error class, never text.
 */
import { inject, injectable } from 'tsyringe';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { TOKENS } from '@ptah-extension/vscode-core';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  SDK_TOKENS,
  type NextTurnReminderQueue,
  type PlanApprovedCallbackRegistry,
  type PostToolUseCallbackRegistry,
  type ReminderTicket,
  type SdkAdapterEvents,
  type SdkAdapterTurnEndedEvent,
  type SessionEndCallbackRegistry,
  type SessionIdResolvedCallbackRegistry,
  type SessionIdResolvedPayload,
} from '@ptah-extension/agent-sdk';
import {
  LANE_ROUTING_TOKENS,
  PhaseSchema,
  buildPreflightScopeSummary,
  classifyByRules,
  type HostPhase,
  type DecisionModelConfig,
  type HostRoutingSetting,
  type PreflightResult,
  type PreflightReuseCache,
  type RouteCandidateSource,
  type RouteDecideService,
  type RouteDecideArgs,
  type ScopeAssessment,
  type ScopeCheckService,
  type ScopeConversation,
} from '@ptah-extension/lane-routing';
import { buildRouteCandidateSource, IDE_CAPABILITIES_TOKEN } from '@ptah-extension/vscode-lm-tools';
import {
  BATCHES_FILE,
  CARRIER_FILE,
  IMPLEMENTATION_PLAN_FILE,
  LEGACY_BATCHES_FILE,
  SPEC_ROOT_SEGMENTS,
  loggableErrorName,
} from '@ptah-extension/shared';
import { SESSION_ORGANIZATION_TOKENS, type SessionOrganizationService } from '@ptah-extension/session-organization';
import { TASK_SPECS_TOKENS, parseTaskFile, type TaskStatusTransitionRegistry } from '@ptah-extension/task-specs';
import { Gate01Runner } from './gate01.runner';
import {
  extractPhases, normalizePlan, planHash, resolveSpecFile, sameCanonicalRoot, specFileParts,
} from './gate01-plan';
import {
  ROUTING_NUDGE_TEXT,
  formatRoutingReminder,
  formatGateReminder,
  reminderLabels,
  type ReminderLabels,
} from './routing-reminder.format';

const MAX_TABS = 200;
const MAX_ALIASES = 200;
const TURN_TEXT_CAP = 2000;
const PREVIOUS_TURN_CAP = 800;
const ASSISTANT_REPLY_CAP = 1500;
const ROUTED_SCOPE_CAP = 1200;
/** A delivered reminder roster is ranked again after this long (issue #1734). */
const ROSTER_TTL_MS = 60_000;
/** Owner tag of this coordinator's entries in the next-turn reminder queue. */
const REMINDER_OWNER = 'host-routing';
const GATE_OWNER = 'host-routing-gate';
const YIELD_TO_GATE = { yieldTo: [GATE_OWNER] };

type GateResultHandle = Awaited<ReturnType<RouteDecideService['decideHostGate']>>;
type GateJob = {
  readonly args: Extract<RouteDecideArgs, { stage: 'gate-0.1' }>;
  readonly taskId: string | null;
  readonly scopeRevision: number;
  readonly planHash: string;
};
type GateTrigger =
  | { kind: 'approval'; plan: string }
  | { kind: 'task'; taskId: string; root: string; triggerFile?: string };
type ActiveGateRoute = Pick<GateJob, 'taskId' | 'scopeRevision'> & { routeId: string };

export interface AdmitUserTurnInput {
  readonly tabId: string;
  /** Real SDK session id on continue turns; `null` on a start turn. */
  readonly sessionId: string | null;
  readonly prompt: string;
  /** Optional host-validated phases for a plan-free one-off or current host phase. */
  readonly phases?: readonly HostPhase[];
}

type HostRoutingStage =
  | 'admit'
  | 'scope'
  | 'pre-flight'
  | 'gate-0.1'
  | 'candidates'
  | 'turn-ended'
  | 'session-alias'
  | 'setting-change';

interface InFlightPreflight {
  readonly revision: number;
  readonly promise: Promise<void>;
}

interface TabRoutingState {
  reminderGeneration: number;
  generation: number;
  /** Gate 2 carry-forward: bumped by every Disable reset. */
  epoch: number;
  /** 0 = no engineering scope yet. */
  revision: number;
  pendingScope: string | null;
  routedRevision: number | null;
  /** Epoch ms of the last delivered roster; the roster is stale after `ROSTER_TTL_MS`. */
  routedAt: number | null;
  /** Last roster refresh attempt; throttles retries after a failed refresh. */
  lastRefreshAttemptAt: number | null;
  routedScope: string | null;
  nudgedRevision: number | null;
  attemptedRevision: number | null;
  inFlight: InFlightPreflight | null;
  previousUserTurn: string | null;
  lastAssistantReply: string | null;
  latestSessionKey: string;
  workspaceRoot?: string;
  gate?: Gate01Runner<GateJob, GateResultHandle>;
  gateTicket?: ReminderTicket;
  gateRoute?: ActiveGateRoute;
  gateSequence?: number;
  lastLabels?: ReminderLabels;
  approvedPhases?: {
    readonly revision: number;
    readonly planHash: string;
    readonly phases: readonly HostPhase[];
  };
  currentPhases?: {
    readonly revision: number;
    readonly phases: readonly HostPhase[];
  };
  pendingTurnPhases?: readonly HostPhase[];
}

type ScopeCheck = Pick<ScopeCheckService, 'assess'>;
type RouteDecide = Pick<RouteDecideService, 'decide' | 'rankReminderRoster' | 'clearRouteRecords' | 'clearSessionPhaseContext'> &
  Partial<Pick<RouteDecideService, 'decideHostGate' | 'clearRoute' | 'setHostRouteSession'>>;
type ReuseCache = Pick<
  PreflightReuseCache,
  'beginTurn' | 'confirmRevision' | 'markUnknown' | 'put' | 'clear'
>;
type ReminderQueue = Pick<
  NextTurnReminderQueue,
  'discard' | 'discardOwned' | 'gateOwner'
> & Partial<Pick<NextTurnReminderQueue, 'discardTicket' | 'onRemoved'>> & {
  put(...args: Parameters<NextTurnReminderQueue['put']>): ReminderTicket | null | void;
};
type TurnEvents = Pick<SdkAdapterEvents, 'onTurnEnded'>;
type SessionIdRegistry = Pick<SessionIdResolvedCallbackRegistry, 'register'>;
/** The slice of `PtahAPIBuilder` the candidate source reads. */
export interface CandidateApiBuilder {
  build(): { readonly agent: Parameters<typeof buildRouteCandidateSource>[0] };
}

@injectable()
export class HostRoutingCoordinator {
  private readonly tabs = new Map<string, TabRoutingState>();
  // Physical dispatches survive revision changes, resets and tab eviction.
  private readonly outstandingPreflights = new Map<string, Set<Promise<void>>>();
  /** SDK session id → tab id. */
  private readonly aliases = new Map<string, string>();
  private readonly releases: Array<() => void> = [];
  private candidateSource: RouteCandidateSource | null = null;
  private lastConfigGeneration: number;

  constructor(
    @inject(TOKENS.LOGGER)
    private readonly logger: Pick<Logger, 'warn' | 'debug'>,
    @inject(LANE_ROUTING_TOKENS.HOST_ROUTING_SETTING)
    private readonly setting: Pick<
      HostRoutingSetting,
      'isEnabled' | 'onDidChange' | 'getConfigurationGeneration'
    > & Partial<Pick<HostRoutingSetting, 'disabledMcpNamespaces'>>,
    @inject(LANE_ROUTING_TOKENS.SCOPE_CHECK_SERVICE)
    private readonly scopeCheck: ScopeCheck,
    @inject(LANE_ROUTING_TOKENS.ROUTE_DECIDE_SERVICE)
    private readonly routeDecide: RouteDecide,
    @inject(LANE_ROUTING_TOKENS.DECISION_MODEL_CONFIG)
    private readonly decisionConfig: Pick<DecisionModelConfig, 'getSelection'>,
    @inject(SDK_TOKENS.SDK_NEXT_TURN_REMINDER_QUEUE)
    private readonly queue: ReminderQueue,
    @inject(TOKENS.PTAH_API_BUILDER)
    private readonly apiBuilder: CandidateApiBuilder,
    @inject(LANE_ROUTING_TOKENS.PREFLIGHT_REUSE_CACHE, { isOptional: true })
    private readonly cache?: ReuseCache,
    @inject(SDK_TOKENS.SDK_ADAPTER_EVENTS, { isOptional: true })
    events?: TurnEvents,
    @inject(SDK_TOKENS.SDK_SESSION_ID_RESOLVED_CALLBACK_REGISTRY, {
      isOptional: true,
    })
    sessionIds?: SessionIdRegistry,
    @inject(IDE_CAPABILITIES_TOKEN, { isOptional: true })
    private readonly ideCapabilities?: object,
    @inject(SDK_TOKENS.SDK_SESSION_END_CALLBACK_REGISTRY, { isOptional: true })
    sessionEnds?: Pick<SessionEndCallbackRegistry, 'register'>,
    @inject(SDK_TOKENS.SDK_PLAN_APPROVED_CALLBACK_REGISTRY, { isOptional: true })
    planApprovals?: Pick<PlanApprovedCallbackRegistry, 'register'>,
    @inject(SDK_TOKENS.SDK_POST_TOOL_USE_CALLBACK_REGISTRY, { isOptional: true })
    postTool?: Pick<PostToolUseCallbackRegistry, 'register'>,
    @inject(TASK_SPECS_TOKENS.TASK_STATUS_TRANSITION_REGISTRY, { isOptional: true })
    taskTransitions?: Pick<TaskStatusTransitionRegistry, 'register'>,
    @inject(SESSION_ORGANIZATION_TOKENS.SERVICE, { isOptional: true })
    private readonly organization?: Pick<SessionOrganizationService, 'queryWorkspace'>,
  ) {
    this.lastConfigGeneration = setting.getConfigurationGeneration();
    const settingChanges = setting.onDidChange(() => this.onSettingChanged());
    this.releases.push(() => settingChanges.dispose());
    this.releases.push(
      queue.gateOwner(
        REMINDER_OWNER,
        (generation) =>
          generation !== undefined &&
          setting.isEnabled() &&
          generation === setting.getConfigurationGeneration(),
      ),
    );
    if (events) {
      this.releases.push(
        events.onTurnEnded((event) => this.onTurnEnded(event)),
      );
    }
    if (queue.onRemoved && queue.discardTicket && routeDecide.decideHostGate) {
      this.releases.push(queue.gateOwner(GATE_OWNER, (generation) =>
        setting.isEnabled() && generation === setting.getConfigurationGeneration(),
      ));
      this.releases.push(queue.onRemoved(GATE_OWNER, ({ ticket, reason }) => {
        for (const state of this.tabs.values()) {
          if (state.gateTicket !== ticket) continue;
          state.gateTicket = undefined;
          if (reason !== 'drained') this.clearGateRoute(state);
          break;
        }
      }));
      if (planApprovals) this.releases.push(planApprovals.register(({ sessionId, tabId, plan }) =>
        this.admitGate(sessionId, { kind: 'approval', plan }, tabId),
      ));
      if (taskTransitions) this.releases.push(taskTransitions.register(({ sessionId, workspaceRoot, taskId }) =>
        this.admitGate(sessionId, { kind: 'task', taskId, root: workspaceRoot }),
      ));
      if (postTool) this.releases.push(postTool.register((event) => {
        const tab = this.tabs.get(this.aliases.get(event.sessionId) ?? event.sessionId);
        if (!tab) return;
        tab.workspaceRoot ??= event.workspaceRoot;
        if (!event.success || (event.toolName !== 'Write' && event.toolName !== 'Edit')) return;
        const input = event.toolInput;
        if (!input || typeof input !== 'object' || !('file_path' in input) || typeof input.file_path !== 'string') return;
        const parts = specFileParts(event.workspaceRoot, input.file_path);
        if (parts?.[1] !== BATCHES_FILE && parts?.[1] !== LEGACY_BATCHES_FILE) return;
        this.admitGate(event.sessionId, {
          kind: 'task', root: event.workspaceRoot, taskId: parts[0], triggerFile: input.file_path,
        });
      }));
    }
    if (sessionEnds) {
      this.releases.push(sessionEnds.register(({ sessionId }) => {
        const tabId = this.aliases.get(sessionId) ?? sessionId;
        const state = this.tabs.get(tabId);
        if (state?.latestSessionKey !== sessionId) {
          this.routeDecide.clearRouteRecords(sessionId);
          this.aliases.delete(sessionId);
          return;
        }
        state.gate?.endSession();
        this.clearGateReminder(state);
        const routeKeys = new Set([tabId, sessionId]);
        for (const [alias, owner] of this.aliases) {
          if (owner !== tabId) continue;
          routeKeys.add(alias);
          this.queue.discard(alias, REMINDER_OWNER);
          this.aliases.delete(alias);
        }
        for (const key of routeKeys) this.routeDecide.clearRouteRecords(key);
        this.discardQueued(tabId, state);
        this.cache?.markUnknown(tabId);
        this.tabs.delete(tabId);
      }));
    }
    if (sessionIds) {
      this.releases.push(
        sessionIds.register((payload) => this.onSessionIdResolved(payload)),
      );
    }
  }

  private admitGate(sessionId: string, trigger: GateTrigger, tabHint?: string): void {
    const tabId = this.aliases.get(sessionId) ?? tabHint ?? sessionId;
    try {
      this.syncConfig();
      const state = this.tabs.get(tabId);
      if (!state || !this.setting.isEnabled()) return;
      const root = state.workspaceRoot;
      if (trigger.kind === 'task' && !root) {
        this.discarded(tabId, 'gate-0.1', 'root-unknown');
        return;
      }
      const configGeneration = this.setting.getConfigurationGeneration();
      const runner = state.gate ??= new Gate01Runner({
        enabled: () => this.tabs.get(tabId) === state && this.setting.isEnabled() &&
          this.lastConfigGeneration === this.setting.getConfigurationGeneration(),
        invoke: (job, modelBudget) => {
          if (state.gateTicket !== undefined) this.clearGateReminder(state);
          const decide = this.routeDecide.decideHostGate;
          if (!decide) throw new Error('Host Gate 0.1 is unavailable');
          return decide.call(this.routeDecide, job.args, this.routeCandidateSource() ?? EMPTY_CANDIDATE_SOURCE, {
            modelBudget,
            revision: job.scopeRevision,
          });
        },
        publish: (gate, job) => {
          if (job.scopeRevision > 0 && job.scopeRevision !== state.revision) {
            this.routeDecide.clearRoute?.(gate.routeId);
            this.discarded(tabId, 'gate-0.1', 'superseded');
            return;
          }
          if (!gate.result.roster.length) {
            this.reportFailure(tabId, 'gate-0.1', new Error('Empty gate roster'));
            return;
          }
          const kinds = new Map(job.args.phases.map(({ id, kind }) => [id, kind]));
          const text = formatGateReminder(gate.routeId, gate.result.roster.map((row) => ({
            ...row, kind: kinds.get(row.phaseId) ?? 'unknown',
          })));
          const ticket = this.queue.put(state.latestSessionKey, text, GATE_OWNER, this.setting.getConfigurationGeneration());
          if (typeof ticket !== 'number') return;
          const effectiveRevision = state.revision;
          this.routeDecide.setHostRouteSession?.(tabId, state.latestSessionKey);
          gate.publish(tabId, effectiveRevision);
          state.gateTicket = ticket;
          state.gateRoute = { routeId: gate.routeId, taskId: job.taskId, scopeRevision: effectiveRevision };
          state.approvedPhases = {
            revision: effectiveRevision,
            planHash: job.planHash,
            phases: job.args.phases,
          };
          state.gateSequence = (state.gateSequence ?? 0) + 1;
        },
        report: (reason, error) => {
          if (reason === 'failed') this.reportFailure(tabId, 'gate-0.1', error);
          else this.discarded(tabId, 'gate-0.1', reason);
        },
      });
      runner.admit(async () => {
        const scopeRevision = state.revision;
        const taskId = trigger.kind === 'task' ? trigger.taskId : this.linkedTask(tabId, state, sessionId) ?? null;
        const load = async (candidate: string) => {
          if (!root) return null;
          const resolved = await resolveSpecFile(root, candidate);
          if ('reason' in resolved) {
            this.discarded(tabId, 'gate-0.1', resolved.reason);
            return null;
          }
          try {
            return await readFile(resolved.path, 'utf8');
          } catch (error) {
            if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
              this.discarded(tabId, 'gate-0.1', 'plan-missing');
              return null;
            }
            throw error;
          }
        };
        const carrier = (name: string) => resolve(
          root ?? '',
          ...SPEC_ROOT_SEGMENTS, taskId ?? '', name,
        );
        // T2 contract (R2-6): containment is checked against the canonical session root, so a
        // task status change written under another root (for example `ptah_task_update` with a
        // `worktreePath` that is not this session's cwd) does not start Gate 0.1. It is discarded
        // as `root-mismatch`, distinct from a rejected path.
        if (trigger.kind === 'task' && !trigger.triggerFile && root && root !== trigger.root &&
          !(await sameCanonicalRoot(root, trigger.root))) {
          this.discarded(tabId, 'gate-0.1', 'root-mismatch');
          return null;
        }
        if (trigger.kind === 'task' && trigger.triggerFile && root) {
          const resolved = await resolveSpecFile(root, resolve(trigger.root, trigger.triggerFile));
          if ('reason' in resolved) {
            this.discarded(tabId, 'gate-0.1', resolved.reason);
            return null;
          }
        }
        const text = trigger.kind === 'approval' ? trigger.plan : await load(carrier(IMPLEMENTATION_PLAN_FILE));
        if (text === null) return null;
        const normalized = normalizePlan(text);
        if (!normalized.trim()) {
          this.discarded(tabId, 'gate-0.1', 'plan-missing');
          return null;
        }
        const labels = state.lastLabels;
        let taskType = labels?.taskType.value;
        if (taskId) {
          const task = await load(carrier(CARRIER_FILE));
          const parsed = task === null ? null : parseTaskFile(taskId, task);
          taskType = parsed?.kind === 'task' ? parsed.task.type ?? undefined : undefined;
        }
        if (!taskType || !labels) {
          this.discarded(tabId, 'gate-0.1', 'labels-missing');
          return null;
        }
        if (configGeneration !== this.setting.getConfigurationGeneration()) return null;
        if (scopeRevision > 0 && scopeRevision !== state.revision) {
          this.discarded(tabId, 'gate-0.1', 'superseded');
          return null;
        }
        const { phases } = extractPhases(normalized, () => this.discarded(tabId, 'gate-0.1', 'duplicate-phase-id'));
        if (phases.length === 0) {
          this.discarded(tabId, 'gate-0.1', 'phases-missing');
          return null;
        }
        const hash = planHash(normalized);
        if (state.approvedPhases?.revision === state.revision && state.approvedPhases.planHash === hash) {
          this.discarded(tabId, 'gate-0.1', 'duplicate');
          return null;
        }
        if (state.approvedPhases && state.approvedPhases.planHash !== hash) {
          state.approvedPhases = undefined;
          this.discardQueued(tabId, state);
        }
        return {
          hash: `${scopeRevision}:${hash}`,
          job: {
            args: { stage: 'gate-0.1', request: normalized.slice(0, 8000), taskType, depth: labels.depth.value, phases },
            taskId,
            scopeRevision,
            planHash: hash,
          },
        };
      }, this.outstandingPreflights.has(tabId));
    } catch (error) {
      this.reportFailure(tabId, 'gate-0.1', error);
    }
  }

  private linkedTask(tabId: string, state: TabRoutingState, sessionId = state.latestSessionKey): string | null | undefined {
    if (!state.workspaceRoot || !this.organization) return undefined;
    try {
      const tasks = this.organization.queryWorkspace(state.workspaceRoot).get(sessionId)?.tasks;
      if (!tasks) return undefined;
      return tasks.find(({ role }) => role === 'primary')?.taskId ?? tasks[0]?.taskId ?? null;
    } catch {
      // degradation-audit: reported - Routing records the failed task lookup as a discarded gate event.
      this.discarded(tabId, 'gate-0.1', 'task-lookup-failed');
      return undefined;
    }
  }

  private gateSuppresses(tabId: string, state: TabRoutingState): boolean {
    const route = state.gateRoute;
    if (!route) return false;
    const task = route.taskId === null ? undefined : this.linkedTask(tabId, state);
    if (task === undefined ? state.revision === route.scopeRevision : task === route.taskId) return true;
    state.gateRoute = undefined;
    return false;
  }

  private clearGateRoute(state: TabRoutingState, revoke = false): void {
    if (!state.gateRoute) return;
    if (revoke) this.routeDecide.clearRoute?.(state.gateRoute.routeId, { revoke: true });
    else this.routeDecide.clearRoute?.(state.gateRoute.routeId);
    state.gateRoute = undefined;
  }

  private clearGateReminder(state: TabRoutingState): void {
    if (state.gateTicket !== undefined) this.queue.discardTicket?.(state.gateTicket);
    state.gateTicket = undefined;
    this.clearGateRoute(state);
  }

  /**
   * Admit one interactive user turn. Synchronous and never throws; the scope
   * check and any pre-flight run in the background.
   */
  admitUserTurn(input: AdmitUserTurnInput): void {
    try {
      const text = input.prompt.trim();
      if (text.length === 0 || text.startsWith('/')) return;
      this.syncConfig();
      const configGeneration = this.setting.getConfigurationGeneration();
      if (!this.setting.isEnabled()) {
        this.cache?.clear();
        const existing = this.tabs.get(input.tabId);
        if (existing) this.disableReset(input.tabId, existing);
        return;
      }
      if (input.sessionId) this.setAlias(input.sessionId, input.tabId);
      const state = this.stateFor(input.tabId);
      const sessionKey = input.sessionId ?? input.tabId;
      if (state.latestSessionKey !== sessionKey) {
        state.latestSessionKey = sessionKey;
        this.routeDecide.setHostRouteSession?.(input.tabId, sessionKey);
      }
      state.pendingTurnPhases = validateTurnPhases(input.phases);
      this.cache?.beginTurn(input.tabId);

      const generation = ++state.generation;
      const epoch = state.epoch;
      const turnText = text.slice(0, TURN_TEXT_CAP);
      const snapshot: ScopeConversation = {
        turnText,
        previousUserTurn: state.previousUserTurn,
        lastAssistantReply: state.lastAssistantReply,
        pendingScope: state.pendingScope,
        lastRoutedScope: state.routedScope,
      };
      state.previousUserTurn = text.slice(0, PREVIOUS_TURN_CAP);

      void this.scopeCheck
        .assess(snapshot)
        .then((answer) =>
          this.applyAssessment(
            input.tabId,
            state,
            generation,
            epoch,
            configGeneration,
            snapshot,
            answer,
          ),
        )
        .catch((error: unknown) =>
          this.reportFailure(input.tabId, 'scope', error),
        );
    } catch (error: unknown) {
      this.reportFailure(input.tabId, 'admit', error);
    }
  }

  /** Keeps the assistant's last reply for the next scope check. */
  onTurnEnded(event: SdkAdapterTurnEndedEvent): void {
    try {
      const tabId = this.aliases.get(event.sessionId) ?? event.sessionId;
      const state = this.tabs.get(tabId);
      if (!state) return;
      state.workspaceRoot = event.cwd;
      if (event.lastAssistantMessage === null) return;
      state.lastAssistantReply = event.lastAssistantMessage.slice(
        0,
        ASSISTANT_REPLY_CAP,
      );
    } catch (error: unknown) {
      this.reportFailure(null, 'turn-ended', error);
    }
  }

  dispose(): void {
    for (const state of this.tabs.values()) {
      state.gate?.endSession();
      this.clearGateReminder(state);
    }
    for (const release of this.releases.splice(0)) release();
    this.tabs.clear();
    this.aliases.clear();
    this.candidateSource = null;
  }

  private applyAssessment(
    tabId: string,
    state: TabRoutingState,
    generation: number,
    epoch: number,
    configGeneration: number,
    snapshot: ScopeConversation,
    answer: ScopeAssessment,
  ): void {
    // Guards come before any mutation (r3 N2, Gate 2 carry-forward).
    if (this.tabs.get(tabId) !== state) {
      this.discarded(tabId, 'scope', 'evicted');
      return;
    }
    this.syncConfig();
    if (
      state.epoch !== epoch ||
      this.setting.getConfigurationGeneration() !== configGeneration
    ) {
      this.discarded(tabId, 'scope', 'cancelled');
      return;
    }
    if (generation !== state.generation) {
      this.discarded(tabId, 'scope', 'superseded');
      return;
    }
    if (!this.setting.isEnabled()) {
      this.disableReset(tabId, state);
      return;
    }

    // Rule 1: unavailable or unknown engineering answer.
    if (answer.kind === 'unavailable' || answer.engineering === null) {
      this.cache?.markUnknown(tabId);
      if (state.pendingTurnPhases) {
        state.currentPhases = { revision: state.revision, phases: state.pendingTurnPhases };
        state.pendingTurnPhases = undefined;
      }
      if (answer.kind === 'unavailable') {
        this.logger.warn('Host routing step failed', {
          tabId,
          stage: 'scope',
          code: 'unavailable',
        });
      }
      void this.queueReminder(tabId, state, epoch, configGeneration, snapshot.turnText, null);
      return;
    }
    // Rule 2: a non-engineering turn leaves the scope as it is.
    if (answer.engineering.value === 'no') {
      this.cache?.confirmRevision(tabId, state.revision);
      return;
    }

    const relation = answer.relation?.value ?? null;
    const material = answer.materialChange?.value ?? null;
    if (state.revision === 0) {
      // Rule 3: first engineering scope initialises revision 1.
      state.revision = 1;
      state.pendingScope = snapshot.turnText;
    } else if (relation === 'new-task' || material === 'yes') {
      // Rule 4: new or materially changed scope. A reminder or nudge for the
      // old revision is stale and must not reach the next turn (Req 5).
      state.revision += 1;
      state.pendingScope = snapshot.turnText;
      state.approvedPhases = undefined;
      state.currentPhases = undefined;
      this.clearGateRoute(state, true);
      this.clearGateReminder(state);
      this.routeDecide.clearSessionPhaseContext(tabId);
      for (const [alias, owner] of this.aliases) {
        if (owner === tabId) this.routeDecide.clearSessionPhaseContext(alias);
      }
      this.discardQueued(tabId, state);
    } else if (relation !== 'continuation' || material !== 'no') {
      // Rule 6: unknown relation or change; never increment on unknown.
      this.cache?.markUnknown(tabId);
      return;
    }
    if (state.pendingTurnPhases) {
      state.currentPhases = { revision: state.revision, phases: state.pendingTurnPhases };
      state.pendingTurnPhases = undefined;
    }
    // Rules 3-5 confirm the current revision.
    this.cache?.confirmRevision(tabId, state.revision);
    this.actOnRevision(
      tabId,
      state,
      epoch,
      configGeneration,
      { ...snapshot, pendingScope: state.pendingScope },
      answer.settled?.value === 'yes',
    );
  }

  private actOnRevision(
    tabId: string,
    state: TabRoutingState,
    epoch: number,
    configGeneration: number,
    conversation: ScopeConversation,
    settled: boolean,
  ): void {
    const revision = state.revision;
    let refresh = false;
    if (revision === state.routedRevision) {
      // A lane can hit its limit or turn unhealthy after the roster was built:
      // past the TTL a settled turn ranks the roster again.
      const stale = state.routedAt === null || Date.now() - state.routedAt >= ROSTER_TTL_MS;
      if (!settled || !stale) return;
      // routedRevision stays intact: a failed or gate-blocked refresh leaves the
      // scope routed (no nudge) and the next settled turn retries.
      if (
        state.lastRefreshAttemptAt !== null &&
        Date.now() - state.lastRefreshAttemptAt < ROSTER_TTL_MS
      ) {
        return;
      }
      refresh = true;
    }
    if (settled) {
      this.startPreflight(
        tabId,
        state,
        epoch,
        configGeneration,
        revision,
        conversation,
        refresh,
      );
      return;
    }
    if (state.nudgedRevision === revision) return;
    this.putPreflightReminder(state.latestSessionKey, ROUTING_NUDGE_TEXT, configGeneration);
    state.nudgedRevision = revision;
  }

  private startPreflight(
    tabId: string,
    state: TabRoutingState,
    epoch: number,
    configGeneration: number,
    revision: number,
    conversation: ScopeConversation,
    refresh = false,
  ): void {
    if (state.gate?.blocksPreflight || state.gateTicket !== undefined) return;
    if (state.inFlight?.revision === revision) return;
    if (state.attemptedRevision === revision && !refresh) return;
    if (refresh) state.lastRefreshAttemptAt = Date.now();
    state.attemptedRevision = revision;

    const request = buildPreflightScopeSummary(conversation);
    const fingerprint = JSON.stringify(this.decisionConfig.getSelection());
    const gateSequence = state.gateSequence ?? 0;
    const source = this.routeCandidateSource();
    const settle = (outcome: PreflightOutcome, own: Promise<void>): Promise<void> =>
      this.settlePreflight(
        tabId,
        state,
        epoch,
        configGeneration,
        revision,
        own,
        {
          ...outcome,
          request,
          fingerprint,
          gateSequence,
          refresh,
        },
      );
    const outstanding = this.outstandingPreflights.get(tabId) ?? new Set<Promise<void>>();
    this.outstandingPreflights.set(tabId, outstanding);
    const promise: Promise<void> = this.requestPreflight(request, source).then(
      (result) => settle({ result }, promise),
      (error: unknown) => settle({ error }, promise),
    ).finally(() => {
      outstanding.delete(promise);
      if (outstanding.size === 0) this.outstandingPreflights.delete(tabId);
    });
    outstanding.add(promise);
    state.inFlight = { revision, promise };
  }

  private async requestPreflight(
    request: string,
    source: RouteCandidateSource | null,
  ): Promise<PreflightResult | null> {
    const decided = await this.routeDecide.decide(
      { stage: 'pre-flight', request },
      source ?? EMPTY_CANDIDATE_SOURCE,
    );
    return decided.stage === 'pre-flight' ? decided : null;
  }

  private async settlePreflight(
    tabId: string,
    state: TabRoutingState,
    epoch: number,
    configGeneration: number,
    revision: number,
    own: Promise<void>,
    outcome: SettledPreflight,
  ): Promise<void> {
    try {
      // Gate 2 carry-forward: a request started before a Disable reset (or
      // for an evicted tab) changes nothing at all.
      this.syncConfig();
      if (
        this.tabs.get(tabId) !== state ||
        state.epoch !== epoch ||
        this.setting.getConfigurationGeneration() !== configGeneration
      ) {
        this.discarded(tabId, 'pre-flight', 'cancelled');
        return;
      }
      if (state.inFlight?.promise === own) state.inFlight = null;
      if (!this.setting.isEnabled()) {
        this.disableReset(tabId, state);
        return;
      }
      if (state.revision !== revision) {
        this.discarded(tabId, 'pre-flight', 'superseded');
        return;
      }
      if ('error' in outcome) {
        this.reportFailure(tabId, 'pre-flight', outcome.error);
        return;
      }
      if (outcome.result === null) {
        this.logger.warn('Host routing step failed', {
          tabId,
          stage: 'pre-flight',
          code: 'unexpected-stage',
        });
        return;
      }
      const delivered = await this.queueReminder(
        tabId, state, epoch, configGeneration, outcome.request, outcome.result, outcome.gateSequence, outcome.refresh,
      );
      if (this.tabs.get(tabId) !== state || state.epoch !== epoch || state.revision !== revision) return;
      if (!delivered) {
        state.attemptedRevision = null;
        return;
      }
      state.routedRevision = revision;
      state.routedAt = Date.now();
      state.routedScope = outcome.request.slice(0, ROUTED_SCOPE_CAP);
      this.cache?.put(tabId, {
        revision,
        modelFingerprint: outcome.fingerprint,
        result: outcome.result,
      });
    } catch (error: unknown) {
      this.reportFailure(tabId, 'pre-flight', error);
    }
  }

  private async queueReminder(
    tabId: string,
    state: TabRoutingState,
    epoch: number,
    configGeneration: number,
    request: string,
    result: PreflightResult | null,
    gateSequence = state.gateSequence ?? 0,
    refresh = false,
  ): Promise<boolean> {
    const generation = state.generation;
    if (state.reminderGeneration === generation) return false;
    const labels = reminderLabels(result, classifyByRules(request));
    if (!labels) return false;
    state.lastLabels = labels;
    state.reminderGeneration = generation;
    if (!refresh && (this.gateSuppresses(tabId, state) || gateSequence !== (state.gateSequence ?? 0))) return true;
    const revisionAtStart = state.revision;
    const approved = state.approvedPhases?.revision === revisionAtStart ? state.approvedPhases : undefined;
    const current = state.currentPhases?.revision === revisionAtStart ? state.currentPhases : undefined;
    const realPhases = approved?.phases ?? current?.phases ?? [];
    if (realPhases.length === 0) {
      this.putPreflightReminder(state.latestSessionKey, formatRoutingReminder(labels, null), configGeneration);
      return true;
    }
    const planHashAtStart = approved?.planHash;
    const confidences = [result?.taskType.modelProposal?.confidence, result?.depth.modelProposal?.confidence]
      .filter((value): value is number => typeof value === 'number');
    const rank = () => this.routeDecide.rankReminderRoster({
      sessionId: tabId,
      request,
      taskType: labels.taskType.value,
      depth: labels.depth.value,
      phases: realPhases,
      revision: revisionAtStart,
      calibration: {
        taskType: labels.taskType.value,
        depth: labels.depth.value,
        proposalTaskType: result?.taskType.modelProposal?.option ?? null,
        proposalDepth: result?.depth.modelProposal?.option ?? null,
        proposalConfidence: confidences.length ? Math.min(...confidences) : null,
      },
    }, this.routeCandidateSource() ?? EMPTY_CANDIDATE_SOURCE);
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const sessionId = state.latestSessionKey;
        let route: Awaited<ReturnType<typeof rank>> = null;
        try {
          route = await rank();
        } catch (error: unknown) {
          this.reportFailure(tabId, 'candidates', error);
        }
        this.syncConfig();
        const invalidated =
          this.tabs.get(tabId) !== state ||
          state.epoch !== epoch ||
          state.generation !== generation ||
          state.revision !== revisionAtStart ||
          (planHashAtStart !== undefined && state.approvedPhases?.planHash !== planHashAtStart) ||
          !this.setting.isEnabled() ||
          this.setting.getConfigurationGeneration() !== configGeneration;
        if (invalidated) return false;
        if (state.latestSessionKey !== sessionId) continue;
        if (gateSequence !== (state.gateSequence ?? 0) || (!refresh && this.gateSuppresses(tabId, state))) return true;
        if (route) {
          this.routeDecide.setHostRouteSession?.(tabId, sessionId);
          route.publish();
        }
        this.putPreflightReminder(sessionId, formatRoutingReminder(labels, route), configGeneration);
        return true;
      }
    } catch (error: unknown) {
      this.reportFailure(tabId, 'pre-flight', error);
    }
    return false;
  }

  private putPreflightReminder(sessionKey: string, text: string, generation: number): void {
    if (this.queue.onRemoved) {
      this.queue.put(sessionKey, text, REMINDER_OWNER, generation, YIELD_TO_GATE);
    } else {
      this.queue.put(sessionKey, text, REMINDER_OWNER, generation);
    }
  }

  /** Built once; a failed build is not kept, so the next pre-flight retries. */
  private routeCandidateSource(): RouteCandidateSource | null {
    if (this.candidateSource) return this.candidateSource;
    try {
      this.candidateSource = buildRouteCandidateSource(
        this.apiBuilder.build().agent,
        () => {
          const disabledMcpNamespaces = this.setting.disabledMcpNamespaces?.() ?? null;
          return disabledMcpNamespaces === null ? null : { hasIDECapabilities: this.ideCapabilities !== undefined, disabledMcpNamespaces };
        },
      );
    } catch (error: unknown) {
      this.reportFailure(null, 'candidates', error);
    }
    return this.candidateSource;
  }

  /**
   * Disable reset (r3 N3 + Gate 2 carry-forward). Keeps `revision`,
   * `pendingScope` and the conversation window; drops everything reusable.
   */
  private disableReset(tabId: string, state: TabRoutingState): void {
    state.epoch += 1;
    this.cache?.markUnknown(tabId);
    this.discardQueued(tabId, state);
    state.gate?.reset();
    this.clearGateReminder(state);
    state.inFlight = null;
    state.attemptedRevision = null;
    state.routedRevision = null;
    state.routedAt = null;
    state.lastRefreshAttemptAt = null;
    state.nudgedRevision = null;
    state.approvedPhases = undefined;
    state.currentPhases = undefined;
    state.pendingTurnPhases = undefined;
  }

  /** A late event only observes the write generation; it cannot cancel newer work. */
  private onSettingChanged(): void {
    try {
      this.syncConfig();
    } catch (error: unknown) {
      this.reportFailure(null, 'setting-change', error);
    }
  }

  /** Resets every tab after any effective write to either routing key. */
  private syncConfig(): void {
    const live = this.setting.getConfigurationGeneration();
    const previous = this.lastConfigGeneration;
    this.lastConfigGeneration = live;
    if (previous !== live) this.resetAll();
  }

  private resetAll(): void {
    this.routeDecide.clearRouteRecords();
    this.cache?.clear();
    for (const [tabId, state] of this.tabs) this.disableReset(tabId, state);
    this.queue.discardOwned(REMINDER_OWNER);
  }

  /** Only this coordinator's entries; another producer's entry stays. */
  private discardQueued(tabId: string, state: TabRoutingState): void {
    this.queue.discard(state.latestSessionKey, REMINDER_OWNER);
    if (state.latestSessionKey !== tabId) {
      this.queue.discard(tabId, REMINDER_OWNER);
    }
  }

  private onSessionIdResolved(payload: SessionIdResolvedPayload): void {
    try {
      const tabId =
        payload.tabId ??
        (payload.previousSessionId === undefined
          ? undefined
          : this.aliases.get(payload.previousSessionId));
      if (tabId !== undefined) {
        this.setAlias(payload.realSessionId, tabId);
        const state = this.tabs.get(tabId);
        if (state && (state.latestSessionKey === tabId || state.latestSessionKey === payload.previousSessionId)) {
          state.latestSessionKey = payload.realSessionId;
          this.routeDecide.setHostRouteSession?.(tabId, payload.realSessionId);
        }
      }
    } catch (error: unknown) {
      this.reportFailure(null, 'session-alias', error);
    }
  }

  private stateFor(tabId: string): TabRoutingState {
    const state = this.tabs.get(tabId) ?? {
      generation: 0,
      reminderGeneration: -1,
      epoch: 0,
      revision: 0,
      pendingScope: null,
      routedRevision: null,
      routedAt: null,
      lastRefreshAttemptAt: null,
      routedScope: null,
      nudgedRevision: null,
      attemptedRevision: null,
      inFlight: null,
      previousUserTurn: null,
      lastAssistantReply: null,
      latestSessionKey: tabId,
    };
    touch(this.tabs, tabId, state, MAX_TABS);
    return state;
  }

  private setAlias(sessionId: string, tabId: string): void {
    touch(this.aliases, sessionId, tabId, MAX_ALIASES);
  }

  private discarded(
    tabId: string,
    stage: HostRoutingStage,
    reason: string,
  ): void {
    this.logger.debug('Host routing result discarded', {
      tabId,
      stage,
      reason,
    });
  }

  private reportFailure(
    tabId: string | null,
    stage: HostRoutingStage,
    error: unknown,
  ): void {
    // Host routing is advisory; chat continues. Only the error class is logged.
    this.logger.warn('Host routing step failed', {
      tabId,
      stage,
      code: loggableErrorName(error),
    });
  }
}

type PreflightOutcome =
  | {
      readonly result: PreflightResult | null;
    }
  | { readonly error: unknown };

type SettledPreflight = PreflightOutcome & {
  readonly request: string;
  readonly fingerprint: string;
  readonly gateSequence: number;
  readonly refresh: boolean;
};

function validateTurnPhases(phases: readonly HostPhase[] | undefined): readonly HostPhase[] | undefined {
  if (!phases || phases.length === 0) return undefined;
  const parsed = PhaseSchema.array().min(1).max(100).safeParse(phases);
  return parsed.success ? parsed.data : undefined;
}

/** Used only if the API cannot be built; pre-flight never reads candidates. */
const EMPTY_CANDIDATE_SOURCE: RouteCandidateSource = {
  rows: async () => [],
  limits: async () => null,
  roles: async () => [],
};

function touch<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}
