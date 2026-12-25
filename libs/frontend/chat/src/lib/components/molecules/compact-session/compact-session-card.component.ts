import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  output,
  untracked,
} from '@angular/core';
import {
  CompactSessionActivityComponent,
  CompactSessionStatsComponent,
  CompactRailCardComponent,
  summarizeTodos,
  sameGitState,
  todoStateFromProgress,
  summarizeFinalized,
  summarizeLive,
  sessionContextCue,
  type CompactCallout,
  type CompactPermissionCallout,
  type CompactPermissionDecision,
  type CompactLaneSummary,
  type CompactLinkedTask,
  type CompactRailDensity,
  type CompactRailRelation,
  type CompactRailState,
  type CompactSessionSummary,
  type CompactSummaryContext,
  type CompactSummaryMetrics,
  type CompactTodoState,
  approvalTextParts,
  isPiInput,
  needsFullApprovalCard,
} from '@ptah-extension/chat-ui';
import {
  injectWallClock,
  VSCodeService,
  UnavailableGitRootsStore,
} from '@ptah-extension/core';
import {
  ConversationRegistry,
  TabManagerService,
  TabSessionBinding,
  VoiceOwnerService,
  workspaceLabelFromPath,
} from '@ptah-extension/chat-state';
import {
  AgentMonitorStore,
  BackgroundTaskStore,
  PermissionHandlerService,
} from '@ptah-extension/chat-streaming';
import type { TabState } from '@ptah-extension/chat-types';
import {
  contextFillPercent,
  isAgentTaskType,
  trustedContextWindow,
  type AskUserQuestionRequest,
  type ChildSettingSource,
  type PermissionRequest,
} from '@ptah-extension/shared';
import { AgentPermissionResponder } from '../../../services/agent-permission-responder';
import { SessionGitDockOpener } from '../../../services/session-git-scope/session-git-dock-opener.service';
import { SessionWorktreeLookup } from '../../../services/session-git-scope/session-worktree-lookup.service';
import { SessionOrganizationCache } from '../../../services/session-organization/session-organization-cache.store';
import {
  SessionGitStatsStore,
  sessionWorkingRoot,
} from '../../../services/session-git-stats/session-git-stats.store';
import {
  RAIL_TRANSCRIPT_RETENTION,
  SESSION_CARD_ACTIONS,
  SESSION_CONTEXT,
  SESSION_FORCED_CARD,
} from '../../../tokens/session-context.token';
import { buildLaneSummary, laneKey } from './compact-lane-rows';
import { ChatStore } from '../../../services/chat.store';
import { isTabBusyGenerating } from '../../../services/chat-store/tab-busy';
import {
  SessionRelationFocus,
  describeSessionRelation,
  isRelatedSession,
  type SessionRelationRow,
} from '../../../services/session-organization/session-relation';

const CHILD_SETTING_SOURCE_LABELS: Readonly<
  Record<ChildSettingSource, string>
> = {
  pin: 'set by parent',
  model: 'decision model',
  ranking: 'ranking rule',
  default: 'host default',
};

interface ChildRouteView {
  readonly modelLabel: string;
  readonly modelTooltip: string;
  readonly effortLabel: string;
  readonly effortTooltip: string;
  readonly summaryTooltip: string;
}

function formatChildSettingTooltip(
  label: string,
  source: ChildSettingSource | undefined,
): string {
  return source ? `${label} (${CHILD_SETTING_SOURCE_LABELS[source]})` : label;
}

function sameChildRoute(
  a: ChildRouteView | null,
  b: ChildRouteView | null,
): boolean {
  return (
    a === b ||
    (a !== null &&
      b !== null &&
      a.modelLabel === b.modelLabel &&
      a.modelTooltip === b.modelTooltip &&
      a.effortLabel === b.effortLabel &&
      a.effortTooltip === b.effortTooltip &&
      a.summaryTooltip === b.summaryTooltip)
  );
}

function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

function sameMetrics(a: CompactSummaryMetrics, b: CompactSummaryMetrics) {
  return (
    a.model === b.model &&
    a.tokens === b.tokens &&
    a.cost === b.cost &&
    a.agentCount === b.agentCount &&
    a.compactionCount === b.compactionCount
  );
}

