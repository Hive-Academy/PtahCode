import type { BotRepository } from '@ptah-extension/persistence-sqlite';
import type {
  BotCallerCap,
  BotDiagnostic,
  BotEditable,
  BotLaneRuntime,
  BotLaneTarget,
  BotResolvedConfig,
  BotRolloverPrompt,
  BotRuntime,
  BotScope,
  BotSkillRef,
  BotSourceRef,
  BotsPreviewImportParams,
  InlineImageAttachment,
  RpcUserErrorCode,
} from '@ptah-extension/shared';

/** Advertised capabilities only; omitted lists mean unknown, not unsupported. */
export interface BotRuntimeCapabilities {
  readonly models?: readonly string[];
  readonly modelTiers?: readonly NonNullable<BotLaneRuntime['modelTier']>[];
  readonly efforts?: readonly string[];
}

/** Public provider connection identity and model identities, without credentials. */
export interface BotMainProviderChoice {
  readonly providerId: string;
  readonly label: string;
  readonly capabilities: BotRuntimeCapabilities;
}

/** A system CLI installation or ptah-cli registry identity; never a command. */
export interface BotLaneChoice {
  readonly target: BotLaneTarget;
  readonly label: string;
  readonly available: boolean;
  readonly capabilities: BotRuntimeCapabilities;
}

/** Partial catalog data remains usable; failures must have explicit diagnostics. */
export interface BotCatalogSnapshot {
  readonly status: 'available' | 'partial' | 'unavailable';
  readonly mainProviders: readonly BotMainProviderChoice[];
  readonly lanes: readonly BotLaneChoice[];
  readonly skills: readonly BotEditable['skills'][number][];
  readonly toolIds: readonly string[];
  readonly diagnostics: readonly BotDiagnostic[];
}

/**
 * Enumerates trusted catalogs without spawning or checking credentials.
 * With a selection, also diagnoses unknown/unavailable identities and unsupported
 * capabilities without rejecting or rewriting the selection. Dependency failures
 * return partial/unavailable snapshots with diagnostics, never silent empty lists.
 */
export interface BotCatalogPort {
  isHostDeniedTool?(id: string): boolean;
  read(
    scope: BotScope,
    selection?: Pick<BotEditable, 'runtime' | 'skills' | 'toolRequirements'>,
  ): Promise<BotCatalogSnapshot>;
}

/** An untrusted source item with its stable tuple and content fingerprint. */
export interface BotSourceItem {
  readonly source: BotSourceRef;
  readonly fingerprint: string;
  readonly raw: unknown;
}

/** Preserve duplicate items and malformed content for application preview checks. */
export interface BotSourceSnapshot {
  readonly items: readonly BotSourceItem[];
  readonly diagnostics: readonly BotDiagnostic[];
}

/**
 * Reads existing preset/proposal containers only, without modifying their stores.
 * Selectors are shared source identities, never caller-supplied file paths. The
 * proposal selector carries a workspaceRoot: authorize it through
 * BotWorkspaceAuthorizationPort before any proposal read.
 * Each item carries its full BotSourceRef; raw data must be validated before use.
 * Missing/malformed sources are reported through diagnostics, not empty success.
 */
export interface BotSourceReaderPort {
  read(source: BotsPreviewImportParams['source']): Promise<BotSourceSnapshot>;
}

/**
 * Authorizes an exact open root, rejecting traversal, descendants and closed roots.
 * Returns the stored/open-folder spelling, including Windows casing, for exact
 * repository scope comparisons. This is lexical authorization, not realpath access.
 * An unauthorized root is refused rather than returned or silently normalized.
 */
export interface BotWorkspaceAuthorizationPort {
  authorize(workspaceRoot: string): Promise<string>;
}

/**
 * Repository-owned avatar operations: stage validated bytes, read scoped bytes,
 * and claim an image atomically through save with the owning definition/revision.
 * No separate claim operation or second asset repository is introduced.
 */
export type BotStagedAssetOperations = Pick<
  BotRepository,
  'stageAvatar' | 'readAvatar' | 'save'
>;

/**
 * Policy provider port implemented by the chat host over SQLite.
 * Kept solely for `libs/backend/rpc-handlers` (`SqliteBotRunPolicyProvider`)
 * until that adapter drops its duplicate `implements` clause.
 */
