/**
 * Permission handling types for MCP approval_prompt tool
 *
 * These types support the MCP server's approval_prompt tool, allowing Claude CLI
 * to request user permission for tool execution via VS Code webview UI.
 */

import type { PermissionLevel } from './model-autopilot.types';
import type { QuestionItem } from '../type-guards/guards';
import type { AgentPermissionRequest } from './agent-permission.types';

/** Optional host formatter for untrusted permission response IDs in logs. */
export const PERMISSION_ID_REFERENCE = Symbol('PermissionIdReference');

/**
 * Sentinel value for when the parent agent's toolCallId cannot be resolved.
 *
 * Used in PermissionRequest.agentToolCallId when the permission handler
 * knows the tool is running inside a subagent (agentID is present) but
 * cannot map it to a registry record (e.g., registry entry expired or
 * agent hasn't been registered yet).
 *
 * The frontend uses this sentinel to fall back to markLastAgentAsInterrupted()
 * instead of targeted marking.
 */
export const UNKNOWN_AGENT_TOOL_CALL_ID = '__unknown__' as const;

/**
 * Permission request sent from MCP server to webview
 *
 * Represents a pending permission request that requires user approval.
 * The MCP server creates this when Claude CLI invokes the approval_prompt tool.
 */
export interface PermissionRequest {
  /** Unique request ID (UUID) */
  readonly id: string;

  /** Tool name requesting permission (e.g., "Bash", "Write", "Read") */
  readonly toolName: string;

  /** Tool input parameters (arbitrary JSON-serializable object) */
  readonly toolInput: Readonly<Record<string, unknown>>;

  /** Claude's tool_use_id for correlation (optional) */
  readonly toolUseId?: string;

  /**
   * The toolCallId of the Task tool that spawned the subagent whose tool
   * is being denied. This is the ID the frontend uses to identify the
   * agent ExecutionNode in the streaming state tree.
   *
   * - Set when a tool inside a subagent requires permission and the backend
   *   can resolve the sub-agent's ID to the parent Task tool's toolCallId
   *   via the SubagentRegistryService.
   * - Set to UNKNOWN_AGENT_TOOL_CALL_ID when the agent context is known
   *   but the registry lookup fails.
   * - Undefined when the tool is not running inside a subagent.
   *
   * Fixes the semantic mismatch where toolUseId is the
   * denied tool's ID but the frontend needs the agent's toolCallId.
   */
  readonly agentToolCallId?: string;

  /** Request timestamp (Unix epoch milliseconds) */
  readonly timestamp: number;

  /** Human-readable description of the permission request */
  readonly description: string;

  /** Timeout deadline (Unix epoch milliseconds). 0 means no timeout — block indefinitely until user responds. */
  readonly timeoutAt: number;

  /** Session ID this permission belongs to (for UI routing to correct tab) */
  readonly sessionId?: string;

  /** Whether this request can store a session-scoped Always Allow rule. */
  readonly canAlwaysAllow?: boolean;

  /** Frontend tab ID for direct tab routing (authoritative over `sessionId`). */
  readonly tabId?: string;

  /**
   * When `true`, the originating session drives an in-surface workflow (setup
   * wizard / harness builder); the consuming surface uses this to route the
   * permission UI to its own chrome instead of the standard chat surface.
   */
  readonly surfaceMode?: boolean;

  /**
   * Display label of the child session that asked, when a child's
   * `ExitPlanMode` (plan approval) request is routed to its parent's tab.
   * Absent for every other permission request. The renderer uses it to name
   * the child on the card.
   */
  readonly childLabel?: string;
}

/**
 * Permission response sent from webview to MCP server
 *
 * Represents the user's decision on a permission request.
 * The webview sends this back to the extension when the user clicks a button.
 */
export interface PermissionResponse {
  /** Must match request ID from PermissionRequest */
  readonly id: string;

  /** User's decision: allow (once), deny, always_allow (create rule), or deny_with_message (deny but continue) */
  readonly decision: 'allow' | 'deny' | 'always_allow' | 'deny_with_message';

  /** Modified tool input parameters (optional, user may edit before approval) */
  readonly modifiedInput?: Readonly<Record<string, unknown>>;

  /** Optional reason for deny decision (shown in logs) */
  readonly reason?: string;
}

/** Host-selected attribution for an automated permission closure. */
export type PermissionDecisionOrigin =
  'host-timeout' | 'host-teardown' | 'host-disposal' | 'host-delivery-failed';

export function formatPermissionHostClosure(
  origin: PermissionDecisionOrigin,
  toolName?: string,
  guidance = 'Do not stop. Continue with other work and ask for permission again if the action is still needed.',
): string {
  const reasons: Record<PermissionDecisionOrigin, string> = {
    'host-timeout': 'the request timed out',
    'host-teardown': 'the session ended',
    'host-disposal': 'the host shut down',
    'host-delivery-failed': 'the prompt could not be shown',
  };
  const tool = toolName ? ` for ${toolName}` : '';
  return `Ptah host closed the permission request${tool} because ${reasons[origin]}. The user did not deny it. ${guidance}`;
}

