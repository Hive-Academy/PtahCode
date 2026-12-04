/**
 * Agent Permission Types for CLI Agent Tool Approval
 *
 * These types handle Copilot agent tool permission requests routed to the
 * webview UI. Distinct from SDK permissions (Claude tool approval) and
 * MCP permissions (code execution approval).
 *
 * Permission Flow:
 *   CopilotSdkAdapter (onPreToolUse hook)
 *     -> the agent permission handler (emits event)
 *     -> RPC Layer (broadcasts to webview)
 *     -> AgentMonitorStore (renders dialog)
 *     -> User clicks Allow/Deny
 *     -> RPC Layer (routes back to extension)
 *     -> the agent permission handler (resolves Promise)
 *     -> SDK hook returns decision
 */

import type { PermissionResponse } from './permission.types';

/**
 * Permission request from a CLI agent (Copilot SDK onPreToolUse hook).
 *
 * Emitted when a Copilot agent wants to use a tool that requires user approval.
 * Read-only tools (View, Read, Glob, Grep, LS) are auto-approved and never
 * generate a permission request.
 */
export interface AgentPermissionRequest {
  /** Unique request ID for correlation (UUID) */
  readonly requestId: string;

  /** Agent that is requesting permission (branded AgentId as string) */
  readonly agentId: string;

  /** Parent captured from the live lane at dispatch. Older SDK lane payloads may omit it. */
  readonly parentSessionId?: string;

  /** Lane process start timestamp; distinguishes a resumed lane from a stale card. */
  readonly laneGeneration?: string;

  /** Permission kind from SDK: "shell", "write", "mcp", "read", "url" */
  readonly kind: string;

  /** Tool name the agent wants to use (e.g., "bash", "edit", "create") */
  readonly toolName: string;

  /** Serialized tool arguments (JSON string -- SDK provides `unknown`, we serialize) */
  readonly toolArgs: string;

  /** Human-readable description of what the agent wants to do */
  readonly description: string;

  /** Request timestamp (Unix epoch milliseconds) */
  readonly timestamp: number;

  /** Timeout deadline (Unix epoch milliseconds). 0 means no timeout — block indefinitely until user responds. */
  readonly timeoutAt: number;
}

/**
 * User's decision on an agent permission request.
 *
 * Sent from the webview UI back to the extension when the user clicks
 * Allow or Deny on a permission dialog in the agent card.
 */
export interface AgentPermissionDecision {
  /** Must match requestId from the corresponding AgentPermissionRequest */
  readonly requestId: string;

  /** User decision: allow the tool use or deny it */
  readonly decision: 'allow' | 'deny';

  /** Optional reason for the decision (e.g., "User denied", "Timed out") */
  readonly reason?: string;
}

/**
 * A lane user's answer to a permission card, sent as the params of
 * `agent:permissionResponse`.
 *
 * A superset of `AgentPermissionDecision`: it carries every decision the main
 * chat permission card offers (`PermissionResponse['decision']`) and the
 * optional edited tool input. The RPC handler validates it with a strict
 * schema and narrows it to `AgentPermissionDecision` before it reaches the
 * Copilot bridge, which keeps its `allow | deny` contract.
 */
export interface LanePermissionResponse {
  /** Must match requestId from the corresponding permission request */
  readonly requestId: string;

  /** allow (once), deny, always_allow (create rule) or deny_with_message */
  readonly decision: PermissionResponse['decision'];

  /** Optional reason; the message text for `deny_with_message` */
  readonly reason?: string;

  /** Tool input the user edited before approval */
  readonly modifiedInput?: PermissionResponse['modifiedInput'];
}