export interface BotRunPolicyProviderPort {
  lookup(ids: { readonly routingId?: string; readonly sessionId?: string }):
    | { readonly kind: 'none' }
    | {
        readonly kind: 'active';
        readonly botId: string;
        readonly runId: string;
        readonly policy: {
          readonly mode: 'ask' | 'auto' | 'deny';
          readonly initialLevel: 'ask' | 'yolo';
          readonly allow: readonly string[];
          readonly deny: readonly string[];
          readonly hostDeny: readonly string[];
        };
      }
    | { readonly kind: 'refused'; readonly reason: string }
    | { readonly kind: 'unavailable'; readonly reason: string };
}

export interface BotHostResolveInput {
  readonly botId: string;
  readonly workspaceRoot: string;
  readonly runtime: BotRuntime;
  readonly skills: readonly BotSkillRef[];
}

export type BotHostResolution =
  | {
      readonly ok: true;
      readonly runtime: 'claude-sdk';
      readonly providerId: string;
      readonly model: string;
      readonly effort?: string;
      readonly accountLabel?: string;
      readonly hostDeny: readonly string[];
    }
  | {
      readonly ok: false;
      readonly code:
        | 'BOT_RUNTIME_UNSUPPORTED'
        | 'BOT_RESOURCE_MISSING'
        | 'BOT_POLICY_UNAVAILABLE';
      readonly reason: string;
    };

export interface BotHostStartInput {
  readonly botId: string;
  readonly botName: string;
  readonly botRevision: number;
  readonly conversationId: string;
  readonly linkId: string;
  readonly tabId: string;
  readonly workspaceRoot: string;
  readonly runId: string;
  readonly prompt: string;
  /** Files of the run's message; absent when it has none. */
  readonly files?: readonly string[];
  /** Inline images of the run's message; absent when it has none. */
  readonly images?: readonly InlineImageAttachment[];
  readonly systemPrompt: string;
  readonly config: BotResolvedConfig;
  readonly isRolloverKickoff?: boolean;
  readonly signal?: AbortSignal;
}

export type BotHostStartResult =
  | {
      readonly started: true;
      readonly sessionId?: string;
    }
  | {
      readonly started: false;
      readonly code: RpcUserErrorCode;
      readonly reason: string;
      /**
       * True only when the host explicitly confirmed no SDK query was launched
       * and no prompt was delivered (never set on thrown exceptions).
       */
      readonly confirmedNotDelivered?: boolean;
    };

export interface BotHostSendInput {
  readonly botId: string;
  readonly botName: string;
  readonly botRevision: number;
  readonly conversationId: string;
  readonly linkId: string;
  readonly tabId: string;
  readonly sessionId: string;
  readonly workspaceRoot: string;
  readonly runId: string;
  readonly prompt: string;
  /** Files of the run's message; absent when it has none. */
  readonly files?: readonly string[];
  /** Inline images of the run's message; absent when it has none. */
  readonly images?: readonly InlineImageAttachment[];
  readonly systemPrompt: string;
  readonly config: BotResolvedConfig;
  readonly signal?: AbortSignal;
}

export type BotHostSendResult =
  | { readonly sent: true }
  | {
      readonly sent: false;
      readonly code: RpcUserErrorCode;
      readonly reason: string;
      /**
       * True only when the host explicitly confirmed no prompt was delivered
       * to the session (never set on thrown exceptions).
       */
      readonly confirmedNotDelivered?: boolean;
    };

export interface BotHostSummarizeInput {
  readonly botId: string;
  readonly botName: string;
  readonly conversationId: string;
  readonly linkId: string;
  readonly tabId: string;
  readonly sessionId: string;
  readonly workspaceRoot: string;
  readonly runId?: string;
  readonly prompt: string;
  readonly systemPrompt: string;
  readonly config: BotResolvedConfig;
  readonly maxChars: number;
  readonly timeoutMs: number;
}

export type BotHostSummarizeResult =
  | { readonly ok: true; readonly text: string }
  | {
      readonly ok: false;
      readonly code?: RpcUserErrorCode;
      readonly reason: string;
    };

export type BotHostTurnOutcome =
  'completed' | 'failed' | 'stopped' | 'interrupted';

export type BotHostEvent =
  | {
      readonly type: 'session-bound';
      readonly tabId: string;
      readonly sessionId: string;
    }
  | {
      readonly type: 'turn-settled';
      readonly tabId?: string;
      readonly sessionId: string;
      readonly runId?: string;
      readonly outcome: BotHostTurnOutcome;
      readonly errorCode?: RpcUserErrorCode;
      readonly error?: string;
      readonly promptTooLong?: boolean;
      readonly contextUsage?: BotRolloverPrompt;
      /** Tokens and cost the runtime reported for this turn. */
      readonly usage?: {
        readonly inputTokens?: number;
        readonly outputTokens?: number;
        readonly costUsd?: number;
      };
      /** Final assistant text of this turn. */
      readonly resultText?: string;
    }
  | {
      readonly type: 'session-ended';
      readonly tabId?: string;
      readonly sessionId: string;
      readonly reason?: string;
      readonly errorCode?: RpcUserErrorCode;
      readonly retirementId?: string;
    };

