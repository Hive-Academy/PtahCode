/**
 * The chat-path host port (TASK_2026_584, TASK_2026_655).
 *
 * `cli-agent-runtime` cannot reach the chat internals (`rpc-handlers` sits
 * above it), so both kinds of agent-started session go through this port:
 * the spawner starts a child session with `startChildSession`, and
 * `SessionHandoffService` starts a top-level continuation session with
 * `startHandoffSession`. The implementation is registered by the host under
 * `CLI_AGENT_RUNTIME_TOKENS.CHILD_CHAT_SESSION_HOST`; a host without it refuses
 * `ptah_session_start` and `ptah_session_handoff` with
 * `chat-runtime-unavailable`.
 *
 * Type-only.
 */
import type {
  AgentSessionOpenedPayload,
  AgentSessionStartConfig,
  ChatSessionRole,
  EffortLevel,
  PhaseDispatchV1,
  PermissionLevel,
  SessionHandoffOpenedPayload,
} from '@ptah-extension/shared';

export interface ChildChatSessionStartInput {
  /** Backend-minted UUID v4: the child's tab id and MCP routing id. */
  readonly tabId: string;
  /** Parent root: the metadata `workspaceId` and the tab partition. */
  readonly workspaceRoot: string;
  /** The session's `projectPath` and cwd. */
  readonly worktreePath: string;
  /** Contract + task: what the SDK receives. */
  readonly prompt: string;
  /** What the webview adopts. */
  readonly descriptor: AgentSessionOpenedPayload;
  readonly sessionName: string;
  readonly model?: string;
  readonly effort?: EffortLevel;
  readonly phase?: PhaseDispatchV1;
  /** Parent permission level captured while the parent was active. */
  readonly permissionLevel?: PermissionLevel;
}

/** A top-level session that continues another session's work (TASK_2026_655). */
export interface HandoffChatSessionStartInput {
  /** Backend-minted UUID v4: the new session's tab id and MCP routing id. */
  readonly tabId: string;
  /** The handing-off session's root: the metadata `workspaceId` and the tab partition. */
  readonly workspaceRoot: string;
  /** The session's `projectPath` and cwd: the handing-off session's cwd. */
  readonly cwd: string;
  /** The continuation prompt: the new session's first user message. */
  readonly prompt: string;
  readonly sessionName: string;
  /** What the webview adopts. */
  readonly descriptor: SessionHandoffOpenedPayload;
  /** The handing-off session's model; absent → the host default. */
  readonly model?: string;
  readonly expectedRuntime?: AgentSessionStartConfig['runtime'];
  /** The handing-off session's permission level. */
  readonly permissionLevel?: PermissionLevel;
  /**
   * The role of the predecessor query, snapshotted at final admission while
   * its token was still the admitted one (TASK_2026_2470). The successor
   * continues the predecessor's work, so it must continue under its role. The
   * host cannot read this for itself at launch time: it awaits the renderer
   * announcement first, and by then query teardown and a tab close can have
   * removed every trace of the role. Absent leaves the host its own lookup.
   */
  readonly sessionRole?: ChatSessionRole;
}

export type ChildChatSessionStartOutcome =
  | {
      readonly started: true;
      /** False when no webview took the tab; it is adopted late on the next bootstrap. */
      readonly uiAnnounced: boolean;
      /** Confirmed when the SDK start built query options with phase denials. */
      readonly toolProfileApplied?: boolean;
    }
  | { readonly started: false; readonly error: string };

export interface IChildChatSessionHost {
  listChildModels(input: {
    readonly workspaceRoot: string;
    readonly parentSessionId: string;
  }): Promise<readonly string[]>;
  /**
   * Cheap pre-check for the `ptah_route_decide` Decision Brief: true when
   * `parentSessionId` is pinned to a named account, whose model catalog
   * `resolveChildModel` always refuses with `model-catalog-unavailable`
   * before provisioning. Takes the same `workspaceRoot` as `resolveChildModel`
   * so a non-native active provider's `inheritedSource` short-circuit
   * activates the same way. Absent hosts are treated as not named.
   */
  isNamedAccountParent?(input: {
    readonly workspaceRoot: string;
    readonly parentSessionId: string;
  }): Promise<boolean>;
  resolveChildModel(input: {
    readonly model: string;
    readonly workspaceRoot: string;
    readonly parentSessionId: string;
  }): Promise<
    | { readonly accepted: true; readonly resolvedModel: string }
    | { readonly accepted: false; readonly code: 'invalid-model' | 'model-catalog-unavailable'; readonly message: string; readonly acceptedModels?: readonly string[] }
  >;
  startChildSession(
    input: ChildChatSessionStartInput,
  ): Promise<ChildChatSessionStartOutcome>;
  startHandoffSession(
    input: HandoffChatSessionStartInput,
  ): Promise<ChildChatSessionStartOutcome>;
  /** Check for an explicit stop or tab close at or after the watchdog cutoff. */
  wasStoppedSince?(tabId: string, sinceMs: number): boolean;
  /**
   * Resume a session that the no-activity watchdog ended and send it one
   * recovery prompt with a non-human origin (TASK_2026_2288 C). Hosts that
   * omit it cannot automatically resume a bound session.
   */
  recoverAfterWatchdogStop?(
    input: WatchdogRecoveryInput,
  ): Promise<WatchdogRecoveryOutcome>;
}

export interface WatchdogRecoveryInput {
  /** The SDK session id (or the tab id while none is known). */
  readonly sessionId: string;
  /** The tab that shows the session. */
  readonly tabId: string;
  /** The recovery prompt; it is sent with a `peer` origin, never as the user. */
  readonly prompt: string;
  /** The sender name the chat shows for the recovery prompt. */
  readonly senderName: string;
  /**
   * Epoch ms of the watchdog end. A stop of the session at or after it (a
   * `chat:abort`, for example a tab close) cancels the recovery.
   */
  readonly endedAt: number;
}

export type WatchdogRecoveryOutcome =
  | { readonly recovered: true }
  | {
      readonly recovered: false;
      /**
       * `already-active`: the user or another path resumed it first.
       * `stopped`: the session was stopped after the watchdog end.
       */
      readonly reason: 'already-active' | 'stopped' | 'resume-failed' | 'send-failed';
      readonly detail?: string;
    };
