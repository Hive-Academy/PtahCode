import { v4 as uuidv4, validate as isUuid } from 'uuid';
import { injectable, inject } from 'tsyringe';
import type {
  SdkCliAgentOwnerLookup,
  SdkSessionLivenessLookup,
} from './di/tokens';
import {
  Logger,
  TOKENS,
  type SubagentRegistryService,
} from '@ptah-extension/vscode-core';
import {
  MESSAGE_TYPES,
  PERMISSION_ID_REFERENCE,
  UNKNOWN_AGENT_TOOL_CALL_ID,
  SessionId,
  TabId,
  type AgentPermissionRequest,
  type PermissionRequest,
  type PermissionResponse,
  type PermissionRule,
  type ISdkPermissionHandler,
  type PermissionLevel,
  type AskUserQuestionRequest,
  attentionRequestKey,
  formatBudgetCeilingDeny,
  redactDesktopToolInput,
} from '@ptah-extension/shared';
import {
  CanUseTool,
  PermissionResult,
  PermissionUpdate,
} from './types/sdk-types/claude-sdk.types';
import {
  SAFE_TOOLS,
  DANGEROUS_TOOLS,
  NETWORK_TOOLS,
  SUBAGENT_TOOLS,
  AUTO_EDIT_TOOLS,
  isMcpTool,
} from './permission/permission-tool-classifier';
import {
  generateDescription,
  sanitizeToolInput,
  generateRequestId,
} from './permission/permission-description';
import { PermissionRuleStore } from './permission/permission-rule-store';
import { PendingResponseRegistry } from './permission/pending-response-registry';
import { ChangeNotifyingMap } from './permission/change-notifying-map';
import {
  AskUserQuestionService,
  ASK_USER_QUESTION_IDLE_TIMEOUT_MS,
  type AskUserQuestionResponse,
  type WebviewManagerLike,
} from './permission/ask-user-question.service';
import { ExitPlanModeService } from './permission/exit-plan-mode.service';
import {
  RemotePrompts,
  type HookWindow,
  type PermissionPrompt,
  type WorkPrompts,
} from './permission/prompt-settlement';
import type {
  Admission,
  Emit,
  PromptSettlement,
} from './remote-admission.types';
import type { PlanApprovedCallbackRegistry } from './helpers/plan-approved-callback-registry';
import {
  decideLimitedToolCall,
  isPlanChildAllowedTool,
} from './permission/limited-tool-decision';
import { isLimitedChildPolicy } from './permission/sdk-permission-mode';
import {
  isLaneOwnPtahTool,
  isPlanLaneAllowedPtahTool,
} from './permission/plan-lane-tool-policy';
import {
  CRON_UNATTENDED_DENY_MESSAGE,
  isCronMutatingTool,
} from './permission/cron-tool-policy';
import {
  PAGE_QUESTION_DENY_MESSAGE,
  PageQuestionPolicy,
} from './permission/page-question-policy';
import type {
  UnattendedSessionPolicy,
  UnattendedSessionPolicyRegistry,
} from './permission/unattended-session-policy.registry';
import { SDK_TOKENS } from './di/tokens';
import {
  PLATFORM_TOKENS,
  type IMcpGateway,
} from '@ptah-extension/platform-core';
import type { SessionToolDispositionPort } from './helpers/session-tool-disposition.port';
import type { SubagentBudgetMonitor } from './helpers/compaction/subagent-budget-monitor';
import { buildBudgetResumeRefusal } from './helpers/compaction/subagent-resume-advice';
import type { HostAttentionCoordinator } from './permission/host-attention-coordinator';
import {
  buildHostPermissionDenyMessage,
  buildBotNoPromptDenyMessage,
  formatHostPermissionDenial,
  UNROUTABLE_PERMISSION_TIMEOUT_MS,
  type PermissionDecisionOrigin,
} from './system-abort-permission-message';
import {
  botPolicyInitialLevel,
  type BotRunPolicyLookupIds,
  type BotRunPolicyProvider,
} from './permission/bot-run-policy.provider';
import {
  BOT_CALLER_ASK,
  decideBotToolCall,
} from './permission/bot-run-policy-gate';
import type { CallerCapProvider } from './permission/caller-cap.provider';
import type {
  BotRunAttendancePort,
  PromptAnswerSource,
} from './permission/bot-run-attendance.port';

/** Tools of Ptah's own MCP server, allowed for unattended sessions (R1). */
const PTAH_MCP_TOOL_PREFIX = 'mcp__ptah__';

function isDesktopControlTool(toolName: string): boolean {
  const base = toolName.startsWith(PTAH_MCP_TOOL_PREFIX)
    ? toolName.slice(PTAH_MCP_TOOL_PREFIX.length)
    : toolName;
  return base.startsWith('ptah_desktop_');
}

/**
 * Tools that stay callable while a session is paused: read-only tools, task coordination
 * that cannot stop or create work, and the handoff and report tools. This list is separate
 * from SAFE_TOOLS on purpose: `TaskStop`, `KillShell`, `TaskCreate` and `TaskUpdate` are
 * auto-approved there but must be denied by the pause gate.
 */
const PAUSED_SESSION_ALLOWED_TOOLS: ReadonlySet<string> = new Set([
  'Read',
  'Grep',
  'Glob',
  'TodoWrite',
  'TaskOutput',
  'TaskList',
  'TaskGet',
  'ListMcpResources',
  'ReadMcpResource',
  'ToolSearch',
  `${PTAH_MCP_TOOL_PREFIX}ptah_session_handoff`,
  `${PTAH_MCP_TOOL_PREFIX}ptah_session_handoff_ack`,
  `${PTAH_MCP_TOOL_PREFIX}ptah_agent_report`,
]);

/** Used when a paused disposition carries no notice. */
const GENERIC_PAUSED_DENY =
  'Ptah paused new work tools for this session. Use only the permitted handoff tools, then return normally.';

/**
 * Internal superset of the wire type {@link PermissionResponse}.
 *
 * `origin` marks a response Ptah itself manufactured (timeout, session
 * teardown, host disposal) — NOT a decision a person made. Absent means a
 * person answered in the UI. It is deliberately NOT part of
 * `PermissionResponse`: that type is what the WEBVIEW sends, and `handleResponse`
 * clears it so a payload cannot claim a host origin.
 *
 * Without this distinction a host-closed request is indistinguishable from a
 * user deny at the tool-result layer, so the model reads it as a deliberate
 * refusal and stops working. See TASK_2026_247.
 */
type InternalPermissionResponse = PermissionResponse & {
  readonly origin?: PermissionDecisionOrigin;
};

function hostPermissionDenial(
  toolName: string,
  origin: PermissionDecisionOrigin,
  isUnattended: boolean,
) {
  return {
    behavior: 'deny' as const,
    message: buildHostPermissionDenyMessage(
      toolName,
      origin,
      isUnattended
        ? 'Continue with other work and report the blocked call to the parent session with ptah_agent_report.'
        : undefined,
    ),
    interrupt: false,
    origin,
  };
}

interface PendingRequest {
  resolve: (response: InternalPermissionResponse) => void;
  sessionId?: SessionId;
  tabId?: TabId;
  /**
   * False for a prompt a CLI lane raised: it is keyed to the PARENT session id
   * but the parent's own turn keeps running, so it must not count as "this
   * session waits on a person" (see `isSessionWaitingOnPrompt`).
   */
  blocksTurn: boolean;
}

/**
 * Ceiling for a permission request routed to the agent monitor panel by CLI
 * agent id.
 *
 * A webview request lands on a surface that provably exists — the tab is open,
 * the user is looking at it — so it waits indefinitely. A CLI-agent request
 * lands on an agent CARD, and the card may not exist yet:
 * `AgentMonitorStore.onPermissionRequest` buffers the prompt in
 * `_pendingPermissionBuffer` when the agent has not spawned, and that buffer is
 * drained ONLY by the matching `onAgentSpawned` (no TTL). If the spawn event
 * never arrives — a crash between `setAgentId()` and the frontend event, an
 * extension-host restart, a webview reload mid-spawn — the prompt is never
 * rendered and never answered.
 *
 * The `delivered === false` net does not catch that: `postMessage` succeeded, so
 * delivery is reported as true. It is a TRANSPORT check, and this is an
 * APPLICATION-level drop.
 *
 * So the wait is bounded. Ten minutes is double the house's "a human is looking
 * at this prompt" window (`ASK_USER_QUESTION_IDLE_TIMEOUT_MS`, 5 min), which
 * keeps a legitimate slow answer safe while guaranteeing the SDK stream cannot
 * stall on a tool call forever (TASK_2026_295 Wave 2).
 */
const CLI_AGENT_PERMISSION_TIMEOUT_MS = 10 * 60 * 1000;

/** Refusal a Plan-mode CLI lane gets for a write or shell tool. */
const LANE_PLAN_MODE_REFUSAL =
  'BLOCKED: plan mode. This lane is read-only and no approval prompt will appear. ' +
  'Stop and report "BLOCKED: plan mode" with the reason in your final message.';

/** Refusal a Plan-mode CLI lane gets when it tries to leave Plan mode. */
const LANE_PLAN_MODE_EXIT_REFUSAL =
  'BLOCKED: plan mode. This lane cannot leave Plan mode and no approval prompt will appear. ' +
  'Put the plan in your final message. If the task needs file writes, say "BLOCKED: plan mode".';

/** Refusal an edit of a remote chat in Plan mode gets. */
const REMOTE_PLAN_EDIT_REFUSAL =
  'This chat is in plan mode, which is read-only, so the edit was not run. ' +
  'Finish the plan and ask for approval with ExitPlanMode.';

function userDenial(toolName: string, reason: string | undefined) {
  return {
    behavior: 'deny' as const,
    message: `Permission denied by user for tool "${toolName}". The user reviewed this tool call and explicitly chose to deny it. User's message: "${reason || 'No explanation given'}". You MUST respect this decision — do NOT retry the same tool call. Adjust your approach based on the user's feedback.`,
    interrupt: false,
  };
}

/** The part of the SDK's tool call context that a prompt uses. */
interface ToolCallOptions {
  readonly toolUseID: string;
  readonly agentID?: string;
  readonly signal: AbortSignal;
  readonly hookWindow?: HookWindow;
}

/** What a prompt of a remote work item needs beside the tool and its input. */
type RemotePromptOptions = Pick<
  PermissionPrompt,
  'hookWindow' | 'laneMs' | 'routeMs'
> & {
  readonly signal?: AbortSignal;
  /** The child session that asks through its parent's work item. */
  readonly childRoutingId?: string;
};

/**
 * Lifecycle of one user-facing permission prompt, observed out-of-band by
 * hosts that own a surface the webview cannot reach — the messaging gateway
 * tells the Discord user "Ptah is waiting for approval in the desktop app"
 * instead of going silent for the deny window (TASK_2026_271 #1).
 * `routingHint` is the caller's raw tab id (e.g. `gw-<conversationId>`) even
 * when it is not a UUID and therefore not a routable webview surface.
 */
