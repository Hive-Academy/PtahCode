/**
 * IMcpCallerCredentials — issue and revoke MCP caller tokens.
 *
 * Declared here so agent-sdk and cli-agent-runtime can mint a lane token
 * without importing vscode-lm-tools. The registry that implements this port
 * lives in vscode-lm-tools and is bound from registerVsCodeLmToolsServices.
 *
 * `issue` returns the raw token once. Callers put it in a client config and
 * then drop it. The adapter stores only a sha256 digest. Lane and session
 * tokens stay in memory. Persistent slot hashes are a separate store owned
 * by the registry, not this port.
 */

/** What a caller is allowed to invoke. */
export type McpCallerCapability = 'read-only' | 'lane-report' | 'privileged';

/**
 * Who the token was minted for. `home` is a persistent slot with no
 * workspace. `internal-query` is a short-lived privileged workspace query.
 */
export type McpCallerBindingKind =
  'agent' | 'session' | 'workspace' | 'home' | 'internal-query';

/** Profile segment the URL carried when the token was minted. */
export type McpCallerToolProfile = 'coding' | 'apps';

/** Interactive credentials cover a session's maximum age; teardown revokes them. */
export const INTERACTIVE_MCP_CREDENTIAL_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Start of the routing id of each messaging gateway turn (Discord, Telegram,
 * Slack). A chat tab uses a UUID, so the two cannot be confused.
 */
export const GATEWAY_ROUTING_ID_PREFIX = 'gw-';

/** True for a session that a sender in a messaging app drives. */
export function isGatewayRoutingId(routingId: string): boolean {
  return routingId.startsWith(GATEWAY_ROUTING_ID_PREFIX);
}

/**
 * Identity and capability bound to one token. No raw secret.
 *
 * Phase tool profile (B4c contract for session delivery and B4d lane
 * credentials). The authenticated caller id is `agentId` when `kind` is
 * `agent`, otherwise `sessionId` when `kind` is `session`. That id selects
 * the phase (`phaseKind`). `disallowedTools` is that phase's
 * `toolProfile.disallowedTools`. The dispatcher hides those names from
 * `tools/list` and rejects them in `tools/call`. A missing field, a
 * non-array, or an empty list does not hide tools. `permission` is not part
 * of this filter.
 */
export interface McpCallerBinding {
  readonly kind: McpCallerBindingKind;
  readonly agentId?: string;
  readonly sessionId?: string;
  readonly workspaceRoot?: string;
  readonly toolProfile?: McpCallerToolProfile;
  readonly capability: McpCallerCapability;
  /** Phase kind whose tool profile was copied onto this credential. */
  readonly phaseKind?: string;
  /** Exact MCP tool names the phase profile disallows. */
  readonly disallowedTools?: readonly string[];
  /**
   * `true` only on a credential whose host asks the user before each cron
   * write tool call (`ptah_cron_create`, `_update`, `_toggle`, `_delete`,
   * `_run_now`) and cannot skip that prompt in any permission mode. The MCP
   * server rejects those five tools for every other caller.
   */
  readonly cronWriteApproval?: boolean;
  /**
   * `true` only on a credential of a chat tab, where a person can answer a
   * permission card. The browser namespace then asks this person before an
   * action on a real Chrome profile that the settings put behind an approval.
   * No permission mode and no stored rule skips that card. For every other
   * caller such an action is denied at once, because nobody can approve it.
   */
  readonly browserApproval?: boolean;
  /**
   * `true` only when the host explicitly grants desktop control to a caller.
   * Absent (or non-`true`) means denied. No host sets this flag before P2; P2
   * may set it only with a positive main-tab marker, an isolated subagent
   * binding and user consent.
   */
  readonly desktopControl?: boolean;
  /** Per-call approval integration for a session's workspace connectors. */
  readonly gatewayApproval?:
    | { readonly mode: 'host-prompted' }
    | {
        readonly mode: 'per-call-callback';
        readonly prompt: (
          toolName: string,
          toolInput: Readonly<Record<string, unknown>>,
          signal?: AbortSignal,
        ) => Promise<boolean | 'timed-out' | 'unavailable'>;
      };
  /**
   * `true` only on an `internal-query` credential whose run opted in to the
   * user's connectors (a cron job). Calls run unattended; the one-shot
   * PreToolUse hook denies gateway tools without the opt-in. `IMcpGateway`
   * hides and rejects gateway tools for `internal-query` callers without it.
   */
  readonly includeConnectors?: boolean;
}

export interface IMcpCallerCredentials {
  /**
   * Mint an in-memory token. `ttlMs` is measured from now. The raw token is
   * the return value and is not stored.
   */
  issue(binding: McpCallerBinding, subject: string, ttlMs: number): string;

  /** Drop every in-memory token minted for `subject`. Persistent slot hashes stay. */
  revokeSubject(subject: string): void;
}
