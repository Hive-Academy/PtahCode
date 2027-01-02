import { CONNECTION_DISPLAY_NAMES } from '@ptah-extension/shared';
/**
 * createAcpSession — one long-lived ACP agent process and its session. This
 * is the only stateful unit of the ACP runtime; everything vendor-specific
 * comes from the {@link AcpVendorProfile}. What the agent shows is emitted as
 * `ProviderSessionEvent`s; a consumer (a lane handle, later the chat) projects
 * them.
 *
 * Lifecycle:
 * - The process is spawned synchronously when the session is created, through
 *   `IProcessSpawner` with the complete environment built from `baseEnv` and
 *   the profile's spawn env.
 * - `start()` runs the handshake: `connectAcp` → `initialize` (protocol
 *   tolerance per D8) → API-key authentication → `session/resume|load|new`
 *   (CLI sign-in on challenge) → `session/set_config_option` and
 *   `session/set_mode`. Each handshake phase has its own deadline
 *   ({@link ACP_HANDSHAKE_TIMEOUTS_MS}).
 * - `prompt(input)` is one `session/prompt` (text, or ACP content blocks),
 *   optionally bounded by `options.promptTimeoutMs` (lanes).
 * - Instructions (`options.instructions`) reach a new session once: through
 *   the profile's `instructionsMeta` on `session/new` when the agent
 *   advertised a system-prompt hook, else as a delimited block in front of
 *   the first prompt. A restored (resumed or loaded) session gets them again
 *   only when the profile sets `instructionsOnRestore: 'meta'` (the same hook
 *   on `session/resume` / `session/load`); the prompt prefix never repeats.
 * - `interrupt()` sends `session/cancel`; with the profile's `await-reply`
 *   cancel behaviour the agent answers the prompt and the process stays for
 *   the next prompt.
 * - Aborting `signal` = `session/cancel` (when a prompt is in flight), then up
 *   to {@link ACP_CANCEL_GRACE_MS} for the agent to answer or exit, then kill.
 *   The session is never closed, so it stays resumable by id.
 *
 * Process generations: every spawned agent process is one generation. Its
 * callbacks carry their generation, and anything a dead generation still
 * delivers (a late update, reply or request) is dropped. With
 * `respawnOnPrompt` the next prompt after a crash spawns a new generation and
 * re-attaches to the same session (failing with `resume-failed` when that is
 * impossible).
 *
 * `start` and `prompt` never reject for an agent failure; a failure becomes
 * one `error` event.
 */
import { randomUUID } from 'node:crypto';
import type {
  AgentCapabilities,
  ContentBlock,
  InitializeResponse,
  McpServer,
  RequestPermissionRequest,
  RequestPermissionResponse,
} from '@agentclientprotocol/sdk';
import type { IProcessSpawner } from '@ptah-extension/platform-core';
import type { EffortSupport, LanePermissionMode } from '@ptah-extension/shared';
import type {
  ProviderAvailableCommand,
  ProviderApprovalSink,
  ProviderBackgroundTask,
  ProviderSessionErrorCode,
  ProviderSessionEvent,
  ProviderSessionEventBody,
  ProviderSessionLogger,
  ProviderUsage,
} from '@ptah-extension/provider-session-contracts';
import {
  requestAcpApproval,
  toProviderApprovalRequest,
} from './acp-approval-adapter';
import {
  cancelledResponse,
  decideAcpPermission,
} from './acp-permission-policy';
import { EXIT_DRAIN_GRACE_MS, spawnAcpProcess } from './acp-process-transport';
import type {
  AcpCommandPreparer,
  AcpProcessExit,
  AcpProcessTransport,
  AcpTransportFactory,
} from './acp-process-transport';
import {
  ACP_REQUESTED_PROTOCOL_VERSION,
  advertisedAuthMethods,
  checkInitializeReply,
} from './acp-protocol-negotiation';
import { createAcpReplayCollector } from './acp-replay-collector';
import type { AcpReplayCollector } from './acp-replay-collector';
import {
  AcpUnavailableError,
  acpMethodNotFound,
  connectAcp,
} from './acp-sdk-loader';
import type { AcpClientHandlers, AcpConnectionApi } from './acp-sdk-loader';
import {
  acpPromptUsageSchema,
  acpUsageUpdateSchema,
  advertisedValuesOf,
  describeExit,
  errorText,
  isRecord,
  isReplayedUpdate,
  mergeAcpMeta,
  modelEntriesOf,
  readAuthoritativeConfigOptions,
  readAcpStandardUsage,
  readAcpUsageFields,
  readConfigOptions,
  readCurrentModelId,
  readJsonRpcError,
  readModeIds,
  readModels,
} from './acp-session-helpers';
import type { AcpModelEntryShape } from './acp-session-helpers';
import { buildAcpSpawnEnv } from './acp-spawn-env';
import {
  captureKimiWireCursor,
  KIMI_WIRE_SETTLE_MS,
  readKimiNativeTurnUsage,
} from './kimi-native-turn-usage';
import {
  createAcpSessionUpdateMapper,
  mapStopReason,
} from './acp-session-update-mapper';
import { readAcpErrorDetail } from './acp-vendor-profile';
import type {
  AcpRequestFailure,
  AcpRequestMethod,
  AcpSessionConfigEntry,
  AcpSessionOptions,
  AcpVendorProfile,
} from './acp-vendor-profile';

/** The two handshake phases; each one gets its own deadline. */
export type AcpHandshakePhase = 'initialize' | 'session';

/**
 * Per-phase handshake deadlines; a phase that overruns its own fails the turn.
 * `initialize` covers the child's start and the `initialize` reply. `session`
 * covers `session/new` (or a resume) and the config writes. That phase is the
 * slow one: the agent connects its MCP servers there, Ptah's own included, so
 * a busy host or a loaded machine stretches it. One fixed 30 s budget for both
 * failed grok lanes under load (TASK_2026_882_01ef).
 */
export const ACP_HANDSHAKE_TIMEOUTS_MS: Readonly<
  Record<AcpHandshakePhase, number>
> = { initialize: 45_000, session: 90_000 };

const HANDSHAKE_PHASE_LABEL: Readonly<Record<AcpHandshakePhase, string>> = {
  initialize: 'initialize',
  session: 'session setup',
};

/**
 * After `session/cancel`, how long the agent gets to stop its tools and answer
 * the prompt (or exit) before the tree-kill.
 */
export const ACP_CANCEL_GRACE_MS = 1_500;
/**
 * How long writing `session/cancel` may take. The SDK queues the notification
 * behind any pending write (a large prompt into a child that stopped reading
 * stdin), so the write itself is bounded; past this the agent is stopped.
 */
export const ACP_CANCEL_WRITE_TIMEOUT_MS = 1_500;
/**
 * After an interrupt's `session/cancel`, how long an `await-reply` agent gets
 * to answer the cancelled prompt before it is stopped (and the session is
 * broken). Longer than the abort grace: the process is meant to survive.
 */
export const ACP_INTERRUPT_REPLY_TIMEOUT_MS = 10_000;

/** The JSON-RPC code ACP defines for "authentication required". */
export const ACP_AUTH_REQUIRED_CODE = -32000;

/** The client identity sent on `initialize` (the ACP client revision, not the Ptah release). */
const ACP_CLIENT_INFO = { name: 'ptah', title: 'Ptah', version: '1' } as const;

/** Distinct unknown extension methods named in an `info`; later ones stay silent. */
const MAX_REPORTED_EXTENSION_METHODS = 32;

/** Title used when a refused permission request carried none. */
const FALLBACK_REFUSED_TITLE = 'a tool call';

/** A JSON-RPC error from a failed `session/prompt`. */
export interface AcpPromptError {
  readonly code: number;
  readonly message: string;
  /** Untrusted wire data. Omitted if absent or over the observer size limit. */
  readonly data?: unknown;
}

export type AcpPromptErrorObserver = (error: AcpPromptError) => void;

export interface AcpSessionConfig {
  readonly profile: AcpVendorProfile;
  readonly options: AcpSessionOptions;
  /** The binary to run: the resolved path from detection, or a bare name. */
  readonly command: string;
  /**
   * The environment the agent starts from (a lane: the host environment plus
   * its clean-output variables). The profile's spawn env is applied to it.
   */
  readonly baseEnv: Readonly<Record<string, string | undefined>>;
  /** Creates the child (off-thread in the hosts, TASK_2026_367). */
  readonly spawner?: IProcessSpawner;
  /** The caller's command-line policy (Windows `.cmd` resolution, length limit). */
  readonly prepareCommand?: AcpCommandPreparer;
  /** Defaults to {@link spawnAcpProcess}; specs pass an in-memory transport. */
  readonly transportFactory?: AcpTransportFactory;
  /** Receives the raw failure detail that user-facing events summarise. */
  readonly logger?: ProviderSessionLogger;
  /** Aborting ends the session (cancel grace, then kill). */
  readonly signal: AbortSignal;
  /** Every event, in order. Called synchronously; must not throw. */
  readonly onEvent: (event: ProviderSessionEvent) => void;
  /** Optional synchronous observer of structured prompt failures. */
  readonly onPromptError?: AcpPromptErrorObserver;
  /**
   * Runs synchronously right before the prompt of each turn leaves (a steer
   * message of a running turn is not a turn), after the awaits of the turn (respawn, mode switch, Kimi wire cursor). A throw sends
   * nothing and rejects {@link AcpSession.prompt} with that same error; the
   * turn ends `interrupted` and the instructions it owed stay owed.
   */
  readonly beforePrompt?: () => void;
  /** The native session id, once `session/new` (or a resume) settled it. */
  readonly onSessionResolved?: (sessionId: string) => void;
  /**
   * Where permission requests are asked (the chat's approval UI). Omit for
   * the headless lane policy (`decideAcpPermission` over `autoApprove`).
   */
  readonly approvals?: ProviderApprovalSink;
  /**
   * Respawn the agent and re-attach on the next prompt after its process
   * ended (chat). Lanes leave it off: a dead lane is resumed by id instead.
   */
  readonly respawnOnPrompt?: boolean;
  /** Require a successful, confirmed mode selection before sending any prompt. */
  readonly requireConfirmedMode?: boolean;
  /** Validate requested model IDs against the active session's catalogue. */
  readonly requireAdvertisedModel?: boolean;
  /**
   * How long a completed Kimi turn waits for its native wire log to settle
   * (defaults to {@link KIMI_WIRE_SETTLE_MS}; specs shorten it).
   */
  readonly kimiWireSettleMs?: number;
}

/** What `start()` settled to; on `ok: false` the error event is already out. */
export type AcpSessionStart =
  | { readonly ok: true; readonly restoredContext: boolean }
  | { readonly ok: false; readonly reason?: 'mode-unconfirmed' };

/** One ACP agent session. */
export interface AcpSession {
  /** Handshake and session setup. Never rejects; stops the agent on failure. */
  start(): Promise<AcpSessionStart>;
  /**
   * One `session/prompt`: a text, or ACP content blocks (the caller checked
   * the agent's prompt capabilities). Resolves with the lane exit code (0 or
   * 1); an agent failure is an `error` event, never a rejection. Prompts do
   * not overlap: a call while an earlier prompt has not settled rejects at
   * once and sends nothing; a throw of `beforePrompt` rejects it with that
   * error. The turn id is allocated synchronously, so
   * {@link getTurnId} names it as soon as this returns.
   */
  prompt(input: string | readonly ContentBlock[]): Promise<number>;
  /** Prepare the chat mode and return a guarded synchronous submission. */
  prepareSlashMode(
    signal: AbortSignal,
  ): Promise<(input: readonly ContentBlock[]) => void>;
  /** The running turn's id (the `turnId` its events carry), else undefined. */
  getTurnId(): string | undefined;
  canSteer(): boolean;
  steer(
    input: readonly ContentBlock[],
    expectedTurnId: string,
    /** Emitted after the dispatch. An earlier refusal throws {@link AcpSteerNotSentError}. */
    boundary: Extract<ProviderSessionEventBody, { type: 'steerInjected' }>,
  ): void;
  /**
   * Cancel the running turn. Resolves true when the turn ended and the agent
   * process is still running (the session takes the next prompt); false when
   * no turn was running or the agent had to be stopped.
   */
  interrupt(): Promise<boolean>;
  /** Whether {@link interrupt} keeps the process (profile `await-reply`, session set up). */
  supportsInterrupt(): boolean;
  /** Switch the session mode (`session/set_mode`, else a `mode` config option). */
  setMode(mode: string): Promise<boolean>;
  /** Last confirmed mode on the live process, or null before one is known. */
  readonly currentModeId: string | null;
  /**
   * Record the permission the session now runs under (the chat changed it).
   * It selects the profile's per-turn start mode and approval titles; the
   * mode itself is switched with {@link setMode}.
   */
  trackPermission(permission: LanePermissionMode | undefined): void;
  /** Switch the model (a `model` config option; ACP has no `session/set_model`). */
  setModel(model: string): Promise<boolean>;
  /** Model confirmed by a successful write, subject to later reports in strict sessions. */
  confirmedModel(): string | null;
  /**
   * Apply a reasoning effort through the profile's non-model config entries
   * (hint semantics: an unadvertised or refused value is an `info`). Resolves
   * whether every entry was applied; `undefined` applies nothing.
   */
  setEffort(effort: string | undefined): Promise<boolean>;
  /** What the current process advertised on `initialize` (absent before it answered). */
  getAgentCapabilities(): AgentCapabilities | undefined;
  /** The session's mode ids: `modes.availableModes`, else a `mode` config option's values. */
  getModes(): readonly string[];
  /**
   * The session's models: `models.availableModels` of the session reply,
   * else the values of the `model` config option. `isDefault` marks the
   * current one.
   */
  getModels(): readonly AcpModelEntry[];
  /** Current model, effort and effort choices reported by the agent. */
  getReportedState(): {
    model: string | null;
    effort: string | null;
    efforts: EffortSupport;
  };
  /**
   * The latest `available_commands_update` of this session, in the agent's
   * order (empty until one arrives). Each update replaces the whole list.
   */
  getAvailableCommands(): readonly AcpAvailableCommand[];
  /** Pathless chat list, undefined until the first update. */
  getAvailableCommandsSnapshot():
    readonly ProviderAvailableCommand[] | undefined;
  getCommandsVersion(): number;
  hasPendingInstructions(): boolean;
  onCommandsUpdated(
    listener: (commands: readonly ProviderAvailableCommand[]) => void,
  ): () => void;
  /** Resolves when the current agent process ends. Never rejects. */
  readonly exited: Promise<AcpProcessExit>;
  readonly stopped: Promise<void>;
  /**
   * Resolves with the current agent process's pid once it is spawned, or
   * `undefined` when it never started or already ended. Never rejects.
   */
  readonly spawned: Promise<number | undefined>;
  /**
   * The connection closed or the process exited, or the process is being
   * stopped (the prompt watchdog fired, a kill was started): it takes no
   * further prompt.
   */
  isClosed(): boolean;
  /** Session set up and config applied: it can take prompts. */
  isSetupComplete(): boolean;
  isTurnRunning(): boolean;
  getSessionId(): string | undefined;
  /** Whether the session attached at least one MCP server. */
  attachedMcpServers(): boolean;
  /** The agent's pid while it is alive. */
  getPid(): number | undefined;
  /** Increments each time the agent process is respawned; starts at 1. */
  getProcessGeneration(): number;
  /** History replayed by `session/load`, flagged `replayed` (empty otherwise). */
  getReplay(): readonly ProviderSessionEvent[];
}