export type PermissionPromptLifecycleEvent =
  | {
      readonly phase: 'requested';
      readonly requestId: string;
      readonly routingHint?: string;
      readonly toolName: string;
      readonly description: string;
      readonly routable: boolean;
      /** Deny window in ms; `undefined` when the prompt waits indefinitely. */
      readonly timeoutMs?: number;
    }
  | {
      readonly phase: 'resolved';
      readonly requestId: string;
      readonly routingHint?: string;
      readonly toolName: string;
      readonly outcome: 'allowed' | 'denied' | 'timed-out' | 'aborted';
    };

export type PermissionPromptLifecycleListener = (
  event: PermissionPromptLifecycleEvent,
) => void;

@injectable()
export class SdkPermissionHandler implements ISdkPermissionHandler {
  /** Called by PreToolUse as well as canUseTool: SDK auto-allow can skip the latter. */
  budgetSendMessageRefusal(
    targetName: string,
    sessionId: string,
  ): string | undefined {
    const target =
      this.subagentRegistry.getToolCallIdByName(targetName) ?? targetName;
    const state =
      this.budgetMonitor?.getAgentBudgetState(target, sessionId) ??
      this.budgetMonitor?.getAgentBudgetState(targetName, sessionId);
    return (
      (state ? buildBudgetResumeRefusal(state, targetName) : undefined) ??
      undefined
    );
  }

  /**
   * Ptah deny text when a paused subagent or a paused session may not start this tool,
   * else undefined. Called by canUseTool and by the PreToolUse hook (bypass-permissions
   * skips canUseTool). It only denies: it never grants a tool or changes a policy.
   */
  async budgetToolDenial(
    toolName: string,
    input: unknown,
    sessionId: string | undefined,
    agentId: string | undefined,
    tabId: string | undefined,
  ): Promise<string | undefined> {
    if (agentId && this.budgetMonitor?.checkPausedTool) {
      const text = await this.budgetMonitor.checkPausedTool(
        sessionId,
        agentId,
        toolName,
        input,
      );
      if (text) return text;
    }
    const disposition = this.toolDisposition?.lookup({
      tabId,
      sdkSessionId: sessionId,
    });
    if (disposition?.phase !== 'paused') return undefined;
    if (PAUSED_SESSION_ALLOWED_TOOLS.has(toolName)) return undefined;
    return disposition.notice
      ? formatBudgetCeilingDeny(disposition.notice)
      : GENERIC_PAUSED_DENY;
  }

  logBudgetSendMessageHookDenial(
    sessionId: string,
    tabId: TabId | undefined,
    toolUseID: string,
  ): void {
    this.logger.debug('[SdkPermissionHandler] Permission decision', {
      sessionId,
      tabId,
      toolUseID,
      toolName: 'SendMessage',
      route: 'deny',
      decisionSource: 'subagent-budget',
      interrupt: false,
      recentSubagentBudgetStop:
        Date.now() - (this.recentBudgetStops.get(sessionId) ?? 0) < 60_000,
    });
  }
  private _permissionLevel: PermissionLevel = 'ask';

  private readonly pendingRequests = new ChangeNotifyingMap<
    string,
    PendingRequest
  >(() => this.notifyPromptWaitChange());
  private readonly promptWaitListeners = new Set<() => void>();
  private readonly questionRegistry: PendingResponseRegistry<
    AskUserQuestionResponse,
    AskUserQuestionRequest
  >;
  private readonly pendingCliAgentPermissions = new Map<
    string,
    AgentPermissionRequest
  >();
  private readonly recentBudgetStops = new Map<string, number>();
  private readonly attentionGenerations = new Map<
    string,
    { kind: 'permission' | 'lane-permission'; timestamp: number }
  >();
  private readonly ruleStore: PermissionRuleStore;
  private readonly lifecycleListeners =
    new Set<PermissionPromptLifecycleListener>();

  private pendingRequestContext = new Map<
    string,
    {
      toolName: string;
      toolInput: Record<string, unknown>;
      sessionId?: SessionId;
      tabId?: TabId;
      toolUseID?: string;
    }
  >();

  private emitterInitialized = false;

  /**
   * Request ids of prompts raised for unattended (policy) sessions. "Always
   * Allow" rules are never consulted for those sessions, so a rule created by
   * answering another prompt must not auto-resolve them either.
   */
  private readonly unattendedRequestIds = new Set<string>();

  /**
   * Request ids of prompts raised for attended bot runs. Only an answer the
   * host delivered applies to them, and "Always Allow" applies once: no rule
   * is stored and no sibling request is resolved.
   */
  private readonly hostOnlyRequestIds = new Set<string>();

  private readonly pageQuestions = new PageQuestionPolicy();

  /** Prompts of admitted remote chat turns. Empty in a local host. */
  private readonly remotePrompts: RemotePrompts;

