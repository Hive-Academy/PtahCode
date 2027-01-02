/**
 * Single source of truth for the structured RPC error code union.
 *
 * Shared between backend (RpcUserError, RpcHandler) and frontend (ClaudeRpcService)
 * so the two never drift apart. {@link rpcUserErrorCodeSchema} parses a wire
 * value into this union; an unknown code is not a member.
 */
import { z } from 'zod';

export const RPC_USER_ERROR_CODES = [
  'WORKSPACE_NOT_OPEN',
  'UNAUTHORIZED_WORKSPACE',
  'MESSAGE_ID_NOT_FOUND',
  'MODEL_NOT_AVAILABLE',
  'AUTH_REQUIRED',
  /** The session's stored provider differs from the workspace's active provider; the credential itself is fine. */
  'PROVIDER_MISMATCH',
  'PERSISTENCE_UNAVAILABLE',
  /** `/session-handoff` refused because session work is still running; the renderer holds the command. */
  'HANDOFF_WORK_RUNNING',
  'BOT_NOT_FOUND',
  'BOT_REVISION_CONFLICT',
  'BOT_ARCHIVED',
  'BOT_SCHEMA_UNSUPPORTED',
  'BOT_SOURCE_INVALID',
  'BOT_RETENTION_UNAVAILABLE',
  'BOT_ACTIVE_WORK',
  'BOT_DISABLED',
  'BOT_RUNTIME_UNSUPPORTED',
  'BOT_RESOURCE_MISSING',
  'BOT_POLICY_UNAVAILABLE',
  'BOT_ROLLOVER_IN_PROGRESS',
  'BOT_SESSION_OWNED',
  /** Input for a bot session arrived without the admitted active run. */
  'BOT_RUN_REQUIRED',
  /** The caller of a bot delegation has no limits Ptah can express (G26). */
  'BOT_DELEGATION_CALLER_UNSUPPORTED',
  /** A delegation limit (per caller, per bot or per host) is reached. */
  'BOT_DELEGATION_LIMIT',
  'REVIEW_DISABLED',
  'SESSION_NOT_FOUND',
  /** The live session registration changed during follow-up admission. */
  'SESSION_CHANGED',
  /** The session exists but none of its saved folders is open, safe and present. */
  'SESSION_FOLDER_UNAVAILABLE',
  /**
   * A `git:*` call named a root that is not a registered workspace folder
   * and not a live worktree of one (directory absent, listed `prunable`, or
   * git says it is not this repository). Never falls back to the active
   * folder. A timeout or other probe failure is `GIT_ROOT_PROBE_FAILED`.
   */
  'GIT_ROOT_UNAVAILABLE',
  /**
   * The worktree probe did not finish (timeout, queue deadline, spawn or
   * cancellation). The root is not known to be gone; the caller retries.
   */
  'GIT_ROOT_PROBE_FAILED',
  'INVALID_PARAMS',
  'FOLLOW_UP_ID_CONFLICT',
  'TASK_NOT_FOUND',
  'SESSION_ENDED',
  /**
   * An idle-only `chat:continue` (`admission: 'require-idle'`) found a turn
   * in flight or a message already held. Nothing was sent; the renderer
   * queues the message instead.
   */
  'TURN_IN_FLIGHT',
  /** Codex already has an operation in progress. */
  'CODEX_BUSY',
  /** A named chat option is unsupported by Codex. */
  'CODEX_UNSUPPORTED_OPTION',
  /** The Codex runtime or session is unavailable. */
  'CODEX_UNAVAILABLE',
  /** The Codex runtime could not complete the requested operation. */
  'CODEX_RUNTIME_FAILED',
  /** The provider-session runtime or session is unavailable on this host. */
  'PROVIDER_SESSION_UNAVAILABLE',
  /** The provider session already has an operation in progress. */
  'PROVIDER_SESSION_BUSY',
  /** The provider-session runtime could not complete the requested operation. */
  'PROVIDER_SESSION_RUNTIME_FAILED',
  /** The provider could not resume or load the saved native session. */
  'PROVIDER_SESSION_RESUME_FAILED',
  /** The host already runs its maximum number of live provider sessions. */
  'PROVIDER_SESSION_LIMIT',
  /** A named chat option is unsupported by the provider session. */
  'PROVIDER_SESSION_UNSUPPORTED_OPTION',
  'SEND_TIMEOUT',
  'SESSION_ATTACHED_TO_GATEWAY',
  'OUTPUT_CURSOR_STALE',
  'HISTORY_CURSOR_STALE',
  'HISTORY_UNAVAILABLE',
  'HISTORY_BUSY',
  'HISTORY_TIMEOUT',
  'HISTORY_CANCELLED',
  'HISTORY_NOT_FOUND',
  /** A saved native history page failed protocol validation. */
  'HISTORY_MALFORMED',
  'HISTORY_FAILED',
  /** The connection is the main agent's current driver and cannot be removed. */
  'CONNECTION_IN_USE',
  /**
   * The feature's background-learning switch (`memory.enabled` or
   * `skillSynthesis.enabled`) is off, so a manual run that would do the same
   * model work is refused until the user resumes it.
   */
  'PAUSED',
  /**
   * Another process (the desktop app, a worker or the CLI) holds the
   * session's driver lock, so this one may watch but not drive it.
   */
  'SESSION_DRIVEN_ELSEWHERE',
  /**
   * The session driver lock could not be taken because the platform refused
   * the lock endpoint; turns are refused until it is fixed (readiness check).
   */
  'SESSION_DRIVER_LOCK_UNAVAILABLE',
  // Bot draft review codes (`bots:draft-*`).
  /** A bot draft or its target does not exist for this viewer. */
  'NOT_FOUND',
  /** The draft is no longer waiting for review. */
  'DRAFT_NOT_PENDING',
  /** The draft has expired. */
  'DRAFT_EXPIRED',
  /** The agent changed the draft after the user opened it. */
  'DRAFT_CHANGED',
  /** Too many open drafts or revisions; the user must decide open drafts first. */
  'DRAFT_LIMIT',
  /** A bot with this name already exists in the scope. */
  'DUPLICATE_NAME',
  /** The bot changed after the draft was made. */
  'REVISION_CONFLICT',
  /** The user must confirm a named review step first. */
  'CONFIRMATION_REQUIRED',
  /** A skill of the draft is not installed. */
  'SKILL_UNRESOLVED',
  /** The bot catalog is not available right now. */
  'CATALOG_UNAVAILABLE',
  /** The workspace folder of the draft is no longer open. */
  'WORKSPACE_CHANGED',
  /** An agent controls this desktop, so a bot cannot be created from a draft. */
  'DESKTOP_CONTROL_ACTIVE',
  /** The method requires the desktop host. */
  'HOST_ONLY',
  /** Remote callers cannot perform this operation. */
  'REMOTE_FORBIDDEN',
  /** An agent controls the desktop, so the host refuses each approval until Stop. */
  'DESKTOP_GRANT_ACTIVE',
  /** Remote callers cannot raise the permission level to YOLO. */
  'REMOTE_YOLO_FORBIDDEN',
  /** A `machines:*` call needs a connection the remote machine does not have now. */
  'MACHINE_UNREACHABLE',
  'MACHINE_RE_PAIR_REQUIRED',
  'MACHINE_TRUST_REQUIRED',
  /** The remote worker shares no protocol version with this app. */
  'MACHINE_VERSION_MISMATCH',
  /**
   * The machine, or the workspace or session named on it, is not registered
   * here or is outside the machine's grant. One code for both, so a call
   * cannot probe what exists outside the grant.
   */
  'MACHINE_NOT_FOUND_OR_FORBIDDEN',
  /** The worker refused the pairing code (wrong, expired or window closed). */
  'MACHINE_PAIRING_REJECTED',
  /** The worker could not read the session's transcript (attach refresh). */
  'MACHINE_TRANSCRIPT_UNAVAILABLE',
  /**
   * A `skillSynthesis:*` write named an agent role that Phase 4 retired. The
   * file stays readable as history; enhance, revert, rebase, keep and save
   * are refused.
   */
  'ROLE_RETIRED',
  /** `review:updateSettings` lane settings are invalid; nothing was saved (`ReviewLaneErrorCode`). */
  'REVIEW_LANES_INVALID',
  /** The review operator settings were saved but the lane write failed (`ReviewLaneErrorCode`). */
  'REVIEW_LANES_NOT_SAVED',
  'SETUP_MODEL_INVALID',
  'ANALYSIS_LOAD_FAILED',
  'SKILLS_RECOMMEND_FAILED',
  /** The skill draft was replaced by a newer revision or removed before accept. */
  'SKILL_DRAFT_NOT_FOUND',
  /** The skill draft hash or destination changed after the user reviewed it. */
  'SKILL_DRAFT_CHANGED',
  /** A workspace-scoped skill draft cannot be accepted in the current workspace state. */
  'SKILL_DRAFT_WORKSPACE_MISMATCH',
  /** Accepting the skill draft would overwrite an existing skill in either scope. */
  'SKILL_EXISTS',
  /** Refused writing the skill because the folder is a link, outside the plugins root, or has an invalid id. */
  'SKILL_DESTINATION_UNSAFE',
  /** A skill draft could not be removed from the drafts folder; the draft stays and the user can try again. */
  'SKILL_DRAFT_DISCARD_FAILED',
  /** Another Ptah window holds the skill drafts lock; nothing was changed and the user can try again. */
  'SKILL_DRAFTS_BUSY',
] as const;

export type RpcUserErrorCode = (typeof RPC_USER_ERROR_CODES)[number];

export const rpcUserErrorCodeSchema = z.enum(RPC_USER_ERROR_CODES);

/** A wire `errorCode` that is one of {@link RPC_USER_ERROR_CODES}, else undefined. */
export function parseRpcUserErrorCode(
  value: unknown,
): RpcUserErrorCode | undefined {
  const parsed = rpcUserErrorCodeSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
