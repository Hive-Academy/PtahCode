/**
 * The provider-session contract: what a runtime (ACP, OpenCode) offers and
 * what a consumer (a CLI lane, the chat) may rely on. Types only; no I/O.
 *
 * The full `ProviderSession` surface is what the chat adapter and the
 * hardened runtimes implement (P2+). In P1 the ACP runtime implements the
 * lane subset (`AcpSession` in `@ptah-extension/acp-runtime`) and emits the
 * shared {@link ProviderSessionEvent} stream.
 */
import { isAbsolute, resolve } from 'node:path';

import type {
  AppliedSettings,
  SessionRewindResult,
  MessageAnchorHint,
  ProviderSessionProfileId,
  SessionCredentialKind,
} from '@ptah-extension/shared';
import type {
  ProviderApprovalSink,
  ProviderSessionEvent,
  ProviderUsage,
} from './provider-session-events';
import type {
  AntigravitySlashCommandKind,
  AntigravitySlashTemplateRef,
  ProviderAvailableCommand,
  ProviderSlashTemplateScan,
} from './provider-slash-command';

/** Lexical validation also works when the saved worktree has been removed. */
export function isPiWorkingDirectory(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !value.includes('\0') &&
    isAbsolute(value) &&
    resolve(value) === value
  );
}

export function piWorkingDirectory(
  workspace: string,
  thread: { readonly piCwd?: string } | undefined,
): string {
  // Only an absent record is a chat from before the saved directory.
  if (thread === undefined) return workspace;
  if (thread === null) throw new Error('Invalid saved Pi thread.');
  if (!('piCwd' in thread)) return workspace;
  if (!isPiWorkingDirectory(thread.piCwd))
    throw new Error('Invalid saved Pi working directory.');
  return thread.piCwd;
}

export type { ProviderSessionProfileId } from '@ptah-extension/shared';

/**
 * The logging surface a runtime needs. The host `Logger` (vscode-core) and
 * the shared mock logger both satisfy it structurally, so a runtime library
 * never imports a host logger.
 */
export interface ProviderSessionLogger {
  debug(message: string, context?: Record<string, unknown>): void;
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
  error(message: string, context?: Record<string, unknown>): void;
}

/** The lane permission modes (`LanePermissionMode` values). */
export type ProviderSessionPermission = 'plan' | 'ask' | 'auto-edit' | 'yolo';

export interface ProviderSessionPolicy {
  readonly permission: ProviderSessionPermission;
  readonly cwd: string;
}

/**
 * One MCP server the session attaches, built by the caller. Secret-bearing:
 * a header carries the lane's bearer token, so it is never logged unredacted.
 */
export interface ProviderHttpMcpAttachment {
  /** Absent means http (the Ptah server and remote user servers). */
  readonly type?: 'http' | 'sse';
  /** `'ptah'` for Ptah's own server; a user server keeps its configured name. */
  readonly name: string;
  readonly url: string;
  readonly headers: readonly {
    readonly name: string;
    readonly value: string;
  }[];
}

/** A user-configured local MCP server, as ACP `McpServer::Stdio`. */
export interface ProviderStdioMcpAttachment {
  readonly type: 'stdio';
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly env: readonly { readonly name: string; readonly value: string }[];
}

export type ProviderMcpAttachment =
  ProviderHttpMcpAttachment | ProviderStdioMcpAttachment;

export interface ProviderSessionAttach {
  readonly nativeSessionId: string;
  /** Chosen per the capability the agent advertised. */
  readonly method: 'resume' | 'load';
  /** What a failed attach does: fail the open, or start a new session. */
  readonly onFailure: 'error' | 'new-session';
}