  private readonly askUserQuestion: AskUserQuestionService;
  private readonly exitPlanMode: ExitPlanModeService;

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.SUBAGENT_REGISTRY_SERVICE)
    private readonly subagentRegistry: SubagentRegistryService,
    @inject(TOKENS.WEBVIEW_MANAGER)
    private readonly webviewManager: WebviewManagerLike,
    @inject(SDK_TOKENS.SDK_UNATTENDED_SESSION_POLICY_REGISTRY, {
      isOptional: true,
    })
    private readonly unattendedPolicies?: UnattendedSessionPolicyRegistry,
    @inject(SDK_TOKENS.HOST_ATTENTION_COORDINATOR, { isOptional: true })
    private readonly hostAttention?: Pick<HostAttentionCoordinator, 'resolve'>,
    // Hosts without a process-manager composition (including absent VS Code
    // host composition in this checkout) omit this port; lane prompts deny.
    @inject(SDK_TOKENS.SDK_CLI_AGENT_OWNER_LOOKUP, { isOptional: true })
    private readonly agentOwnerLookup?: SdkCliAgentOwnerLookup,
    @inject(SDK_TOKENS.SDK_SUBAGENT_BUDGET_MONITOR, { isOptional: true })
    private readonly budgetMonitor?: Pick<
      SubagentBudgetMonitor,
      'getAgentBudgetState'
    > & {
      // Optional so the handler compiles before and after the monitor gains it.
      checkPausedTool?(
        sessionId: string | undefined,
        agentId: string | undefined,
        toolName: string,
        input: unknown,
      ): Promise<string | undefined>;
    },
    @inject(SDK_TOKENS.SDK_SESSION_TOOL_DISPOSITION, { isOptional: true })
    private readonly toolDisposition?: SessionToolDispositionPort,
    // Bound only when the host serves the user's own MCP servers through the
    // `ptah` server; without it every `mcp__ptah__*` tool is a host tool.
    @inject(PLATFORM_TOKENS.MCP_GATEWAY, { isOptional: true })
    private readonly mcpGateway?: Pick<IMcpGateway, 'isGatewayTool'>,
    // Hosts without a session-children composition omit this port; a child's
    // AskUserQuestion/ExitPlanMode then always falls back to its own bounded
    // unattended prompt instead of routing to the parent's tab.
    @inject(SDK_TOKENS.SDK_SESSION_LIVENESS_LOOKUP, { isOptional: true })
    private readonly sessionLiveness?: SdkSessionLivenessLookup,
    @inject(SDK_TOKENS.SDK_PLAN_APPROVED_CALLBACK_REGISTRY, {
      isOptional: true,
    })
    planApprovals?: PlanApprovedCallbackRegistry,
    @inject(PERMISSION_ID_REFERENCE, { isOptional: true })
    private readonly referenceId?: (id: string) => string,
    @inject(SDK_TOKENS.BOT_RUN_POLICY_PROVIDER, { isOptional: true })
    private readonly botRunPolicies?: BotRunPolicyProvider,
    // Hosts without bot tabs omit this port; every bot run is then
    // unattended and its prompts are denied.
    @inject(SDK_TOKENS.BOT_RUN_ATTENDANCE, { isOptional: true })
    private readonly botRunAttendance?: BotRunAttendancePort,
    @inject(SDK_TOKENS.CALLER_CAP_PROVIDER, { isOptional: true })
    private readonly callerCapProvider?: CallerCapProvider,
  ) {
    this.ruleStore = new PermissionRuleStore(this.logger);
    this.remotePrompts = new RemotePrompts({
      rules: {
        allow: (scope, toolName) =>
          this.ruleStore.setRule(toolName, scope, {
            id: uuidv4(),
            pattern: toolName,
            toolName,
            action: 'allow',
            createdAt: Date.now(),
            description: `Auto-created from "Always Allow" for ${toolName}`,
          }),
        allowed: (scope, toolName) =>
          this.ruleStore.getRule(toolName, scope)?.action === 'allow',
      },
      onError: (error) =>
        this.logger.error(
          '[SdkPermissionHandler] A remote prompt could not be recorded',
          error instanceof Error ? error : new Error(String(error)),
        ),
      onChange: () => this.notifyPromptWaitChange(),
    });

    this.questionRegistry = new PendingResponseRegistry<
      AskUserQuestionResponse,
      AskUserQuestionRequest
    >(this.logger);
    this.questionRegistry.onChange(() => this.notifyPromptWaitChange());
    this.askUserQuestion = new AskUserQuestionService(
      this.webviewManager,
      this.logger,
      this.questionRegistry,
      this.hostAttention,
    );
    this.exitPlanMode = new ExitPlanModeService(
      this.webviewManager,
      this.logger,
      this.requestUserPermission.bind(this),
      planApprovals,
    );

    this.initializePermissionEmitter();
  }

  /**
   * Mark `tabId` as a session whose questions go to the project page:
   * `AskUserQuestion` is denied there. Returns the release function; the
   * query builder calls it when the query ends.
   */
  holdPageQuestions(tabId: string): () => void {
    return this.pageQuestions.hold(tabId);
  }

  /**
   * Opens the prompts of an admitted remote work item. Call it before the
   * query of `input.tabId` is built: its permission callback then asks through
   * `emit` and never through the webview. Supplies `prompts` of the remote
   * admission wiring.
   */
  openRemotePrompts(input: Admission, emit: Emit): PromptSettlement {
    return this.remotePrompts.open(input, emit);
  }

  hasRemotePrompts(tabId: string | undefined): boolean {
    return this.remotePrompts.find(tabId) !== undefined;
  }

  /** The user chose a level for a remote chat: an approved plan ends with it. */
  remoteLevelChanged(tabId: string): void {
    const work = this.remotePrompts.find(tabId);
    if (work) work.planApproved = false;
  }

  setPermissionLevel(level: PermissionLevel): void {
    const previous = this._permissionLevel;
    this._permissionLevel = level;
    this.logger.info(
      `[SdkPermissionHandler] Permission level changed: ${previous} → ${level}`,
    );
  }

  getPermissionLevel(): PermissionLevel {
    return this._permissionLevel;
  }

  getPendingCliAgentPermissions(): AgentPermissionRequest[] {
    return [...this.pendingCliAgentPermissions.values()].filter((request) =>
      this.pendingRequests.has(request.requestId),
    );
  }

  askPiQuestion(
    input: Record<string, unknown>,
    toolUseId: string,
    sessionId: SessionId,
    signal: AbortSignal,
    tabId: TabId,
  ): Promise<PermissionResult> {
    return this.askUserQuestion.handleAskUserQuestion(
      input,
      toolUseId,
      sessionId,
      signal,
      tabId,
      undefined,
      undefined,
      { requireUserAnswer: true },
    );
  }

  askPiPlan(
    input: Record<string, unknown>,
    toolUseId: string,
    sessionId: SessionId,
    signal: AbortSignal,
    tabId: TabId,
  ): Promise<PermissionResult> {
    if (!SessionId.validate(sessionId) || !TabId.validate(tabId)) {
      return Promise.resolve({
        behavior: 'deny' as const,
        message: 'No active chat tab for this plan approval.',
      });
    }
    return this.exitPlanMode.handleExitPlanMode(
      input,
      toolUseId,
      sessionId,
      signal,
      tabId,
      { broadcastPlanModeChange: false },
    );
  }

  getPendingPermissionCount(sessionId?: string): number {
    return [...this.pendingRequests.values()].filter(
      (request) =>
        request.sessionId === sessionId || request.tabId === sessionId,
    ).length;
  }

  /**
   * True while a permission prompt or an AskUserQuestion that blocks this
   * session's turn (or tab's) waits for a person. A prompt raised by a CLI lane
   * does not block the parent's turn and is not counted. (A lane's own
   * AskUserQuestion is keyed to the parent and still counts: lanes run
   * unattended and do not raise it in practice.) Read from the live pending state, not from a
   * copy. The background-work governor uses it: a turn blocked on a human uses
   * no CPU, so it is not foreground activity.
   */
  isSessionWaitingOnPrompt(sessionOrTabId: string): boolean {
    for (const request of this.pendingRequests.values()) {
      if (
        request.blocksTurn &&
        (request.sessionId === sessionOrTabId ||
          request.tabId === sessionOrTabId)
      ) {
        return true;
      }
    }
    return (
      this.questionRegistry.hasSession(sessionOrTabId) ||
      this.remotePrompts.isWaiting(sessionOrTabId)
    );
  }

  /**
   * Called after a prompt starts or stops waiting (raised, answered, aborted,
   * timed out, torn down). Returns the unsubscribe function.
   */
  onPromptWaitChange(listener: () => void): () => void {
    this.promptWaitListeners.add(listener);
    return () => {
      this.promptWaitListeners.delete(listener);
    };
  }

  private notifyPromptWaitChange(): void {
    for (const listener of [...this.promptWaitListeners]) {
      try {
        listener();
      } catch (error: unknown) {
        this.logger.warn('[SdkPermissionHandler] prompt wait listener threw', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  recordBudgetStop(sessionId: string): void {
    const now = Date.now();
    for (const [id, stoppedAt] of this.recentBudgetStops)
      if (now - stoppedAt >= 60_000) this.recentBudgetStops.delete(id);
    this.recentBudgetStops.set(sessionId, now);
  }

  /**
   * Observe permission prompts as they are raised and settled. Returns the
   * unsubscribe function. Listeners must not throw; a throwing listener is
   * logged and never blocks the prompt.
   */
  onPromptLifecycle(listener: PermissionPromptLifecycleListener): () => void {
    this.lifecycleListeners.add(listener);
    return () => {
      this.lifecycleListeners.delete(listener);
    };
  }

  /**
   * Host approval bridges publish Codex prompt requests and settlements here.
   * Resolved outcomes are allowed, denied, timed-out, or aborted. Callers
   * settle each request once; this method forwards events without deduplication.
   * A throwing listener is logged and does not block other listeners or the caller.
   */
  publishPromptLifecycle(event: PermissionPromptLifecycleEvent): void {
    this.emitLifecycle(event);
  }

  private emitLifecycle(event: PermissionPromptLifecycleEvent): void {
    for (const listener of this.lifecycleListeners) {
      try {
        listener(event);
      } catch (error: unknown) {
        this.logger.warn(
          '[SdkPermissionHandler] prompt lifecycle listener threw',
          { error: error instanceof Error ? error.message : String(error) },
        );
      }
    }
  }

  private initializePermissionEmitter(): void {
    if (this.emitterInitialized) {
      return;
    }
    this.logger.info(
      '[SdkPermissionHandler] Initializing permission event emitter...',
    );
    this.emitterInitialized = true;
    this.logger.info(
      '[SdkPermissionHandler] Permission event emitter initialized successfully',
    );
  }

  private async sendPermissionRequest(
    payload: PermissionRequest,
    cliAgentId?: string,
  ): Promise<void> {
    this.attentionGenerations.set(payload.id, {
      kind: cliAgentId ? 'lane-permission' : 'permission',
      timestamp: payload.timestamp,
    });
    if (cliAgentId) {
      return this.sendCliAgentPermissionRequest(payload, cliAgentId);
    }

    this.logger.debug(
      `[SdkPermissionHandler] Permission event emitter called`,
      {
        payloadId: payload.id,
        payloadToolName: payload.toolName,
        payloadToolUseId: payload.toolUseId,
        payloadAgentToolCallId: payload.agentToolCallId,
      },
    );

    const delivered = await this.webviewManager.sendMessage(
      'ptah.main',
      MESSAGE_TYPES.PERMISSION_REQUEST,
      payload,
    );
    if (delivered) {
      this.logger.debug(
        '[SdkPermissionHandler] Permission event sent to webview',
        { requestId: payload.id, sessionId: payload.sessionId },
      );
      return;
    }
    this.logger.warn(
      '[SdkPermissionHandler] Permission event not delivered to webview',
      {
        requestId: payload.id,
        toolName: payload.toolName,
        sessionId: payload.sessionId,
      },
    );
    this.cancelRequest(
      payload.id,
      'host-delivery-failed',
      'Permission request could not be delivered to UI (webview not available)',
    );
  }

  private resolveHostAttention(requestId: string): void {
    const attention = this.attentionGenerations.get(requestId);
    if (!attention) return;
    this.attentionGenerations.delete(requestId);
    this.hostAttention?.resolve(
      attentionRequestKey(attention.kind, requestId),
      attention.timestamp,
    );
  }

  private async sendCliAgentPermissionRequest(
    payload: PermissionRequest,
    agentId: string,
  ): Promise<void> {
    let owner = this.agentOwnerLookup?.findAgentInfo(agentId);
    const ownerDeadline = Date.now() + 500;
    let waitedForOwner = false;
    while (!owner && this.agentOwnerLookup && Date.now() < ownerDeadline) {
      waitedForOwner = true;
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
      if (!this.pendingRequests.has(payload.id)) return;
      owner = this.agentOwnerLookup.findAgentInfo(agentId);
    }
    if (waitedForOwner && !this.pendingRequests.has(payload.id)) return;
    if (
      !owner?.parentSessionId ||
      !owner.startedAt ||
      !Number.isFinite(Date.parse(owner.startedAt)) ||
      owner.status !== 'running'
    ) {
      this.cancelRequest(
        payload.id,
        'host-delivery-failed',
        'Permission lane owner unavailable',
      );
      return;
    }
    let toolArgs: string;
    try {
      toolArgs = JSON.stringify(
        redactDesktopToolInput(payload.toolName, payload.toolInput),
      );
    } catch {
      toolArgs = '[unable to serialize tool input]';
    }

    const agentPermissionRequest: AgentPermissionRequest = {
      requestId: payload.id,
      agentId,
      parentSessionId: owner.parentSessionId,
      laneGeneration: owner.startedAt,
      kind: 'tool',
      toolName: payload.toolName,
      toolArgs,
      description: payload.description,
      timestamp: payload.timestamp,
      timeoutAt: payload.timeoutAt,
    };
    this.pendingCliAgentPermissions.set(payload.id, agentPermissionRequest);

    const delivered = await this.webviewManager.sendMessage(
      'ptah.main',
      MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_REQUEST,
      agentPermissionRequest,
    );
    if (delivered) {
      this.logger.debug(
        '[SdkPermissionHandler] CLI agent permission sent to agent monitor panel',
        { requestId: payload.id, agentId, toolName: payload.toolName },
      );
      return;
    }
    this.logger.warn(
      '[SdkPermissionHandler] CLI agent permission not delivered to agent monitor panel',
      { requestId: payload.id, agentId, toolName: payload.toolName },
    );
    this.cancelRequest(
      payload.id,
      'host-delivery-failed',
      'Permission request could not be delivered to UI (webview not available)',
    );
  }

  /** A chat tab remains stable when the SDK assigns a new session ID per query. */
  private permissionRuleScope(
    sessionId?: SessionId,
    tabId?: TabId,
  ): string | undefined {
    return sessionId ? (tabId ?? sessionId) : undefined;
  }

  createCallback(
    sessionId?: SessionId,
    cliAgentResolver?: () => string | undefined,
    tabId?: TabId,
    /**
     * Resolves the CURRENT permission level for THIS session, read live on
     * every tool call. Interactive sessions pass a resolver bound to their
     * SessionRecord so a tool call never sees another workspace's level; the
     * CLI-agent path omits it and falls back to the global default.
     */
    levelResolver?: () => PermissionLevel,
    /**
     * Raw routing id of the caller (its tab id, UUID or not). Carried onto the
     * prompt lifecycle events so out-of-band observers can match prompts to
     * their own conversations even when the id is not a routable surface.
     */
    routingHint?: string,
    /**
     * Resolves the session's REAL SDK id, read live on every prompt.
     *
     * `sessionId` above is a build-time value: for a new session the SDK UUID
     * does not exist yet, so the options builder falls back to the caller's
     * routing id (`sessionConfig.tabId ?? sessionId`). For a chat tab that is
     * harmless — the frontend recognises the tab id anyway. For a workflow
     * SURFACE it is fatal: the prompt then carries the harness's correlation
     * id in BOTH fields and no consumer can map it to a conversation, which
     * is how New Project questions ended up on an unrelated canvas tile and
     * why `chat:pending-questions` could never replay them after a reload
     * (TASK_2026_317). This resolver closes over the SessionRecord, so by the
     * time a tool call happens the real id is known and travels with the
     * prompt. Omitted by callers with no record; those behave as before.
     */
    sessionIdResolver?: () => string | undefined,
    /**
     * Raw tab id scoped exclusively to page-question hold checks when a
     * non-UUID tab cannot pass `tabId` and must not feed `unattendedPolicies`.
     */
    pageQuestionHint?: string,
    /**
     * Whether the caller explicitly opened this session as a bot session.
     * Absent checks the provider by session identity; `false` marks an
     * ordinary session so a policy store fault warns instead of blocking chat.
     */
    isBotSession?: boolean,
  ): CanUseTool {
    let prompted = false;
    // Kept for the life of the callback: a call that comes after the end of the
    // work is refused there and never falls back to the webview.
    const remote = this.remotePrompts.find(routingHint, tabId, sessionId);
    if (remote && sessionIdResolver && !cliAgentResolver)
      remote.resolveSession = sessionIdResolver;
    const resolveSessionId = (): SessionId | undefined => {
      const live = sessionIdResolver?.();
      return (live ? SessionId.safeParse(live) : null) ?? sessionId;
    };
    const requestUserPermission = (
      toolName: string,
      input: Record<string, unknown>,
      options: ToolCallOptions,
    ): Promise<PermissionResult> => {
      prompted = true;
      if (remote)
        return this.requestRemotePermission(remote, toolName, input, {
          signal: options.signal,
          hookWindow: options.hookWindow,
          ...(cliAgentResolver
            ? { laneMs: CLI_AGENT_PERMISSION_TIMEOUT_MS }
            : {}),
        });
      return this.requestUserPermission(
        toolName,
        input,
        options.toolUseID,
        resolveSessionId(),
        options.agentID,
        options.signal,
        cliAgentResolver,
        tabId,
        routingHint,
      );
    };
    const requestBoundedPermission = (
      toolName: string,
      input: Record<string, unknown>,
      options: ToolCallOptions,
      denyWindowMs: number,
      parentRoutingId: string | undefined,
    ): Promise<PermissionResult> => {
      prompted = true;
      // The user of a remote parent does not see the windows of this machine.
      const work = remote ?? this.remotePrompts.find(parentRoutingId);
      if (work)
        return this.requestRemotePermission(work, toolName, input, {
          signal: options.signal,
          hookWindow: options.hookWindow,
          routeMs: Math.max(1, denyWindowMs),
          childRoutingId: remote ? undefined : routingHint,
        });
      return this.requestUserPermission(
        toolName,
        input,
        options.toolUseID,
        resolveSessionId(),
        options.agentID,
        options.signal,
        cliAgentResolver,
        tabId,
        routingHint,
        denyWindowMs,
      );
    };
    const decide = async (
      toolName: string,
      input: Record<string, unknown>,
      options: {
        signal: AbortSignal;
        suggestions?: PermissionUpdate[];
        blockedPath?: string;
        decisionReason?: string;
        toolUseID: string;
        agentID?: string;
        hookWindow?: HookWindow;
      },
    ): Promise<PermissionResult> => {
      if (toolName === 'SendMessage' && typeof input['to'] === 'string') {
        const budgetSessionId = resolveSessionId();
        const refusal = budgetSessionId
          ? this.budgetSendMessageRefusal(
              input['to'],
              budgetSessionId as string,
            )
          : undefined;
        if (refusal)
          return { behavior: 'deny', message: refusal, interrupt: false };
      }
      // A paused subagent or session may not start new work tools. Runs before
      // every allow rule and auto-approval path below; it only denies.
      const pausedDenial = await this.budgetToolDenial(
        toolName,
        input,
        resolveSessionId(),
        options.agentID,
        tabId,
      );
      if (pausedDenial) {
        this.logger.debug(
          `[SdkPermissionHandler] Denied tool while paused: ${toolName}`,
          { toolName, toolUseID: options.toolUseID, agentId: options.agentID },
        );
        return { behavior: 'deny', message: pausedDenial, interrupt: false };
      }

      // Bot run policy gate: runs before cron, unattended, safe-tool, yolo,
      // auto-edit, background-agent, and stored-rule paths, and never reads
      // UnattendedSessionPolicyRegistry.
      const botLookupIds: BotRunPolicyLookupIds = {
        routingId: routingHint ?? (tabId as string | undefined),
        sessionId: sessionIdResolver?.() ?? (sessionId as string | undefined),
      };
      const botDecision = decideBotToolCall({
        provider: this.botRunPolicies,
        callerCapProvider: this.callerCapProvider,
        ids: botLookupIds,
        toolName,
        toolInput: input,
        seam: 'can-use-tool',
        isBotSession,
        onError: (error, tool) =>
          this.logger.warn(
            `[SdkPermissionHandler] Bot policy check failed for ${tool}`,
            { error: error instanceof Error ? error.message : String(error) },
          ),
      });
      if (botDecision.outcome === 'deny') {
        this.logger.debug(
          `[SdkPermissionHandler] Denied tool by bot policy: ${toolName}`,
          { toolName, toolUseID: options.toolUseID, agentId: options.agentID },
        );
        return {
          behavior: 'deny' as const,
          message: botDecision.reason,
          interrupt: false,
        };
      }
      const callerAsk =
        botDecision.outcome === 'ask' || BOT_CALLER_ASK in options;
      if (callerAsk && !botDecision.isBotSession) {
        return this.buildBotNoPromptDenial(toolName);
      }
      if (botDecision.outcome === 'allow' && !callerAsk) {
        this.logger.debug(
          `[SdkPermissionHandler] Allowed tool by bot policy: ${toolName}`,
          { toolName, toolUseID: options.toolUseID, botId: botDecision.botId },
        );
        return {
          behavior: 'allow' as const,
          updatedInput: input,
        };
      }
      const activeBotPolicy = botDecision.isBotSession
        ? botDecision.policy
        : undefined;
      // Read at prompt time only, after the gate above decided the call needs
      // a prompt, so a tab that closed mid-run makes this prompt a deny.
      const isBotRunAttended = (): boolean =>
        botDecision.isBotSession
          ? this.isBotRunAttended(
              botDecision.runId,
              botLookupIds.routingId,
              botLookupIds.sessionId,
            )
          : false;

      this.logger.debug(
        `[SdkPermissionHandler] canUseTool invoked: ${toolName}`,
        {
          toolName,
          toolUseID: options.toolUseID,
          inputKeys: input ? Object.keys(input) : [],
          isSafe: SAFE_TOOLS.includes(toolName),
          isDangerous: DANGEROUS_TOOLS.includes(toolName),
          isNetwork: NETWORK_TOOLS.includes(toolName),
          isSubagent: SUBAGENT_TOOLS.includes(toolName),
          isMcp: isMcpTool(toolName),
        },
      );

      // A CLI lane in Plan mode never gets an approval prompt: nobody watches
      // a lane prompt, so it would only look like a pending approval. This
      // runs before the unattended policy, which a lane can inherit through
      // its parent routing id and which would allow writes. Interactive
      // sessions pass no cliAgentResolver and keep their plan handling.
      if (
        !activeBotPolicy &&
        cliAgentResolver &&
        (levelResolver ? levelResolver() : this._permissionLevel) === 'plan'
      ) {
        const planDecision = this.decidePlanLaneToolCall(toolName, input);
        if (planDecision) return planDecision;
      }

      // A CLI lane's own Ptah tools (report, message status, message ack) run
      // without a prompt in every mode. Only lanes (a cliAgentResolver), only
      // the host's own tools: a gateway tool with the same prefix never.
      if (
        !activeBotPolicy &&
        cliAgentResolver &&
        isLaneOwnPtahTool(toolName) &&
        !this.isGatewayTool(toolName)
      ) {
        this.logger.debug(
          `[SdkPermissionHandler] Auto-approved lane-own Ptah tool: ${toolName}`,
        );
        return { behavior: 'allow' as const, updatedInput: input };
      }

      // Unattended (child) sessions: read live so a release takes effect on
      // the next call. The policy table decides and returns; the
      // background-agent and "Always Allow" paths below never apply. A YOLO
      // level set by the user is the one exception: it already approves
      // every call, so the policy must not prompt on top of it. Bot sessions
      // never read the child-policy registry.
      const unattendedPolicy = activeBotPolicy
        ? undefined
        : this.unattendedPolicies?.get(
            routingHint ?? (tabId as string | undefined),
          );

      // Cron write tools (issue #1400): a scheduled job runs a prompt later
      // with nobody watching, so a human approves each change. This runs
      // before every auto-approval path below (unattended YOLO, the
      // mcp__ptah__ allow, YOLO, auto-edit, background agents, stored rules).
      // An unattended session and a CLI lane have nobody to answer: deny.
      const requestApproval = (): Promise<PermissionResult> => {
        if (activeBotPolicy) {
          if (isBotRunAttended()) {
            this.logger.debug(
              `[SdkPermissionHandler] Prompting in attended bot run: ${toolName}`,
              { toolUseID: options.toolUseID },
            );
            prompted = true;
            return this.requestUserPermission(
              toolName,
              input,
              options.toolUseID,
              resolveSessionId(),
              options.agentID,
              options.signal,
              undefined,
              tabId,
              routingHint,
              undefined,
              undefined,
              true,
            );
          }
          this.logger.debug(
            `[SdkPermissionHandler] Denied tool at prompt boundary in active bot run: ${toolName}`,
            { toolUseID: options.toolUseID },
          );
          return Promise.resolve(this.buildBotNoPromptDenial(toolName));
        }
        return requestUserPermission(toolName, input, options);
      };

      // Questions require their own host answer and bots cannot exit plan mode.
      if (
        callerAsk &&
        toolName !== 'AskUserQuestion' &&
        toolName !== 'ExitPlanMode'
      ) {
        return await requestApproval();
      }

      if (isCronMutatingTool(toolName)) {
        if (activeBotPolicy) {
          return await requestApproval();
        }
        if (unattendedPolicy || cliAgentResolver) {
          this.logger.debug(
            `[SdkPermissionHandler] Denied cron write tool in a session without a user: ${toolName}`,
          );
          return {
            behavior: 'deny' as const,
            message: CRON_UNATTENDED_DENY_MESSAGE,
            interrupt: false,
          };
        }
        this.logger.debug(
          `[SdkPermissionHandler] Requesting user permission for cron write tool: ${toolName}`,
        );
        return await requestUserPermission(toolName, input, options);
      }

      if (
        unattendedPolicy &&
        toolName !== 'AskUserQuestion' &&
        toolName !== 'EnterPlanMode' &&
        toolName !== 'ExitPlanMode' &&
        (levelResolver ? levelResolver() : this._permissionLevel) === 'yolo'
      ) {
        this.logger.debug(
          `[SdkPermissionHandler] YOLO mode: auto-approved unattended tool: ${toolName}`,
        );
        return { behavior: 'allow' as const, updatedInput: input };
      }
      if (unattendedPolicy) {
        return await this.decideUnattendedToolCall(
          unattendedPolicy,
          levelResolver,
          toolName,
          input,
          options.signal,
          (denyWindowMs) =>
            requestBoundedPermission(
              toolName,
              input,
              options,
              denyWindowMs,
              unattendedPolicy.parentRoutingId,
            ),
          { toolUseId: options.toolUseID, sessionId: resolveSessionId() },
        );
      }

      if (SAFE_TOOLS.includes(toolName)) {
        // A new plan needs its own approval.
        if (toolName === 'EnterPlanMode' && remote) remote.planApproved = false;
        // The signal names no session, so a remote chat does not send it.
        if (toolName === 'EnterPlanMode' && !remote) {
          this.logger.debug(`[SdkPermissionHandler] Agent entered plan mode`);
          this.webviewManager
            .sendMessage('ptah.main', MESSAGE_TYPES.PLAN_MODE_CHANGED, {
              active: true,
            })
            .catch((error) => {
              this.logger.error(
                `[SdkPermissionHandler] Failed to send plan mode changed event`,
                { error },
              );
            });
        }

        this.logger.debug(
          `[SdkPermissionHandler] Auto-approved safe tool: ${toolName}`,
        );
        return {
          behavior: 'allow' as const,
          updatedInput: input,
        };
      }

      if (toolName === 'AskUserQuestion') {
        if (activeBotPolicy && isBotRunAttended()) {
          // No idle auto-pick: an answer in a bot run comes from a person or
          // the call is denied.
          this.logger.debug(
            `[SdkPermissionHandler] Asking AskUserQuestion in attended bot run`,
            { toolUseID: options.toolUseID },
          );
          return await this.askUserQuestion.handleAskUserQuestion(
            input,
            options.toolUseID,
            resolveSessionId(),
            options.signal,
            tabId,
            undefined,
            undefined,
            { requireUserAnswer: true, hostOnly: true },
          );
        }
        if (activeBotPolicy) {
          this.logger.debug(
            `[SdkPermissionHandler] Denied AskUserQuestion in active bot run (no interactive surface)`,
            { toolUseID: options.toolUseID },
          );
          return this.buildBotNoPromptDenial(toolName);
        }
        if (remote)
          return await this.askUserQuestion.handleAskUserQuestion(
            input,
            options.toolUseID,
            resolveSessionId(),
            options.signal,
            tabId,
            undefined,
            undefined,
            { remoteAsk: (asked) => remote.question(asked, options.signal) },
          );
        const denial = this.pageQuestionDenial(
          pageQuestionHint ?? routingHint ?? tabId,
        );
        if (denial) return denial;
        this.logger.debug(
          `[SdkPermissionHandler] Handling AskUserQuestion tool request (bypasses all auto-approval)`,
        );
        // A lane question carries its lane id so the card can name the lane.
        // An unresolved id leaves the request as a main chat question.
        return await this.askUserQuestion.handleAskUserQuestion(
          input,
          options.toolUseID,
          resolveSessionId(),
          options.signal,
          tabId,
          cliAgentResolver?.(),
        );
      }

      if (toolName === 'ExitPlanMode') {
        if (activeBotPolicy) {
          this.logger.debug(
            `[SdkPermissionHandler] Denied ExitPlanMode in active bot run (no interactive surface)`,
            { toolUseID: options.toolUseID },
          );
          return this.buildBotNoPromptDenial(toolName);
        }
        this.logger.debug(
          `[SdkPermissionHandler] Handling ExitPlanMode tool request (bypasses all auto-approval)`,
        );
        if (remote) {
          const result = await this.exitPlanMode.handleExitPlanMode(
            input,
            options.toolUseID,
            resolveSessionId(),
            options.signal,
            tabId,
            {
              broadcastPlanModeChange: false,
              remoteAsk: () => requestUserPermission(toolName, input, options),
            },
          );
          if (result.behavior === 'allow') remote.planApproved = true;
          return result;
        }
        return await this.exitPlanMode.handleExitPlanMode(
          input,
          options.toolUseID,
          resolveSessionId(),
          options.signal,
          tabId,
        );
      }

      // Per-session level (interactive) or global default (CLI agents). Read
      // live so a mid-session toggle takes effect, but scoped to THIS session
      // so it never reflects another workspace's level. Bot sessions fall back
      // to their policy initial level, never the global permission level.
      const effectiveLevel = levelResolver
        ? levelResolver()
        : activeBotPolicy
          ? botPolicyInitialLevel(activeBotPolicy)
          : this._permissionLevel;

      // The CLI does not refuse an edit in Plan mode: it asks here. Before the
      // approval this never allows one, whatever its path: the CLI allows its
      // own plan file itself, without a call. An approved plan ends the refusal
      // although the chosen level still says Plan.
      if (remote && effectiveLevel !== 'plan') remote.planApproved = false;
      if (
        remote &&
        effectiveLevel === 'plan' &&
        !remote.planApproved &&
        AUTO_EDIT_TOOLS.includes(toolName)
      ) {
        return {
          behavior: 'deny' as const,
          message: REMOTE_PLAN_EDIT_REFUSAL,
          interrupt: false,
        };
      }

      if (effectiveLevel === 'yolo') {
        this.logger.debug(
          `[SdkPermissionHandler] YOLO mode: auto-approved tool: ${toolName}`,
        );
        return {
          behavior: 'allow' as const,
          updatedInput: input,
        };
      }

      if (effectiveLevel === 'auto-edit') {
        if (AUTO_EDIT_TOOLS.includes(toolName)) {
          this.logger.debug(
            `[SdkPermissionHandler] Auto-edit mode: auto-approved file tool: ${toolName}`,
          );
          return {
            behavior: 'allow' as const,
            updatedInput: input,
          };
        }
      }

      if (!activeBotPolicy && options.agentID) {
        const bgToolCallId = this.subagentRegistry.getToolCallIdByAgentId(
          options.agentID,
        );
        if (bgToolCallId) {
          const bgRecord = this.subagentRegistry.get(bgToolCallId);
          if (bgRecord?.isBackground) {
            if (AUTO_EDIT_TOOLS.includes(toolName)) {
              this.logger.debug(
                `[SdkPermissionHandler] Background agent auto-approved: ${toolName}`,
                {
                  agentID: options.agentID,
                  toolCallId: bgToolCallId,
                  agentType: bgRecord.agentType,
                },
              );
              return {
                behavior: 'allow' as const,
                updatedInput: input,
              };
            }
          }
        }
      }

      // A bot run never stores a rule, so it never reads one either.
      // Desktop control tools never use a stored rule.
      const storedRule =
        activeBotPolicy || isDesktopControlTool(toolName)
          ? null
          : this.ruleStore.getRule(
              toolName,
              this.permissionRuleScope(resolveSessionId(), tabId),
            );
      if (
        remote &&
        !activeBotPolicy &&
        !isDesktopControlTool(toolName) &&
        remote.allows(toolName)
      )
        return { behavior: 'allow' as const, updatedInput: input };
      if (storedRule && storedRule.action === 'allow') {
        this.logger.debug(
          `[SdkPermissionHandler] Auto-approved via "Always Allow" rule: ${toolName}`,
          { ruleId: storedRule.id },
        );
        return {
          behavior: 'allow' as const,
          updatedInput: input,
        };
      }

      if (DANGEROUS_TOOLS.includes(toolName)) {
        if (!activeBotPolicy) {
          this.logger.debug(
            `[SdkPermissionHandler] Requesting user permission for dangerous tool: ${toolName}`,
          );
        }
        return await requestApproval();
      }

      if (NETWORK_TOOLS.includes(toolName)) {
        if (!activeBotPolicy) {
          this.logger.debug(
            `[SdkPermissionHandler] Requesting user permission for network tool: ${toolName}`,
          );
        }
        return await requestApproval();
      }

      if (!activeBotPolicy && SUBAGENT_TOOLS.includes(toolName)) {
        this.logger.debug(
          `[SdkPermissionHandler] Auto-approved subagent tool: ${toolName}`,
        );
        return {
          behavior: 'allow' as const,
          updatedInput: input,
        };
      }

      if (isMcpTool(toolName)) {
        if (!activeBotPolicy) {
          this.logger.debug(
            `[SdkPermissionHandler] Requesting user permission for MCP tool: ${toolName}`,
          );
        }
        return await requestApproval();
      }

      if (!activeBotPolicy) {
        this.logger.warn(
          `[SdkPermissionHandler] Unknown tool encountered, requesting user permission: ${toolName}`,
        );
      }
      return await requestApproval();
    };
    return async (toolName, input, options) => {
      prompted = false;
      const result = await decide(toolName, input, options);
      const session = resolveSessionId();
      this.logger.debug('[SdkPermissionHandler] Permission decision', {
        sessionId: session,
        tabId,
        toolUseID: options.toolUseID,
        toolName,
        route:
          result.behavior === 'deny'
            ? 'deny'
            : prompted
              ? 'prompt'
              : 'auto-allow',
        decisionSource:
          toolName === 'SendMessage' && result.behavior === 'deny'
            ? 'subagent-budget'
            : 'permission-policy',
        interrupt:
          result.behavior === 'deny' ? (result.interrupt ?? false) : false,
        recentSubagentBudgetStop:
          session !== undefined &&
          Date.now() - (this.recentBudgetStops.get(session as string) ?? 0) <
            60_000,
      });
      return result;
    };
  }

  /**
   * Live attendance of a bot run. Any failure of the port counts as
   * unattended, so the prompt is denied.
   */
  private isBotRunAttended(
    runId: string,
    routingId: string | undefined,
    sessionId: string | undefined,
  ): boolean {
    if (!this.botRunAttendance) return false;
    try {
      return (
        this.botRunAttendance.isAttended({ runId, routingId, sessionId }) ===
        true
      );
    } catch (error: unknown) {
      // degradation-audit: reported - logged here; the run counts as
      // unattended and the prompt is denied (fail closed).
      this.logger.warn(
        '[SdkPermissionHandler] Bot run attendance check failed',
        {
          runId,
          error: error instanceof Error ? error.message : String(error),
        },
      );
      return false;
    }
  }

  /**
   * Whether `requestId` is a pending prompt or question of a bot run, which
   * accepts only an answer delivered by the host. Lets a transport refuse a
   * remote answer before it reaches {@link handleResponse}.
   */
  isHostOnlyPrompt(requestId: string): boolean {
    return (
      this.hostOnlyRequestIds.has(requestId) ||
      this.askUserQuestion.isHostOnly(requestId)
    );
  }

  /**
   * Immediate denial at the prompt boundary for active bot runs: a bot run
   * has no interactive approval or question surface here, so prompting would hang or
   * auto-resolve silently.
   */
  private buildBotNoPromptDenial(toolName: string): PermissionResult {
    return {
      behavior: 'deny' as const,
      message: buildBotNoPromptDenyMessage(toolName),
      interrupt: false,
    };
  }

  /**
   * The decision table for a CLI lane in Plan mode. Read-only tools, subagent
   * tools and questions keep their normal path (`undefined`). The reporting
   * tool and read-only Ptah tools (an explicit list, `plan-lane-tool-policy`)
   * are allowed, so the lane can still report "BLOCKED: plan mode". Every
   * other tool, including Ptah tools that write or act, is refused at once,
   * so no lane call waits on an approval prompt that nobody watches.
   */
  private decidePlanLaneToolCall(
    toolName: string,
    input: Record<string, unknown>,
  ): PermissionResult | undefined {
    if (
      SAFE_TOOLS.includes(toolName) ||
      SUBAGENT_TOOLS.includes(toolName) ||
      toolName === 'AskUserQuestion'
    ) {
      return undefined;
    }
    if (isPlanLaneAllowedPtahTool(toolName)) {
      this.logger.debug(
        `[SdkPermissionHandler] Plan mode: allowed read-only lane Ptah tool: ${toolName}`,
      );
      return { behavior: 'allow' as const, updatedInput: input };
    }
    this.logger.debug(
      `[SdkPermissionHandler] Plan mode: refused lane tool: ${toolName}`,
    );
    return {
      behavior: 'deny' as const,
      message:
        toolName === 'ExitPlanMode'
          ? LANE_PLAN_MODE_EXIT_REFUSAL
          : LANE_PLAN_MODE_REFUSAL,
      interrupt: false,
    };
  }

  /**
   * Whether a `mcp__ptah__*` name is a third-party tool the gateway serves.
   * Such a tool gets the decision any third-party MCP tool gets, never the
   * Ptah MCP allow. Fail-closed: a predicate that throws counts as gateway.
   */
  private isGatewayTool(toolName: string): boolean {
    if (!this.mcpGateway) return false;
    try {
      return this.mcpGateway.isGatewayTool(toolName);
    } catch (error: unknown) {
      // degradation-audit: reported - logged here, and the tool is treated
      // as a gateway tool, so it takes the out-of-policy branch.
      this.logger.warn(
        `[SdkPermissionHandler] Gateway tool check failed for ${toolName}; treating it as a gateway tool`,
        error instanceof Error ? error : new Error(String(error)),
      );
      return true;
    }
  }

  /**
   * The decision table for an unattended session (TASK_2026_584). Nobody is
   * watching, so no call may wait without bound: a call outside the policy
   * gets a prompt in the child's own tab that is denied after
   * `policy.denyWindowMs`, or at once when that window is `0`. Anything the
   * policy cannot prove safe is prompted, never allowed. When the parent is an
   * open remote work item, every prompt goes to that work item instead: its
   * user does not see the child's own tab.
   *
   * `AskUserQuestion` and `ExitPlanMode` (plan approval) are the two
   * exceptions that park waiting for a human. A plan child refuses
   * `ExitPlanMode` immediately. Otherwise, when `policy.parentRoutingId`
   * names a live parent tab, both are routed there instead, named with
   * `policy.childLabel`; the user answers in the tab they actually work in.
   * The routed `ExitPlanMode` card is bounded by
   * `ASK_USER_QUESTION_IDLE_TIMEOUT_MS` (5 min, mirroring the question's own
   * idle timeout) so a parent who never answers cannot strand the child
   * forever; a timeout denies, same as any other unattended prompt. It also
   * never broadcasts `PLAN_MODE_CHANGED`: that signal has no per-tab scoping,
   * so broadcasting it for a child would wrongly flip the plan-mode
   * indicator on whatever tab the user currently has open. With no live
   * parent, both fall back to their original unattended behaviour: a bounded
   * prompt in the child's own tab is nobody's tab either, so
   * `AskUserQuestion` denies at once and `ExitPlanMode` allows (plan mode was
   * never enforced for an unattended session). `EnterPlanMode` is always
   * allowed: entering plan mode is a safe, instant toggle, and the task read
   * it from there.
   */
  private async decideUnattendedToolCall(
    policy: UnattendedSessionPolicy,
    levelResolver: (() => PermissionLevel) | undefined,
    toolName: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
    requestBounded: (denyWindowMs: number) => Promise<PermissionResult>,
    context: { toolUseId: string; sessionId?: SessionId },
  ): Promise<PermissionResult> {
    const allow: PermissionResult = {
      behavior: 'allow' as const,
      updatedInput: input,
    };

    if (toolName === 'AskUserQuestion') {
      const parentWork = this.remotePrompts.find(policy.parentRoutingId);
      if (parentWork)
        return await this.askUserQuestion.handleAskUserQuestion(
          input,
          context.toolUseId,
          context.sessionId,
          signal,
          undefined,
          undefined,
          policy.childLabel,
          { remoteAsk: (asked) => parentWork.question(asked, signal) },
        );
      const parentTabId = this.liveParentTabId(policy);
      if (parentTabId) {
        const denial = this.pageQuestionDenial(parentTabId);
        if (denial) return denial;
        this.logger.debug(
          `[SdkPermissionHandler] Routing child AskUserQuestion to its live parent tab`,
          { parentRoutingId: policy.parentRoutingId },
        );
        return await this.askUserQuestion.handleAskUserQuestion(
          input,
          context.toolUseId,
          context.sessionId,
          signal,
          parentTabId,
          undefined,
          policy.childLabel,
        );
      }
      return {
        behavior: 'deny' as const,
        message: formatHostPermissionDenial(
          toolName,
          `nobody is watching this unattended agent session started by ${policy.ownerLabel}`,
          'Make the decision yourself, then tell the parent session what you decided and why with ptah_agent_report.',
        ),
        interrupt: false,
      };
    }
    const isChild = isLimitedChildPolicy(policy);
    // A child whose level cannot be read is limited, never unrestricted.
    const childLevel = isChild
      ? ((levelResolver ? levelResolver() : this._permissionLevel) ?? 'ask')
      : undefined;
    if (childLevel === 'plan') {
      if (isPlanChildAllowedTool(toolName, this.isGatewayTool(toolName))) {
        return allow;
      }
      return {
        behavior: 'deny',
        message: formatHostPermissionDenial(
          toolName,
          'the parent session is in plan mode, which is read-only',
          'Continue with reads. Put the plan or findings in the final message and report with ptah_agent_report. Do not retry.',
        ),
        interrupt: false,
      };
    }
    if (toolName === 'ExitPlanMode') {
      const parentWork = this.remotePrompts.find(policy.parentRoutingId);
      if (parentWork)
        return await this.exitPlanMode.handleExitPlanMode(
          input,
          context.toolUseId,
          context.sessionId,
          signal,
          undefined,
          {
            broadcastPlanModeChange: false,
            remoteAsk: () =>
              this.requestRemotePermission(parentWork, toolName, input, {
                signal,
                routeMs: ASK_USER_QUESTION_IDLE_TIMEOUT_MS,
              }),
          },
        );
      const parentTabId = this.liveParentTabId(policy);
      if (parentTabId) {
        this.logger.debug(
          `[SdkPermissionHandler] Routing child plan approval to its live parent tab`,
          { parentRoutingId: policy.parentRoutingId },
        );
        return await this.exitPlanMode.handleExitPlanMode(
          input,
          context.toolUseId,
          context.sessionId,
          signal,
          parentTabId,
          {
            childLabel: policy.childLabel,
            denyWindowMs: ASK_USER_QUESTION_IDLE_TIMEOUT_MS,
            broadcastPlanModeChange: false,
          },
        );
      }
      this.logger.debug(
        `[SdkPermissionHandler] Unattended policy allowed (no live parent to ask): ${toolName}`,
      );
      return allow;
    }
    const hostPtahTool =
      toolName.startsWith(PTAH_MCP_TOOL_PREFIX) &&
      !this.isGatewayTool(toolName);
    const decision = decideLimitedToolCall(
      policy,
      toolName,
      input,
      hostPtahTool,
    );
    if (decision.allowed) {
      this.logger.debug(
        `[SdkPermissionHandler] Unattended policy allowed: ${toolName}`,
      );
      return allow;
    }
    const { reason: outOfPolicyReason, outsidePath } = decision;

    const policyDenyMessage =
      hostPtahTool && isChild
        ? formatHostPermissionDenial(
            toolName,
            outsidePath
              ? `this call needs approval because ${outOfPolicyReason}`
              : `this call needs approval because ${policy.parentRoutingId === undefined ? 'this lane runs for a child session at' : 'the child session runs at'} level ${childLevel} under its parent`,
            'Reads, status tools, ptah_agent_report, ptah_agent_spawn, ptah_task_create and ptah_task_update are available without approval when their path arguments stay inside the child worktree. To steer a lane, give it a complete brief at the start, read its result, and start a new lane or ask for approval. Do not retry. Report the blocker with ptah_agent_report and continue with other work.',
          )
        : this.buildUnattendedDenyMessage(policy, toolName, outOfPolicyReason);

    if (policy.denyWindowMs === 0) {
      this.logger.debug(
        `[SdkPermissionHandler] Unattended policy denied without a prompt (deny window 0): ${toolName}`,
      );
      return {
        behavior: 'deny' as const,
        message: policyDenyMessage,
        interrupt: false,
      };
    }

    this.logger.debug(
      `[SdkPermissionHandler] Unattended policy: bounded prompt for ${toolName}`,
      { denyWindowMs: policy.denyWindowMs },
    );
    const result = await requestBounded(policy.denyWindowMs);
    // An allow from a human stands; an abort is a session teardown and keeps
    // its own result. Every other deny (refused, timed out, undelivered) is
    // rewritten so the model knows to report the blocker instead of stopping.
    if (result.behavior === 'allow' || signal.aborted) {
      return result;
    }
    return {
      behavior: 'deny' as const,
      message: `${policyDenyMessage}\n\nPrompt outcome: ${result.message}`,
      interrupt: false,
    };
  }

  private pageQuestionDenial(
    tabId: string | undefined,
  ): PermissionResult | undefined {
    if (!this.pageQuestions.has(tabId)) return undefined;
    this.logger.debug(
      '[SdkPermissionHandler] Denied AskUserQuestion: this session asks on the project page',
    );
    return {
      behavior: 'deny',
      message: PAGE_QUESTION_DENY_MESSAGE,
      interrupt: false,
    };
  }

  /**
   * The policy's parent tab id, only when it is set AND the liveness port
   * reports it live right now. Fails closed (no routing) on a missing port,
   * a non-tab-shaped id, or a liveness check that throws — any of those means
   * a prompt sent there could hang forever with nobody to answer it.
   */
  private liveParentTabId(policy: UnattendedSessionPolicy): TabId | undefined {
    if (!policy.parentRoutingId || !this.sessionLiveness) return undefined;
    try {
      if (!this.sessionLiveness.isSessionLive(policy.parentRoutingId))
        return undefined;
    } catch (error: unknown) {
      // degradation-audit: reported - logged here; the parent counts as not
      // live, so the question falls back to the child's own tab.
      this.logger.warn(
        '[SdkPermissionHandler] Parent liveness check failed; treating the parent as not live',
        error instanceof Error ? error : new Error(String(error)),
      );
      return undefined;
    }
    return TabId.safeParse(policy.parentRoutingId) ?? undefined;
  }

  private buildUnattendedDenyMessage(
    policy: UnattendedSessionPolicy,
    toolName: string,
    reason: string,
  ): string {
    const allowlist =
      policy.bashAllowlist.length > 0
        ? policy.bashAllowlist.map((entry) => `"${entry}"`).join(', ')
        : '(none)';
    return formatHostPermissionDenial(
      toolName,
      `this unattended agent session started by ${policy.ownerLabel} requires approval for this call (${reason})`,
      `Bash runs without approval only for a single command (no ; & | \` $( < > or newline) that starts with one of: ${allowlist}. ` +
        `Files can be written without approval only inside ${policy.writableRoot}. ` +
        `Do NOT retry the same call. If this blocks your task, report the blocker to the parent session with ptah_agent_report, then continue with what you can do.`,
    );
  }

  /**
   * Classify the surface a prompt can be delivered to AND answered from, and
   * with it the deny window. Route and window are decided together on purpose:
   * they were two rules before, and they drifted — a request classified
   * routable inherited an unbounded wait it had not earned.
   *
   * - `'webview'` — a valid UUID session or tab. `sessionId`/`tabId` are branded
   *   types the options builder only populates from
   *   `SessionId.safeParse`/`TabId.safeParse` (non-UUID routing ids become
   *   `undefined`), so in practice this is "either is present". The explicit
   *   UUID check is defense-in-depth and keeps the classification correct
   *   regardless of caller. An owned chat prompt keeps the existing unbounded
   *   wait while its renderer remains available; host teardown settles it.
   * - `'cli-agent'` — a resolved CLI agent id. `sendPermissionRequest` routes
   *   those to the agent monitor panel by `agentId`, and the answer comes back
   *   via `agent:permissionResponse` → `handleResponse(requestId)`, which is
   *   keyed on requestId alone — no session or tab is involved in that round
   *   trip. Classifying it unroutable gave the user a real, visible prompt that
   *   auto-denied itself after 60s (TASK_2026_295 Wave 1). But the card it
   *   targets may never materialize, so the wait is bounded rather than
   *   infinite — see {@link CLI_AGENT_PERMISSION_TIMEOUT_MS}. CLI agent ids are
   *   not UUIDs, so no UUID check.
   * - `'none'` — no surface at all (the broadcast-fallback case). Short deny
   *   window so the SDK stream can complete.
   */
  private classifyPermissionRoute(
    sessionId?: SessionId,
    tabId?: TabId,
    cliAgentId?: string,
  ): { readonly routable: boolean; readonly denyWindowMs?: number } {
    if (cliAgentId !== undefined && cliAgentId.length > 0) {
      return { routable: true, denyWindowMs: CLI_AGENT_PERMISSION_TIMEOUT_MS };
    }
    if (
      (sessionId !== undefined && isUuid(sessionId as string)) ||
      (tabId !== undefined && isUuid(tabId as string))
    ) {
      return { routable: true };
    }
    return { routable: false, denyWindowMs: UNROUTABLE_PERMISSION_TIMEOUT_MS };
  }

  private async requestUserPermission(
    toolName: string,
    input: Record<string, unknown>,
    toolUseId?: string,
    sessionId?: SessionId,
    agentID?: string,
    signal?: AbortSignal,
    cliAgentResolver?: () => string | undefined,
    tabId?: TabId,
    routingHint?: string,
    /**
     * Set only for an unattended (policy) session: the deny window replaces
     * the route's window — including the webview's unbounded wait — so the
     * prompt can never have `timeoutAt = 0`. Clamped to at least 1 ms.
     */
    unattendedDenyWindowMs?: number,
    /** Display label of the child session that asked, when routed to its parent's tab. */
    childLabel?: string,
    /**
     * Set for a prompt of an attended bot run: only a host answer applies,
     * and the prompt offers no "Always Allow".
     */
    hostOnly = false,
  ): Promise<PermissionResult> {
    const startTime = Date.now();

    const requestId = generateRequestId();

    const sanitizedInput = sanitizeToolInput(input, toolName);

    // Route and deny window come from one classification — see
    // `classifyPermissionRoute`. Lane and unowned routes have finite deadlines;
    // an owned chat prompt retains the existing wait until answer or teardown.
    //
    // Resolved ONCE here, not again inside sendPermissionRequest: the resolver
    // is read live, and a routability verdict that disagrees with the delivery
    // route is the whole defect this replaces.
    // The SDK may call canUseTool before the manager attaches the lane record.
    // Keep that request off chat surfaces until the lane has a stable id.
    const isUnattended = unattendedDenyWindowMs !== undefined;
    let cliAgentId = cliAgentResolver?.();
    if (cliAgentResolver && !cliAgentId) {
      const attachDeadline = Date.now() + 10_000;
      while (!cliAgentId && Date.now() < attachDeadline && !signal?.aborted) {
        await new Promise<void>((resolve) => setTimeout(resolve, 25));
        cliAgentId = cliAgentResolver();
      }
      if (!cliAgentId) {
        return hostPermissionDenial(
          toolName,
          signal?.aborted ? 'host-teardown' : 'host-delivery-failed',
          isUnattended,
        );
      }
    }
    const route = this.classifyPermissionRoute(sessionId, tabId, cliAgentId);
    const isRoutable = route.routable;
    const denyWindowMs = isUnattended
      ? Math.max(1, unattendedDenyWindowMs)
      : route.denyWindowMs;
    const timeoutAt = denyWindowMs === undefined ? 0 : startTime + denyWindowMs;

    const description = generateDescription(toolName, sanitizedInput);

    this.emitLifecycle({
      phase: 'requested',
      requestId,
      routingHint,
      toolName,
      description,
      routable: isRoutable,
      timeoutMs: denyWindowMs,
    });

    let agentToolCallId: string | undefined;
    if (agentID) {
      const resolvedToolCallId =
        this.subagentRegistry.getToolCallIdByAgentId(agentID);
      agentToolCallId = resolvedToolCallId ?? UNKNOWN_AGENT_TOOL_CALL_ID;
      this.logger.debug(
        `[SdkPermissionHandler] Resolved agentID to agentToolCallId`,
        {
          agentID,
          agentToolCallId,
          resolved: resolvedToolCallId !== null,
        },
      );
    }

    const request: PermissionRequest = {
      id: requestId,
      toolName,
      toolInput: sanitizedInput,
      toolUseId,
      agentToolCallId,
      timestamp: startTime,
      description,
      timeoutAt,
      sessionId,
      canAlwaysAllow:
        !hostOnly &&
        Boolean(sessionId) &&
        toolName !== 'ExitPlanMode' &&
        !isDesktopControlTool(toolName),
      tabId,
      childLabel,
    };

    this.pendingRequestContext.set(requestId, {
      toolName,
      toolInput: sanitizedInput,
      sessionId,
      tabId,
      toolUseID: toolUseId,
    });

    this.logger.debug(
      `[SdkPermissionHandler] Sending permission request to webview`,
      {
        requestId,
        toolName,
        toolUseId,
        agentToolCallId,
        messageType: MESSAGE_TYPES.PERMISSION_REQUEST,
      },
    );

    if (isUnattended) {
      this.unattendedRequestIds.add(requestId);
    }
    if (hostOnly) {
      this.hostOnlyRequestIds.add(requestId);
    }
    let response: InternalPermissionResponse;
    try {
      // In-process hosts can settle the request while publishing it.
      const answer = this.awaitResponse(
        requestId,
        signal,
        sessionId,
        tabId,
        denyWindowMs,
        !cliAgentId,
      );
      if (this.pendingRequests.has(requestId)) {
        void this.sendPermissionRequest(request, cliAgentId).catch(
          (error: unknown) => {
            this.logger.error(
              '[SdkPermissionHandler] Failed to send permission request',
              { error, requestId, agentId: cliAgentId },
            );
            this.cancelRequest(
              requestId,
              'host-delivery-failed',
              'Failed to send permission request to UI',
            );
          },
        );

        this.logger.debug(`[SdkPermissionHandler] Permission request emitted`, {
          requestId,
          toolName,
          toolUseId,
          emitLatency: Date.now() - startTime,
        });
      }
      response = await answer;
    } finally {
      this.unattendedRequestIds.delete(requestId);
      this.hostOnlyRequestIds.delete(requestId);
      this.pendingCliAgentPermissions.delete(requestId);
    }

    this.logger.debug(
      `[SdkPermissionHandler] Permission request ${requestId} resolved for tool ${toolName}`,
    );

    this.emitLifecycle({
      phase: 'resolved',
      requestId,
      routingHint,
      toolName,
      outcome:
        response.decision === 'allow' || response.decision === 'always_allow'
          ? 'allowed'
          : response.origin === 'host-timeout'
            ? 'timed-out'
            : response.origin
              ? 'aborted'
              : 'denied',
    });

    const isApproved =
      response.decision === 'allow' || response.decision === 'always_allow';
    if (isApproved) {
      return {
        behavior: 'allow' as const,
        updatedInput: response.modifiedInput ?? input,
      };
    }

    if (response.decision === 'deny_with_message') {
      return userDenial(toolName, response.reason);
    }

    if (response.origin) {
      this.logger.warn(
        `[SdkPermissionHandler] Permission request ${requestId} closed by the host (${response.origin}) for tool ${toolName}`,
        {
          origin: response.origin,
        },
      );
      if (response.origin === 'host-timeout' && !cliAgentId) {
        this.webviewManager
          .sendMessage('ptah.main', MESSAGE_TYPES.PERMISSION_AUTO_RESOLVED, {
            id: requestId,
            toolName,
          })
          .catch((error) => {
            this.logger.error(
              '[SdkPermissionHandler] Failed to dismiss expired permission',
              { error, requestId },
            );
          });
      }
      const denial = hostPermissionDenial(
        toolName,
        response.origin,
        isUnattended,
      );
      return signal?.aborted && response.origin === 'host-teardown'
        ? {
            ...denial,
            message:
              'Ptah closed the permission request because the tool call was interrupted.',
          }
        : denial;
    }

    return {
      behavior: 'deny' as const,
      message: response.reason || 'User denied permission',
      interrupt: true,
    };
  }

  /** Asks the remote parent and reports the wait as the child's own. */
  private async askForChild(
    parent: WorkPrompts,
    prompt: PermissionPrompt,
    routingHint: string,
    signal?: AbortSignal,
  ): ReturnType<WorkPrompts['permission']> {
    const shared = {
      requestId: generateRequestId(),
      routingHint,
      toolName: prompt.tool,
    };
    this.emitLifecycle({
      ...shared,
      phase: 'requested',
      description: generateDescription(prompt.tool, prompt.input),
      routable: true,
      timeoutMs: prompt.routeMs,
    });
    let outcome: 'allowed' | 'denied' | 'timed-out' | 'aborted' = 'aborted';
    try {
      const card = await parent.permission(prompt, signal);
      if (card.outcome?.kind === 'permission')
        outcome = card.outcome.value.decision === 'deny' ? 'denied' : 'allowed';
      else if (card.outcome?.kind === 'expired') outcome = 'timed-out';
      return card;
    } finally {
      this.emitLifecycle({ ...shared, phase: 'resolved', outcome });
    }
  }

  /** Asks through a remote work item and maps its settled card to the CLI. */
  private async requestRemotePermission(
    remote: WorkPrompts,
    toolName: string,
    input: Record<string, unknown>,
    { signal, childRoutingId, ...limits }: RemotePromptOptions,
  ): Promise<PermissionResult> {
    const prompt: PermissionPrompt = {
      ...limits,
      tool: toolName,
      input: sanitizeToolInput(input, toolName),
      always:
        limits.routeMs === undefined &&
        toolName !== 'ExitPlanMode' &&
        !isCronMutatingTool(toolName) &&
        !isDesktopControlTool(toolName),
    };
    const { outcome, cause } = await (childRoutingId === undefined
      ? remote.permission(prompt, signal)
      : this.askForChild(remote, prompt, childRoutingId, signal));
    if (outcome?.kind === 'permission') {
      if (outcome.value.decision !== 'deny')
        return { behavior: 'allow' as const, updatedInput: input };
      const { reason } = outcome.value;
      return reason === undefined
        ? {
            behavior: 'deny' as const,
            message: 'User denied permission',
            interrupt: true,
          }
        : userDenial(toolName, reason);
    }
    if (outcome?.kind === 'cancelled' && signal?.aborted)
      return {
        behavior: 'deny' as const,
        message:
          'Ptah closed the permission request because the tool call was interrupted.',
        interrupt: false,
      };
    const denial = hostPermissionDenial(
      toolName,
      outcome?.kind === 'expired'
        ? 'host-timeout'
        : outcome?.kind === 'cancelled'
          ? 'host-teardown'
          : 'host-delivery-failed',
      limits.routeMs !== undefined,
    );
    return outcome?.kind === 'expired' && cause === 'hook'
      ? { ...denial, message: `${denial.message} ${outcome.reason}` }
      : denial;
  }

  /**
   * `source` says who delivered the answer. A prompt of a bot run accepts
   * only `'host'`; any other or missing source is refused and the prompt
   * stays pending for the host.
   */
  handleResponse(
    requestId: string,
    response: PermissionResponse,
    source?: PromptAnswerSource,
  ): boolean {
    const pending = this.pendingRequests.get(requestId);
    if (!pending) {
      this.logger.warn(
        '[SdkPermissionHandler] Dropped late or unknown permission response',
        { requestId: this.referenceId?.(requestId) ?? requestId },
      );
      return false;
    }
    const hostOnly = this.hostOnlyRequestIds.has(requestId);
    if (hostOnly && source !== 'host') {
      this.logger.warn(
        '[SdkPermissionHandler] Refused a permission answer from outside the host for a bot run',
        {
          requestId: this.referenceId?.(requestId) ?? requestId,
          source: source ?? 'unknown',
        },
      );
      return false;
    }

    const requestContext = this.pendingRequestContext.get(requestId);

    // "Always in session" needs a session to scope its rule. Without one the
    // answer is an explicit one-time Allow: no rule, no sibling resolution, and
    // the resolved decision says `allow` so no caller reports a rule.
    const ruleScope = this.permissionRuleScope(
      requestContext?.sessionId,
      requestContext?.tabId,
    );
    // A bot prompt never stores a rule: "Always Allow" allows this call once.
    const oneTimeOnly =
      response.decision === 'always_allow' && (!ruleScope || hostOnly);
    if (oneTimeOnly) {
      this.logger.warn(
        hostOnly
          ? `[SdkPermissionHandler] A bot run response applies once; no rule created`
          : `[SdkPermissionHandler] A sessionless response applies once; no rule created`,
        {
          requestId: this.referenceId?.(requestId) ?? requestId,
          toolName: requestContext?.toolName,
        },
      );
    }
    const effective: PermissionResponse = oneTimeOnly
      ? { ...response, decision: 'allow' }
      : response;

    const neverAutoApproveTools = ['ExitPlanMode', 'AskUserQuestion'];
    if (
      effective.decision === 'always_allow' &&
      requestContext &&
      ruleScope &&
      !neverAutoApproveTools.includes(requestContext.toolName) &&
      // A cron write tool or desktop control tool never gets a stored rule:
      // "Always Allow" allows this one call only, and no pending sibling
      // request is resolved.
      !isCronMutatingTool(requestContext.toolName) &&
      !isDesktopControlTool(requestContext.toolName)
    ) {
      const rule: PermissionRule = {
        id: uuidv4(),
        pattern: requestContext.toolName,
        toolName: requestContext.toolName,
        action: 'allow',
        createdAt: Date.now(),
        description: `Auto-created from "Always Allow" for ${requestContext.toolName}`,
      };

      this.ruleStore.setRule(requestContext.toolName, ruleScope, rule);

      this.logger.info(
        `[SdkPermissionHandler] Permission rule saved for tool: ${requestContext.toolName}`,
        { ruleId: rule.id },
      );

      const toolName = requestContext.toolName;
      const autoResolvedIds: string[] = [];

      for (const [
        pendingId,
        pendingCtx,
      ] of this.pendingRequestContext.entries()) {
        if (pendingId === requestId) continue;
        if (pendingCtx.toolName !== toolName) continue;
        if (
          this.permissionRuleScope(pendingCtx.sessionId, pendingCtx.tabId) !==
          ruleScope
        )
          continue;
        // Unattended sessions and bot runs never consult "Always Allow" rules.
        if (this.unattendedRequestIds.has(pendingId)) continue;
        if (this.hostOnlyRequestIds.has(pendingId)) continue;

        const pendingReq = this.pendingRequests.get(pendingId);
        if (!pendingReq) continue;

        this.pendingRequests.delete(pendingId);
        this.pendingRequestContext.delete(pendingId);
        pendingReq.resolve({ id: pendingId, decision: 'allow' });
        autoResolvedIds.push(pendingId);

        this.webviewManager
          .sendMessage('ptah.main', MESSAGE_TYPES.PERMISSION_AUTO_RESOLVED, {
            id: pendingId,
            toolName,
          })
          .catch((error) => {
            this.logger.error(
              `[SdkPermissionHandler] Failed to send auto-resolved event`,
              { error, pendingId },
            );
          });
      }

      if (autoResolvedIds.length > 0) {
        this.logger.debug(
          `[SdkPermissionHandler] Auto-resolved ${autoResolvedIds.length} sibling requests for tool: ${toolName}`,
          { autoResolvedIds },
        );
      }
    }

    this.pendingRequestContext.delete(requestId);

    this.pendingRequests.delete(requestId);
    // Host attribution enters through cancelRequest.
    pending.resolve({ ...effective, origin: undefined });
    return true;
  }

  cancelRequest(
    requestId: string,
    origin: PermissionDecisionOrigin,
    reason?: string,
  ): boolean {
    const pending = this.pendingRequests.get(requestId);
    if (!pending) return false;

    this.pendingRequestContext.delete(requestId);
    this.pendingRequests.delete(requestId);
    pending.resolve({ id: requestId, decision: 'deny', origin, reason });
    return true;
  }

  /** `source` as in {@link handleResponse}: a bot question accepts `'host'` only. */
  handleQuestionResponse(
    response: AskUserQuestionResponse,
    source?: PromptAnswerSource,
  ): boolean {
    return this.askUserQuestion.handleQuestionResponse(
      response,
      this.referenceId?.(response.id),
      source,
    );
  }

  /**
   * AskUserQuestion requests this session is still blocked on.
   *
   * Serves the `chat:pending-questions` RPC: a webview reload discards the
   * rendered prompt while the SDK call stays parked, so the reloaded UI
   * re-fetches the outstanding requests and renders them again.
   */
  listPendingQuestions(sessionId: string): AskUserQuestionRequest[] {
    return this.askUserQuestion.listPendingBySession(sessionId);
  }

  private async awaitResponse(
    requestId: string,
    signal?: AbortSignal,
    sessionId?: SessionId,
    tabId?: TabId,
    timeoutMs?: number,
    blocksTurn = true,
  ): Promise<InternalPermissionResponse> {
    return new Promise<InternalPermissionResponse>((resolve) => {
      if (signal?.aborted) {
        this.resolveHostAttention(requestId);
        this.pendingRequests.delete(requestId);
        this.pendingRequestContext.delete(requestId);
        resolve({ id: requestId, decision: 'deny', origin: 'host-teardown' });
        return;
      }

      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
      const clearTimer = () => {
        if (timeoutHandle !== undefined) {
          clearTimeout(timeoutHandle);
          timeoutHandle = undefined;
        }
      };

      const onAbort = () => {
        this.cancelRequest(
          requestId,
          'host-teardown',
          'Permission signal aborted',
        );
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      const pending: PendingRequest = {
        resolve: (response) => {
          clearTimer();
          signal?.removeEventListener('abort', onAbort);
          this.resolveHostAttention(requestId);
          resolve(response);
        },
        sessionId,
        tabId,
        blocksTurn,
      };

      // Every route except a live webview surface supplies a positive window —
      // deny after it so a prompt that was never rendered, or never answered,
      // cannot wedge the SDK stream forever. The timer is cleared by the resolve
      // wrapper and onAbort above, so a real response or an abort arriving first
      // cancels it (no late deny, no leak).
      if (timeoutMs !== undefined && timeoutMs > 0) {
        timeoutHandle = setTimeout(() => {
          const context = this.pendingRequestContext.get(requestId);
          this.logger.warn(
            `[SdkPermissionHandler] Permission request timed out - denying`,
            { requestId, toolName: context?.toolName, timeoutMs },
          );
          this.cancelRequest(requestId, 'host-timeout');
        }, timeoutMs);
      }
      this.pendingRequests.set(requestId, pending);
    });
  }

  dispose(): void {
    this.logger.info(
      `[SdkPermissionHandler] Disposing ${this.pendingRequests.size} pending permission requests, ${this.askUserQuestion.pendingCount} pending question requests, and ${this.ruleStore.size} permission rules`,
    );

    for (const requestId of this.pendingRequests.keys()) {
      this.cancelRequest(requestId, 'host-disposal');
    }

    this.askUserQuestion.disposeAll();
    this.remotePrompts.close('The host shut down');

    this.ruleStore.clearAll();
  }

  /** `keepPlanMode`: the plan-mode signal names no session, so do not reset it. */
  cleanupPendingPermissions(
    sessionId?: string,
    { keepPlanMode = false }: { readonly keepPlanMode?: boolean } = {},
  ): void {
    // `undefined` means "all sessions" and is a deliberate call. `''` is not a
    // third mode — it is a caller that lost an id. Without this guard it fell
    // through to the global branch and resolved EVERY pending permission in the
    // process as a host-teardown deny in
    // sessions the caller never meant to touch (TASK_2026_295).
    if (sessionId !== undefined && sessionId.trim().length === 0) {
      this.logger.warn(
        `[SdkPermissionHandler] cleanupPendingPermissions called with an empty sessionId — refusing (an empty id must never mean "all sessions")`,
        {
          pendingPermissionCount: this.pendingRequests.size,
          pendingQuestionCount: this.askUserQuestion.pendingCount,
        },
      );
      return;
    }

    this.logger.debug(
      `[SdkPermissionHandler] Cleaning up pending permissions`,
      {
        sessionId: sessionId ?? 'all',
        pendingPermissionCount: this.pendingRequests.size,
        pendingQuestionCount: this.askUserQuestion.pendingCount,
      },
    );

    this.remotePrompts.close('The session ended', sessionId);
    if (sessionId) {
      for (const [requestId, pending] of this.pendingRequests.entries()) {
        if (pending.tabId === sessionId || pending.sessionId === sessionId) {
          this.cancelRequest(requestId, 'host-teardown');
        }
      }

      this.askUserQuestion.cleanupBySession(sessionId);

      this.webviewManager
        .sendMessage('ptah.main', MESSAGE_TYPES.PERMISSION_SESSION_CLEANUP, {
          sessionId,
        })
        .catch((error) => {
          this.logger.error(
            '[SdkPermissionHandler] Failed to send session cleanup notification',
            { error },
          );
        });
    } else {
      for (const requestId of this.pendingRequests.keys()) {
        this.cancelRequest(requestId, 'host-teardown');
      }

      this.askUserQuestion.disposeAll();
    }

    if (!keepPlanMode) {
      this.webviewManager
        .sendMessage('ptah.main', MESSAGE_TYPES.PLAN_MODE_CHANGED, {
          active: false,
        })
        .catch((error) => {
          this.logger.error(
            `[SdkPermissionHandler] Failed to send plan mode reset`,
            { error },
          );
        });
    }

    this.logger.debug(
      `[SdkPermissionHandler] Pending permissions cleanup complete`,
      { sessionId: sessionId ?? 'all' },
    );
  }

  getPermissionRules(): PermissionRule[] {
    return this.ruleStore.listRules();
  }

  clearPermissionRule(toolName: string): boolean {
    return this.ruleStore.clearRule(toolName);
  }

  clearAllPermissionRules(): void {
    this.ruleStore.clearAll();
  }
}