/** One model the session offers (see {@link AcpSession.getModels}). */
export type AcpModelEntry = AcpModelEntryShape;

/** One slash command an agent advertised (`available_commands_update`). */
export interface AcpAvailableCommand {
  readonly name: string;
  readonly description?: string;
  /** `_meta.path` when the agent sent one (Grok skills end in `SKILL.md`). */
  readonly path?: string;
}

/**
 * The command list of an `available_commands_update`, read defensively:
 * an entry without a string name is skipped; `undefined` when the update
 * carries no list at all.
 */
export function readAvailableCommands(
  update: unknown,
): AcpAvailableCommand[] | undefined {
  if (
    !isRecord(update) ||
    update['sessionUpdate'] !== 'available_commands_update'
  )
    return undefined;
  const list = update['availableCommands'];
  if (!Array.isArray(list)) return undefined;
  const commands: AcpAvailableCommand[] = [];
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    const name = entry['name'];
    if (typeof name !== 'string' || !name) continue;
    const description = entry['description'];
    const meta = entry['_meta'];
    const path = isRecord(meta) ? meta['path'] : undefined;
    commands.push({
      name,
      ...(typeof description === 'string' && description
        ? { description }
        : {}),
      ...(typeof path === 'string' && path ? { path } : {}),
    });
  }
  return commands;
}

/**
 * The delimited block that carries a session's instructions in front of its
 * first prompt, for an agent without a system-prompt hook.
 */
export function acpInstructionsPrefix(instructions: string): string {
  return `<ptah-session-instructions>\n${instructions}\n</ptah-session-instructions>`;
}

const ACP_PROMPT_ERROR_DATA_LIMIT = 8 * 1024;
const ACP_PROMPT_ERROR_MESSAGE_LIMIT = 1024;

function promptErrorForObserver(error: AcpPromptError): AcpPromptError {
  const { code, data } = error;
  const message = error.message.slice(0, ACP_PROMPT_ERROR_MESSAGE_LIMIT);
  if (data !== undefined) {
    try {
      const json = JSON.stringify(data);
      if (
        json !== undefined &&
        Buffer.byteLength(json) <= ACP_PROMPT_ERROR_DATA_LIMIT
      ) {
        return { code, message, data };
      }
    } catch {
      // An unrepresentable payload cannot be forwarded as bounded JSON.
    }
  }
  return { code, message };
}

/** A steer that was refused before its prompt was dispatched: safe to send again. */
export class AcpSteerNotSentError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'AcpSteerNotSentError';
  }
}

/** A turn failure whose message is already user-facing. */
class AcpTurnFailure extends Error {
  constructor(
    message: string,
    readonly code: ProviderSessionErrorCode = 'request-failed',
    readonly rpcCode?: number,
    /** The message came from the profile's `describeError`. */
    readonly described = false,
    readonly usage?: ProviderUsage,
  ) {
    super(message);
    this.name = 'AcpTurnFailure';
  }
}

class AcpModeUnconfirmed extends AcpTurnFailure {
  constructor(name: string) {
    super(`${name} did not confirm the required ACP mode`);
  }
}

const HANDSHAKE_TIMED_OUT = Symbol('acp-handshake-timed-out');
/** After an ACK, leave time for the agent to report the resulting config. */
const MODEL_CONFIRMATION_WINDOW_MS = 2_000;

interface ModelWrite {
  readonly configId: string;
  /** Undefined until the request has been accepted. */
  acceptUpdatesUntil?: number;
  model: string | null;
  reportedModel?: string;
}

const activeConfigValue = (
  option: Record<string, unknown> | undefined,
): string | null => {
  const value = option?.['currentValue'];
  return typeof value === 'string' && value.trim() ? value : null;
};

const modeIdFrom = (state: unknown): string | null => {
  const id = isRecord(state) ? state['currentModeId'] : undefined;
  return typeof id === 'string' && id.trim() ? id : null;
};

/** One spawned agent process and its connection. */
interface Generation {
  readonly number: number;
  readonly transport: AcpProcessTransport;
  connection?: AcpConnectionApi;
  init?: InitializeResponse;
  mode?: { readonly id: string | null };
  requiredModeId?: string;
  modelWrite?: ModelWrite;
  /** ACP notifications have no request ID, so only control replies can disambiguate. */
  modelUpdatesAmbiguous?: boolean;
  closed: boolean;
  exit?: AcpProcessExit;
  killRequested: boolean;
  /**
   * The process is being stopped (the watchdog fired, or a kill was asked):
   * it takes no further prompt, even before it actually exits.
   */
  retired: boolean;
  /** Aborted when this generation's process ends (pending approvals give up). */
  readonly gone: AbortController;
}