export interface AcpProviderSessionOpenRequest {
  readonly profile: Exclude<ProviderSessionProfileId, 'pi'>;
  readonly binaryPath: string;
  readonly policy: ProviderSessionPolicy;
  readonly model?: string;
  readonly effort?: string;
  readonly mcp: readonly ProviderMcpAttachment[];
  /**
   * Ptah's instructions for the session (identity, user system prompt,
   * enhanced prompt, output style, memory blocks). The runtime delivers it
   * per profile: a vendor system-prompt hook when the agent advertises one,
   * else in front of the first prompt of a new session. Whether a restored
   * (`attach`) session gets them again is the runtime's per-profile choice,
   * so the caller passes them on every open.
   */
  readonly instructions?: string;
  readonly attach?: ProviderSessionAttach;
  readonly approvals: ProviderApprovalSink;
  readonly baseEnv: Readonly<Record<string, string | undefined>>;
  /** Derived from the selected provider id. Omission means sign-in. */
  readonly credentialKind?: SessionCredentialKind;
  /**
   * Provider API-key variables from Ptah's secret store (e.g. agy's
   * `GEMINI_API_KEY`), set on the agent process only for API-key sessions.
   */
  readonly apiKeyEnv?: Readonly<Record<string, string>>;
  readonly consumer: 'chat' | 'lane';
  /** The lane's agent id, or the chat session id. */
  readonly runId: string;
  /** Lanes bound a prompt; the chat has none (liveness from process exit). */
  readonly promptTimeoutMs?: number;
  /**
   * Called once when the agent process exists, normally before the
   * handshake ends, so the caller can track a process whose open is still
   * running (crash sweep). It may come after a failed or aborted `open`
   * settled; never for a process that did not start. A runtime without a
   * process of its own may never call it.
   */
  readonly onSpawn?: (process: ProviderSessionSpawnedProcess) => void;
  /** Join process exit on failed open and close. For callers with their own response deadline. */
  readonly waitForProcessExit?: boolean;
  /** Host-owned contained `.claude/commands` lookup for Antigravity chats. */
  readonly antigravityTemplates?: AntigravityTemplateLookup;
}

export interface AntigravityTemplateLookup {
  scanForDispatch(signal?: AbortSignal): Promise<ProviderSlashTemplateScan>;
  read(ref: AntigravitySlashTemplateRef, signal?: AbortSignal): Promise<string>;
}

export interface PiSourceSelection {
  readonly sourceId: 'unsloth-local' | 'anthropic';
  readonly connectionId: string;
  readonly keyRevision: number;
  readonly consentRevision: number;
}

export interface PiProviderSessionOpenRequest extends Pick<
  AcpProviderSessionOpenRequest,
  | 'policy'
  | 'instructions'
  | 'approvals'
  | 'attach'
  | 'runId'
  | 'promptTimeoutMs'
> {
  readonly profile: 'pi';
  readonly workspaceAlias?: string;
  readonly consumer: 'chat';
  readonly model: string;
  readonly source: PiSourceSelection;
  readonly toolProfile: 'coding' | 'apps' | 'disabled';
  readonly binaryPath?: never;
  readonly mcp?: never;
  readonly credential?: never;
  readonly env?: never;
  readonly credentialKind?: never;
  readonly baseEnv?: never;
  readonly apiKeyEnv?: never;
  readonly effort?: never;
  readonly onSpawn?: never;
  readonly waitForProcessExit?: never;
}

export type ProviderSessionOpenRequest =
  AcpProviderSessionOpenRequest | PiProviderSessionOpenRequest;

export interface PiBranchSource {
  session: string;
  nativeId: string;
  workspacePath: string;
}

export interface PiBranchAnchor {
  messageId: string;
  hint?: MessageAnchorHint;
}

export interface PiBranchPort {
  fork(
    source: PiBranchSource,
    session: string,
    anchor?: PiBranchAnchor,
  ): {
    nativeId: string;
    discard(): void;
  };
  rewind(
    source: PiBranchSource,
    anchor: PiBranchAnchor,
    dryRun: boolean,
    approvedTargets?: readonly string[],
  ): SessionRewindResult;
  /** With `checkOnly`, refuses like a removal but keeps the chat. */
  remove(source: PiBranchSource, checkOnly?: boolean): void;
}

/** Host-owned selection, including stored chat bindings. No credential material crosses this port. */
export interface PiChatRuntimePort {
  readonly branches?: PiBranchPort;
  /** Return undefined when disabled. Every enable uses a new generation. */
  generation(): number | undefined;
  /** Resolve only a validated, nonsecret host binding. A resume uses its stored source. */
  selection(input: {
    runId: string;
    workspaceAlias?: string;
    workspacePath: string;
    model?: string;
    nativeSessionId?: string;
  }): { model: string; source: PiSourceSelection } | undefined;
  open(
    request: PiProviderSessionOpenRequest,
    signal?: AbortSignal,
  ): Promise<ProviderSession>;
  dispose(): Promise<void>;
}

/** The agent process of one open, as {@link ProviderSessionOpenRequest.onSpawn} reports it. */
export interface ProviderSessionSpawnedProcess {
  readonly pid: number;
  /** Resolves once the process has exited. Never rejects. */
  readonly exited: Promise<void>;
}

export interface ProviderSessionCapabilities {
  readonly steer: boolean;
  readonly interrupt: boolean;
  readonly setModel: boolean;
  readonly setEffort?: boolean;
  readonly setMode: boolean;
  readonly images: boolean;
  /** From the agent's advertisement. */
  readonly resume: boolean;
  readonly load: boolean;
  readonly modes: readonly string[];
}