export interface BotHostIdentity {
  readonly pid: number;
  readonly startedAt: number;
}

/**
 * Scope-free tombstone lookup for bot-owned session cleanup. Returns `true`
 * only when a row for `id` exists and has `deleted_at` set; active, archived,
 * and missing bots all return `false`.
 */
export interface BotTombstoneReader {
  isTombstoned(id: string): boolean;
}

/**
 * Host-neutral session runtime port for bot conversations. Implemented by
 * `rpc-handlers` over `ChatSessionService` and SDK lifecycle registries.
 */
export interface BotSessionHostPort {
  resolve(input: BotHostResolveInput): Promise<BotHostResolution>;
  start(input: BotHostStartInput): Promise<BotHostStartResult>;
  send(input: BotHostSendInput): Promise<BotHostSendResult>;
  retireForRevision(
    tabId: string,
    sessionId: string,
    retirementId?: string,
  ): Promise<void>;
  /** Interrupts and retires a session before `sessionId` is bound, confirming termination. */
  retireUnboundSession?(tabId: string): Promise<boolean>;
  interruptTurn(sessionId: string): Promise<boolean>;
  end(sessionId: string): Promise<void>;
  contextUsage(sessionId: string): BotRolloverPrompt | null;
  summarize(input: BotHostSummarizeInput): Promise<BotHostSummarizeResult>;
  subscribe(listener: (event: BotHostEvent) => void): () => void;
  /** Optional live turn check used by `status()` when comparing missed events. */
  isTurnActive?(sessionId: string): boolean;
  /** Optional host process liveness probe used by `reconcile()`. */
  isProcessAlive?(
    pid: number,
    startedAt: number | null,
  ): Promise<boolean> | boolean;
  /** Optional cross-host rollover liveness probe used by `reconcile()`. */
  isRolloverOwnerAlive?(
    conversationId: string,
    token: string,
  ): Promise<boolean> | boolean;
  /** Optional host process identity for run claims and reconcile comparisons. */
  hostIdentity?(): BotHostIdentity;
}

export type BotDelegationCallerResolution =
  | {
      readonly ok: true;
      readonly cap: BotCallerCap;
      /** Working tree of the session; null when it is unknown. */
      readonly workspaceRoot: string | null;
    }
  | {
      readonly ok: false;
      readonly code: 'BOT_DELEGATION_CALLER_UNSUPPORTED';
      readonly reason: string;
    };

/**
 * Reads the live limits of a session that wants to delegate a task. Only a live
 * Claude SDK chat session has limits a bot run can carry: the host refuses an
 * unattended or cron session, a CLI lane, a bot session and an unknown id.
 * `cap.callerSessionId` must equal the given id. `reason` is shown to the
 * caller, so it holds no path and no raw error text.
 */
export interface BotDelegationCallerPort {
  resolveCaller(callerSessionId: string): BotDelegationCallerResolution;
}

/** Most delegated runs (queued or active) at one time. */
export interface BotDelegationLimits {
  /** Per bot. */
  readonly maxParallel: number;
  /** Per host, over all bots. */
  readonly maxParallelTotal: number;
}

/** Predicate reporting whether bot conversation execution is admitted on this host. */
export type BotExecutionAvailabilityPredicate = () => boolean;

/** Host-neutral identities shared by Electron and CLI composition roots. */
export const BOTS_TOKENS = {
  APPLICATION: Symbol.for('PtahBotApplication'),
  CONVERSATION: Symbol.for('PtahBotConversation'),
  SOURCE_READER: Symbol.for('PtahBotSourceReader'),
  CATALOG: Symbol.for('PtahBotCatalog'),
  WORKSPACE_AUTHORIZATION: Symbol.for('PtahBotWorkspaceAuthorization'),
  SESSION_HOST: Symbol.for('PtahBotSessionHost'),
  DELEGATION: Symbol.for('PtahBotDelegation'),
  DELEGATION_CALLER: Symbol.for('PtahBotDelegationCaller'),
  /** Multi-registration: `BotRetentionParticipant` owners of bot data. */
  RETENTION_PARTICIPANT: Symbol.for('PtahBotRetentionParticipant'),
} as const;