/** Spawn the profile's agent and return its session at once. */
export function createAcpSession(config: AcpSessionConfig): AcpSession {
  const { profile, options, logger, signal } = config;
  const apiSession = options.credentialKind === 'api-key';
  const key = apiSession
    ? options.apiKeyEnv?.['GEMINI_API_KEY']?.trim()
    : undefined;
  const redact = (text: string): string =>
    key ? text.replaceAll(key, '[redacted]') : text;
  /**
   * Error data with the key removed. Rate-limit status and reset fields stay
   * readable; data that cannot round-trip through JSON is dropped.
   */
  const redactData = (data: unknown): unknown => {
    if (data === undefined || !key) return data;
    try {
      const json = JSON.stringify(data);
      return json === undefined ? undefined : JSON.parse(redact(json));
    } catch {
      // degradation-audit: reported - The RPC error retains its code and redacted message. Unsafe nested data may contain the key.
      return undefined;
    }
  };
  let keyRejected = false;
  const name = profile.displayName;
  const logContext = { vendor: profile.vendor };
  const logMcpRequest = (
    method: string,
    servers: readonly McpServer[],
    session?: string,
  ): void => {
    logger?.info('[AcpSessionHandle] session MCP servers', {
      ...logContext,
      method,
      agentId: options.agentId,
      sessionId: session,
      // Name and transport only: a stdio server's env and args, and an HTTP
      // server's url and headers, can carry credentials (PR #1450 review).
      // The configuration sent to the agent is not changed.
      mcpServers: servers.map((server) => ({
        name: server.name,
        transport: 'type' in server ? server.type : 'stdio',
      })),
    });
  };

  const isAntigravityChat =
    profile.vendor === 'antigravity' && options.consumer === 'chat';

  /** Also keeps which open calls type desktop text: masking only, never a grant. */
  const mapper = createAcpSessionUpdateMapper({
    extractExitCode: (rawOutput) => profile.extractExitCode?.(rawOutput),
    classifyAntigravityTaskTool: isAntigravityChat,
  });

  /** A separate mapper for history, so the replay never touches live tool state. */
  const replayMapper = createAcpSessionUpdateMapper({
    extractExitCode: (rawOutput) => profile.extractExitCode?.(rawOutput),
    classifyAntigravityTaskTool: isAntigravityChat,
  });

  let sessionId: string | undefined;
  /** The id being resumed or loaded, so its updates pass the session filter. */
  let attachingSessionId: string | undefined;
  /** Set while `session/load` replays history into it. */
  let replayCollector: AcpReplayCollector | undefined;
  let replay: readonly ProviderSessionEvent[] = [];
  let replayCaptured = false;
  /** Session set up and config applied: the session can take further prompts. */
  let setupComplete = false;
  let sentMcpServers = false;
  let advertisedConfig: readonly Record<string, unknown>[] = [];
  let advertisedModes: readonly string[] = [];
  /** `models` of the session reply (`session/new|resume|load`), read defensively. */
  let advertisedModels: readonly AcpModelEntry[] = [];
  let reportedModelId: string | null = null;
  /** Latest `available_commands_update` list (session state, not history). */
  let chatCommandsSnapshot: readonly ProviderAvailableCommand[] | undefined;
  let commandsVersion = 0;
  const commandsListeners = new Set<
    (commands: readonly ProviderAvailableCommand[]) => void
  >();
  let availableCommands: readonly AcpAvailableCommand[] = [];
  /**
   * Instructions still owed to a new session that took none on `session/new`:
   * sent in front of its first prompt, then cleared.
   */
  let pendingInstructions: string | undefined;
  /** The effort `setEffort` last applied; a respawn reapplies it. */
  let acknowledgedEffort: { readonly value: string | undefined } | undefined;
  /** The last model and mode the agent acknowledged after setup; a respawn reapplies them. */
  let acknowledgedModel: string | undefined;
  let acknowledgedMode: string | undefined;
  /** The permission the session runs under; the chat may change it ({@link AcpSession.trackPermission}). */
  let livePermission = options.permission;
  let handshakePhase: AcpHandshakePhase = 'initialize';
  /** Set while {@link withHandshakeTimeout} runs; re-arms its timer for a phase. */
  let enterHandshakePhase: ((phase: AcpHandshakePhase) => void) | undefined;
  let promptInFlight = false;
  interface PromptCall {
    settled: boolean;
    response?: unknown;
    error?: unknown;
    failed?: true;
    usage?: ProviderUsage;
  }
  interface SteerTurn {
    readonly target: Generation;
    readonly turnId: string;
    readonly calls: PromptCall[];
    active: number;
    ready: boolean;
    open: boolean;
    retired: boolean;
    wake: () => void;
    changed: Promise<void>;
    interrupt?: Promise<boolean>;
  }
  let steerTurn: SteerTurn | undefined;
  const canSteer = (): boolean =>
    isAntigravityChat &&
    !!gen.init &&
    profile.steersWithPrompt?.(gen.init) === true;
  const signalSteer = (state: SteerTurn): void => {
    state.wake();
    state.changed = new Promise<void>((resolve) => {
      state.wake = resolve;
    });
  };
  const sumCallUsage = (
    state: SteerTurn,
    preview?: ProviderUsage,
  ): ProviderUsage | undefined => {
    const usages = state.calls.flatMap((entry) =>
      entry.usage ? [entry.usage] : [],
    );
    if (preview) usages.push(preview);
    if (!usages.length) return undefined;
    const latest = usages[usages.length - 1];
    const context = [...usages]
      .reverse()
      .find(
        (usage) =>
          (!latest.model || !usage.model || usage.model === latest.model) &&
          (usage.contextTokens !== undefined ||
            usage.contextWindow !== undefined),
      );
    const optional = (
      key: 'cacheReadTokens' | 'cacheWriteTokens' | 'costUsd',
    ) => {
      const values = usages.flatMap((usage) =>
        usage[key] === undefined ? [] : [usage[key]],
      );
      return values.length ? { [key]: values.reduce((a, b) => a + b, 0) } : {};
    };
    return {
      inputTokens: usages.reduce((sum, usage) => sum + usage.inputTokens, 0),
      outputTokens: usages.reduce((sum, usage) => sum + usage.outputTokens, 0),
      ...optional('cacheReadTokens'),
      ...optional('cacheWriteTokens'),
      ...optional('costUsd'),
      ...(latest.model ? { model: latest.model } : {}),
      ...(context?.contextTokens !== undefined
        ? { contextTokens: context.contextTokens }
        : {}),
      ...(context?.contextWindow !== undefined
        ? { contextWindow: context.contextWindow }
        : {}),
    };
  };
  let promptSequence = 0;
  let currentTurnId: string | undefined;
  let eventSequence = 0;
  let approvalSequence = 0;
  const budgetRunId = options.agentId ?? randomUUID();
  /**
   * Names this runtime instance in its turn and approval ids. `budgetRunId`
   * is the chat session id, stable across processes, and the prompt and
   * approval counters restart with every runtime: without it a process opened
   * after an app restart, an idle close or a history read reused the ids of
   * turns the renderer already shows, and the reply merged into (or replaced)
   * an old message instead of rendering (live test 2026-11-21, bug 5).
   */
  const runtimeInstance = randomUUID().slice(0, 8);
  /** Title of the first request the policy refused during the current prompt. */
  let refusedThisTurn: string | undefined;
  /** The running turn was cancelled by {@link interrupt} or the watchdog. */
  let turnCancelledByPtah = false;
  /** Settles when the current prompt has its answer; never rejects. */
  let promptSettled: Promise<number> | undefined;
  /** Aborted by {@link interrupt} or the watchdog: the turn's pending approvals answer `cancelled`. */
  let turnApprovals: AbortController | undefined;
  /**
   * Set while a completed Kimi turn waits for its usage in the native wire
   * log: `session/prompt` has answered, so {@link interrupt} only ends this
   * wait instead of cancelling or killing the finished turn.
   */
  let turnUsageWait: AbortController | undefined;
  /** Approvals waiting on the sink, so an interrupt can let them answer before `session/cancel`. */
  const pendingApprovals = new Set<Promise<unknown>>();
  const reportedExtensionMethods = new Set<string>();
  let reportedMalformedUsage = false;

  const ANTIGRAVITY_REPLY_UNSETTLED_MS = 30_000;
  const ANTIGRAVITY_INACTIVITY_MS = 15 * 60 * 1000;
  const ANTIGRAVITY_ACTIVITY_UPDATES: ReadonlySet<string> = new Set([
    'agent_message_chunk',
    'agent_thought_chunk',
    'tool_call',
    'tool_call_update',
    'plan',
    'usage_update',
  ]);
  const ANTIGRAVITY_FOREGROUND_UPDATES: ReadonlySet<string> = new Set([
    'agent_message_chunk',
    'agent_thought_chunk',
    'plan',
    // agy reports the usage of a model step before the tools of that step.
    'tool_call',
  ]);

  interface AntigravityTurnMonitor {
    readonly target: Generation;
    readonly turnId: string;
    active: boolean;
    replyClosedByUsage: boolean;
    /** The agent sent something in this turn, so a usage update can close it. */
    sawOutput: boolean;
    lastBgKey: string;
    activeStallReason: 'reply-unsettled' | 'inactive' | undefined;
    lastActivityAt: number;
    inactivityTimer: ReturnType<typeof setTimeout> | undefined;
    unsettledTimer: ReturnType<typeof setTimeout> | undefined;
    readonly openTools: Map<
      string,
      {
        readonly title: string;
        readonly kind?: string;
        readonly isTaskTool?: boolean;
        tile?: ProviderBackgroundTask;
      }
    >;
  }

  let turnMonitor: AntigravityTurnMonitor | undefined;

  const buildBackgroundTask = (
    toolId: string,
    title: string,
    input: Record<string, unknown> | undefined,
    presentation:
      | { readonly toolName: string; readonly input?: Record<string, unknown> }
      | undefined,
  ): ProviderBackgroundTask => {
    const command =
      typeof input?.['command'] === 'string'
        ? input['command']
        : typeof input?.['CommandLine'] === 'string'
          ? input['CommandLine']
          : typeof presentation?.input?.['command'] === 'string'
            ? presentation.input['command']
            : undefined;
    const summary =
      typeof input?.['toolSummary'] === 'string' && input['toolSummary'].trim()
        ? input['toolSummary'].trim()
        : typeof input?.['description'] === 'string' &&
            input['description'].trim()
          ? input['description'].trim()
          : title || command || 'Shell command';
    return {
      taskId: toolId,
      taskType: 'local_bash',
      description: summary,
      ...(command !== undefined ? { command } : {}),
    };
  };

  const clearMonitorTimers = (monitor: AntigravityTurnMonitor): void => {
    clearTimeout(monitor.inactivityTimer);
    monitor.inactivityTimer = undefined;
    clearTimeout(monitor.unsettledTimer);
    monitor.unsettledTimer = undefined;
  };

  const clearStallNotice = (monitor: AntigravityTurnMonitor): void => {
    if (monitor.activeStallReason === undefined) return;
    monitor.activeStallReason = undefined;
    emit({ type: 'turnStalled', active: false });
  };

  const syncBackgroundActivity = (monitor: AntigravityTurnMonitor): void => {
    const tasks = Array.from(monitor.openTools.values()).flatMap((entry) =>
      entry.tile ? [entry.tile] : [],
    );
    const active = monitor.replyClosedByUsage && monitor.openTools.size > 0;
    const key = `${active ? 1 : 0}:${JSON.stringify(tasks)}`;
    if (key === monitor.lastBgKey) return;
    monitor.lastBgKey = key;
    emit({ type: 'backgroundActivity', active, tasks });
  };

  const refreshMonitorTimers = (monitor: AntigravityTurnMonitor): void => {
    clearMonitorTimers(monitor);
    if (
      !monitor.active ||
      monitor.target !== gen ||
      !promptInFlight ||
      currentTurnId !== monitor.turnId
    ) {
      return;
    }
    if (monitor.openTools.size > 0 || pendingApprovals.size > 0) return;
    monitor.lastActivityAt = Date.now();
    monitor.inactivityTimer = setTimeout(() => {
      if (
        !monitor.active ||
        monitor.target !== gen ||
        !promptInFlight ||
        currentTurnId !== monitor.turnId ||
        monitor.openTools.size > 0 ||
        pendingApprovals.size > 0
      ) {
        return;
      }
      monitor.activeStallReason = 'inactive';
      emit({
        type: 'turnStalled',
        active: true,
        reason: 'inactive',
        silentMs: Math.max(
          ANTIGRAVITY_INACTIVITY_MS,
          Date.now() - monitor.lastActivityAt,
        ),
      });
    }, ANTIGRAVITY_INACTIVITY_MS);
    monitor.inactivityTimer.unref?.();
    if (monitor.replyClosedByUsage) {
      monitor.unsettledTimer = setTimeout(() => {
        if (
          !monitor.active ||
          monitor.target !== gen ||
          !promptInFlight ||
          currentTurnId !== monitor.turnId ||
          !monitor.replyClosedByUsage ||
          monitor.openTools.size > 0 ||
          pendingApprovals.size > 0
        ) {
          return;
        }
        monitor.activeStallReason = 'reply-unsettled';
        emit({
          type: 'turnStalled',
          active: true,
          reason: 'reply-unsettled',
          silentMs: Math.max(
            ANTIGRAVITY_REPLY_UNSETTLED_MS,
            Date.now() - monitor.lastActivityAt,
          ),
        });
      }, ANTIGRAVITY_REPLY_UNSETTLED_MS);
      monitor.unsettledTimer.unref?.();
    }
  };

  const startTurnMonitor = (
    target: Generation,
    turnId: string,
  ): AntigravityTurnMonitor | undefined => {
    if (!isAntigravityChat) return undefined;
    const monitor: AntigravityTurnMonitor = {
      target,
      turnId,
      active: true,
      replyClosedByUsage: false,
      sawOutput: false,
      lastBgKey: '0:[]',
      activeStallReason: undefined,
      lastActivityAt: Date.now(),
      inactivityTimer: undefined,
      unsettledTimer: undefined,
      openTools: new Map(),
    };
    turnMonitor = monitor;
    refreshMonitorTimers(monitor);
    return monitor;
  };

  const disposeTurnMonitor = (emitCleanup: boolean): void => {
    const monitor = turnMonitor;
    if (!monitor) return;
    monitor.active = false;
    clearMonitorTimers(monitor);
    monitor.openTools.clear();
    monitor.replyClosedByUsage = false;
    if (emitCleanup) {
      clearStallNotice(monitor);
      syncBackgroundActivity(monitor);
    }
    turnMonitor = undefined;
  };

  /** The current process generation; replaced only by a respawn. */
  let gen!: Generation;

  const emit = (body: ProviderSessionEventBody): void => {
    config.onEvent({
      contextId: budgetRunId,
      processGeneration: gen.number,
      sequence: ++eventSequence,
      ...(sessionId ? { sessionId } : {}),
      ...(currentTurnId && body.type !== 'sessionUsage'
        ? { turnId: currentTurnId }
        : {}),
      ...body,
    });
  };
  const emitError = (
    message: string,
    code: ProviderSessionErrorCode = 'turn-failed',
  ): void => {
    emit({ type: 'error', error: { code, message } });
  };
  const emitInfo = (message: string, notice?: 'permission-refused'): void => {
    emit({ type: 'info', message, ...(notice ? { notice } : {}) });
  };

  /** Kill a generation's child once, unless it already exited (an exited pid may be reused). */
  const stopProcess = (target: Generation = gen): void => {
    target.retired = true;
    if (target.exit || target.killRequested) return;
    target.killRequested = true;
    target.transport.kill();
  };

  /** The generation can take work: its connection is open and no stop was started. */
  const isLive = (target: Generation): boolean =>
    !target.closed && !target.retired;

  const noteConfigMode = (
    target: Generation,
    updated: readonly Record<string, unknown>[],
  ): void => {
    const option = updated.find(
      (item) => item['id'] === 'mode' || item['category'] === 'mode',
    );
    if (option) target.mode = { id: activeConfigValue(option) };
  };

  const modelFromConfig = (
    updated: readonly Record<string, unknown>[],
    configId: string,
  ): string | null =>
    activeConfigValue(
      updated.find(
        (item) => item['id'] === configId || item['category'] === 'model',
      ),
    );

  const noteModelUpdate = (
    target: Generation,
    updated: readonly Record<string, unknown>[],
    source: 'notification' | 'config-reply',
  ): void => {
    const write = target.modelWrite;
    if (!write) return;
    if (write.model !== null) {
      if (config.requireAdvertisedModel) {
        const reported = modelFromConfig(updated, write.configId);
        if (reported !== null) write.reportedModel = reported;
      }
      return;
    }
    // A reply to another config write cannot establish the model write's receipt.
    if (source === 'config-reply' || target.modelUpdatesAmbiguous) return;
    if (
      write.acceptUpdatesUntil !== undefined &&
      Date.now() > write.acceptUpdatesUntil
    )
      return;
    write.model = modelFromConfig(updated, write.configId);
  };

  const dropStale = (target: Generation, what: string): boolean => {
    if (target === gen) return false;
    logger?.debug(
      '[AcpSessionHandle] dropped a late message from an ended agent process',
      {
        ...logContext,
        what,
        generation: target.number,
        current: gen.number,
      },
    );
    return true;
  };

  const isOwnSession = (id: unknown): boolean => {
    const expected = sessionId ?? attachingSessionId;
    return expected === undefined || id === expected;
  };

  const answerPermission = async (
    target: Generation,
    request: RequestPermissionRequest,
  ): Promise<RequestPermissionResponse> => {
    if (
      signal.aborted ||
      target.closed ||
      target.retired ||
      turnCancelledByPtah
    ) {
      return cancelledResponse();
    }
    const permission = mapper.observePermission(request);
    for (const body of permission.events) emit(body);
    if (!config.approvals) {
      const decision = decideAcpPermission(request, {
        autoApprove: options.autoApprove,
        grant: profile.grantsWithoutAutoApprove
          ? (asked) =>
              profile.grantsWithoutAutoApprove?.(asked, options) === true
          : undefined,
        mode: options.permission,
      });
      if (decision.info) {
        emitInfo(
          decision.info,
          decision.refused ? 'permission-refused' : undefined,
        );
      }
      if (decision.refused && promptInFlight && !refusedThisTurn) {
        refusedThisTurn = decision.toolTitle ?? FALLBACK_REFUSED_TITLE;
      }
      return decision.response;
    }
    if (livePermission === 'yolo') {
      if (signal.aborted || !isLive(target) || turnApprovals?.signal.aborted) {
        return cancelledResponse();
      }
      const toolCall = isRecord(request) ? request.toolCall : undefined;
      const kind = isRecord(toolCall) ? toolCall['kind'] : undefined;
      // Antigravity can omit kind on mode switches. Ask when the kind is absent.
      if (
        typeof kind === 'string' &&
        kind.length > 0 &&
        kind !== 'switch_mode'
      ) {
        const decision = decideAcpPermission(request, {
          autoApprove: true,
          mode: livePermission,
        });
        if (!decision.refused) {
          if (
            turnMonitor?.active &&
            turnMonitor.target === target &&
            promptInFlight &&
            currentTurnId === turnMonitor.turnId
          ) {
            clearStallNotice(turnMonitor);
            refreshMonitorTimers(turnMonitor);
          }
          return decision.response;
        }
      }
    }
    const neutral = toProviderApprovalRequest(
      request,
      `${sessionId ?? budgetRunId}:${runtimeInstance}:approval:${++approvalSequence}`,
      permission.identity,
    );
    const title = profile.approvalTitle?.(request, {
      ...options,
      permission: livePermission,
    });
    const approval = title ? { ...neutral, title } : neutral;
    emit({ type: 'approvalRequested', request: approval });
    const asked = new AbortController();
    const stopAsking = (): void => asked.abort();
    // Session abort, process exit, and an interrupt of the turn all cancel it.
    const turn = turnApprovals?.signal;
    signal.addEventListener('abort', stopAsking, { once: true });
    target.gone.signal.addEventListener('abort', stopAsking, { once: true });
    turn?.addEventListener('abort', stopAsking, { once: true });
    if (signal.aborted || target.gone.signal.aborted || turn?.aborted)
      asked.abort();
    const asking = requestAcpApproval(
      config.approvals,
      request,
      approval,
      asked.signal,
    );
    pendingApprovals.add(asking);
    if (
      turnMonitor?.active &&
      turnMonitor.target === target &&
      promptInFlight &&
      currentTurnId === turnMonitor.turnId
    ) {
      clearStallNotice(turnMonitor);
      clearMonitorTimers(turnMonitor);
    }
    try {
      const outcome = await asking;
      if (target === gen) {
        emit({
          type: 'approvalSettled',
          requestId: approval.requestId,
          decision: outcome.decision,
        });
        if (outcome.refused && promptInFlight && !refusedThisTurn) {
          refusedThisTurn = approval.title;
        }
      }
      return outcome.response;
    } finally {
      pendingApprovals.delete(asking);
      signal.removeEventListener('abort', stopAsking);
      target.gone.signal.removeEventListener('abort', stopAsking);
      turn?.removeEventListener('abort', stopAsking);
      if (
        turnMonitor?.active &&
        turnMonitor.target === target &&
        promptInFlight &&
        currentTurnId === turnMonitor.turnId
      ) {
        refreshMonitorTimers(turnMonitor);
      }
    }
  };

  const createHandlers = (target: Generation): AcpClientHandlers => ({
    sessionUpdate: async (notification) => {
      if (dropStale(target, 'session/update')) return;
      if (!isOwnSession(notification.sessionId)) return;
      // The command list is session state, not history: an update sent while
      // `session/load` replays is still the agent's current list.
      const commands = readAvailableCommands(notification.update);
      if (commands) {
        availableCommands = commands;
        const previous = chatCommandsSnapshot;
        if (
          previous?.length !== commands.length ||
          commands.some(
            ({ name, description }, index) =>
              name !== previous[index]?.name ||
              description !== previous[index]?.description,
          )
        ) {
          chatCommandsSnapshot = commands.map(({ name, description }) =>
            description ? { name, description } : { name },
          );
          commandsVersion++;
          for (const listener of commandsListeners)
            listener(chatCommandsSnapshot);
        }
      }
      if (replayCollector) {
        // Everything `session/load` sends before it answers is history.
        replayCollector.add(replayMapper.map(notification.update));
        return;
      }
      if (isReplayedUpdate(notification)) return;
      // A live option change (e.g. a mode added after a model switch) is what
      // later `setMode`/`setModel` calls validate against. History never
      // reaches here: replayed updates returned above.
      if (notification.update.sessionUpdate === 'config_option_update') {
        const updated = readAuthoritativeConfigOptions(notification.update);
        if (updated) {
          advertisedConfig = updated;
          noteConfigMode(target, updated);
          if (isLive(target)) noteModelUpdate(target, updated, 'notification');
        }
      }
      if (notification.update.sessionUpdate === 'current_mode_update') {
        const modeId = modeIdFrom(notification.update);
        if (modeId) target.mode = { id: modeId };
      }
      const monitor =
        turnMonitor?.active &&
        turnMonitor.target === target &&
        promptInFlight &&
        currentTurnId === turnMonitor.turnId
          ? turnMonitor
          : undefined;
      const sessionUpdateType = notification.update.sessionUpdate;
      if (
        steerTurn?.open &&
        steerTurn.target === target &&
        [
          'agent_message_chunk',
          'agent_thought_chunk',
          'tool_call',
          'tool_call_update',
          'plan',
        ].includes(sessionUpdateType)
      )
        steerTurn.ready = true;
      if (monitor && ANTIGRAVITY_FOREGROUND_UPDATES.has(sessionUpdateType)) {
        monitor.replyClosedByUsage = false;
        monitor.sawOutput = true;
      }
      const update = acpUsageUpdateSchema.safeParse(notification.update);
      if (update.success) {
        if (monitor?.sawOutput && profile.replyEndsWithUsageUpdate) {
          monitor.replyClosedByUsage = true;
        }
        const { used, size, cost, _meta } = update.data;
        const usage = readAcpUsageFields(_meta?.usage, profile.vendor);
        // ACP identifies the session only. A notification may arrive during
        // a later prompt, so the active turn ID cannot identify its owner.
        // It is therefore session evidence (context fill, running cost) and
        // never billed to a turn: a delayed update from one prompt would
        // otherwise bill the next. Kimi turns bill from the prompt response
        // or from the native wire records appended for that prompt.
        const evidence = {
          ...usage,
          contextTokens: usage.contextTokens ?? used,
          ...(cost ? { cost } : {}),
          ...(typeof size === 'number' && usage.contextWindow === undefined
            ? { contextWindow: size }
            : {}),
        };
        if (profile.vendor === 'antigravity' && options.consumer === 'chat') {
          const model = sessionModel();
          const context = {
            ...(model ? { model } : {}),
            contextTokens: used,
            ...(typeof size === 'number' ? { contextWindow: size } : {}),
          };
          const meta = _meta?.['antigravity'];
          // agy 1.6.4 sends the same disjoint counters as PromptResponse.usage.
          // Input excludes cache, output includes thoughts. Each frame replaces
          // the previous one. Never promote a session notification to turnUsage.
          const progress =
            isRecord(meta) && readAcpStandardUsage(meta['turnUsage']);
          if (progress && promptInFlight && currentTurnId) {
            emit({
              type: 'usageProgress',
              provider: name,
              turnId: currentTurnId,
              cumulative: true,
              usage: steerTurn
                ? sumCallUsage(steerTurn, { ...progress, ...context })!
                : { ...progress, ...context },
            });
          }
          emit({ type: 'sessionUsage', usage: { ...evidence, ...context } });
        } else {
          emit({ type: 'sessionUsage', usage: evidence });
        }
      }
      for (const body of mapper.map(notification.update)) {
        emit(body);
        if (!monitor) continue;
        if (body.type === 'toolStarted') {
          const isBg =
            profile.isBackgroundTool?.({
              title: body.toolName,
              kind: body.kind,
              input: body.input,
              isTaskTool: body.isTaskTool,
              presentation: body.presentation,
            }) === true;
          monitor.openTools.set(body.toolId, {
            title: body.toolName,
            kind: body.kind,
            isTaskTool: body.isTaskTool,
            ...(isBg
              ? {
                  tile: buildBackgroundTask(
                    body.toolId,
                    body.toolName,
                    body.input,
                    body.presentation,
                  ),
                }
              : {}),
          });
        } else if (body.type === 'toolUpdated') {
          const entry = monitor.openTools.get(body.toolId);
          if (entry && body.presentation) {
            const isBg =
              profile.isBackgroundTool?.({
                title: entry.title,
                kind: entry.kind,
                input: body.presentation.input,
                isTaskTool: entry.isTaskTool,
                presentation: body.presentation,
              }) === true;
            entry.tile = isBg
              ? buildBackgroundTask(
                  body.toolId,
                  entry.title,
                  body.presentation.input,
                  body.presentation,
                )
              : undefined;
          }
        } else if (body.type === 'toolCompleted') {
          monitor.openTools.delete(body.toolId);
          // The agent now reads the result, so its reply is open again.
          if (monitor.openTools.size === 0) monitor.replyClosedByUsage = false;
        }
      }
      if (monitor && ANTIGRAVITY_ACTIVITY_UPDATES.has(sessionUpdateType)) {
        clearStallNotice(monitor);
        syncBackgroundActivity(monitor);
        refreshMonitorTimers(monitor);
      }
    },
    requestPermission: async (request) => {
      if (dropStale(target, 'session/request_permission')) {
        return cancelledResponse();
      }
      // A request for another session must not be answered with this
      // session's policy, nor shown under it (PR #1445 review). During a
      // re-attach the attaching id is the expected one.
      if (!isOwnSession(request.sessionId)) {
        logger?.warn(
          '[AcpSessionHandle] cancelled a permission request for another session',
          {
            ...logContext,
            requestSessionId: request.sessionId,
            sessionId: sessionId ?? attachingSessionId,
          },
        );
        return cancelledResponse();
      }
      return answerPermission(target, request);
    },
    extNotification: async (method, params) => {
      if (dropStale(target, method)) return;
      // Per-call usage counts only for the running prompt of this session:
      // replay (`session/load`) and another session's frames are ignored.
      if (
        promptInFlight &&
        currentTurnId &&
        sessionId !== undefined &&
        params['sessionId'] === sessionId
      ) {
        const callUsage = profile.extensions?.usage?.(
          method,
          params,
          (fieldPaths) => {
            // M2: one warning per session, so a vendor shape change is visible
            // without a line per frame. Field paths only, never frame values.
            if (reportedMalformedUsage) return;
            reportedMalformedUsage = true;
            logger?.warn(
              '[AcpSessionHandle] usage notification did not parse; live usage is off',
              {
                ...logContext,
                method,
                fieldPaths: fieldPaths.slice(0, 8),
              },
            );
          },
        );
        if (callUsage) {
          const model = callUsage.model ?? sessionModel();
          emit({
            type: 'usageProgress',
            provider: name,
            turnId: currentTurnId,
            usage: model ? { ...callUsage, model } : callUsage,
          });
        }
      }
      if (profile.extensions?.notification?.(method, params, logger)) return;
      logger?.debug('[AcpSessionHandle] unsupported extension notification', {
        ...logContext,
        method,
      });
      if (
        reportedExtensionMethods.has(method) ||
        reportedExtensionMethods.size >= MAX_REPORTED_EXTENSION_METHODS
      ) {
        return;
      }
      reportedExtensionMethods.add(method);
      emitInfo(`${name} sent an unsupported notification: ${method}`);
    },
    // Without a profile hook there is no `extMethod`: the SDK answers an
    // unhandled agent request with -32601 itself.
    ...(profile.extensions?.request
      ? {
          extMethod: async (
            method: string,
            params: Record<string, unknown>,
          ) => {
            const result = dropStale(target, method)
              ? undefined
              : await profile.extensions?.request?.(method, params);
            if (result === undefined) throw await acpMethodNotFound(method);
            return result;
          },
        }
      : {}),
  });

  const onAbort = (): void => {
    if (steerTurn) {
      // The session ends, so the process must end too. An explicit Stop keeps
      // a healthy process; here the shared cancel only opens the grace.
      const { target } = steerTurn;
      const settled = promptSettled;
      void interrupt();
      void stopAfterGrace(target, ACP_CANCEL_GRACE_MS, settled);
      return;
    }
    const target = gen;
    const conn = target.connection;
    const id = sessionId;
    if (promptInFlight && conn && id && !target.closed) {
      // The grace starts once the agent can see the notification; a cancel
      // that fails or does not get written in time kills at once.
      const settled = promptSettled;
      void cancelPrompt(target, conn, id).then((sent) =>
        sent ? stopAfterGrace(target, ACP_CANCEL_GRACE_MS, settled) : undefined,
      );
      return;
    }
    stopProcess(target);
  };
  signal.addEventListener('abort', onAbort, { once: true });

  const spawnGeneration = (number: number): Generation => {
    const spawnSpec = profile.buildSpawn(options);
    /** Filled once the generation exists; stderr of an older one is dropped. */
    const owner: { generation?: Generation } = {};
    const transport = (config.transportFactory ?? spawnAcpProcess)({
      command: config.command,
      args: spawnSpec.args,
      env: buildAcpSpawnEnv(config.baseEnv, spawnSpec.env),
      needsConsole: spawnSpec.needsConsole === true,
      cwd: options.workingDirectory,
      spawner: config.spawner,
      prepareCommand: config.prepareCommand,
      logger,
      onStderrLine: (line) => {
        if (owner.generation && owner.generation !== gen) return;
        const cleaned = redact(line.trim());
        if (!cleaned) return;
        emit({ type: 'diagnostic', stream: 'stderr', line: cleaned });
      },
    });
    const next: Generation = {
      number,
      transport,
      closed: false,
      killRequested: false,
      retired: false,
      gone: new AbortController(),
    };
    owner.generation = next;
    void transport.exited.then((exit) => {
      // Exit while idle needs no output: no prompt is pending, and the next
      // message is refused (or respawns), so the caller resumes by session id.
      next.exit = exit;
      next.closed = true;
      next.gone.abort();
      if (!config.respawnOnPrompt) signal.removeEventListener('abort', onAbort);
      logger?.info('[AcpSessionHandle] agent process ended', {
        ...logContext,
        code: exit.code,
        signal: exit.signal,
        killedByPtah: next.killRequested,
        generation: number,
      });
    });
    return next;
  };

  gen = spawnGeneration(1);
  // A signal aborted before the session existed never fires 'abort' again:
  // stop the child now (PR #1444 review).
  if (signal.aborted) onAbort();

  const sendCancel = (conn: AcpConnectionApi, id: string): Promise<void> => {
    const meta = profile.cancelMeta?.(options);
    return conn.cancel({ sessionId: id, ...(meta ? { _meta: meta } : {}) });
  };

  /**
   * Send `session/cancel` within {@link ACP_CANCEL_WRITE_TIMEOUT_MS}. Resolves
   * true once it is written. On a failed, stalled or moot write (the process
   * ended first) the agent is stopped at once and it resolves false, so no
   * cancellation path waits on the write without a bound (PR #1445 review).
   * Never rejects.
   */
  const cancelPrompt = async (
    target: Generation,
    conn: AcpConnectionApi,
    id: string,
  ): Promise<boolean> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stalled = new Promise<'stalled'>((resolve) => {
      timer = setTimeout(() => resolve('stalled'), ACP_CANCEL_WRITE_TIMEOUT_MS);
    });
    try {
      const outcome = await Promise.race([
        sendCancel(conn, id).then(() => 'sent' as const),
        stalled,
        target.transport.exited.then(() => 'exited' as const),
      ]);
      if (outcome === 'sent') return true;
      logger?.warn(
        '[AcpSessionHandle] session/cancel was not written in time',
        {
          ...logContext,
          outcome,
          timeoutMs: ACP_CANCEL_WRITE_TIMEOUT_MS,
        },
      );
    } catch (error: unknown) {
      // Logged here; the agent is stopped below and the caller reads `false`
      // as "stopped".
      logger?.warn('[AcpSessionHandle] session/cancel could not be sent', {
        ...logContext,
        error: redact(errorText(error)),
      });
    } finally {
      clearTimeout(timer);
    }
    stopProcess(target);
    return false;
  };

  /**
   * Give a cancelled agent up to `graceMs` to stop its tools and answer the
   * cancelled prompt (`settled`, captured when the cancel started) or exit,
   * then kill. The kill is the backstop for an agent that ignores the cancel;
   * it is skipped once the child exited.
   */
  const stopAfterGrace = async (
    target: Generation,
    graceMs: number,
    settled: Promise<unknown> | undefined,
  ): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const grace = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, graceMs);
    });
    try {
      await Promise.race([
        target.transport.exited,
        settled ?? Promise.resolve(),
        grace,
      ]);
    } catch (error: unknown) {
      logger?.error(
        '[AcpSessionHandle] waiting for the cancelled turn failed',
        {
          ...logContext,
          error: redact(errorText(error)),
        },
      );
    } finally {
      clearTimeout(timer);
    }
    stopProcess(target);
  };

  const onConnectionClosed = (target: Generation): void => {
    target.closed = true;
    // A child without a connection can do no more work for this session.
    stopProcess(target);
  };

  /** The runner's own wording for a failure the profile did not describe. */
  const genericFailure = (failure: AcpRequestFailure): string => {
    const detail = readAcpErrorDetail(failure.data);
    return (
      `${name} ${failure.method} failed: ${failure.message}` +
      (detail ? ` (${detail})` : '') +
      ` [code ${failure.code}]`
    );
  };

  // The host binds auth-required to the launch revision. Never respawn with
  // a rejected credential or relay the agent's rejection text.
  const rejectKey = (): AcpTurnFailure => {
    keyRejected = true;
    setupComplete = false;
    stopProcess();
    return new AcpTurnFailure(
      'Gemini API key rejected. Retry, replace or remove the key.',
      'auth-required',
      ACP_AUTH_REQUIRED_CODE,
    );
  };

  /** Run one request; a JSON-RPC error answer becomes an {@link AcpTurnFailure}. */
  const call = async <T>(
    method: AcpRequestMethod,
    run: () => Promise<T>,
    context: Pick<
      AcpRequestFailure,
      'configId' | 'configValue' | 'advertisedValues'
    > = {},
  ): Promise<T> => {
    try {
      return await run();
    } catch (error: unknown) {
      const raw = readJsonRpcError(error);
      if (!raw) throw error;
      const rejected =
        apiSession &&
        method !== 'initialize' &&
        raw.code === ACP_AUTH_REQUIRED_CODE;
      if (apiSession && method === 'authenticate' && !rejected) {
        throw new AcpTurnFailure(
          `${CONNECTION_DISPLAY_NAMES['gemini-api']} authentication unavailable. Retry.`,
          'request-failed',
          raw.code,
        );
      }
      // Nested wire data can echo the child environment: remove the key from
      // it, but keep it so a rate limit still maps to quota with its reset.
      const rpc = apiSession
        ? {
            code: raw.code,
            message: rejected
              ? 'Gemini API key rejected.'
              : redact(raw.message),
            data: rejected ? undefined : redactData(raw.data),
          }
        : raw;
      logger?.warn('[AcpSessionHandle] ACP request failed', {
        ...logContext,
        method,
        code: rpc.code,
        message: rpc.message,
        detail: readAcpErrorDetail(rpc.data),
        ...context,
      });
      if (
        method === 'session/prompt' &&
        config.onPromptError &&
        !signal.aborted &&
        !turnCancelledByPtah
      ) {
        try {
          config.onPromptError(promptErrorForObserver(rpc));
        } catch (observerError: unknown) {
          logger?.warn('[AcpSessionHandle] prompt error observer failed', {
            ...logContext,
            error:
              observerError instanceof Error
                ? observerError.message
                : String(observerError),
          });
        }
      }
      if (rejected) throw rejectKey();
      const failure = { method, ...rpc, ...context, options };
      const described = profile.describeError?.(failure);
      throw new AcpTurnFailure(
        described || genericFailure(failure),
        'request-failed',
        rpc.code,
        !!described,
        method === 'session/prompt' ? reportedUsage(raw.data) : undefined,
      );
    }
  };

  /**
   * One `conn` already answered `authenticate`: a `setUpSession` attempt that
   * hits auth-required twice on the same connection (attach, then its
   * create fallback) must not send a second `authenticate` RPC.
   */
  const authenticatedConnections = new WeakSet<AcpConnectionApi>();

  /**
   * Try the profile's `authenticate` method once per connection, when it
   * names one and `initialize` advertised it. Returns whether `conn` is
   * authenticated (sent now, or already sent earlier on this connection); an
   * RPC failure of `authenticate` itself propagates (shared by `session/new`
   * and the `session/resume` / `session/load` restore paths, D8,
   * TASK_2026_PF4).
   */
  const authenticateOnce = async (
    conn: AcpConnectionApi,
    init: InitializeResponse,
  ): Promise<boolean> => {
    if (authenticatedConnections.has(conn)) return true;
    const method =
      typeof profile.authMethod === 'function'
        ? profile.authMethod(options)
        : profile.authMethod;
    if (apiSession && !key) {
      throw new AcpTurnFailure('Gemini API key required. Add a key and retry.');
    }
    if (apiSession && method !== 'gemini-api-key') return false;
    if (!method || !advertisedAuthMethods(init).includes(method)) return false;
    logger?.info('[AcpSessionHandle] authenticating', {
      ...logContext,
      methodId: method,
    });
    await call('authenticate', () => conn.authenticate({ methodId: method }));
    authenticatedConnections.add(conn);
    return true;
  };

  /**
   * Re-attach to `resumeId`. The method is chosen from what the agent
   * advertised: the preferred one (`options.attachMethod`, default `resume`)
   * when offered, else the other one. `load` collects the replayed history.
   */
  const attachExistingSession = async (
    conn: AcpConnectionApi,
    init: InitializeResponse,
    resumeId: string,
    mcpServers: readonly McpServer[],
    target: Generation,
  ): Promise<
    { ok: true; response: unknown } | { ok: false; reason: string }
  > => {
    const capabilities = init.agentCapabilities;
    const canResume = !!capabilities?.sessionCapabilities?.resume;
    const canLoad = capabilities?.loadSession === true;
    const preferred = options.attachMethod ?? 'resume';
    const offered = { resume: canResume, load: canLoad };
    const other = preferred === 'resume' ? 'load' : 'resume';
    const method = offered[preferred]
      ? preferred
      : offered[other]
        ? other
        : undefined;
    if (!method) {
      return {
        ok: false,
        reason: `${name} does not support resuming a session`,
      };
    }

    const cwd = options.workingDirectory;
    // Instructions on a restored session only where the profile opted in
    // (`instructionsOnRestore: 'meta'`), through the same hook as `session/new`.
    const restoreMeta =
      profile.instructionsOnRestore === 'meta' && options.instructions
        ? profile.instructionsMeta?.(options.instructions, init)
        : undefined;
    const meta = restoreMeta ? { _meta: restoreMeta } : {};
    attachingSessionId = resumeId;
    const collector =
      method === 'load'
        ? createAcpReplayCollector({
            contextId: budgetRunId,
            processGeneration: target.number,
            sessionId: resumeId,
          })
        : undefined;
    replayCollector = collector;
    // mcpServers on resume too, or a resumed lane loses Ptah MCP (R7).
    const attempt = (): Promise<unknown> => {
      logMcpRequest(`session/${method}`, mcpServers, resumeId);
      return method === 'resume'
        ? conn.resumeSession({
            sessionId: resumeId,
            cwd,
            mcpServers: [...mcpServers],
            ...meta,
          })
        : conn.loadSession({
            sessionId: resumeId,
            cwd,
            mcpServers: [...mcpServers],
            ...meta,
          });
    };
    try {
      let response: unknown;
      try {
        response = await attempt();
      } catch (error: unknown) {
        if (conn.signal.aborted || signal.aborted) throw error;
        // One `authenticate` retry on the same cold-start auth-required error
        // `session/new` can hit (TASK_2026_PF4); no method offered keeps the
        // original failure, handled below.
        const rpc = readJsonRpcError(error);
        if (
          apiSession ||
          rpc?.code !== ACP_AUTH_REQUIRED_CODE ||
          !(await authenticateOnce(conn, init))
        ) {
          throw error;
        }
        response = await attempt();
      }
      // The first replay is the session's history; a respawn's re-load must not
      // replace it (a consumer that appended the first one would duplicate it).
      if (collector && !replayCaptured) {
        replay = collector.events();
        replayCaptured = true;
      }
      return { ok: true, response };
    } catch (error: unknown) {
      if (conn.signal.aborted || signal.aborted) throw error;
      const rpc = readJsonRpcError(error);
      if (apiSession && rpc?.code === ACP_AUTH_REQUIRED_CODE) throw rejectKey();
      const rawDetail = rpc ? readAcpErrorDetail(rpc.data) : undefined;
      const detail = rawDetail ? redact(rawDetail) : undefined;
      const reason =
        rpc?.code === ACP_AUTH_REQUIRED_CODE
          ? `${name} is not signed in: ${profile.signInHint}`
          : `${redact(errorText(error))}${detail ? ` (${detail})` : ''}`;
      logger?.info('[AcpSessionHandle] session re-attach attempt failed', {
        ...logContext,
        attempt: method,
        code: rpc?.code,
        reason,
      });
      return { ok: false, reason };
    } finally {
      attachingSessionId = undefined;
      replayCollector = undefined;
      replayMapper.releaseTools();
    }
  };

  const configParams = (
    id: string,
    configId: string,
    value: string | boolean,
  ) =>
    typeof value === 'boolean'
      ? { sessionId: id, configId, type: 'boolean' as const, value }
      : { sessionId: id, configId, value };

  /** Write one config option; the response's options replace the advertised set. */
  const writeConfig = async (
    conn: AcpConnectionApi,
    id: string,
    configId: string,
    value: string | boolean,
    values: readonly string[],
    writesModel = false,
  ): Promise<void> => {
    const target = gen;
    const write: ModelWrite | undefined = writesModel
      ? { configId, model: null }
      : undefined;
    if (write) {
      const previous = target.modelWrite;
      // A late update for an earlier unconfirmed write could describe this
      // write too. Only a response to this request can resolve the ambiguity.
      if (
        previous &&
        (previous.acceptUpdatesUntil === undefined || previous.model === null)
      ) {
        target.modelUpdatesAmbiguous = true;
      }
      target.modelWrite = write;
    }

    try {
      const response = await call(
        'session/set_config_option',
        () => conn.setSessionConfigOption(configParams(id, configId, value)),
        { configId, configValue: value, advertisedValues: values },
      );
      if (target !== gen) return;
      // A model change can narrow the other options (e.g. the effort list).
      // The reply's complete list replaces the advertised options.
      const updated = readAuthoritativeConfigOptions(response);
      if (updated) {
        advertisedConfig = updated;
        noteConfigMode(target, updated);
        if (!writesModel && isLive(target))
          noteModelUpdate(target, updated, 'config-reply');
      }
      if (write && target.modelWrite === write) {
        const confirmed = updated ? modelFromConfig(updated, configId) : null;
        if (confirmed !== null) {
          write.model = confirmed;
          write.reportedModel = undefined;
        }
        write.acceptUpdatesUntil = Date.now() + MODEL_CONFIRMATION_WINDOW_MS;
      }
    } catch (error: unknown) {
      if (write && target.modelWrite === write) {
        target.modelWrite = undefined;
        target.modelUpdatesAmbiguous = true;
      }
      throw error;
    }
  };

  /**
   * Apply the profile's config entries (R6). An entry the profile marks
   * `binding` (e.g. the model) fails the turn when rejected. Strict profiles
   * validate the advertised option and value before sending a binding entry.
   * Any other entry (e.g. the reasoning effort, whose
   * allowed values vary per model) is a hint, skipped with an info when the
   * setting or value is not advertised or when the agent rejects it.
   */
  const applySessionConfig = (
    conn: AcpConnectionApi,
    id: string,
    sessionOptions: AcpSessionOptions,
  ): Promise<boolean> =>
    applyConfigEntries(conn, id, profile.sessionConfig?.(sessionOptions) ?? []);

  const requireAdvertisedConfig = (
    option: Record<string, unknown> | undefined,
    configId: string,
    value: string | boolean,
  ): void => {
    if (!option || typeof option['id'] !== 'string') {
      throw new AcpTurnFailure(
        `${name} does not advertise the "${configId}" setting.`,
      );
    }
    const values = advertisedValuesOf(option);
    if (typeof value === 'string' && !values.includes(value)) {
      const available = values.length
        ? ` Available: ${values.join(', ')}.`
        : '';
      throw new AcpTurnFailure(
        `${name} does not offer "${value}" for "${configId}".${available}`,
      );
    }
  };

  const requireOfferedModel = (value: string | boolean): void => {
    const option = optionFor('model');
    if (
      typeof value !== 'string' ||
      (!advertisedModels.some((model) => model.id === value) &&
        !(option && advertisedValuesOf(option).includes(value)))
    ) {
      throw new AcpTurnFailure(
        `${name} does not advertise the requested model`,
      );
    }
  };

  /** Apply config entries (rules above); resolves whether none was skipped. */
  const applyConfigEntries = async (
    conn: AcpConnectionApi,
    id: string,
    entries: readonly AcpSessionConfigEntry[],
  ): Promise<boolean> => {
    let applied = true;
    for (const entry of entries) {
      const binding = entry.binding === true;
      const option = advertisedConfig.find(
        (item) =>
          item['id'] === entry.configId ||
          (profile.strictAdvertisedControls &&
            item['category'] === entry.configId),
      );
      const writesModel =
        entry.configId === 'model' || option?.['category'] === 'model';
      if (profile.strictAdvertisedControls && binding) {
        requireAdvertisedConfig(option, entry.configId, entry.value);
      } else if (writesModel && config.requireAdvertisedModel) {
        requireOfferedModel(entry.value);
      }
      if (!option && !binding) {
        emitInfo(
          `${name} does not offer the "${entry.configId}" setting, so ${String(entry.value)} was not applied`,
        );
        applied = false;
        continue;
      }
      const values = option ? advertisedValuesOf(option) : [];
      if (
        !binding &&
        typeof entry.value === 'string' &&
        values.length > 0 &&
        !values.includes(entry.value)
      ) {
        emitInfo(
          `${name} does not offer ${entry.value} for "${entry.configId}" (available: ${values.join(', ')}), so it was not applied`,
        );
        applied = false;
        continue;
      }
      try {
        const configId =
          profile.strictAdvertisedControls && typeof option?.['id'] === 'string'
            ? option['id']
            : entry.configId;
        await writeConfig(conn, id, configId, entry.value, values, writesModel);
      } catch (error: unknown) {
        if (keyRejected || binding || !(error instanceof AcpTurnFailure))
          throw error;
        emitInfo(
          `${error.message}; continuing without the "${entry.configId}" setting`,
        );
        applied = false;
      }
    }
    return applied;
  };

  /** The advertised config option of a category (or with that id). */
  const optionFor = (
    category: 'mode' | 'model',
  ): Record<string, unknown> | undefined =>
    advertisedConfig.find(
      (item) => item['category'] === category || item['id'] === category,
    );

  /**
   * The model this session runs: the one the agent acknowledged or the lane
   * bound (a refused binding model fails the turn), else the model option the
   * agent advertises as current.
   */
  const sessionModel = (): string | undefined => {
    const configured = acknowledgedModel ?? options.model;
    if (profile.vendor === 'kimi') {
      const selected = modelFromConfig(advertisedConfig, 'model');
      if (selected && selected !== 'default') return selected;
      if (configured && configured !== 'default') return configured;
      return reportedModelId && reportedModelId !== 'default'
        ? reportedModelId
        : undefined;
    }
    if (configured) return configured;
    const current = optionFor('model')?.['currentValue'];
    return typeof current === 'string' && current ? current : undefined;
  };

  /**
   * Set `mode` through `session/set_mode` when the session advertised it,
   * else through a `mode` config option. Returns whether it was applied; a
   * mode the agent does not offer, or a refusal, is an `info` (a hint).
   */
  const applyMode = async (
    conn: AcpConnectionApi,
    id: string,
    mode: string,
  ): Promise<boolean> => {
    const target = gen;
    if (config.requireConfirmedMode) target.requiredModeId = mode;
    const outcome = await switchMode(conn, id, mode);
    if (outcome.ok) {
      return (
        !config.requireConfirmedMode ||
        (isLive(target) && target.mode?.id === mode)
      );
    }
    emitInfo(
      outcome.unoffered
        ? `${name} does not offer the "${mode}" mode, so it was not applied`
        : `${outcome.reason}; continuing without the "${mode}" mode`,
    );
    return false;
  };

  /**
   * Switch to `mode` as {@link applyMode} does, without the hint: the caller
   * decides what a refusal means. An ACP error answer is a refusal; any other
   * failure (e.g. the connection closed) propagates.
   */
  const switchMode = async (
    conn: AcpConnectionApi,
    id: string,
    mode: string,
  ): Promise<
    | { readonly ok: true }
    | {
        readonly ok: false;
        readonly unoffered: boolean;
        readonly reason: string;
      }
  > => {
    const target = gen;
    try {
      if (advertisedModes.includes(mode)) {
        const previous = target.mode;
        const response = await call('session/set_mode', () =>
          conn.setSessionMode({ sessionId: id, modeId: mode }),
        );
        // A successful dedicated mode RPC confirms the negotiation unless
        // the agent explicitly reported another live mode during the switch.
        if (target.mode === previous)
          target.mode = { id: modeIdFrom(response) ?? mode };
      } else {
        const option = optionFor('mode');
        const values = option ? advertisedValuesOf(option) : [];
        if (
          !option ||
          typeof option['id'] !== 'string' ||
          !values.includes(mode)
        ) {
          return {
            ok: false,
            unoffered: true,
            reason: `${name} does not offer the "${mode}" mode`,
          };
        }
        await writeConfig(conn, id, option['id'], mode, values);
      }
      emit({ type: 'modeChanged', mode });
      return { ok: true };
    } catch (error: unknown) {
      if (keyRejected || !(error instanceof AcpTurnFailure)) throw error;
      return { ok: false, unoffered: false, reason: error.message };
    }
  };

  /**
   * `session/new`, with one `authenticate` retry on the ACP auth-required
   * error. `instructionsInMeta`: the instructions travelled in its `_meta`.
   */
  const createSession = async (
    conn: AcpConnectionApi,
    init: InitializeResponse,
    mcpServers: readonly McpServer[],
  ): Promise<{ response: unknown; instructionsInMeta: boolean }> => {
    const instructionsMeta = options.instructions
      ? profile.instructionsMeta?.(options.instructions, init)
      : undefined;
    const meta = mergeAcpMeta(profile.sessionMeta?.(options), instructionsMeta);
    const instructionsInMeta = instructionsMeta !== undefined;
    const create = async (): Promise<{
      response: unknown;
      instructionsInMeta: boolean;
    }> => ({ response: await createOnce(), instructionsInMeta });
    const createOnce = (): Promise<unknown> => {
      logMcpRequest('session/new', mcpServers);
      return call('session/new', () =>
        conn.newSession({
          cwd: options.workingDirectory,
          mcpServers: [...mcpServers],
          ...(meta ? { _meta: meta } : {}),
        }),
      );
    };
    const authRequired = (error: unknown): error is AcpTurnFailure =>
      error instanceof AcpTurnFailure &&
      error.rpcCode === ACP_AUTH_REQUIRED_CODE;
    const signInFailure = (error: AcpTurnFailure): AcpTurnFailure =>
      // The profile's own wording wins; otherwise name the sign-in step.
      new AcpTurnFailure(
        error.described
          ? error.message
          : `${name} is not signed in: ${profile.signInHint}`,
        'auth-required',
        error.rpcCode,
        error.described,
      );
    try {
      return await create();
    } catch (error: unknown) {
      if (apiSession || !authRequired(error)) throw error;
      let authenticated: boolean;
      try {
        authenticated = await authenticateOnce(conn, init);
      } catch (authError: unknown) {
        throw authError instanceof AcpTurnFailure
          ? signInFailure(authError)
          : authError;
      }
      if (!authenticated) throw signInFailure(error);
      try {
        return await create();
      } catch (retryError: unknown) {
        // Only a second auth-required is a sign-in problem; any other failure
        // of the retried `session/new` keeps its own message (PR #1445 review).
        throw authRequired(retryError) ? signInFailure(retryError) : retryError;
      }
    }
  };

  /**
   * Handshake and session setup on the current generation. Returns whether
   * the prior context was restored. `resumeId` re-attaches to that session;
   * `attachFailure: 'error'` fails the setup when that is impossible.
   */
  const setUpSession = async (
    target: Generation,
    resumeId: string | undefined,
    attachFailure: 'new-session' | 'error',
  ): Promise<{ restoredContext: boolean }> => {
    const conn = await connectAcp(
      target.transport.stream,
      createHandlers(target),
    );
    target.connection = conn;
    void conn.closed.then(() => onConnectionClosed(target));

    const initMeta = profile.initializeMeta?.(options);
    const init = await call('initialize', () =>
      conn.initialize({
        protocolVersion: ACP_REQUESTED_PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: { ...ACP_CLIENT_INFO },
        ...(initMeta ? { _meta: initMeta } : {}),
      }),
    );
    target.init = init;
    const initRecord: unknown = init;
    logger?.info('[AcpSessionHandle] initialized', {
      ...logContext,
      protocolVersion: isRecord(initRecord)
        ? initRecord['protocolVersion']
        : undefined,
      mcpCapabilities: isRecord(initRecord)
        ? initRecord['mcpCapabilities']
        : undefined,
      generation: target.number,
    });
    const protocol = checkInitializeReply(initRecord);
    if (!protocol.ok) {
      throw new AcpTurnFailure(
        `${name} speaks ${protocol.reason}`,
        'protocol-unsupported',
      );
    }

    enterHandshakePhase?.('session');
    if (apiSession) {
      if (!(await authenticateOnce(conn, init))) {
        throw new AcpTurnFailure(
          'This agent does not advertise gemini-api-key authentication.',
          'protocol-unsupported',
        );
      }
      if (signal.aborted || !isLive(target))
        throw new AcpTurnFailure('Authentication stopped.');
    }
    const mcpServers = profile.strictAdvertisedControls
      ? profile.buildMcpServers(options, init.agentCapabilities)
      : profile.buildMcpServers(options);
    sentMcpServers = mcpServers.length > 0;
    let restoredContext = false;
    let response: unknown;
    let id: string | undefined;

    if (resumeId) {
      const attached = await attachExistingSession(
        conn,
        init,
        resumeId,
        mcpServers,
        target,
      );
      if (attached.ok) {
        id = resumeId;
        restoredContext = true;
        response = attached.response;
      } else if (attachFailure === 'error') {
        throw new AcpTurnFailure(
          `could not resume ${resumeId}: ${attached.reason}`,
          'resume-failed',
        );
      } else {
        emitInfo(
          `could not resume ${resumeId}: ${attached.reason}; started a new session`,
        );
      }
    }

    let instructionsInMeta = false;
    if (!id) {
      const created = await createSession(conn, init, mcpServers);
      response = created.response;
      instructionsInMeta = created.instructionsInMeta;
      const createdId = isRecord(response) ? response['sessionId'] : undefined;
      if (typeof createdId !== 'string' || !createdId) {
        throw new AcpTurnFailure(`${name} did not return a session id`);
      }
      id = createdId;
    }
    advertisedConfig = readConfigOptions(response);
    advertisedModes = readModeIds(response);
    advertisedModels = readModels(response);
    reportedModelId = readCurrentModelId(response);
    const modeState = isRecord(response) ? response['modes'] : undefined;
    noteConfigMode(target, advertisedConfig);
    const currentModeId = modeIdFrom(modeState);
    if (currentModeId) target.mode = { id: currentModeId };

    sessionId = id;
    // Reported before the config is applied on purpose: a refused config fails
    // the turn, but the session exists and stays resumable by this id.
    config.onSessionResolved?.(id);
    // A respawn re-applies what the agent last acknowledged (`setModel`,
    // `setMode`), not the values the session was opened with (PR #1445 review).
    await applySessionConfig(conn, id, {
      ...options,
      ...(acknowledgedModel === undefined ? {} : { model: acknowledgedModel }),
      ...(acknowledgedEffort === undefined
        ? {}
        : { reasoningEffort: acknowledgedEffort.value }),
    });
    const mode =
      acknowledgedMode ??
      profile.modeFor?.({ ...options, permission: livePermission });
    if (
      mode &&
      !(await applyMode(conn, id, mode)) &&
      config.requireConfirmedMode
    ) {
      throw new AcpModeUnconfirmed(name);
    }
    // `onSessionResolved` or the config writes may have aborted the session
    // or retired this process: setup did not succeed then (PR #1450 review).
    if (signal.aborted || !isLive(target)) {
      throw new AcpTurnFailure(
        `${name} was stopped during session setup`,
        'process-exited',
      );
    }
    setupComplete = true;
    // Only a session created here is owed its instructions; a restored one
    // already holds them, and so does one whose `session/new` carried them.
    pendingInstructions =
      !restoredContext && !instructionsInMeta && options.instructions
        ? options.instructions
        : undefined;
    return { restoredContext };
  };

  /**
   * Race the handshake against the deadline of its current phase
   * ({@link ACP_HANDSHAKE_TIMEOUTS_MS}). A phase change re-arms the timer;
   * the timer is always cleared.
   */
  const withHandshakeTimeout = async <T>(
    work: () => Promise<T>,
  ): Promise<T | typeof HANDSHAKE_TIMED_OUT> => {
    // After a timeout the abandoned handshake rejects once the kill closes the
    // connection. `Promise.race` subscribes to `work` synchronously below, so
    // that late rejection is already handled and never surfaces as unhandled.
    let timer: ReturnType<typeof setTimeout> | undefined;
    let expire: () => void = () => undefined;
    const timeout = new Promise<typeof HANDSHAKE_TIMED_OUT>((resolve) => {
      expire = () => resolve(HANDSHAKE_TIMED_OUT);
    });
    const arm = (phase: AcpHandshakePhase): void => {
      handshakePhase = phase;
      clearTimeout(timer);
      timer = setTimeout(expire, ACP_HANDSHAKE_TIMEOUTS_MS[phase]);
    };
    // The first phase is armed before the work starts, so the work's own
    // phase change (to `session`) always replaces it.
    arm('initialize');
    enterHandshakePhase = arm;
    try {
      return await Promise.race([work(), timeout]);
    } finally {
      enterHandshakePhase = undefined;
      clearTimeout(timer);
    }
  };

  /** Emit the one `error` event a failed turn gets. Always 1. */
  const reportFailure = async (error: unknown): Promise<number> => {
    if (signal.aborted) return 1;
    const target = gen;
    logger?.warn('[AcpSessionHandle] turn failed', {
      ...logContext,
      error: redact(errorText(error)),
      exit: target.exit,
    });
    if (error instanceof AcpTurnFailure) {
      emitError(error.message, error.code);
      return 1;
    }
    if (error instanceof AcpUnavailableError) {
      emitError(error.message, 'protocol-unsupported');
      return 1;
    }
    if (target.closed || target.connection?.signal.aborted) {
      // The child reports 'exit' before its stdout closes, so its exit is
      // normally known here; never wait for it.
      const exit =
        target.exit ??
        (await Promise.race([
          target.transport.exited,
          Promise.resolve(undefined),
        ]));
      emitError(
        exit
          ? `${name} exited (${describeExit(exit)}) during the turn`
          : `${name} closed the ACP connection during the turn`,
        'process-exited',
      );
      return 1;
    }
    emitError(`${name} ACP request failed: ${redact(errorText(error))}`);
    return 1;
  };

  /** Run the handshake on the current generation; on failure stop it. */
  const runSetup = async (
    resumeId: string | undefined,
    attachFailure: 'new-session' | 'error',
  ): Promise<AcpSessionStart> => {
    const target = gen;
    if (signal.aborted) {
      stopProcess(target);
      return { ok: false };
    }
    try {
      const outcome = await withHandshakeTimeout(() =>
        setUpSession(target, resumeId, attachFailure),
      );
      if (outcome === HANDSHAKE_TIMED_OUT) {
        if (!signal.aborted) {
          emitError(
            `${name} did not complete the ACP handshake (${HANDSHAKE_PHASE_LABEL[handshakePhase]}) in ${ACP_HANDSHAKE_TIMEOUTS_MS[handshakePhase] / 1000} s`,
            'handshake-timeout',
          );
        }
        stopProcess(target);
        return { ok: false };
      }
      return { ok: true, restoredContext: outcome.restoredContext };
    } catch (error: unknown) {
      // A session whose setup failed can take no prompt (a refused model must
      // not silently fall back to the default one), so the child goes too.
      await reportFailure(error);
      stopProcess(target);
      return error instanceof AcpModeUnconfirmed
        ? { ok: false, reason: 'mode-unconfirmed' }
        : { ok: false };
    }
  };

  /** Spawn the next generation and re-attach to the session (chat respawn). */
  const respawn = async (): Promise<boolean> => {
    const previous = sessionId;
    if (!previous) return false;
    logger?.info('[AcpSessionHandle] respawning the agent process', {
      ...logContext,
      generation: gen.number + 1,
    });
    setupComplete = false;
    // A retired process that has not exited yet must not outlive its successor.
    stopProcess(gen);
    mapper.releaseTools();
    gen = spawnGeneration(gen.number + 1);
    const setup = await runSetup(previous, 'error');
    return setup.ok;
  };

  const reportedUsage = (response: unknown): ProviderUsage | undefined => {
    if (!isRecord(response)) return undefined;
    const meta = response['_meta'];
    const extension = readAcpUsageFields(
      isRecord(meta) ? meta['usage'] : undefined,
      profile.vendor,
    );
    const standard = readAcpStandardUsage(response['usage']);
    const usage = acpPromptUsageSchema.safeParse({
      ...extension,
      ...standard,
    });
    if (!usage.success) return undefined;
    const model = usage.data.model ?? sessionModel();
    return model ? { ...usage.data, model } : usage.data;
  };

  const observePrompt = (state: SteerTurn, raw: Promise<unknown>): void => {
    const entry = state.calls[state.active];
    // Install both handlers in the dispatch stack. Neither can run before the boundary.
    void call('session/prompt', () => raw).then(
      (response) => {
        if (state.retired || steerTurn !== state) return;
        entry.response = response;
        entry.usage = reportedUsage(response);
        entry.settled = true;
        if (state.calls[state.active] === entry) state.open = false;
        signalSteer(state);
      },
      (error: unknown) => {
        if (state.retired || steerTurn !== state) return;
        entry.error = error;
        entry.failed = true;
        entry.usage = error instanceof AcpTurnFailure ? error.usage : undefined;
        entry.settled = true;
        if (state.calls[state.active] === entry) state.open = false;
        signalSteer(state);
      },
    );
  };

  const awaitPromotedPrompt = async (state: SteerTurn): Promise<unknown> => {
    const conn = state.target.connection!;
    let onGone: (() => void) | undefined;
    const gone = new Promise<void>((resolve) => {
      onGone = resolve;
      if (state.target.gone.signal.aborted) resolve();
      else
        state.target.gone.signal.addEventListener('abort', onGone, {
          once: true,
        });
    });
    const closed = conn.closed.then(() => undefined);
    while (!state.calls[state.active].settled && isLive(state.target)) {
      await Promise.race([state.changed, closed, gone]);
    }
    state.open = false;
    const active = state.calls[state.active];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, 5000);
    });
    const deadline = Date.now() + 5000;
    try {
      while (
        state.calls.some((entry) => !entry.settled) &&
        isLive(state.target) &&
        Date.now() < deadline
      ) {
        await Promise.race([state.changed, expired, closed, gone]);
      }
      if (state.target.closed && state.calls.some((entry) => !entry.settled)) {
        // The exit is reported before stdout ends, so a reply can still be in
        // the pipe. The transport closes the connection after its own drain;
        // the timer is only the backstop.
        let drainTimer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          closed,
          new Promise<void>((resolve) => {
            drainTimer = setTimeout(resolve, EXIT_DRAIN_GRACE_MS * 2);
          }),
        ]);
        clearTimeout(drainTimer);
        // Let the last replies, or the rejections of the close, settle.
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      if (state.calls.some((entry) => !entry.settled))
        stopProcess(state.target);
      // A rejected key stops the process, so it is the cause of any failure
      // of the active prompt, also when an older prompt reported it.
      if (keyRejected && (!active.settled || active.failed)) throw rejectKey();
      if (!active.settled) {
        // `reportFailure` names the exit of a process that is gone.
        if (state.target.closed) throw new Error('The agent connection ended.');
        throw new AcpTurnFailure(
          'The agent connection ended.',
          'process-exited',
        );
      }
      if (active.failed) throw active.error;
      return active.response;
    } finally {
      clearTimeout(timer);
      if (onGone) state.target.gone.signal.removeEventListener('abort', onGone);
      state.retired = true;
    }
  };

  const steer: AcpSession['steer'] = (input, expectedTurnId, boundary) => {
    const state = steerTurn;
    const conn = gen.connection;
    if (
      !canSteer() ||
      !state ||
      !state.open ||
      !state.ready ||
      state.retired ||
      !promptInFlight ||
      currentTurnId !== expectedTurnId ||
      state.turnId !== expectedTurnId ||
      state.target !== gen ||
      !isLive(gen) ||
      !conn ||
      !sessionId ||
      pendingApprovals.size ||
      turnCancelledByPtah ||
      signal.aborted
    )
      throw new AcpSteerNotSentError(
        'The running turn is not ready for a message.',
      );
    const previous = state.active;
    state.active = state.calls.length;
    state.calls.push({ settled: false });
    let raw: Promise<unknown>;
    try {
      raw = conn.prompt({ sessionId, prompt: [...input] });
    } catch (error: unknown) {
      state.calls.pop();
      state.active = previous;
      throw new AcpSteerNotSentError(errorText(error), { cause: error });
    }
    observePrompt(state, raw);
    emit(boundary);
    // A committed prompt starts a new cumulative sample. Only settled calls
    // survive this reset; untagged progress never enters the billing ledger.
    emit({
      type: 'usageProgress',
      provider: name,
      turnId: expectedTurnId,
      cumulative: true,
      usage: sumCallUsage(state) ?? { inputTokens: 0, outputTokens: 0 },
    });
    const monitor = turnMonitor;
    if (monitor?.active && monitor.turnId === expectedTurnId) {
      monitor.replyClosedByUsage = false;
      clearStallNotice(monitor);
      syncBackgroundActivity(monitor);
      refreshMonitorTimers(monitor);
    }
    signalSteer(state);
  };

  /**
   * One accepted prompt. Every path, including a failed respawn, a missing
   * session and a prompt after abort, ends with exactly one `terminal`.
   */
  const runPromptTurn = async (
    input: string | readonly ContentBlock[],
    modePrepared = false,
  ): Promise<number> => {
    // Allocated first, so a respawn failure's error carries the turn id too.
    const turnId = `${sessionId ?? budgetRunId}:${budgetRunId}:${runtimeInstance}:${++promptSequence}`;
    currentTurnId = turnId;
    turnCancelledByPtah = false;
    refusedThisTurn = undefined;
    // Tools of an earlier turn that never finished are abandoned.
    mapper.releaseTools();
    let target = gen;
    let exitCode = 1;
    /** The usage this turn reported; repeated on its terminal (the chat's turn stats). */
    let turnUsage: ProviderUsage | undefined;
    let timedOut = false;
    let stoppedByAgent = false;
    /** The turn ended before `session/prompt`: the session cannot take it. */
    let notStarted = false;
    /** `beforePrompt` refused: nothing was sent, and the error is the caller's. */
    let promptRefusal: { readonly error: unknown } | undefined;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    try {
      if (signal.aborted || keyRejected) {
        notStarted = true;
        return 1;
      }
      // A retired generation (the watchdog fired, a kill is under way) takes
      // no prompt even while its process is still alive (PR #1445 review).
      if (!isLive(gen) && config.respawnOnPrompt && sessionId) {
        const respawned = await respawn();
        target = gen;
        if (!respawned) {
          notStarted = true;
          return 1;
        }
      }
      const conn = target.connection;
      const id = sessionId;
      if (
        setupComplete &&
        target.retired &&
        !target.closed &&
        !signal.aborted
      ) {
        notStarted = true;
        emitError(
          `${name} is being stopped after an earlier turn failed; resume the session to continue`,
          'process-exited',
        );
        return 1;
      }
      if (!conn || !id || !setupComplete || signal.aborted) {
        notStarted = true;
        // After an abort the abort is the cause; no misleading error.
        if (!signal.aborted) emitError(`${name} has no ACP session to prompt`);
        return 1;
      }
      promptInFlight = true;
      const approvals = new AbortController();
      turnApprovals = approvals;
      const limit = options.promptTimeoutMs;
      if (limit !== undefined && limit > 0) {
        watchdog = setTimeout(() => {
          timedOut = true;
          turnCancelledByPtah = true;
          // This process is going to be killed: no later prompt may use it.
          target.retired = true;
          approvals.abort();
          emitError(
            `${name} did not finish the turn within ${limit / 1000} s`,
            'prompt-timeout',
          );
          if (steerTurn?.turnId === turnId) {
            void interrupt();
            return;
          }
          const settled = promptSettled;
          void cancelPrompt(target, conn, id).then((sent) =>
            sent
              ? stopAfterGrace(target, ACP_CANCEL_GRACE_MS, settled)
              : undefined,
          );
        }, limit);
        watchdog.unref?.();
      }
      // An approval the agent got in an earlier turn (e.g. leaving plan mode)
      // must not carry into this one: the turn starts in the profile's mode,
      // or is not sent at all. Set on every prompt, never from a cached mode:
      // the agent can change mode without telling the client (an approval
      // with no `kind`, a standing grant), and one `set_mode` per turn is cheap.
      const startMode = modePrepared
        ? undefined
        : profile.turnStartMode?.({
            ...options,
            permission: livePermission,
          });
      if (startMode) {
        const switched = await switchMode(conn, id, startMode);
        if (dropStale(target, 'session/set_mode reply')) return 1;
        // Interrupted, timed out or aborted while switching: nothing is sent.
        if (timedOut || turnCancelledByPtah || signal.aborted) return 1;
        if (!switched.ok) {
          emitError(
            `${name} could not switch back to the "${startMode}" mode (${switched.reason}), ` +
              'so the message was not sent: without it the agent could change files or ' +
              'run commands without asking. Try again, or pick another permission.',
            'request-failed',
          );
          return 1;
        }
      }
      if (
        config.requireConfirmedMode &&
        (!isLive(target) ||
          !target.requiredModeId ||
          target.mode?.id !== target.requiredModeId)
      ) {
        notStarted = true;
        emitError(new AcpModeUnconfirmed(name).message);
        stopProcess(target);
        return 1;
      }
      const content: ContentBlock[] =
        typeof input === 'string'
          ? [{ type: 'text', text: input }]
          : [...input];
      const isKimi = profile.vendor === 'kimi';
      const kimiCursor = isKimi
        ? await captureKimiWireCursor(
            id,
            options.workingDirectory,
            config.baseEnv,
            approvals.signal,
          )
        : undefined;
      if (
        isKimi &&
        (timedOut ||
          turnCancelledByPtah ||
          signal.aborted ||
          dropStale(target, 'Kimi wire cursor'))
      )
        return 1;
      // The last check: nothing awaits between here and `conn.prompt` below.
      if (config.beforePrompt) {
        try {
          config.beforePrompt();
        } catch (error: unknown) {
          promptRefusal = { error };
          throw error;
        }
      }
      const selectedModel = isKimi ? sessionModel() : undefined;
      const owed = pendingInstructions;
      // Sent once: whatever this prompt's outcome, the agent has seen them.
      pendingInstructions = undefined;
      startTurnMonitor(target, turnId);
      const submit = () =>
        conn.prompt({
          sessionId: id,
          prompt: owed
            ? [{ type: 'text', text: acpInstructionsPrefix(owed) }, ...content]
            : content,
        });
      let response: unknown;
      if (canSteer()) {
        const state: SteerTurn = {
          target,
          turnId,
          calls: [{ settled: false }],
          active: 0,
          ready: false,
          open: true,
          retired: false,
          wake: () => undefined,
          changed: Promise.resolve(),
        };
        signalSteer(state);
        steerTurn = state;
        observePrompt(state, submit());
        response = await awaitPromotedPrompt(state);
        turnUsage = sumCallUsage(state);
      } else response = await call('session/prompt', submit);
      // The prompt has answered, so the watchdog can be cleared.
      clearTimeout(watchdog);
      if (target === gen && !steerTurn) turnUsage = reportedUsage(response);
      if (dropStale(target, 'session/prompt reply')) return 1;
      // A reply that raced the watchdog stays failed: its error is already out.
      if (timedOut) return 1;
      const stopReason =
        isRecord(response) && typeof response['stopReason'] === 'string'
          ? response['stopReason']
          : 'missing';
      const mapped = mapStopReason({
        stopReason,
        aborted: signal.aborted || turnCancelledByPtah,
        refusedPermissionTitle: refusedThisTurn,
        displayName: name,
      });
      stoppedByAgent = stopReason === 'cancelled' && !refusedThisTurn;
      if (mapped.segment?.type === 'error') {
        emitError(mapped.segment.content);
      } else if (mapped.segment) {
        emitInfo(mapped.segment.content);
      }
      exitCode = signal.aborted || turnCancelledByPtah ? 1 : mapped.exitCode;
      if (exitCode === 0 && isKimi) {
        let usageSource: 'response' | 'wire' | 'none' = 'response';
        let missReason: string | undefined;
        if (!turnUsage && !kimiCursor) {
          usageSource = 'none';
          missReason = 'no-wire-cursor';
        }
        if (!turnUsage && kimiCursor) {
          // Set synchronously with the prompt answer: an interrupt from here on
          // only ends this wait and keeps the completed turn (PR #1679 review).
          const usageWait = new AbortController();
          turnUsageWait = usageWait;
          const native = await readKimiNativeTurnUsage(
            kimiCursor,
            selectedModel,
            usageWait.signal,
            config.kimiWireSettleMs ?? KIMI_WIRE_SETTLE_MS,
          );
          turnUsageWait = undefined;
          turnUsage = native.usage;
          usageSource = native.usage ? 'wire' : 'none';
          missReason = native.reason;
          // A failed turn (e.g. the 5-hour quota 429) records no usage: surface
          // its provider error and fail the turn so the exit path classifies it.
          const turnFailedError =
            native.reason === 'turn-failed' ? native.error : undefined;
          if (turnFailedError) exitCode = 1;
          if (signal.aborted || dropStale(target, 'Kimi wire usage')) {
            turnUsage = undefined;
            usageSource = 'none';
            missReason = 'turn-ended-while-reading';
            exitCode = 1;
          } else if (turnFailedError) {
            emitError(turnFailedError.message);
          }
        }
        logger?.debug('[AcpSessionHandle] Kimi turn usage source', {
          ...logContext,
          turnId,
          source: usageSource,
          ...(missReason ? { reason: missReason } : {}),
          model: turnUsage?.model,
          wireExistedBeforeTurn: kimiCursor?.file !== undefined,
        });
      }
      return exitCode;
    } catch (error: unknown) {
      if (promptRefusal !== undefined && error === promptRefusal.error)
        throw error;
      if (target === gen && steerTurn) turnUsage = sumCallUsage(steerTurn);
      else if (target === gen && error instanceof AcpTurnFailure)
        turnUsage = error.usage;
      if (timedOut || dropStale(target, 'session/prompt failure')) return 1;
      return await reportFailure(error);
    } finally {
      clearTimeout(watchdog);
      disposeTurnMonitor(target === gen);
      if (target === gen) {
        if (exitCode === 0) {
          emit({ type: 'usage', provider: name, turnId, usage: turnUsage });
        }
        emit({
          type: 'terminal',
          status:
            exitCode === 0
              ? 'completed'
              : (signal.aborted ||
                    turnCancelledByPtah ||
                    stoppedByAgent ||
                    promptRefusal !== undefined) &&
                  !timedOut
                ? 'interrupted'
                : 'failed',
          // A retired process (a failed cancel write, a kill-style interrupt)
          // takes no further prompt even while it has not exited yet.
          disposition:
            target.closed || target.retired || timedOut || notStarted
              ? 'broken'
              : 'reusable',
          ...(turnUsage ? { usage: turnUsage } : {}),
        });
      }
      if (steerTurn?.turnId === turnId) {
        steerTurn.retired = true;
        steerTurn = undefined;
      }
      if (target === gen && currentTurnId === turnId) {
        promptInFlight = false;
        turnApprovals = undefined;
        turnUsageWait = undefined;
        currentTurnId = undefined;
        refusedThisTurn = undefined;
        turnCancelledByPtah = false;
      }
    }
  };

  /** A prompt was accepted and has not settled (covers a respawn before it). */
  let turnAccepted = false;
  const prompt = (
    input: string | readonly ContentBlock[],
    modePrepared = false,
  ): Promise<number> => {
    if (turnAccepted) {
      // Overlapping prompts would share one turn's state (PR #1444 review).
      return Promise.reject(
        new Error(
          `${name} is still running a turn; wait for it before prompting again`,
        ),
      );
    }
    turnAccepted = true;
    const pending = runPromptTurn(input, modePrepared).finally(() => {
      turnAccepted = false;
    });
    // `promptSettled` never rejects; `pending` rejects with a `beforePrompt` refusal.
    promptSettled = pending.catch(() => 1);
    return pending;
  };

  const cancelBehavior = profile.cancelBehavior ?? 'kill';

  const interruptAntigravity = (state: SteerTurn): Promise<boolean> => {
    if (state.interrupt) return state.interrupt;
    state.open = false;
    // Once the active prompt has answered, the outcome of the turn is fixed:
    // Stop only joins the grace for the older replies. After an exit there is
    // nothing to cancel, and the last reply can still be in the pipe.
    if (!state.calls[state.active].settled && !state.target.closed) {
      turnCancelledByPtah = true;
      turnApprovals?.abort();
    }
    const target = state.target;
    const conn = target.connection;
    const id = sessionId;
    const settled = promptSettled;
    state.interrupt = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(
          () => resolve('timeout'),
          ACP_INTERRUPT_REPLY_TIMEOUT_MS,
        );
      });
      const closed =
        conn?.closed.then(() => 'closed' as const) ??
        Promise.resolve('closed' as const);
      const current = () =>
        steerTurn === state && currentTurnId === state.turnId && !state.retired;
      const work = async (): Promise<'answered'> => {
        if (state.calls[state.active].settled) {
          await settled;
          return 'answered';
        }
        await Promise.allSettled([...pendingApprovals]);
        if (!current() || state.calls[state.active].settled) {
          await settled;
          return 'answered';
        }
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (!current() || state.calls[state.active].settled) {
          await settled;
          return 'answered';
        }
        if (!conn || !id || !(await cancelPrompt(target, conn, id)))
          throw new Error('Cancellation could not be written.');
        await settled;
        return 'answered';
      };
      try {
        const result = await Promise.race([work(), timeout, closed]);
        if (result === 'answered' && isLive(target)) return true;
        stopProcess(target);
        signalSteer(state);
        return false;
      } catch (error: unknown) {
        // degradation-audit: reported - logged here, and the process is
        // stopped, so `false` tells the caller that the session is broken.
        logger?.warn('[AcpSessionHandle] interrupt failed', {
          ...logContext,
          error: redact(errorText(error)),
        });
        stopProcess(target);
        signalSteer(state);
        return false;
      } finally {
        clearTimeout(timer);
      }
    })();
    return state.interrupt;
  };

  const interrupt = async (): Promise<boolean> => {
    if (steerTurn) return interruptAntigravity(steerTurn);
    const target = gen;
    const conn = target.connection;
    const id = sessionId;
    const settled = promptSettled;
    if (
      !promptInFlight ||
      !conn ||
      !id ||
      !settled ||
      !isLive(target) ||
      signal.aborted
    ) {
      return false;
    }
    if (turnUsageWait) {
      // The prompt already answered: end only the usage wait. No
      // `session/cancel`, no kill; the turn keeps its completed status.
      turnUsageWait.abort();
      await settled;
      return isLive(target) && !target.retired;
    }
    turnCancelledByPtah = true;
    // ACP: the client answers its pending permission requests `cancelled` when
    // it cancels; an agent waiting on one would never answer the cancel.
    turnApprovals?.abort();
    if (pendingApprovals.size > 0) {
      await Promise.allSettled([...pendingApprovals]);
      // Let the SDK write the answers before the cancel notification.
      await new Promise<void>((resolve) => setImmediate(resolve));
      // The turn may have ended meanwhile; a late cancel would hit the next one.
      if (promptSettled !== settled || !promptInFlight) return true;
    }
    // A kill-style agent is stopped after this cancel: reserve the process
    // for shutdown before anything is awaited, so a prompt sent once the
    // cancelled turn settles cannot land on it (PR #1450 review).
    if (cancelBehavior === 'kill') target.retired = true;
    // Bounded: a cancel that fails or stalls behind a pending write has
    // already stopped the agent.
    if (!(await cancelPrompt(target, conn, id))) return false;
    if (cancelBehavior === 'kill') {
      await stopAfterGrace(target, ACP_CANCEL_GRACE_MS, settled);
      return false;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), ACP_INTERRUPT_REPLY_TIMEOUT_MS);
    });
    try {
      const outcome = await Promise.race([
        settled.then(() => 'answered' as const),
        target.transport.exited.then(() => 'exited' as const),
        late,
      ]);
      if (outcome === 'answered' && !target.closed) return true;
      logger?.warn(
        '[AcpSessionHandle] the agent did not answer the cancelled turn',
        {
          ...logContext,
          outcome,
        },
      );
      stopProcess(target);
      return false;
    } finally {
      clearTimeout(timer);
    }
  };

  const setModeOnSession = async (mode: string): Promise<boolean> => {
    const target = gen;
    const conn = target.connection;
    if (!conn || !sessionId || !setupComplete || !isLive(target)) return false;
    let applied: boolean;
    try {
      applied = await applyMode(conn, sessionId, mode);
    } catch (error: unknown) {
      if (!keyRejected || !(error instanceof AcpTurnFailure)) throw error;
      emitError(error.message, error.code);
      return false;
    }
    if (applied) acknowledgedMode = mode;
    else if (config.requireConfirmedMode) stopProcess(target);
    return applied;
  };

  const setModel = async (model: string): Promise<boolean> => {
    const conn = gen.connection;
    const id = sessionId;
    if (!conn || !id || !setupComplete || !isLive(gen)) return false;
    const option = optionFor('model');
    const configId =
      typeof option?.['id'] === 'string' ? option['id'] : 'model';
    try {
      if (profile.strictAdvertisedControls) {
        requireAdvertisedConfig(option, 'model', model);
      } else if (config.requireAdvertisedModel) {
        requireOfferedModel(model);
      }
      await writeConfig(
        conn,
        id,
        configId,
        model,
        option ? advertisedValuesOf(option) : [],
        true,
      );
      acknowledgedModel = model;
      emit({ type: 'configChanged' });
      return true;
    } catch (error: unknown) {
      if (!(error instanceof AcpTurnFailure)) throw error;
      emitError(error.message, error.code);
      return false;
    }
  };

  const setEffort = async (effort: string | undefined): Promise<boolean> => {
    const conn = gen.connection;
    const id = sessionId;
    if (!conn || !id || !setupComplete || !isLive(gen)) return false;
    const modelId = optionFor('model')?.['id'];
    // The model entry is the binding one; an effort change never resends it.
    const entries = (
      profile.sessionConfig?.({
        ...options,
        model: sessionModel(),
        reasoningEffort: effort,
      }) ?? []
    ).filter(
      (entry) => entry.configId !== 'model' && entry.configId !== modelId,
    );
    try {
      const applied = await applyConfigEntries(conn, id, entries);
      acknowledgedEffort = { value: effort };
      if (entries.length > 0) emit({ type: 'configChanged' });
      return applied;
    } catch (error: unknown) {
      if (
        (!keyRejected && !profile.strictAdvertisedControls) ||
        !(error instanceof AcpTurnFailure)
      ) {
        throw error;
      }
      emitError(error.message, error.code);
      return false;
    }
  };

  /** Mode ids: the session's `modes`, else the values of a `mode` config option. */
  const getModes = (): readonly string[] => {
    if (advertisedModes.length > 0) return advertisedModes;
    const option = optionFor('mode');
    return option ? advertisedValuesOf(option) : [];
  };

  const getModels = (): readonly AcpModelEntry[] => {
    if (advertisedModels.length > 0) return advertisedModels;
    const option = optionFor('model');
    if (!option) return [];
    const current = option['currentValue'];
    return modelEntriesOf(option).map((entry) =>
      entry.id === current ? { ...entry, isDefault: true } : entry,
    );
  };

  const getReportedState = (): ReturnType<AcpSession['getReportedState']> => {
    const currentModel = optionFor('model')?.['currentValue'];
    const model =
      reportedModelId ??
      (typeof currentModel === 'string' && currentModel ? currentModel : null);
    const effortConfigId = profile.effortConfigId;
    const effortOption =
      effortConfigId === undefined
        ? undefined
        : advertisedConfig.find(
            (option) =>
              option['id'] === effortConfigId ||
              (profile.strictAdvertisedControls &&
                option['category'] === effortConfigId),
          );
    const currentEffort = effortOption?.['currentValue'];
    const effort =
      typeof currentEffort === 'string' && currentEffort ? currentEffort : null;
    const supported = effortOption ? advertisedValuesOf(effortOption) : [];
    return {
      model,
      effort,
      efforts:
        supported.length > 0
          ? { provenance: 'native', supported, default: null }
          : { provenance: 'unknown' },
    };
  };

  /**
   * The first generation's setup, shared by every `start()` call: a second
   * concurrent setup would open another SDK connection on the same byte
   * stream and fail on its locked reader (PR #1445 review). A respawn runs
   * its own setup.
   */
  let initialSetup: Promise<AcpSessionStart> | undefined;

  return {
    start: () =>
      (initialSetup ??= runSetup(
        options.resumeSessionId,
        options.attachFailure ?? 'new-session',
      )),
    prompt,
    canSteer,
    steer,
    interrupt,
    supportsInterrupt: () =>
      cancelBehavior === 'await-reply' &&
      setupComplete &&
      isLive(gen) &&
      !signal.aborted,
    getTurnId: () => currentTurnId,
    setMode: setModeOnSession,
    get currentModeId() {
      return isLive(gen) ? (gen.mode?.id ?? null) : null;
    },
    trackPermission: (permission) => {
      livePermission = permission;
    },
    setModel,
    confirmedModel: () => {
      const write = gen.modelWrite;
      if (!isLive(gen) || write?.acceptUpdatesUntil === undefined) return null;
      if (
        write.reportedModel !== undefined &&
        write.reportedModel !== write.model
      )
        return null;
      return write.model;
    },
    setEffort,
    getAgentCapabilities: () => gen.init?.agentCapabilities ?? undefined,
    getModes,
    getModels,
    getReportedState,
    prepareSlashMode: async (abort) => {
      const target = gen;
      const conn = target.connection;
      const id = sessionId;
      const permission = livePermission;
      const sequence = promptSequence;
      const ready = () =>
        !abort.aborted &&
        !signal.aborted &&
        !keyRejected &&
        target === gen &&
        isLive(target) &&
        setupComplete &&
        sessionId === id &&
        !turnAccepted &&
        !promptInFlight &&
        livePermission === permission &&
        sequence === promptSequence;
      if (profile.vendor !== 'antigravity' || !conn || !id || !ready())
        throw new Error('Session unavailable for command');
      const mode = profile.turnStartMode?.({ ...options, permission });
      if (mode && !(await switchMode(conn, id, mode)).ok)
        throw new Error('Command mode switch failed');
      const expectedMode = mode ?? target.mode?.id;
      // This closure is the only path that skips the ordinary per-turn mode RPC.
      // Check before allocating a turn. Antigravity has no other pre-send awaits.
      return (input) => {
        if (
          !ready() ||
          target.mode?.id !== expectedMode ||
          (config.requireConfirmedMode &&
            (!target.requiredModeId ||
              target.mode?.id !== target.requiredModeId))
        )
          throw new Error('Session changed during command preparation');
        void prompt(input, true);
      };
    },
    getAvailableCommandsSnapshot: () => chatCommandsSnapshot,
    getCommandsVersion: () => commandsVersion,
    hasPendingInstructions: () => !!pendingInstructions,
    onCommandsUpdated: (listener) => {
      commandsListeners.add(listener);
      return () => commandsListeners.delete(listener);
    },
    getAvailableCommands: () => availableCommands,
    get exited() {
      return gen.transport.exited;
    },
    get stopped() {
      return (
        gen.transport.stopped ?? gen.transport.exited.then(() => undefined)
      );
    },
    get spawned() {
      // An in-memory transport (specs) has no spawn to wait for.
      return gen.transport.spawned ?? Promise.resolve(gen.transport.getPid());
    },
    isClosed: () => !isLive(gen),
    isSetupComplete: () => setupComplete,
    // A respawn before `session/prompt` is part of the turn too.
    isTurnRunning: () => promptInFlight || turnAccepted,
    getSessionId: () => sessionId,
    attachedMcpServers: () => sentMcpServers,
    getPid: () => gen.transport.getPid(),
    getProcessGeneration: () => gen.number,
    getReplay: () => replay,
  };
}