export interface ProviderModelInfo {
  readonly id: string;
  readonly name?: string;
  readonly isDefault?: boolean;
}

/**
 * One image of a turn, as ACP `ContentBlock::Image`: base64 data and its
 * MIME type. A runtime sends it only when the agent advertised image input
 * (`capabilities().images`, ACP `promptCapabilities.image`); a consumer must
 * refuse an image for an agent that did not, never drop it.
 */
export interface ProviderTurnImage {
  readonly mimeType: string;
  /** Base64 payload, without a `data:` prefix. */
  readonly data: string;
}

/**
 * One file the user referenced, as ACP `ContentBlock::ResourceLink`
 * (`file://` URI of `path`). Resource links are baseline ACP prompt content,
 * so every agent accepts them; the agent reads the file itself.
 */
export interface ProviderTurnFile {
  /** Absolute path on the host. */
  readonly path: string;
  /** Display name (the file's base name). */
  readonly name: string;
}

export interface PreparedProviderSlashTurn {
  readonly kind: AntigravitySlashCommandKind;
  readonly resolvedSnapshotVersion: number;
  readonly dispatchText: string;
}

export interface ProviderTurnInput {
  /** Host provenance for a user-entered slash command. */
  readonly userTypedSlash?: true;
  readonly text: string;
  /** Pre-resolved slash turn produced during cancellable preflight. */
  readonly preparedSlash?: PreparedProviderSlashTurn;
  /** Renderer identity of the submitted user message, when available. */
  readonly clientMessageId?: string;
  readonly inboundPeer?: { readonly label: string };
  readonly images?: readonly ProviderTurnImage[];
  readonly files?: readonly ProviderTurnFile[];
}

export interface ProviderTurnReceipt {
  readonly turnId: string;
  readonly slashCommandKind?: AntigravitySlashCommandKind;
}

export interface ProviderSession {
  readonly nativeSessionId: string;
  readonly processGeneration: number;
  readonly restoredContext: boolean;
  /** Filled only by `attach.method: 'load'`. */
  readonly replay: readonly ProviderSessionEvent[];
  /**
   * Opaque spend owner of the credential bound at launch. Set by the host
   * for API-key sessions only; never a key or a key prefix.
   */
  readonly ownerKey?: string;
  capabilities(): ProviderSessionCapabilities;
  listModels(): Promise<readonly ProviderModelInfo[]>;
  events(signal: AbortSignal): AsyncIterable<ProviderSessionEvent>;
  /**
   * Start one turn. Turns do not overlap: a call while a turn is running
   * rejects at once (use `steer` or `interrupt` instead).
   */
  prompt(input: ProviderTurnInput): Promise<ProviderTurnReceipt>;
  /** Host-only. Implementations must check immediately before native dispatch. */
  guardedPrompt?(
    input: ProviderTurnInput,
    checkBeforeDispatch: () => void,
  ): Promise<ProviderTurnReceipt>;
  effectiveRoute?():
    | {
        target: string;
        model: string;
        permission: ProviderSessionPermission;
        network: 'allow' | 'deny';
      }
    | undefined;
  compact?(hooks?: {
    admitted(turnId: string): void;
    usage(turnId: string, usage: ProviderUsage): Promise<void>;
  }): Promise<void>;
  steer?(
    input: ProviderTurnInput,
    expectedTurnId: string,
    onAccepted?: () => void,
  ): Promise<ProviderTurnReceipt>;
  /** Ends the turn and keeps the process. */
  interrupt(turnId: string): Promise<boolean>;
  setModel(model: string): Promise<AppliedSettings>;
  setEffort(effort: string | undefined): Promise<AppliedSettings>;
  setPermission(
    permission: ProviderSessionPolicy['permission'],
  ): Promise<AppliedSettings>;
  getPermission?(): ProviderSessionPolicy['permission'] | undefined;
  isTurnRunning(): boolean;
  getPid(): number | undefined;
  getAvailableCommands?(): readonly ProviderAvailableCommand[] | undefined;
  onCommandsUpdated?(
    listener: (commands: readonly ProviderAvailableCommand[]) => void,
  ): () => void;
  prepareSlashTurn?(
    input: ProviderTurnInput,
    signal: AbortSignal,
  ): Promise<PreparedProviderSlashTurn | undefined>;
  close(options?: { readonly idle?: boolean }): Promise<void>;
}

export interface ProviderSessionRuntime {
  /** Rejects only before a session exists; later failures are events. */
  open(
    request: ProviderSessionOpenRequest,
    signal?: AbortSignal,
  ): Promise<ProviderSession>;
}