/** Allows the host to settle requests without importing the SDK implementation. */
export interface ISdkPermissionHandler {
  /** Live CLI lane prompts for replay after a lane resumes or the renderer reconnects. */
  getPendingCliAgentPermissions(): AgentPermissionRequest[];
  /** Optional diagnostics for SDK hosts that track budget stops. */
  recordBudgetStop?(sessionId: string): void;
  getPendingPermissionCount?(sessionId?: string): number;
  /**
   * Handle permission response from webview
   * @param requestId - The permission request ID
   * @param response - The user's response
   * @param source - Who delivered the answer; a bot run's prompt applies
   *   only `'host'` (the desktop renderer). A missing source is not the host.
   */
  handleResponse(
    requestId: string,
    response: PermissionResponse,
    source?: 'host' | 'remote',
  ): boolean;

  /** True for a pending bot prompt or question that accepts host answers only. */
  isHostOnlyPrompt?(requestId: string): boolean;

  /** SDK host capability to close a pending request with a host-selected reason. */
  cancelRequest?(
    requestId: string,
    origin: PermissionDecisionOrigin,
    reason?: string,
  ): boolean;

  /**
   * Handle question response from webview (for AskUserQuestion tool)
   * @param response - The user's answers
   * @param source - As in {@link handleResponse}.
   */
  handleQuestionResponse(
    response: { id: string; answers: Record<string, string> },
    source?: 'host' | 'remote',
  ): boolean;

  /**
   * Settle a pending AskUserQuestion request as declined, with no answer.
   * The host calls it for an answer refused while an agent controls the
   * desktop. False when no such request is pending.
   */
  declineQuestion?(id: string): boolean;

  /**
   * Get the current permission level
   * Used by SessionLifecycleManager to set initial SDK permissionMode at query creation
   */
  getPermissionLevel(): PermissionLevel;

  /**
   * Cleanup pending permission requests for a session
   * Called when session is aborted to prevent unhandled promise rejections
   * @param sessionId - The session ID to cleanup (optional, cleanup all if not provided)
   */
  cleanupPendingPermissions(sessionId?: string): void;
}

/**
 * Permission rule for "Always Allow" patterns
 *
 * Stored in workspace state to automatically approve matching requests.
 * Created when user clicks "Always Allow" on a permission request.
 */
export interface PermissionRule {
  /** Rule ID (UUID) */
  readonly id: string;

  /** Pattern to match (e.g., "Bash:npm*", "Write:src/**") */
  readonly pattern: string;

  /** Tool name this rule applies to (e.g., "Bash", "Write") */
  readonly toolName: string;

  /** Action when pattern matches (allow or deny) */
  readonly action: 'allow' | 'deny';

  /** Created timestamp (Unix epoch milliseconds) */
  readonly createdAt: number;

  /** Optional description explaining the rule */
  readonly description?: string;
}

/**
 * AskUserQuestion request sent from backend to webview
 *
 * Represents a pending question request from the SDK's AskUserQuestion tool.
 * The backend creates this when Claude invokes AskUserQuestion.
 */
export interface AskUserQuestionRequest {
  /** Unique request ID (for correlation with response) */
  readonly id: string;
  /** Tool name (always 'AskUserQuestion') */
  readonly toolName: 'AskUserQuestion';
  /** Array of questions to present to the user */
  readonly questions: QuestionItem[];
  /** Claude's tool_use_id for correlation */
  readonly toolUseId?: string;
  /** Request timestamp (Unix epoch milliseconds) */
  readonly timestamp: number;
  /** Timeout deadline (Unix epoch milliseconds). 0 means no timeout — block indefinitely until user responds. */
  readonly timeoutAt: number;
  /** Session ID this question belongs to (for UI routing to correct tab) */
  readonly sessionId?: string;
  /** Frontend tab ID for direct tab routing (authoritative over sessionId) */
  readonly tabId?: string;
  /**
   * When `true`, the originating session drives an in-surface workflow (setup
   * wizard / harness builder); the consuming surface uses this to route the
   * question UI to its own chrome instead of the standard chat surface.
   */
  readonly surfaceMode?: boolean;
  /**
   * Agent id of the CLI lane that asked. Absent for a main chat question; the
   * renderer uses it to label the card with the lane.
   */
  readonly agentId?: string;
  /**
   * Display label of the child session that asked, when a child's question
   * is routed to its parent's tab. Absent for a main chat question or a CLI
   * lane question (see `agentId`); the renderer uses it to name the child on
   * the card.
   */
  readonly childLabel?: string;
}

/**
 * AskUserQuestion response sent from webview to backend
 */
export interface AskUserQuestionResponse {
  /** Must match request ID from AskUserQuestionRequest */
  readonly id: string;
  /** User's answers keyed by question ID */
  readonly answers: Record<string, string>;
}