function sameLaneSummary(
  a: CompactLaneSummary,
  b: CompactLaneSummary,
): boolean {
  return (
    a.moreCount === b.moreCount &&
    a.total === b.total &&
    a.counts.waiting === b.counts.waiting &&
    a.counts.error === b.counts.error &&
    a.counts.running === b.counts.running &&
    a.counts.done === b.counts.done &&
    a.counts.stopped === b.counts.stopped &&
    a.kinds.cli === b.kinds.cli &&
    a.kinds.subagent === b.kinds.subagent &&
    a.kinds.background === b.kinds.background &&
    a.rows.length === b.rows.length &&
    a.rows.every((row, index) => {
      const other = b.rows[index];
      return (
        row.id === other.id &&
        row.name === other.name &&
        row.kind === other.kind &&
        row.status === other.status &&
        row.startedAt === other.startedAt &&
        row.endedAt === other.endedAt
      );
    })
  );
}

/** Smart orchestration for the summary-only compact session card. */
@Component({
  selector: 'ptah-compact-session-card',
  standalone: true,
  imports: [
    CompactSessionActivityComponent,
    CompactSessionStatsComponent,
    CompactRailCardComponent,
  ],
  host: {
    class: 'block h-full min-h-0 overflow-hidden',
    'data-ptah-file-links': '',
    '[attr.data-ptah-tab-id]': 'tabId()',
  },
  template: `
    @if (variant() === 'rail') {
      <ptah-compact-rail-card
        [title]="tab().title"
        [summary]="summary()"
        [lanes]="laneSummary()"
        [callout]="callout()"
        [branch]="branch()"
        [model]="summary().metrics.model"
        [elapsed]="railElapsed()"
        [contextPercent]="contextPercent()"
        [todos]="todos()"
        [linkedTask]="linkedTask()"
        [gitStats]="gitStats()"
        [state]="railStateValue()"
        [density]="density()"
        [focused]="focused()"
        [voice]="voice()"
        [relation]="railRelation()"
        [nameId]="railNameId()"
        [childOf]="railRelation() ? null : relation().childOf"
        [childCount]="railRelation() ? 0 : relation().childCount"
        [childRunning]="railRelation() ? 0 : relation().childRunning"
        [related]="relatedHighlight()"
        (pointerenter)="onRelationPointer(true)"
        (pointerleave)="onRelationPointer(false)"
        (focusin)="onRelationKeyboard(true)"
        (focusout)="onRelationKeyboard(false)"
        [tabStop]="tabStop()"
        [innerTabbable]="tabStop()"
        [reserveActionCorner]="reserveActionCorner()"
        (selectRequested)="openFullView()"
        (allow)="respond($event, 'allow')"
        (deny)="respond($event, 'deny')"
        (openRequest)="openRequest($event)"
        (answer)="answerQuestion($event)"
        (showOutput)="openFullView($event)"
        (laneSelected)="openLane($event)"
        (moreLanes)="requestLanes()"
      />
    } @else {
      <div
        class="flex h-full min-h-0 flex-col overflow-hidden border border-base-content/10 bg-base-100"
        data-testid="compact-session-card"
      >
        @if (!canvasHost || needsYouCount() > 0) {
          <div
            class="flex shrink-0 items-center justify-between gap-2 border-b border-base-content/10 px-3 py-2"
          >
            @if (!canvasHost) {
              <span
                class="min-w-0 truncate text-sm font-semibold text-base-content"
                data-testid="compact-session-title"
                >{{ tab().title || 'New Chat' }}</span
              >
            }
            @if (needsYouCount() > 0) {
              <span
                class="shrink-0 text-xs font-semibold"
                style="color: var(--state-ink-need)"
                >{{ needsYouCount() }} needs you</span
              >
            }
            @if (!canvasHost) {
              <button
                type="button"
                class="shrink-0 rounded px-2 py-1 text-xs text-base-content-muted hover:bg-base-200 hover:text-base-content focus-visible:outline focus-visible:outline-2 focus-visible:outline-base-content"
                (click)="openFullView()"
              >
                Full view
              </button>
            }
          </div>
        }
        @if (childRoute(); as route) {
          <div
            class="flex min-w-0 shrink-0 items-center gap-1.5 border-b border-base-content/10 px-3 py-1 font-mono text-[11px] text-base-content-muted"
            data-testid="compact-session-child-route"
            [title]="route.summaryTooltip"
            [attr.aria-label]="route.summaryTooltip"
          >
            <span
              class="min-w-0 truncate"
              data-testid="compact-session-child-model"
              [title]="route.modelTooltip"
              [attr.aria-label]="route.modelTooltip"
              >{{ route.modelLabel }}</span
            >
            <span class="shrink-0" aria-hidden="true">·</span>
            <span
              class="shrink-0"
              data-testid="compact-session-child-effort"
              [title]="route.effortTooltip"
              [attr.aria-label]="route.effortTooltip"
              >{{ route.effortLabel }}</span
            >
          </div>
        }
        @if (
          tab().viewMode === 'compact' &&
          activityLanes() === null &&
          summary().marks.length === 0
        ) {
          <div
            class="flex min-h-0 flex-1 flex-col justify-between"
            data-testid="compact-session-empty"
          >
            <div class="px-3 py-3">
              <div class="text-xs font-semibold text-base-content">
                {{ summary().status.text }}
              </div>
              <p class="mt-2 text-sm text-base-content-muted">
                {{ summary().content.text }}
              </p>
            </div>
            <ptah-compact-session-stats [metrics]="summary().metrics" />
          </div>
        } @else {
          <ptah-compact-session-activity
            class="min-h-0 flex-1"
            [summary]="summary()"
            [lanes]="activityLanes()"
            [callout]="callout()"
            [now]="now()"
            [branch]="branch()"
            [elapsed]="elapsed()"
            [contextPercent]="contextPercent()"
            [todos]="todos()"
            [linkedTask]="linkedTask()"
            [gitStats]="gitStats()"
            (openFullView)="openFullView()"
            (openGit)="openGitScope()"
            (decide)="respond($event.callout, $event.decision, $event.reason)"
            (answer)="openFullView()"
            (openRequest)="openRequest($event)"
            (showOutput)="openFullView()"
            (laneSelected)="openLane($event)"
          />
        }
      </div>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CompactSessionCardComponent {
  private readonly unavailableRoots = inject(UnavailableGitRootsStore);
  private readonly tabManager = inject(TabManagerService);
  private readonly permissionHandler = inject(PermissionHandlerService);
  private readonly sessionBinding = inject(TabSessionBinding);
  private readonly conversations = inject(ConversationRegistry);
  private readonly agentStore = inject(AgentMonitorStore);
  private readonly backgroundTasks = inject(BackgroundTaskStore);
  private readonly responder = inject(AgentPermissionResponder);
  private readonly gitStore = inject(SessionGitStatsStore);
  private readonly worktrees = inject(SessionWorktreeLookup);
  private readonly gitDockOpener = inject(SessionGitDockOpener);
  private readonly organizationCache = inject(SessionOrganizationCache);
  private readonly vscode = inject(VSCodeService);
  private readonly cardActions = inject(SESSION_CARD_ACTIONS, {
    optional: true,
  });
  private readonly sessionContext = inject(SESSION_CONTEXT, { optional: true });
  private readonly forcedCard = inject(SESSION_FORCED_CARD, { optional: true });
  // Canvas is the only production binder of retainRailTranscript (canvas-detail-transcript.component.ts:29).
  // SESSION_EMBED_CHROME cannot replace it: Canvas focus gets 'full' like any embed, the Rail card none.
  protected readonly canvasHost =
    inject(RAIL_TRANSCRIPT_RETENTION, { optional: true }) === true;

  private readonly voiceOwner = inject(VoiceOwnerService);
  readonly tab = input.required<TabState>();
  protected readonly voice = computed(() =>
    this.voiceOwner.sessionVoice(this.tab().id),
  );
  readonly needsYouCount = input(0);
  readonly variant = input<'tile' | 'rail'>('tile');
  readonly density = input<CompactRailDensity>('comfortable');
  readonly focused = input(false);
  readonly tabStop = input(false);
  readonly railRelation = input<CompactRailRelation | null>(null);
  readonly railNameId = input<string | null>(null);
  /** Resolved parent SDK id for the related tint. Legacy rail hosts can omit it. */
  readonly railTintParentId = input<string | null | undefined>(undefined);
  /** Whether the treeitem row or one of its controls has focus. */
  readonly railRowFocused = input<boolean | undefined>(undefined);
  /** Rail only: the host overlays its actions trigger on the card's top-right corner. */
  readonly reserveActionCorner = input(false);
  readonly expandToFull = output<void>();
  readonly railState = output<CompactRailState>();
  readonly staleAction = output<void>();
  readonly lanesRequested = output<void>();

  /**
   * Every stream flush hands the card a new `tab` object. Each part below
   * reads only the field it needs and compares by value, so a flush that
   * changes nothing but the stream does not re-run the summary.
   */
  protected readonly tabId = computed(() => this.tab().id);
  private readonly sessionStatus = computed(() => this.tab().status);
  private readonly terminalReason = computed(
    () => this.tab().lastTerminalReason,
  );
  private readonly sessionIdentity = computed(
    () => this.tab().claudeSessionId ?? this.tab().id,
  );
  readonly branch = computed(() => this.tab().agentOrigin?.branch ?? null);
  readonly childRoute = computed<ChildRouteView | null>(
    () => {
      const origin = this.tab().agentOrigin;
      if (!origin) return null;
      const modelLabel = origin.model ?? 'default model';
      const modelSource =
        origin.modelSource ?? (origin.model ? undefined : 'default');
      const modelTooltip = formatChildSettingTooltip(modelLabel, modelSource);
      const effortLabel = origin.effort ?? 'default effort';
      const effortSource =
        origin.effortSource ?? (origin.effort ? undefined : 'default');
      const effortTooltip = formatChildSettingTooltip(
        effortLabel,
        effortSource,
      );
      return {
        modelLabel,
        modelTooltip,
        effortLabel,
        effortTooltip,
        summaryTooltip: `${modelTooltip} · ${effortTooltip}`,
      };
    },
    { equal: sameChildRoute },
  );
  readonly now = injectWallClock(
    'second',
    () => this.streaming() || this.laneSummary().counts.running > 0,
  );
  private readonly mountedAt = Date.now();
  readonly elapsed = computed(() => {
    const startedAt = this.tab().agentOrigin?.startedAt;
    // The shared clock can be idle between mounts; retain the mount-time floor.
    return startedAt === undefined
      ? null
      : Math.max(0, Math.max(this.now(), this.mountedAt) - startedAt);
  });
  readonly railElapsed = computed(() => {
    const elapsed = this.elapsed();
    if (elapsed === null) return '—';
    const seconds = Math.floor(elapsed / 1000);
    return seconds < 60
      ? `${seconds}s`
      : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  });
  readonly contextPercent = computed(() => {
    const stats = this.tab().liveModelStats;
    if (!stats || !sessionContextCue(stats).known) return null;
    const window = trustedContextWindow(stats.contextCapacity, stats.model);
    return stats.contextWindow === window
      ? contextFillPercent(stats.contextUsed, window)
      : null;
  });
  private readonly sessionAgents = computed(() =>
    this.cardActions || this.sessionContext
      ? this.agentStore.agentsOwnedBySession(this.sessionIdentity())
      : this.agentStore
          .agents()
          .filter(
            (agent) =>
              !agent.parentSessionId ||
              agent.parentSessionId === this.sessionIdentity(),
          ),
  );
  readonly laneSummary = computed(
    () =>
      buildLaneSummary(
        this.sessionAgents(),
        // Strict tiles need an exact owner. The main-panel card also lists
        // ownerless subagents, as it does for CLI lanes above.
        [...this.agentStore.subagents().values()].filter((agent) =>
          this.cardActions || this.sessionContext
            ? agent.parentSessionId === this.sessionIdentity()
            : !agent.parentSessionId ||
              agent.parentSessionId === this.sessionIdentity(),
        ),
        this.sessionIdentity(),
        3,
        Boolean(this.cardActions || this.sessionContext),
      ),
    { equal: sameLaneSummary },
  );
  /** An empty user-selected compact card uses the recap and recent activity layout. */
  readonly activityLanes = computed(() =>
    this.tab().viewMode === 'compact' &&
    !(this.forcedCard?.() ?? false) &&
    this.laneSummary().total === 0 &&
    !this.callout()
      ? null
      : this.laneSummary(),
  );
  readonly callout = computed<CompactCallout>(() => {
    const pending: {
      timestamp: number;
      callout: Exclude<CompactCallout, null>;
    }[] = [
      ...this.sessionPermissions().map((request) => ({
        timestamp: request.timestamp,
        callout: {
          kind: 'permission' as const,
          source: 'session' as const,
          requestId: request.id,
          canAlwaysAllow: request.canAlwaysAllow,
          needsFullCard: needsFullApprovalCard(request),
          tabId: this.tabId(),
          text: compactPermissionText(request),
        },
      })),
      ...this.sessionQuestions().map((request) => ({
        timestamp: request.timestamp,
        callout: {
          kind: 'question' as const,
          requestId: request.id,
          text:
            request.questions.map((item) => item.question).join('; ') ||
            'Question requires an answer',
        },
      })),
      ...this.agentStore
        .agentsOwnedBySession(this.sessionIdentity())
        .flatMap((agent) =>
          agent.permissionQueue.map((request) => ({
            timestamp: request.timestamp,
            callout: {
              kind: 'permission' as const,
              source: 'cli' as const,
              requestId: request.requestId,
              agentId: agent.agentId,
              tabId: null,
              text: request.description || request.toolName,
            },
          })),
        ),
    ];
    if (pending.length > 0) {
      // Permission wins a timestamp tie; otherwise show the oldest request.
      pending.sort(
        (a, b) =>
          a.timestamp - b.timestamp ||
          Number(b.callout.kind === 'permission') -
            Number(a.callout.kind === 'permission'),
      );
      return { ...pending[0].callout, moreCount: pending.length - 1 };
    }
    const reason = this.terminalReason();
    if (reason && this.summary().status.tone === 'error') {
      return {
        kind: 'error',
        requestId: `err:${this.tabId()}:${this.tab().terminalFailureSeq ?? 0}`,
        text: reason.replaceAll('_', ' '),
        canRetry: false,
      };
    }
    return null;
  });
  private readonly messages = computed(() => this.tab().messages);
  private readonly streaming = computed(
    () => this.tab().streamingState !== null,
  );

  /** Host organization of the SDK session; null while unknown or a fresh tab. */
  private readonly organization = computed(() => {
    const sessionId = this.tab().claudeSessionId;
    return sessionId
      ? this.organizationCache.organizationFor(sessionId)()
      : null;
  });
  /** The primary linked task, or null. */
  readonly linkedTask = computed<CompactLinkedTask | null>(
    () => {
      const primary = this.organization()?.tasks.find(
        (task) => task.role === 'primary',
      );
      return primary
        ? { taskId: primary.taskId, missing: primary.missing }
        : null;
    },
    {
      equal: (a, b) =>
        a === b ||
        (a !== null &&
          b !== null &&
          a.taskId === b.taskId &&
          a.missing === b.missing),
    },
  );
  /** Todos from the loaded stream; the host snapshot fills in when unknown. */
  private readonly liveTodos = computed(() =>
    summarizeTodos(
      this.messages(),
      this.tab().streamingState,
      this.tab().lastCompactionAt ?? 0,
    ),
  );
  readonly todos = computed<CompactTodoState>(
    () => {
      const live = this.liveTodos();
      if (live.kind === 'known') return live;
      return todoStateFromProgress(this.organization()?.todos) ?? live;
    },
    {
      equal: (a, b) =>
        a.kind === b.kind &&
        (a.kind !== 'known' ||
          (b.kind === 'known' &&
            a.done === b.done &&
            a.total === b.total &&
            a.active === b.active)),
    },
  );

  private readonly routingRevision = computed(() =>
    this.permissionHandler.routingTargetRevision(),
  );

  private readonly tabLookup = computed(() =>
    this.tabManager.findTabByIdAcrossWorkspaces(this.tabId()),
  );
  readonly gitRoot = computed(() =>
    sessionWorkingRoot(
      this.tab(),
      this.tabLookup()?.workspacePath ?? null,
      this.vscode.config().workspaceRoot,
      // The same organization read the git dock scope uses, so this card's
      // counts and the dock's root agree (TASK_2026_855).
      this.worktrees.worktreeFor(this.tab().claudeSessionId).worktreePath,
      this.unavailableRoots.roots().map((entry) => entry.path),
    ),
  );
  readonly gitStats = computed(() => this.gitStore.stateFor(this.gitRoot()), {
    equal: sameGitState,
  });

  private readonly workspacePath = computed(
    () => this.tabLookup()?.workspacePath ?? '',
  );

  readonly sessionQuestions = computed<readonly AskUserQuestionRequest[]>(
    () => {
      this.routingRevision();
      return this.permissionHandler
        .questionRequests()
        .filter((request) => this.targetsTab(request, 'question'));
    },
    { equal: sameItems },
  );

  readonly sessionPermissions = computed<readonly PermissionRequest[]>(
    () => {
      this.routingRevision();
      return this.permissionHandler
        .permissionRequests()
        .filter((request) => this.targetsTab(request, 'permission'));
    },
    { equal: sameItems },
  );

  private readonly compaction = computed(() => {
    const conversationId = this.sessionBinding.conversationFor(this.tabId());
    if (!conversationId) return null;
    const state = this.conversations.compactionStateFor(conversationId);
    const marker = this.conversations.compactionMarkerFor(conversationId);
    if (!state && !marker) return null;
    return {
      inFlight: state?.inFlight ?? false,
      summary: marker?.summary ?? null,
      preTokens: marker?.preTokens ?? state?.preTokens ?? null,
      postTokens: marker?.postTokens ?? null,
    };
  });

  /**
   * The same backend session snapshot the full stats panel shows
   * (TASK_2026_533). Missing figures stay unavailable: no message totals and
   * no execution-tree agent counting as a fallback.
   */
  private readonly metrics = computed<CompactSummaryMetrics>(
    () => {
      const tab = this.tab();
      const snapshot = tab.sessionStats ?? null;
      return {
        model: tab.liveModelStats?.model ?? tab.sessionModel ?? null,
        tokens: snapshot?.tokenCount ?? null,
        cost: snapshot?.totalCost ?? null,
        agentCount: snapshot?.agentSessionCount ?? 0,
        compactionCount: tab.compactionCount ?? 0,
      };
    },
    { equal: sameMetrics },
  );

  /** Everything except the stream; changes here render at once. */
  private readonly context = computed<CompactSummaryContext>(() => {
    const workspacePath = this.workspacePath();
    return {
      sessionIdentity: this.sessionIdentity(),
      workspacePath,
      workspaceLabel: workspaceLabelFromPath(workspacePath) || 'Workspace',
      sessionStatus: this.sessionStatus(),
      terminalReason: this.terminalReason(),
      questions: this.sessionQuestions(),
      permissions: this.sessionPermissions(),
      compaction: this.compaction(),
      metrics: this.metrics(),
    };
  });

  readonly summary = computed<CompactSessionSummary>(() => {
    const context = this.context();
    const live = this.streaming() ? this.tab().streamingState : null;
    const summary = live
      ? summarizeLive(live, context)
      : summarizeFinalized(this.messages(), context);
    if (live || summary.status.text !== 'Idle') return summary;
    if (summary.status.text === 'Idle' && this.messages().length > 0) {
      return {
        ...summary,
        status: { ...summary.status, text: 'Done', icon: '✓', tone: 'success' },
      };
    }
    if (summary.status.text === 'Idle') {
      return { ...summary, status: { ...summary.status, text: 'Waiting' } };
    }
    return summary;
  });

  readonly railStateValue = computed<CompactRailState>(() => {
    const callout = this.callout();
    if (callout?.kind === 'permission' || callout?.kind === 'question')
      return 'needs';
    if (this.summary().status.tone === 'error') return 'error';
    if (
      this.sessionStatus() === 'streaming' ||
      this.sessionStatus() === 'resuming'
    )
      return 'running';
    if (
      this.laneSummary().counts.running > 0 ||
      this.hasRunningBackgroundTask()
    )
      return 'background';
    return this.messages().length > 0 ||
      (this.sessionStatus() === 'loaded' &&
        this.tab().hasLiveSession &&
        this.tab().streamingState === null)
      ? 'done'
      : 'idle';
  });

  /**
   * Running background commands of this session, resolved the way the
   * composer's background-task chips resolve them: by `claudeSessionId`,
   * agent task types excluded (those already count as lanes).
   */
  private readonly hasRunningBackgroundTask = computed(() =>
    this.backgroundTasks
      .tasksForSession(this.tab().claudeSessionId ?? null)
      .some(
        (task) => task.status === 'running' && !isAgentTaskType(task.taskType),
      ),
  );

  private readonly relationFocus = inject(SessionRelationFocus);
  private readonly chatStore = inject(ChatStore);
  private readonly ownParentId = computed(
    () => this.organization()?.parentSessionId ?? null,
  );
  private readonly railTreeMode = computed(
    () => this.variant() === 'rail' && this.railRelation() !== null,
  );
  private readonly tintParent = computed(() => {
    const override = this.railTintParentId();
    if (override !== undefined) return override;
    return this.railTreeMode() ? null : this.ownParentId();
  });
  /** Known sessions: the loaded list plus the open tabs. */
  private readonly relationRows = computed<SessionRelationRow[]>(() => {
    const byId = new Map<string, SessionRelationRow>();
    for (const s of this.chatStore.sessions()) {
      byId.set(s.id, {
        sessionId: s.id,
        label: s.name,
        parentSessionId: s.organization?.parentSessionId ?? null,
        running: false,
      });
    }
    for (const t of this.tabManager.tabs()) {
      const id = t.claudeSessionId;
      if (!id) continue;
      const known = byId.get(id);
      byId.set(id, {
        sessionId: id,
        label: t.title || known?.label || null,
        parentSessionId:
          this.organizationCache.organizationFor(id)()?.parentSessionId ??
          known?.parentSessionId ??
          null,
        running: isTabBusyGenerating({
          status: t.status,
          streamingState: t.streamingState,
          isStreamingTab: false,
        }),
      });
    }
    return [...byId.values()];
  });
  readonly relation = computed(
    () =>
      describeSessionRelation(
        this.tab().claudeSessionId ?? '',
        this.ownParentId(),
        this.relationRows(),
      ),
    {
      equal: (a, b) =>
        a.childOf === b.childOf &&
        a.childCount === b.childCount &&
        a.childRunning === b.childRunning,
    },
  );
  readonly relatedHighlight = computed(() => {
    const focus = this.relationFocus.focused();
    return (
      focus !== null &&
      isRelatedSession(
        focus.id,
        focus.parentId,
        this.tab().claudeSessionId ?? '',
        this.tintParent(),
      )
    );
  });

  onRelationPointer(entered: boolean): void {
    const id = this.tab().claudeSessionId;
    if (!id) return;
    if (entered) this.relationFocus.setPointer(id, this.tintParent());
    else this.relationFocus.clearPointer(id);
  }

  onRelationKeyboard(entered: boolean): void {
    if (this.railTreeMode()) return;
    const id = this.tab().claudeSessionId;
    if (!id) return;
    if (entered) this.relationFocus.setKeyboard(id, this.tintParent());
    else this.relationFocus.clearKeyboard(id);
  }

  constructor() {
    effect((onCleanup) => {
      const root = this.gitRoot();
      const tabId = this.tabId();
      if (root) onCleanup(this.gitStore.track(root, tabId));
    });
    effect(() => this.railState.emit(this.railStateValue()));
    let keyboardId: string | null = null;
    effect(() => {
      const rowFocused = this.railTreeMode()
        ? this.railRowFocused()
        : undefined;
      const id = rowFocused !== undefined ? this.tab().claudeSessionId : null;
      const parent = id && rowFocused ? this.tintParent() : null;
      untracked(() => {
        if (keyboardId && keyboardId !== id)
          this.relationFocus.clearKeyboard(keyboardId);
        if (id) {
          if (rowFocused) this.relationFocus.setKeyboard(id, parent);
          else this.relationFocus.clearKeyboard(id);
        }
        keyboardId = rowFocused ? id : null;
      });
    });
    inject(DestroyRef).onDestroy(() => {
      if (keyboardId) this.relationFocus.clearKeyboard(keyboardId);
    });
  }

  respond(
    callout: CompactPermissionCallout,
    decision: CompactPermissionDecision['decision'],
    reason?: string,
  ): void {
    if (this.callout()?.requestId !== callout.requestId) {
      this.staleAction.emit();
      return;
    }
    if (
      callout.needsFullCard &&
      (decision === 'allow' || decision === 'always_allow')
    ) {
      this.openRequest(callout);
      return;
    }
    if (callout.source === 'session') {
      const request = this.sessionPermissions().find(
        (candidate) => candidate.id === callout.requestId,
      );
      if (request && callout.tabId) {
        this.responder.respondSession(request, decision, callout.tabId, reason);
      } else {
        this.staleAction.emit();
      }
    } else if (callout.agentId) {
      // A lane accepts only allow and deny; any other decision means the callout is out of date.
      if (decision !== 'allow' && decision !== 'deny') {
        this.staleAction.emit();
        return;
      }
      const stillQueued = this.agentStore
        .agentsOwnedBySession(this.sessionIdentity())
        .some(
          (agent) =>
            agent.agentId === callout.agentId &&
            agent.permissionQueue.some(
              (request) => request.requestId === callout.requestId,
            ),
        );
      if (!stillQueued) {
        this.staleAction.emit();
        return;
      }
      this.responder.respondLane(
        callout.agentId,
        callout.requestId,
        decision,
        decision === 'deny' ? 'User denied' : undefined,
      );
    }
  }

  openRequest(callout: CompactPermissionCallout): void {
    if (this.callout()?.requestId !== callout.requestId) {
      this.staleAction.emit();
      return;
    }
    if (callout.source === 'cli' && callout.agentId) {
      this.openLane(laneKey('cli', callout.agentId));
    } else {
      this.openFullView();
    }
  }

  answerQuestion(shownId: string): void {
    const current = this.callout();
    if (current?.kind !== 'question' || current.requestId !== shownId) {
      this.staleAction.emit();
      return;
    }
    this.openLane('orchestrator');
  }

  requestLanes(): void {
    this.openFullView();
    this.lanesRequested.emit();
  }

  openLane(key: string, shownId?: string): void {
    if (shownId !== undefined && this.callout()?.requestId !== shownId) {
      this.staleAction.emit();
      return;
    }
    if (this.forcedCard?.()) {
      this.cardActions?.openLane(key);
    } else if (this.cardActions) {
      this.cardActions.openLane(key);
    } else {
      this.expandToFull.emit();
    }
  }

  /** The git cell: show this session's changes in the git dock. */
  openGitScope(): void {
    void this.gitDockOpener.open(this.tabId());
  }

  openFullView(shownId?: string): void {
    if (shownId !== undefined && this.callout()?.requestId !== shownId) {
      this.staleAction.emit();
      return;
    }
    if (this.forcedCard?.()) {
      this.cardActions?.openSession();
    } else {
      this.expandToFull.emit();
    }
  }

  private targetsTab(
    request: AskUserQuestionRequest | PermissionRequest,
    kind: 'question' | 'permission',
  ): boolean {
    const targetIds =
      kind === 'question'
        ? this.permissionHandler.questionTargetTabsFor(request.id)
        : this.permissionHandler.targetTabsFor(request.id);
    if (targetIds.length > 0) {
      return targetIds.some(
        (targetId) =>
          this.tabManager.findTabByIdAcrossWorkspaces(targetId)?.tab.id ===
          this.tabId(),
      );
    }
    if (kind === 'permission' && 'tabId' in request && request.tabId) {
      return (
        this.tabManager.findTabByIdAcrossWorkspaces(request.tabId)?.tab.id ===
        this.tabId()
      );
    }
    if (!request.sessionId) return false;
    return (
      this.tabManager.findTabBySessionIdAcrossWorkspaces(request.sessionId)?.tab
        .id === this.tabId()
    );
  }
}

function markHiddenText(value: string): string {
  const collapsed = value
    .replace(/[\n\t]+/g, ' ')
    .replace(/ +/g, ' ')
    .trim();
  return approvalTextParts(collapsed, { keepCarriageReturn: true })
    .map((part) => (part.marker ? `[${part.text}]` : part.text))
    .join('');
}

function shortenCompactPath(rawPath: string, limit = 60): string {
  const trimmed = rawPath.trim();
  const parts = trimmed.replace(/\\/g, '/').split('/');
  const shortened =
    (trimmed.includes('/') || trimmed.includes('\\')) && parts.length > 2
      ? `.../${parts.slice(-2).join('/')}`
      : trimmed;
  const marked = markHiddenText(shortened);
  if (marked.length <= limit) return marked;
  const lastSlash = marked.lastIndexOf('/');
  const tailFile = lastSlash >= 0 ? marked.slice(lastSlash) : '';
  const minHead = Math.min(12, Math.floor((limit - 3) / 3));
  const maxTail = Math.max(0, limit - 3 - minHead);
  const tailLen =
    tailFile && tailFile.length <= maxTail
      ? Math.max(tailFile.length, Math.floor((limit - 3) / 2))
      : tailFile
        ? maxTail
        : Math.floor((limit - 3) / 2);
  const headLen = limit - 3 - tailLen;
  return `${marked.slice(0, headLen)}...${marked.slice(marked.length - tailLen)}`;
}

function shortenCompactId(rawId: string): string {
  const marked = markHiddenText(rawId);
  if (!marked) return '';
  return marked.length > 20
    ? `${marked.slice(0, 8)}...${marked.slice(-6)}`
    : marked;
}

function compactPermissionText(request: {
  readonly toolName: string;
  readonly description: string;
  readonly toolInput?: unknown;
}): string {
  const base = markHiddenText(request.description || request.toolName);
  if (!isPiInput(request.toolInput)) return base;
  const input = request.toolInput;
  let detail = '';
  if (typeof input['command'] === 'string' && input['command'].trim()) {
    const markedCommand = markHiddenText(input['command']);
    detail =
      markedCommand.length > 40
        ? `${markedCommand.slice(0, 40)}...`
        : markedCommand;
  } else if (typeof input['target'] === 'string' && input['target'].trim()) {
    const rawTarget = input['target'].trim();
    detail =
      rawTarget.includes('/') || rawTarget.includes('\\')
        ? shortenCompactPath(rawTarget)
        : markHiddenText(rawTarget);
  }
  const targetId =
    typeof input['targetId'] === 'string' && input['targetId'].trim()
      ? shortenCompactId(input['targetId'])
      : '';
  const summary = [
    base,
    detail,
    targetId && targetId !== detail ? targetId : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return summary || base;
}
