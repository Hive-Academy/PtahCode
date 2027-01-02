import type { LiveChatSession } from '@ptah-extension/platform-core';
import {
  streamCodexChatTurn,
  type CodexChatSession,
} from './codex-chat-turn-stream';
import type { NativeChatAdapter } from './routing-agent-adapter';
import type { SessionTurnStateRegistry } from '../helpers/session-turn-state.registry';
import type { SessionEndCallbackRegistry } from '../helpers/session-end-callback-registry';
import type { SessionIdResolvedCallbackRegistry } from '../helpers/session-id-resolved-callback-registry';
import type { SdkAdapterEvents } from '../helpers/sdk-adapter-events.service';
import type { Logger } from '@ptah-extension/vscode-core';
import { randomUUID } from 'node:crypto';
import type { DependencyContainer } from 'tsyringe';
import {
  CODEX_RUNTIME_TOKENS,
  CodexRequestRejectedError,
  CodexTurnTooLargeError,
  isCodexResumeProfileChangedError,
  isCodexSpawnRefusal,
  type ApprovalSink,
  type CodexContext,
  type CodexExecutionProfile,
  type CodexModelInfo,
  type CodexMcpSecrets,
  type CodexApiLaunchCredentialPort,
  type CodexSelection,
  type CodexRuntime,
  type CodexThreadIdentity,
  type CodexThreadLimits,
  type CodexTurnInput,
} from '@ptah-extension/codex-runtime';
import {
  isChatBuiltinCommand,
  isCodexConnectionId,
  SessionId,
  type IAgentAdapter,
  type AgentModelInfo,
  type AgentSessionStartConfig,
  type AgentSessionResumeConfig,
  type ChatQuestionCards,
  type FlatStreamEventUnion,
  type PermissionChangeSource,
  type PermissionLevel,
  type ProviderInfo,
  type QueuedFollowUpStateChange,
  type QueuedFollowUpSnapshot,
  type SessionEndCause,
  type SteerQueuedFollowUpResult,
} from '@ptah-extension/shared';
import type {
  CodexChatEventCallbacks,
  CodexChatTurnIdentity,
} from './codex-chat-events';
import {
  CodexChatApprovalSink,
  type CodexChatApprovalPresentation,
  type CodexChatApprovalFollowUp,
} from './codex-chat-approval-sink';
import {
  sessionApprovalKey,
  type SessionApprovalRouter,
} from './session-approval-router';
import { CodexChatAdapterError } from './codex-chat-adapter-error';
import {
  CodexChatSessionControls,
  type TrackedSession as ControlledSession,
  type OpeningSession,
} from './codex-chat-session-controls';
import { z } from 'zod';
import type { RestoredChildLimit } from '../permission/restore-child-limit';
import {
  publishUntilAdmitted,
  startUntilAdmitted,
  type CodexChatAdmission,
} from './codex-chat-admission';
import { CodexChatPeerQueue } from './codex-chat-peer-queue';
import { SessionAdmissionRefusedError } from '../errors/session-admission-refused.error';
import {
  CodexSessionUsageOwner,
  type CodexTurnDuration,
  type CodexUsageAttribution,
  type CodexUsageCheckpoint,
} from './codex-session-usage-owner';

type SessionUsage = { readonly usageRef?: string };
type Session = CodexChatSession & SessionUsage;
type TrackedSession = ControlledSession & SessionUsage;

export interface CodexChatMetadataPort {
  save(
    sessionId: SessionId,
    identity: CodexThreadIdentity,
    title?: string,
    questionCards?: ChatQuestionCards,
  ): Promise<void>;
  /** Reads persisted page-question mode for metadata-only resume when available. */
  readQuestionCards?(
    sessionId: SessionId,
  ): Promise<ChatQuestionCards | undefined>;
  /** Called once for a completed native turn. Optional for older host fakes. */
  completedTurn?(sessionId: SessionId): Promise<void>;
  readUsage?(sessionId: SessionId): Promise<{
    checkpoint?: unknown;
    /** Turn time stored beside the checkpoint; absent on older rows. */
    duration?: unknown;
    messageCount: number;
  }>;
  persistUsage?(
    sessionId: SessionId,
    checkpoint: CodexUsageCheckpoint,
    duration?: CodexTurnDuration,
    /** Admitted account and payer for this session's usage. */
    attribution?: CodexUsageAttribution,
  ): Promise<void>;
  /** Store only the turn-time record (max wins). Optional for older hosts. */
  persistDuration?(
    sessionId: SessionId,
    duration: CodexTurnDuration,
  ): Promise<void>;
}

/** Composition owns registration; every scope must bind this sink before resolving runtime. */
export interface CodexChatScope {
  readonly container: DependencyContainer;
  /** Close the owned runtime, then dispose its container, including failed opens. */
  dispose(): Promise<void>;
}

export interface CodexChatAdapterPorts {
  readonly logger: Logger;
  /** Injectable filesystem lookup for approval containment. Defaults to node realpath. */
  readonly resolveApprovalPath?: (value: string) => Promise<string>;
  readonly info: ProviderInfo;
  /** Check the live App Server payer and current home admission at open and dispatch.
   * `signal` aborts when the open is cancelled; a read that fails after it
   * aborted is shutdown fallout, not an account-status failure. */
  resolveBilling?(
    context: CodexContext,
    home: string,
    signal?: AbortSignal,
  ): Promise<{
    readonly billingMode: 'api-key' | 'subscription' | 'unknown';
    readonly ownerKey?: string;
  }>;
  /** Throws the host's coded option error for unreviewed keys; strips ambient keys. */
  checkOptions(config: AgentSessionResumeConfig): void;
  /**
   * Restores the stored limit of a child session on resume, before the profile
   * is built and the resume is admitted. Returns the resolved level and the
   * release of the registered limit, or `undefined` when the session has no
   * limit. A rejection refuses the resume (fail closed).
   */
  restoreChildLimit?(
    sessionId: SessionId,
    tabId: string | undefined,
    callerLevel?: RestoredChildLimit['level'],
  ): Promise<RestoredChildLimit | undefined>;
  /** Persist the user's child-tab choice under the native thread id. */
  persistChildUserLevel?(
    sessionId: SessionId,
    level: RestoredChildLimit['level'],
  ): Promise<void>;
  /** Reports a live level change after it succeeded; it must not throw. */
  notifyLevelChange?(
    sessionId: SessionId,
    level: PermissionLevel,
    source: PermissionChangeSource,
  ): void;
  /** Build a validated profile from this session (never focused provider state).
   * Load native resume identity, enforce immutable home/workspace/provider, and
   * reject unsupported caller options rather than dropping them. */
  profile(
    config: AgentSessionStartConfig | AgentSessionResumeConfig,
    sessionId?: SessionId,
  ): Promise<{
    readonly profile: CodexExecutionProfile & {
      readonly disabledUserMcpServers?: readonly string[];
      readonly admitChatDispatch?: (
        home: string,
        connection: string,
      ) => Promise<boolean>;
    };
    /** Host-local only. Never persist or send these through MCP or chat RPC. */
    readonly apiLaunch?: {
      readonly selection: CodexSelection;
      readonly apiCredential: CodexApiLaunchCredentialPort;
    };
    /** Admitted once for this open, independent of live billing checks. */
    readonly usageRef?: string;
    readonly billingMode?: 'subscription' | 'api-key' | 'unknown';
    /** Owner key of an API-key home, resolved with the billing mode. */
    readonly ownerKey?: string;
    readonly resume?: CodexThreadIdentity;
    /** Resolved MCP secrets for this open only; never stored, logged or persisted. */
    readonly secrets?: CodexMcpSecrets;
    /** Usage limits for this open; they never change the profile fingerprint. */
    readonly threadLimits?: CodexThreadLimits;
    /** Electron main chat waits for its authenticated Ptah catalog before turn/start. */
    readonly awaitPtahCatalog?: (signal: AbortSignal) => Promise<boolean>;
    /** Releases only this open's Ptah credential, including failed pre-stage opens. */
    readonly releasePtahCredential?: () => void;
  }>;
  createScope(sink: ApprovalSink): CodexChatScope;
  /** Host-owned resolution for a session scope; absent hosts resolve the runtime token. */
  readonly resolveRuntime?: (
    scope: DependencyContainer,
    consumer: 'chat' | 'gateway',
  ) => CodexRuntime;
  readonly metadata: CodexChatMetadataPort;
  /** Only the routing surface the adapter and hosts call; keeps the router fakeable. */
  readonly approvals: Pick<
    SessionApprovalRouter,
    'register' | 'respond' | 'cancelPrompt'
  >;
  readonly presentation: CodexChatApprovalPresentation;
  readonly replacement: Pick<
    CodexChatApprovalFollowUp,
    'validateReplacement' | 'failed'
  >;
  /**
   * `turn` is the native App Server turn (turn/start receipt) the callbacks belong to.
   * It is undefined only for session-level errors raised outside a turn.
   * `billingMode` is the payer the turn was dispatched under; absent outside a turn.
   */
  callbacks(
    sessionId: SessionId,
    turn: CodexChatTurnIdentity | undefined,
    billingMode?: 'subscription' | 'api-key' | 'unknown',
  ): CodexChatEventCallbacks;
  /**
   * Optional host observer. `opened` stages the native session before metadata persistence
   * (fresh or resumed), using its prepared profile. `closed` releases staged state on a
   * failed/cancelled open or when the published session leaves the adapter. Failures before
   * staging call neither hook; a losing open does not close a published winner's state.
   */
  readonly sessions?: CodexChatSessionLifecycle;
  /** Holds `AskUserQuestion` / `requestUserInput` cards for page-question tabs. */
  readonly holdPageQuestions?: (tabId: string) => () => void;
  readonly driver: CodexChatDriverGate;
  /** Drain follow-up streams into the same chat channel as the initial stream. */
  publish(
    sessionId: SessionId,
    stream: AsyncIterable<FlatStreamEventUnion>,
  ): Promise<void>;
  /** Deliver standalone UI chunks without ending the native turn or session. */
  publishNotice?(
    sessionId: SessionId,
    events: readonly FlatStreamEventUnion[],
  ): Promise<void>;
}

export interface CodexChatSessionLifecycle {
  opened(
    sessionId: SessionId,
    prepared: Awaited<ReturnType<CodexChatAdapterPorts['profile']>>,
  ): void;
  closed(sessionId: SessionId): void;
}

export interface CodexChatDriverLease {
  release(): void;
}

export interface CodexChatDriverGate {
  admit(
    sessionId: SessionId,
    context: {
      tabId?: string;
      consumer: 'chat' | 'gateway';
      kind: 'start' | 'resume';
    },
  ): Promise<CodexChatDriverLease>;
}

/** Thin native consumer. No SDK, proxy, transcript storage, or protocol parsing. */
export class CodexChatAdapter implements NativeChatAdapter {
  private readonly sessions = new Map<SessionId, TrackedSession>();
  private readonly runtimeContexts = new WeakMap<CodexContext, CodexContext>();
  private readonly opening = new Map<string, OpeningSession>();
  private disposed = false;
  private generation = 0;
  private resolved?: Parameters<
    IAgentAdapter['setSessionIdResolvedCallback']
  >[0];
  private compactionStart?: Parameters<
    IAgentAdapter['setCompactionStartCallback']
  >[0];
  private stats?: Parameters<IAgentAdapter['setResultStatsCallback']>[0];
  private readonly controls: CodexChatSessionControls;
  private readonly peerQueue: CodexChatPeerQueue;
  private readonly answerCancellation = new WeakMap<Session, AbortController>();
  private readonly followUpListeners = new Set<
    (change: QueuedFollowUpStateChange) => void
  >();
  private missingUsageStoreReported = false;
  private readonly usagePersistenceDisabled =
    new WeakSet<CodexSessionUsageOwner>();

  effectiveRoute(sessionId: string) {
    const id = this.resolveLiveSessionId(sessionId);
    const session = id && this.sessions.get(id);
    if (!session || session.closing || session.abort.signal.aborted)
      return undefined;
    const runtime =
      this.runtimeContexts.get(session.context) ?? session.context;
    const port: CodexContext & {
      effectiveRoute?: () =>
        | {
            target: string;
            model: string;
            permission: NonNullable<CodexContext['turnPermissionLevel']>;
            network: 'allow' | 'deny';
          }
        | undefined;
    } = runtime;
    return port.effectiveRoute?.();
  }

  /** Trusted live level for a native chat session, including runtime changes. */
  getPermissionLevel(
    sessionId: string,
  ): 'ask' | 'auto-edit' | 'yolo' | 'plan' | undefined {
    return SessionId.validate(sessionId)
      ? this.sessions.get(sessionId)?.context.turnPermissionLevel
      : undefined;
  }

  /** The latest level that was set, also when a running turn keeps an older one. */
  configuredPermissionLevel(
    sessionId: string,
  ): 'ask' | 'auto-edit' | 'yolo' | 'plan' | undefined {
    return SessionId.validate(sessionId)
      ? this.sessions.get(sessionId)?.settings.permissionLevel
      : undefined;
  }

  /**
   * Live native session id for a Ptah MCP caller id. The Codex MCP URL
   * carries the chat tab id when one exists, else the session id
   * (`ptahMcpSessionUrl`). Returns an id only for a session this adapter
   * holds now; an unknown, closed, or ambiguous caller yields `undefined`.
   */
  findLiveChatSessions(callerId: string): LiveChatSession[] {
    const matches: LiveChatSession[] = [];
    for (const session of this.sessions.values()) {
      if (session.consumer !== 'chat' || session.abort.signal.aborted) continue;
      if (session.id !== callerId && session.tabId !== callerId) continue;
      matches.push({
        runtime: 'codex-app-server',
        sessionId: session.id,
        tabId: session.tabId,
        workspaceRoot: session.profile.workspaceId,
        cwd: session.profile.cwd,
        model: session.settings.model,
        permissionLevel: session.context.turnPermissionLevel,
      });
    }
    return matches;
  }

  resolveLiveSessionId(callerId: string): SessionId | undefined {
    if (callerId.trim() === '') return undefined;
    if (SessionId.validate(callerId) && this.sessions.has(callerId)) {
      return callerId;
    }
    let match: SessionId | undefined;
    for (const session of this.sessions.values()) {
      if (session.tabId !== callerId) continue;
      if (match !== undefined) return undefined;
      match = session.id;
    }
    return match;
  }

  constructor(
    private readonly ports: CodexChatAdapterPorts,
    private readonly turnState: Pick<
      SessionTurnStateRegistry,
      | 'markGenerating'
      | 'settleTurn'
      | 'recordFailure'
      | 'forceIdle'
      | 'openTurn'
    >,
    private readonly sessionIdResolvedRegistry?: Pick<
      SessionIdResolvedCallbackRegistry,
      'notifyAll'
    >,
    /**
     * Provider-neutral turn lifecycle. The host binds the shared bus so a
     * native terminal reaches the same consumers as a Claude Stop hook
     * (child-session settlement included).
     */
    private readonly turnLifecycle?: Pick<
      SdkAdapterEvents,
      'emitTurnEnded' | 'emitTurnFailed'
    >,
    /** Told when a closed tab ends a session, as Claude and Pi sessions do. */
    private readonly sessionEndRegistry?: Pick<
      SessionEndCallbackRegistry,
      'notifyAll'
    >,
  ) {
    this.peerQueue = new CodexChatPeerQueue(this.ports.logger);
    this.controls = new CodexChatSessionControls({
      sessions: this.sessions,
      opening: this.opening,
      ports: this.ports,
      session: (id) => this.session(id),
      unsupported: (operation) => this.unsupported(operation),
      failure: (error, operation) => this.failure(error, operation),
      safe: (operation, action) => this.safe(operation, action),
      close: (session) => this.close(session),
      interruptCurrentTurn: (id) => this.interruptCurrentTurn(id),
      compactionStart: () => this.compactionStart,
      ended: (session, cause) =>
        this.sessionEndRegistry?.notifyAll({
          sessionId: session.id,
          workspaceRoot: session.profile.cwd,
          cause,
        }),
    });
  }
  get providerId() {
    return this.ports.info.id;
  }
  get info() {
    return this.ports.info;
  }
  async preloadSdk(): Promise<void> {
    /* No SDK modules belong to this consumer. */
  }
  getCliJsPath(): null {
    return null;
  }
  async initialize(): Promise<boolean> {
    return !this.disposed;
  }
  async verifyInstallation(): Promise<boolean> {
    return this.unsupported('verifyInstallation');
  }
  getHealth(): ReturnType<IAgentAdapter['getHealth']> {
    return {
      status: this.disposed ? 'disabled' : 'available',
      lastCheck: Date.now(),
    };
  }
  async getSupportedModels(): ReturnType<IAgentAdapter['getSupportedModels']> {
    return this.unsupported('getSupportedModels');
  }
  async getDefaultModel(): Promise<string> {
    return this.unsupported('getDefaultModel');
  }
  async getApiModels(): ReturnType<IAgentAdapter['getApiModels']> {
    return this.unsupported('getApiModels');
  }
  async reset(): Promise<void> {
    this.disposed = true;
    const generation = ++this.generation;
    for (const opening of new Set(this.opening.values()))
      opening.abortController.abort();
    await Promise.all(
      [...this.sessions.values()].map((session) => this.close(session)),
    );
    if (this.generation === generation) this.disposed = false;
  }
  dispose(): void {
    this.generation++;
    this.disposed = true;
    for (const opening of new Set(this.opening.values()))
      opening.abortController.abort();
    for (const session of this.sessions.values()) this.endSession(session.id);
  }

  startChatSession(
    config: AgentSessionStartConfig,
  ): Promise<AsyncIterable<FlatStreamEventUnion>> {
    return this.open(config);
  }
  async resumeSession(
    id: SessionId,
    config: AgentSessionResumeConfig = {},
  ): Promise<AsyncIterable<FlatStreamEventUnion>> {
    if (this.sessions.has(id)) {
      this.ports.checkOptions(config);
      const session = this.session(id);
      const requestedTab = config.tabId?.trim() || undefined;
      const sessionTab = session.tabId?.trim() || undefined;
      if (
        (requestedTab !== undefined && sessionTab !== requestedTab) ||
        (config.consumer !== undefined && config.consumer !== session.consumer)
      ) {
        throw new CodexChatAdapterError('identity-mismatch', 'resume');
      }
      if (session.busy) throw new CodexChatAdapterError('busy', 'turn');
      if (session.blocked || session.closing) {
        throw new CodexChatAdapterError('unavailable', 'turn');
      }
      if (config.questionCards === 'cards') this.releasePageQuestions(session);
      let acquiredRelease: (() => void) | undefined;
      if (!session.releasePageQuestions && config.questionCards === 'page') {
        const pageQuestionsTab = requestedTab || sessionTab;
        if (pageQuestionsTab) {
          acquiredRelease = this.ports.holdPageQuestions?.(pageQuestionsTab);
          session.releasePageQuestions = acquiredRelease;
        }
      }
      try {
        const keys = (['model', 'effort', 'permissionLevel'] as const).filter(
          (key) =>
            config[key] !== undefined && config[key] !== session.settings[key],
        );
        if (keys.length > 0) {
          this.ports.logger.info(
            'Codex chat: changed session options are not applied to the open thread.',
            { code: 'codex-active-resume-options-not-applied', keys },
          );
        }
        // Session-level options are not reapplied to an open thread. Differences
        // from its retained model/effort/permissionLevel are reported by name only;
        // other supported inputs (such as systemPrompt) remain unapplied.
        return this.turn(session, {
          text: config.prompt ?? '',
          attachments: [
            ...(config.files ?? []).map((path) => ({
              type: 'file' as const,
              path,
            })),
            ...(config.images ?? []).map((image) => ({
              type: 'image' as const,
              ...image,
            })),
          ],
        });
      } catch (error) {
        if (acquiredRelease) {
          session.releasePageQuestions = undefined;
          try {
            acquiredRelease();
          } catch (cleanupError) {
            this.failure(cleanupError, 'page question cleanup');
          }
        }
        throw error;
      }
    }
    return this.open(config, id);
  }

  /** Reopens a thread for skill lookup without applying model or effort overrides. */
  async resumeSessionForSkillLookup(
    id: SessionId,
    config: AgentSessionResumeConfig,
  ): Promise<void> {
    if (this.sessions.has(id)) return;
    await this.open(
      { ...config, model: undefined, effort: undefined, prompt: '' },
      id,
      true,
    );
  }

  private async open(
    config: AgentSessionStartConfig | AgentSessionResumeConfig,
    resumeId?: SessionId,
    preserveTurnSettings = false,
  ): Promise<AsyncIterable<FlatStreamEventUnion>> {
    const key = config.tabId ?? resumeId;
    if (!key || this.disposed)
      throw new CodexChatAdapterError('unavailable', 'open');
    if (this.opening.has(key) || (resumeId && this.opening.has(resumeId)))
      throw new CodexChatAdapterError('busy', 'open');
    const opening: OpeningSession = {
      cancelled: false,
      abortController: new AbortController(),
    };
    this.opening.set(key, opening);
    if (resumeId) this.opening.set(resumeId, opening);
    const generation = this.generation;
    let scope: CodexChatScope | undefined;
    let sink: CodexChatApprovalSink | undefined;
    let context: CodexContext | undefined;
    let session: TrackedSession | undefined;
    let stagedId: SessionId | undefined;
    let lease: CodexChatDriverLease | undefined;
    let prepared:
      Awaited<ReturnType<CodexChatAdapterPorts['profile']>> | undefined;
    let releasePageQuestions: (() => void) | undefined;
    let admissionRejected = false;
    let releaseChildLimit: (() => void) | undefined;
    try {
      const consumer = config.consumer ?? 'chat';
      const clientMessageId = z
        .string()
        .min(1)
        .optional()
        .parse(
          'clientMessageId' in config ? config.clientMessageId : undefined,
        );
      const { checkBeforeDispatch, ...hostConfig } = config;
      // Before the profile, so the resume runs at the stored level and not at
      // the saved level of the user, and before the admission, so no turn and
      // no lane can start without the limit.
      const restoredLimit = resumeId
        ? await this.restoreChildLimit(
            resumeId,
            config.tabId,
            config.permissionLevel,
          )
        : undefined;
      releaseChildLimit = restoredLimit?.release;
      this.checkOpening(opening, generation);
      const baseConfig =
        'clientMessageId' in hostConfig
          ? (({ clientMessageId: _clientMessageId, ...rest }) => rest)(
              hostConfig,
            )
          : hostConfig;
      const profileConfig = restoredLimit
        ? { ...baseConfig, permissionLevel: restoredLimit.level }
        : baseConfig;
      const resolved = await this.prepareProfile(profileConfig, resumeId);
      // Profile resolution may supply a catalog default even for an absent model.
      prepared = preserveTurnSettings
        ? {
            ...resolved,
            profile: {
              ...resolved.profile,
              model: undefined,
              effort: undefined,
            },
          }
        : resolved;
      this.checkOpening(opening, generation);
      if (!resumeId) {
        const pageQuestionsTab =
          config.questionCards === 'page' && config.tabId?.trim()
            ? config.tabId
            : undefined;
        if (pageQuestionsTab) {
          releasePageQuestions =
            this.ports.holdPageQuestions?.(pageQuestionsTab);
        }
      }
      if (resumeId) {
        if (this.sessions.has(resumeId)) {
          throw new CodexChatAdapterError('busy', 'open');
        }
        try {
          lease = await this.ports.driver.admit(resumeId, {
            tabId: config.tabId,
            consumer,
            kind: 'resume',
          });
        } catch (error) {
          admissionRejected = true;
          throw error;
        }
        // The limit lasts as long as the session: it goes with the driver lease.
        if (releaseChildLimit) {
          const driverLease = lease;
          const releaseLimit = releaseChildLimit;
          lease = {
            release: () => {
              try {
                driverLease.release();
              } finally {
                releaseLimit();
              }
            },
          };
        }
        this.checkOpening(opening, generation);
      }
      scope = this.createScope(() => sink);
      checkBeforeDispatch?.();
      context = await this.openContext(
        scope,
        prepared,
        consumer,
        preserveTurnSettings,
      );
      const id = SessionId.from(context.identity.threadId);
      const identity = { ...context.identity };
      if (
        (resumeId && id !== resumeId) ||
        identity.providerId !== prepared.profile.providerId ||
        identity.apiTransport !==
          (identity.providerId === 'codex-api' ? 'env-key' : undefined) ||
        identity.normalizedHome !== prepared.profile.normalizedHome
      )
        throw new CodexChatAdapterError('identity-mismatch', 'identity');
      this.checkOpening(opening, generation);
      if (prepared.awaitPtahCatalog) {
        const catalogReady = await prepared.awaitPtahCatalog(
          opening.abortController.signal,
        );
        this.checkOpening(opening, generation);
        if (!catalogReady)
          throw new CodexChatAdapterError('ptah-mcp-unavailable', 'open');
      }
      const billing = await this.requirePayer(
        context,
        identity,
        opening.abortController.signal,
      );
      this.checkOpening(opening, generation);
      const text = config.prompt ?? '';
      const command =
        !resumeId && consumer === 'chat'
          ? /^\/([a-z][\w:@.-]*)(?=\s|$)/i.exec(text.trimStart())?.[1]
          : undefined;
      const skill =
        command && !isChatBuiltinCommand(command)
          ? await context.resolveSkillCommand?.(text)
          : undefined;
      if (command && !skill) {
        throw new CodexChatAdapterError('unsupported-command', 'open', {
          command,
        });
      }
      this.checkOpening(opening, generation);
      if (this.sessions.has(id))
        throw new CodexChatAdapterError('busy', 'open');
      if (!resumeId) {
        try {
          lease = await this.ports.driver.admit(id, {
            tabId: config.tabId,
            consumer,
            kind: 'start',
          });
        } catch (error) {
          admissionRejected = true;
          throw error;
        }
      }
      this.checkOpening(opening, generation);
      // An explicit mode wins over the stored one, which only fills a gap.
      const effectiveQuestionCards: ChatQuestionCards | undefined =
        config.questionCards
          ? config.questionCards
          : resumeId
            ? await this.readStoredQuestionCards(resumeId)
            : undefined;
      this.checkOpening(opening, generation);
      if (
        resumeId &&
        effectiveQuestionCards === 'page' &&
        config.tabId?.trim()
      ) {
        releasePageQuestions = this.ports.holdPageQuestions?.(config.tabId);
      }
      sink = this.buildSink(
        id,
        context,
        prepared.profile.cwd,
        () => session,
        consumer,
      );
      stagedId = id;
      // The Electron host associates the resolved profile object with its tab.
      this.ports.sessions?.opened(id, resolved);
      this.checkOpening(opening, generation);
      await this.persistMetadata(
        id,
        context,
        hostConfig,
        effectiveQuestionCards,
      );
      this.checkOpening(opening, generation);
      let savedUsage:
        | Awaited<ReturnType<NonNullable<CodexChatMetadataPort['readUsage']>>>
        | undefined;
      let readUsageFailed = false;
      try {
        savedUsage = await this.ports.metadata.readUsage?.(id);
      } catch (error) {
        readUsageFailed = true;
        // A failed checkpoint read leaves coverage partial (marked below).
        this.ports.logger.error(
          '[CodexChatAdapter] Native usage checkpoint read failed.',
          error instanceof Error ? error : new Error(String(error)),
        );
      }
      const usageOwner =
        savedUsage?.checkpoint === undefined
          ? new CodexSessionUsageOwner(id, context.identity.threadId)
          : CodexSessionUsageOwner.restore(
              id,
              context.identity.threadId,
              savedUsage.checkpoint,
            );
      // Turn time is kept on its own: a session whose only turns ended
      // before any usage has a duration record and no checkpoint.
      usageOwner.restoreDuration(savedUsage?.duration);
      if (
        readUsageFailed ||
        (resumeId && savedUsage?.checkpoint === undefined)
      ) {
        usageOwner.markMissingCheckpoint();
      }
      if (readUsageFailed) this.usagePersistenceDisabled.add(usageOwner);
      if (usageOwner.getDiagnostics().length) {
        this.ports.logger.warn(
          '[CodexChatAdapter] Native usage coverage is partial.',
          {
            sessionId: id,
            diagnostics: usageOwner.getDiagnostics(),
          },
        );
      }
      if (this.sessions.has(id))
        throw new CodexChatAdapterError('busy', 'open');
      if (!lease) throw new CodexChatAdapterError('unavailable', 'open');
      checkBeforeDispatch?.();
      const published = this.publishSession(
        id,
        this.guardDispatch(context, identity, prepared.profile),
        sink,
        scope,
        prepared,
        usageOwner,
        billing.billingMode,
        billing.ownerKey,
        savedUsage?.messageCount ?? 0,
        lease,
        config.tabId,
      );
      session = published;
      opening.session = published;
      session.releasePageQuestions = releasePageQuestions;
      context.setUserInputAnswerHandler?.((answer) =>
        this.deliverUserInputAnswerWithNotice(published, answer.text),
      );
      this.resolved?.(config.tabId, id);
      this.sessionIdResolvedRegistry?.notifyAll({
        tabId: config.tabId,
        realSessionId: id,
        ...(!resumeId ? { isNewSession: true as const } : {}),
        timestamp: Date.now(),
      });
      const attachments = prepared.profile.attachments;
      const firstTurn = (admission?: CodexChatAdmission) =>
        this.turn(
          published,
          {
            text,
            attachments,
            ...(checkBeforeDispatch && { checkBeforeDispatch }),
            ...(skill && { skill }),
          },
          clientMessageId,
          admission,
        );
      return checkBeforeDispatch
        ? await startUntilAdmitted(firstTurn)
        : firstTurn();
    } catch (error) {
      // A host spawn-gate refusal (DESKTOP_GRANT_ACTIVE) passes unchanged so
      // the caller keeps its refusal code and message.
      const failure =
        admissionRejected || isCodexSpawnRefusal(error)
          ? error
          : this.failure(error, 'open');
      // A closed tab can have ended this session already, and the same thread
      // can have resumed since. That session and its state are not ours.
      const owned = !session || this.sessions.get(session.id) === session;
      if (session) {
        session.releasePageQuestions = undefined;
        if (owned) this.sessions.delete(session.id);
      }
      if (owned && stagedId && !this.sessions.has(stagedId)) {
        try {
          this.ports.sessions?.closed(stagedId);
        } catch (cleanupError) {
          this.failure(cleanupError, 'lifecycle cleanup');
        }
      }
      try {
        releasePageQuestions?.();
      } catch (cleanupError) {
        this.failure(cleanupError, 'page question cleanup');
      }
      try {
        prepared?.releasePtahCredential?.();
      } catch (cleanupError) {
        this.failure(cleanupError, 'credential cleanup');
      }
      sink?.dispose();
      try {
        await this.cleanupOpen(context, scope);
      } finally {
        lease?.release();
        // A limit with no lease (the admission failed) goes here; a repeat is harmless.
        releaseChildLimit?.();
      }
      throw failure;
    } finally {
      this.opening.delete(key);
      if (resumeId) this.opening.delete(resumeId);
    }
  }

  /** Fail closed: a limit that cannot be restored refuses the resume. */
  private async restoreChildLimit(
    sessionId: SessionId,
    tabId: string | undefined,
    callerLevel?: RestoredChildLimit['level'],
  ): Promise<RestoredChildLimit | undefined> {
    if (!this.ports.restoreChildLimit) return undefined;
    try {
      return await this.ports.restoreChildLimit(sessionId, tabId, callerLevel);
    } catch (error) {
      throw Object.assign(
        new CodexChatAdapterError('unavailable', 'child limit', {
          cause: error,
        }),
        {
          message:
            'This limited child session was not restored, because its stored permission limit could not be read or registered. Start a new child session from the parent session.',
        },
      );
    }
  }

  private async prepareProfile(
    config: AgentSessionStartConfig | AgentSessionResumeConfig,
    resumeId?: SessionId,
  ): ReturnType<CodexChatAdapterPorts['profile']> {
    const prepared = await this.ports.profile(config, resumeId);
    const { profile, resume, apiLaunch } = prepared;
    const api = profile.providerId === 'codex-api';
    const wrongProvider =
      resume &&
      (!isCodexConnectionId(resume.providerId) ||
        resume.providerId !== profile.providerId ||
        resume.apiTransport !== (api ? 'env-key' : undefined));
    const invalidLaunch = api
      ? !apiLaunch?.apiCredential ||
        !apiLaunch.selection ||
        !profile.admitChatDispatch ||
        !Array.isArray(profile.disabledUserMcpServers) ||
        profile.disabledUserMcpServers.includes('ptah') ||
        profile.mcpServers.some((server) => server.transport === 'stdio')
      : !!apiLaunch;
    if (
      wrongProvider ||
      invalidLaunch ||
      !isCodexConnectionId(profile.providerId) ||
      (resume && resume.normalizedHome !== profile.normalizedHome) ||
      prepared.profile.consumer !== (config.consumer ?? 'chat') ||
      !!resumeId !== !!prepared.resume ||
      (resumeId && prepared.resume?.threadId !== resumeId)
    ) {
      try {
        prepared.releasePtahCredential?.();
      } catch (cleanupError) {
        this.failure(cleanupError, 'credential cleanup');
      }
      if (wrongProvider)
        throw Object.assign(
          new CodexChatAdapterError('identity-mismatch', 'identity'),
          {
            message:
              'This thread was created under a different Codex provider or legacy login. Start a new thread to continue.',
          },
        );
      if (invalidLaunch)
        throw new CodexChatAdapterError('unavailable', 'billing');
      throw new CodexChatAdapterError('identity-mismatch', 'identity');
    }
    return prepared;
  }

  private async requirePayer(
    context: CodexContext,
    expected: CodexThreadIdentity,
    signal: AbortSignal,
  ) {
    const matches = () => {
      const live = context.identity;
      return (
        live.providerId === expected.providerId &&
        live.apiTransport === expected.apiTransport &&
        live.normalizedHome === expected.normalizedHome &&
        live.processGeneration === expected.processGeneration &&
        live.contextId === expected.contextId &&
        live.threadId === expected.threadId
      );
    };
    const mode =
      expected.providerId === 'codex-api' ? 'api-key' : 'subscription';
    if (matches()) {
      try {
        const billing = await this.resolveBilling(
          context,
          expected.normalizedHome,
          signal,
        );
        if (!signal.aborted && matches() && billing?.billingMode === mode)
          return billing;
      } catch (error: unknown) {
        // A host spawn-gate refusal carries no credential detail; it passes
        // unchanged so the caller keeps DESKTOP_GRANT_ACTIVE.
        if (isCodexSpawnRefusal(error)) throw error;
        // Never forward credential-service errors to the stream or logger.
      }
    }
    throw new CodexChatAdapterError(
      signal.aborted ? 'cancelled' : 'unavailable',
      'billing',
    );
  }

  private async resolveBilling(
    context: CodexContext,
    home: string,
    signal: AbortSignal,
  ) {
    const { resolveBilling } = this.ports;
    if (!resolveBilling) return undefined;
    const cancellation = new CodexChatAdapterError('cancelled', 'open');
    if (signal.aborted) throw cancellation;
    let onAbort: () => void = () => undefined;
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(cancellation);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      return await Promise.race([
        aborted,
        Promise.resolve().then(() => {
          if (signal.aborted) throw cancellation;
          return resolveBilling.call(this.ports, context, home, signal);
        }),
      ]);
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  private checkOpening(
    opening: { cancelled: boolean },
    generation: number,
  ): void {
    if (opening.cancelled || this.disposed || generation !== this.generation)
      throw new CodexChatAdapterError('cancelled', 'open');
  }

  private createScope(
    getSink: () => CodexChatApprovalSink | undefined,
  ): CodexChatScope {
    // Opening a context cannot authorize requests before its thread is bound.
    return this.ports.createScope({
      request: (request, signal) =>
        getSink()?.request(request, signal) ?? Promise.resolve('decline'),
    });
  }

  private openContext(
    scope: CodexChatScope,
    prepared: Awaited<ReturnType<CodexChatAdapterPorts['profile']>>,
    consumer: 'chat' | 'gateway',
    preserveTurnSettings: boolean,
  ): Promise<CodexContext> {
    const runtime = this.runtimeForScope(scope, consumer);
    const limits = prepared.threadLimits
      ? { threadLimits: prepared.threadLimits }
      : undefined;
    if (prepared.apiLaunch) {
      const { selection, apiCredential } = prepared.apiLaunch;
      return runtime.open(
        prepared.profile,
        prepared.resume,
        prepared.secrets,
        selection,
        {
          apiCredential,
          preserveTurnSettings,
          ...limits,
        },
      );
    }
    return preserveTurnSettings || limits
      ? runtime.open(
          prepared.profile,
          prepared.resume,
          prepared.secrets,
          undefined,
          { preserveTurnSettings, ...limits },
        )
      : runtime.open(prepared.profile, prepared.resume, prepared.secrets);
  }

  private runtimeForScope(
    scope: CodexChatScope,
    consumer: 'chat' | 'gateway',
  ): CodexRuntime {
    return this.ports.resolveRuntime
      ? this.ports.resolveRuntime(scope.container, consumer)
      : scope.container.resolve<CodexRuntime>(CODEX_RUNTIME_TOKENS.Runtime);
  }

  private releasePageQuestions(session: TrackedSession): void {
    const release = session.releasePageQuestions;
    session.releasePageQuestions = undefined;
    try {
      release?.();
    } catch (error) {
      this.failure(error, 'page question cleanup');
    }
  }

  private async readStoredQuestionCards(
    id: SessionId,
  ): Promise<ChatQuestionCards | undefined> {
    if (!this.ports.metadata.readQuestionCards) return undefined;
    // A failed read rejects the open. A silent fallback would drop the hold.
    const mode = await this.ports.metadata.readQuestionCards(id);
    return mode === 'page' ? 'page' : undefined;
  }

  private persistMetadata(
    id: SessionId,
    context: CodexContext,
    config: AgentSessionStartConfig | AgentSessionResumeConfig,
    questionCards?: ChatQuestionCards,
  ): Promise<void> {
    const title = [
      config.sessionTitle,
      config.sessionName,
      'name' in config ? config.name : undefined,
    ].find((candidate) => candidate?.trim());
    const mode =
      questionCards === 'page' || config.questionCards === 'page'
        ? 'page'
        : undefined;
    return mode
      ? this.ports.metadata.save(id, context.identity, title, mode)
      : this.ports.metadata.save(id, context.identity, title);
  }

  private publishSession(
    id: SessionId,
    context: CodexContext,
    sink: CodexChatApprovalSink,
    scope: CodexChatScope,
    {
      profile,
      usageRef,
    }: Awaited<ReturnType<CodexChatAdapterPorts['profile']>>,
    usageOwner: CodexSessionUsageOwner,
    billingMode: 'subscription' | 'api-key' | 'unknown',
    ownerKey: string | undefined,
    messageCount: number,
    lease: CodexChatDriverLease,
    tabId: string | undefined,
  ): TrackedSession {
    const session: TrackedSession = {
      ...(tabId === undefined || tabId.trim() === '' ? {} : { tabId }),
      settings: {
        model: profile.model,
        effort: profile.effort,
        permissionLevel: profile.permissionLevel,
      },
      lease,
      id,
      token: randomUUID(),
      consumer: profile.consumer === 'gateway' ? 'gateway' : 'chat',
      context,
      profile,
      usageOwner,
      ...(usageRef === undefined ? {} : { usageRef }),
      billingMode,
      ...(ownerKey === undefined ? {} : { ownerKey }),
      messageCount,
      sink,
      scope,
      abort: new AbortController(),
      busy: false,
      blocked: false,
    };
    this.sessions.set(id, session);
    return session;
  }

  private guardDispatch(
    context: CodexContext,
    identity: CodexThreadIdentity,
    profile: CodexExecutionProfile,
  ): CodexContext {
    // The native host binds its check directly inside CodexContext, immediately
    // before the RPC. Other hosts must revalidate through the live billing port.
    const nativeAdmission =
      'admitChatDispatch' in profile &&
      typeof profile.admitChatDispatch === 'function';
    const lifetime = new AbortController();
    const check = async (signal = lifetime.signal) => {
      await this.requirePayer(context, identity, signal);
      if (lifetime.signal.aborted)
        throw new CodexChatAdapterError('cancelled', 'turn');
    };
    const guarded: CodexContext = {
      identity,
      get turnPermissionLevel() {
        return context.turnPermissionLevel;
      },
      startTurn: async (
        input: CodexTurnInput & { checkBeforeDispatch?: () => void },
      ) => {
        if (!nativeAdmission) await check(input.signal);
        const hostCheck = input.checkBeforeDispatch;
        if (!hostCheck) return context.startTurn(input);
        const checkDispatch: (route?: unknown) => void = hostCheck;
        const checkApproval = (actual?: unknown) => {
          try {
            checkDispatch(actual);
          } catch (cause) {
            throw new CodexChatAdapterError('approval-changed', 'turn', {
              cause,
            });
          }
        };
        const guardedInput = { ...input, checkBeforeDispatch: checkApproval };
        checkApproval();
        return context.startTurn(guardedInput);
      },
      steer: async (input, turnId) => {
        if (!nativeAdmission) await check(input.signal);
        return context.steer(input, turnId);
      },
      compact: async () => {
        if (!nativeAdmission) await check();
        return context.compact();
      },
      close: () => {
        lifetime.abort();
        return context.close();
      },
      events: context.events.bind(context),
      interrupt: context.interrupt.bind(context),
      updateNextTurn: context.updateNextTurn.bind(context),
      listModels: context.listModels.bind(context),
      reportedSettings: context.reportedSettings?.bind(context),
      readBillingMode: context.readBillingMode?.bind(context),
      seedSubagentActivity: context.seedSubagentActivity?.bind(context),
      resolveSkillCommand: context.resolveSkillCommand?.bind(context),
      listSkillCommands: context.listSkillCommands?.bind(context),
      setUserInputAnswerHandler:
        context.setUserInputAnswerHandler?.bind(context),
      cancelPendingUserInput: context.cancelPendingUserInput?.bind(context),
    };
    this.runtimeContexts.set(guarded, context);
    return guarded;
  }

  private async cleanupOpen(
    context?: CodexContext,
    scope?: CodexChatScope,
  ): Promise<void> {
    context?.setUserInputAnswerHandler?.(undefined);
    try {
      await context?.close();
    } catch (error) {
      this.ports.logger.error(
        '[CodexChatAdapter] runtime-failed: context cleanup.',
        error instanceof Error ? error : new Error(String(error)),
      );
    }
    try {
      await scope?.dispose();
    } catch (error) {
      this.ports.logger.error(
        '[CodexChatAdapter] runtime-failed: scope cleanup.',
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  }

  private buildSink(
    id: SessionId,
    context: CodexContext,
    threadCwd: string,
    getSession: () => TrackedSession | undefined,
    consumer: 'chat' | 'gateway',
  ): CodexChatApprovalSink {
    const releases = new Map<string, () => void>();
    const address = (request: Parameters<ApprovalSink['request']>[0]) => ({
      sessionId: id,
      threadId: request.threadId,
      requestId: String(request.requestId),
    });
    const sink = new CodexChatApprovalSink(
      id,
      context.identity.contextId,
      {
        present: (_id, request, choices) => {
          const key = sessionApprovalKey(address(request));
          releases.set(
            key,
            this.ports.approvals.register(address(request), {
              kind: 'codex',
              sink,
            }),
          );
          this.ports.presentation.present(id, request, choices);
        },
        dismiss: (_id, request) => {
          const key = sessionApprovalKey(address(request));
          releases.get(key)?.();
          releases.delete(key);
          this.ports.presentation.dismiss(id, request);
        },
        cancelPrompt: (payload) =>
          this.ports.presentation.cancelPrompt(payload),
      },
      {
        ...this.ports.replacement,
        isTurnActive: () => getSession()?.turnId !== undefined,
        post: async (text) => {
          const session = getSession();
          if (!session || session.blocked || session.closing)
            throw new CodexChatAdapterError('unavailable', 'followUp');
          if (session.turnId)
            await this.safe('steer', () => session.context.steer({ text }));
          else await this.publish(session, { text });
        },
      },
      this.ports.logger,
      () =>
        getSession()?.context.turnPermissionLevel ??
        context.turnPermissionLevel,
      process.platform,
      threadCwd,
      this.ports.resolveApprovalPath,
      { autoAcceptReadOnly: consumer === 'chat' },
    );
    return sink;
  }

  private async publish(
    session: Session,
    input: CodexTurnInput,
    clientMessageId?: string,
    admission?: CodexChatAdmission,
    inboundPeer?: { readonly label: string },
    answerCancellation?: AbortSignal,
  ): Promise<void> {
    const iterator = this.turn(
      session,
      input,
      clientMessageId,
      admission,
      inboundPeer,
      answerCancellation,
    )[Symbol.asyncIterator]();
    try {
      await this.safe('publish', () =>
        this.ports.publish(session.id, {
          [Symbol.asyncIterator]: () => iterator,
        }),
      );
    } catch (error) {
      admission?.rejected(error);
      throw error;
    } finally {
      await iterator.return?.();
    }
  }

  /** Delivers an async answer. On failure the user gets a visible notice through the session stream. */
  private async deliverUserInputAnswerWithNotice(
    session: TrackedSession,
    text: string,
  ): Promise<void> {
    try {
      await this.deliverUserInputAnswer(session, text);
    } catch (error: unknown) {
      await this.publishAnswerFailureNotice(session);
      throw error;
    }
  }

  private async publishAnswerFailureNotice(
    session: TrackedSession,
  ): Promise<void> {
    if (
      session.consumer === 'gateway' ||
      this.sessions.get(session.id) !== session
    ) {
      return;
    }
    const messageId = `codex-answer-failed:${session.id}:${randomUUID()}`;
    const base = {
      timestamp: Date.now(),
      sessionId: session.id,
      source: 'complete' as const,
      messageId,
    };
    const events: FlatStreamEventUnion[] = [
      {
        ...base,
        id: `${messageId}:start`,
        eventType: 'message_start',
        role: 'assistant',
      },
      {
        ...base,
        id: `${messageId}:text`,
        eventType: 'text_delta',
        delta:
          'Your answer could not be delivered to Codex. Send it again as a message.',
        blockIndex: 0,
      },
      // No turn follows this notice, so the message must be closed here.
      { ...base, id: `${messageId}:complete`, eventType: 'message_complete' },
    ];
    try {
      if (!this.ports.publishNotice) {
        this.ports.logger.warn(
          'Codex answer failure notice host port unavailable.',
          {
            code: 'codex-answer-notice-unavailable',
          },
        );
        return;
      }
      await this.ports.publishNotice(session.id, events);
    } catch (publishError: unknown) {
      // degradation-audit: reported - the notice is best effort; the delivery failure is logged by the caller.
      this.warnNoticeFailed(publishError);
    }
  }

  private warnNoticeFailed(error: unknown): void {
    this.ports.logger.warn(
      'Codex answer failure notice could not be published.',
      {
        code: 'codex-answer-notice-failed',
        error: error instanceof Error ? error.message : 'unknown',
      },
    );
  }

  /** Stop aborts this signal so an answer still waiting in the peer queue is discarded. */
  private answerSignal(session: Session): AbortSignal {
    let controller = this.answerCancellation.get(session);
    if (!controller) {
      controller = new AbortController();
      this.answerCancellation.set(session, controller);
    }
    return controller.signal;
  }

  private cancelQueuedAnswers(id: SessionId): void {
    const session = this.sessions.get(id);
    if (!session) return;
    this.answerCancellation.get(session)?.abort();
    this.answerCancellation.delete(session);
  }

  private async deliverUserInputAnswer(
    session: TrackedSession,
    text: string,
  ): Promise<void> {
    const cancelled = this.answerSignal(session);
    if (
      this.sessions.get(session.id) !== session ||
      session.blocked ||
      session.closing ||
      session.abort.signal.aborted
    ) {
      throw new CodexChatAdapterError('unavailable', 'followUp');
    }
    const activeTurnId = session.turnId;
    if (session.busy && activeTurnId !== undefined) {
      try {
        await session.context.steer({ text }, activeTurnId);
        return;
      } catch (error: unknown) {
        // A host spawn-gate refusal passes unchanged, with its own code.
        if (isCodexSpawnRefusal(error)) throw error;
        // Only a finished turn moves the answer to a new turn. Other refusals
        // reach the caller, which shows the failure notice.
        if (
          !(error instanceof CodexRequestRejectedError) ||
          error.code !== 'codexTurnNoLongerActive'
        ) {
          throw this.failure(error, 'steer');
        }
      }
    }
    await this.peerQueue.send(session, () => {
      if (cancelled.aborted) {
        // Stop withdrew the answer before delivery; this is the intended outcome.
        this.ports.logger.warn(
          'Codex answer was discarded because the user stopped the turn.',
          {
            code: 'codex-user-input-cancelled',
          },
        );
        return Promise.resolve();
      }
      return publishUntilAdmitted(
        (admission) =>
          this.publish(
            session,
            { text, preservePendingUserInput: true },
            undefined,
            admission,
            undefined,
            cancelled,
          ),
        this.ports.logger,
      );
    });
  }

  async listSessionModels(
    sessionId: SessionId,
  ): Promise<readonly AgentModelInfo[]> {
    const context = this.session(sessionId).context;
    return this.safe('listModels', async () => {
      const models = new Map<string, CodexModelInfo>();
      for (const model of await context.listModels()) {
        if (!models.has(model.model) || model.isDefault)
          models.set(model.model, model);
      }
      return [...models.values()].map((model) => ({
        value: model.model,
        displayName: model.displayName,
        ...(model.description === undefined
          ? {}
          : { description: model.description }),
      }));
    });
  }

  private notifyCompaction(session: Session, trigger: 'manual' | 'auto'): void {
    return this.controls.notifyCompaction(session, trigger);
  }

  private turn(
    session: Session,
    input: CodexTurnInput,
    clientMessageId?: string,
    admission?: CodexChatAdmission,
    inboundPeer?: { readonly label: string },
    answerCancellation?: AbortSignal,
  ): AsyncIterable<FlatStreamEventUnion> {
    if (session.busy) throw new CodexChatAdapterError('busy', 'turn');
    if (session.blocked || session.closing)
      throw new CodexChatAdapterError('unavailable', 'turn');
    return streamCodexChatTurn(
      session,
      input,
      {
        turnState: this.turnState,
        ...(this.turnLifecycle
          ? {
              turnLifecycle: {
                turnEnded: (event) => this.turnLifecycle?.emitTurnEnded(event),
                turnFailed: (event) =>
                  this.turnLifecycle?.emitTurnFailed(event),
              },
            }
          : {}),
        logger: this.ports.logger,
        markUnsupported: (context, method) =>
          this.runtimeForScope(
            session.scope,
            session.consumer === 'gateway' ? 'gateway' : 'chat',
          ).markUnsupported(
            this.runtimeContexts.get(context) ?? context,
            method,
          ),
        completedTurn: (id) =>
          this.ports.metadata.completedTurn?.(id) ?? Promise.resolve(),
        callbacks: (id, turn, billingMode) =>
          this.ports.callbacks(id, turn, billingMode),
        stats: (result) => this.stats?.(result),
        persistUsage: (id, checkpoint, duration) => {
          // An unreadable checkpoint may contain threads absent from this owner.
          if (this.usagePersistenceDisabled.has(session.usageOwner))
            return Promise.resolve();
          if (this.ports.metadata.persistUsage) {
            return this.ports.metadata.persistUsage(id, checkpoint, duration, {
              billingMode: session.billingMode,
              ...(session.usageRef === undefined
                ? {}
                : { accountRef: session.usageRef }),
              ...(session.ownerKey === undefined
                ? {}
                : { ownerKey: session.ownerKey }),
            });
          }
          // Optional capability: this host has no durable usage store.
          if (!this.missingUsageStoreReported) {
            this.missingUsageStoreReported = true;
            this.ports.logger.warn(
              '[CodexChatAdapter] Native usage checkpoint persistence unavailable.',
              { sessionId: id },
            );
          }
          return Promise.resolve();
        },
        persistDuration: (id, duration) => {
          // Same rule as usage: an unreadable stored row is never written.
          if (this.usagePersistenceDisabled.has(session.usageOwner))
            return Promise.resolve();
          return (
            this.ports.metadata.persistDuration?.(id, duration) ??
            Promise.resolve()
          );
        },
        interrupt: (id) => this.interruptCurrentTurn(id),
        close: (active) => this.close(active),
        notifyCompaction: (active, trigger) =>
          this.notifyCompaction(active, trigger),
        error: (code, operation) => new CodexChatAdapterError(code, operation),
        failure: (error, operation) => this.failure(error, operation),
        onIdle: (active) => this.peerQueue.onIdle(active),
        admission,
        answerCancellation,
      },
      clientMessageId,
      inboundPeer,
    );
  }
  claimHeldPeerMessages(
    sessionId: SessionId,
  ): ReturnType<IAgentAdapter['claimHeldPeerMessages']> {
    this.ports.logger.warn(
      'Held peer message transfer unsupported for Codex session',
      { sessionId },
    );
    return [];
  }

  /** Runs beforeSend after resolving an enabled skill and before starting its turn. */
  async invokeSkillCommand(
    id: SessionId,
    command: string,
    options?: Parameters<IAgentAdapter['sendMessageToSession']>[2],
    beforeSend?: () => Promise<void>,
  ): Promise<boolean> {
    const session = this.session(id);
    const skill = await this.safe('skillLookup', async () =>
      session.context.resolveSkillCommand?.(command),
    );
    if (!skill) return false;
    if (this.sessions.get(id) !== session || session.closing)
      throw new CodexChatAdapterError('unavailable', 'skillLookup');
    await beforeSend?.();
    if (this.sessions.get(id) !== session || session.closing)
      throw new CodexChatAdapterError('unavailable', 'skillLookup');
    await this.sendMessageToSession(id, command, options, skill);
    return true;
  }

  async sendMessageToSession(
    ...[id, text, options, skill]: [
      ...Parameters<IAgentAdapter['sendMessageToSession']>,
      skill?: CodexTurnInput['skill'],
    ]
  ): Promise<void> {
    let clientMessageId: string | undefined;
    let inboundPeer: { readonly label: string } | undefined;
    try {
      clientMessageId = z
        .string()
        .min(1)
        .optional()
        .parse(options?.clientMessageId);
      if (options?.origin?.kind === 'peer') {
        const origin = z
          .object({
            kind: z.literal('peer'),
            from: z.string().min(1),
            name: z.string().optional(),
          })
          .passthrough()
          .parse(options.origin);
        inboundPeer = { label: origin.name?.trim() || 'peer session' };
      }
    } catch (error) {
      throw this.failure(error, 'messageOptions');
    }
    const attachments = [
      ...(options?.files ?? []).map((path) => ({
        type: 'file' as const,
        path,
      })),
      ...(options?.images ?? []).map((image) => ({
        type: 'image' as const,
        ...image,
      })),
    ];
    const input: CodexTurnInput = {
      text,
      attachments,
      ...(skill && { skill }),
      ...(options?.checkBeforeDispatch && {
        checkBeforeDispatch: options.checkBeforeDispatch,
      }),
    };
    const requireIdle = options?.admission === 'require-idle';
    if (requireIdle) {
      const current = this.sessions.get(id);
      if (!current || current.closing || current.abort.signal.aborted)
        throw new SessionAdmissionRefusedError('session-ended', id);
      if (current.busy || current.blocked || this.peerQueue.hasPending(current))
        throw new SessionAdmissionRefusedError('busy', id);
    }
    const session = this.session(id);
    // The hold is per tab, not part of the thread, so an open session follows
    // the surface that sent this message.
    if (options?.questionCards === 'cards') {
      this.releasePageQuestions(session);
    } else if (
      options?.questionCards === 'page' &&
      !session.releasePageQuestions &&
      session.tabId
    ) {
      session.releasePageQuestions = this.ports.holdPageQuestions?.(
        session.tabId,
      );
    }
    if (options?.queueIntent === 'next-turn' && !inboundPeer && !requireIdle) {
      if (!clientMessageId)
        throw this.failure(
          new Error('clientMessageId required'),
          'messageOptions',
        );
      const snapshot: QueuedFollowUpSnapshot = {
        clientMessageId,
        content: text,
        files: options.files,
        images: options.images,
      };
      const threadId = session.context.identity.threadId;
      const { accepted, admitted } = this.peerQueue.enqueueFollowUp(
        session,
        threadId,
        snapshot,
        () => {
          if (
            this.sessions.get(id) !== session ||
            session.context.identity.threadId !== threadId ||
            session.closing ||
            session.abort.signal.aborted
          )
            throw new CodexChatAdapterError('unavailable', 'followUp');
          return publishUntilAdmitted(
            (admission) =>
              this.publish(session, input, clientMessageId, {
                ...admission,
                queuedFollowUp: true,
              }),
            this.ports.logger,
          );
        },
        (state, reason) =>
          this.emitFollowUp({ sessionId: id, clientMessageId, state, reason }),
      );
      if (accepted) {
        if (
          this.peerQueue
            .listFollowUps(session)
            .some((item) => item.clientMessageId === clientMessageId)
        )
          this.emitFollowUp({
            sessionId: id,
            clientMessageId,
            state: 'queued',
          });
        else await admitted;
      }
      return;
    }
    if (inboundPeer) {
      await this.peerQueue.send(
        session,
        () =>
          publishUntilAdmitted(
            (admission) =>
              this.publish(
                session,
                input,
                clientMessageId,
                admission,
                inboundPeer,
              ),
            this.ports.logger,
          ),
        requireIdle ? id : undefined,
        options?.onQueued,
      );
      return;
    }
    if (this.peerQueue.hasPending(session))
      throw new CodexChatAdapterError('busy', 'turn');
    try {
      await publishUntilAdmitted(
        (admission) =>
          this.publish(session, input, clientMessageId, admission, inboundPeer),
        this.ports.logger,
      );
    } catch (error) {
      if (
        requireIdle &&
        error instanceof CodexChatAdapterError &&
        error.operation === 'turn' &&
        (error.code === 'busy' || error.code === 'unavailable')
      ) {
        const ended =
          this.sessions.get(id) !== session ||
          !!session.closing ||
          session.abort.signal.aborted;
        throw new SessionAdmissionRefusedError(
          ended ? 'session-ended' : 'busy',
          id,
          { cause: error },
        );
      }
      throw error;
    }
  }
  onQueuedFollowUpState(
    listener: (change: QueuedFollowUpStateChange) => void,
  ): () => void {
    this.followUpListeners.add(listener);
    return () => this.followUpListeners.delete(listener);
  }
  private emitFollowUp(change: QueuedFollowUpStateChange): void {
    for (const listener of this.followUpListeners) {
      try {
        listener(change);
      } catch (error: unknown) {
        // degradation-audit: reported - one subscriber must not block queue settlement or other subscribers.
        this.ports.logger.warn(
          '[CodexChatAdapter] Follow-up listener failed',
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    }
  }
  withdrawQueuedFollowUp(
    id: SessionId,
    clientMessageId: string,
  ): Promise<boolean> {
    const session = this.sessions.get(id);
    return Promise.resolve(
      session
        ? this.peerQueue.withdrawFollowUp(session, clientMessageId)
        : false,
    );
  }
  listQueuedFollowUps(id: SessionId): readonly QueuedFollowUpSnapshot[] {
    const session = this.sessions.get(id);
    return session ? this.peerQueue.listFollowUps(session) : [];
  }
  /** Follow-ups and peer messages that wait for a turn of this session. */
  queuedInputCount(id: SessionId): number {
    const session = this.sessions.get(id);
    return session ? this.peerQueue.pendingCount(session) : 0;
  }
  steerQueuedFollowUp(
    id: SessionId,
    clientMessageId: string,
  ): Promise<SteerQueuedFollowUpResult> {
    const session = this.sessions.get(id);
    if (!session) return Promise.resolve({ ok: false, code: 'SESSION_ENDED' });
    return this.peerQueue.steerFollowUp(
      session,
      clientMessageId,
      async (snapshot) => {
        const expectedTurnId = session.turnId;
        if (!session.busy || !expectedTurnId)
          return { ok: false, code: 'TURN_CHANGED' };
        try {
          const receipt = await session.context.steer(
            {
              text: snapshot.content,
              clientUserMessageId: snapshot.clientMessageId,
              attachments: [
                ...(snapshot.files ?? []).map((path) => ({
                  type: 'file' as const,
                  path,
                })),
                ...(snapshot.images ?? []).map((image) => ({
                  type: 'image' as const,
                  ...image,
                })),
              ],
            },
            expectedTurnId,
          );
          if (
            receipt.turnId !== expectedTurnId ||
            session.turnId !== expectedTurnId
          ) {
            this.ports.logger.warn(
              '[CodexChatAdapter] Steer turn ID mismatch after successful delivery.',
              {
                sessionId: id,
                expectedTurnId,
                receiptTurnId: receipt.turnId,
                currentTurnId: session.turnId,
              },
            );
          }
          return { ok: true };
        } catch (error: unknown) {
          // A host spawn-gate refusal comes before any write. Throwing keeps
          // the follow-up queued, and the caller gets the refusal's own code.
          if (isCodexSpawnRefusal(error)) throw error;
          if (error instanceof CodexRequestRejectedError)
            return { ok: false, code: 'TURN_CHANGED' };
          // Nothing was written. Keep the queued input and explain the limit.
          if (error instanceof CodexTurnTooLargeError)
            return { ok: false, code: 'TURN_TOO_LARGE' };
          this.ports.logger.warn(
            '[CodexChatAdapter] Steer outcome uncertain; consuming follow-up to prevent duplicate delivery.',
            error instanceof Error ? error : new Error(String(error)),
          );
          return { ok: false, code: 'DELIVERY_UNCERTAIN' };
        }
      },
    );
  }
  owns(id: SessionId): boolean {
    return this.controls.owns(id);
  }
  isSessionActive(id: SessionId): boolean {
    return this.controls.isSessionActive(id);
  }
  canSendFollowUp(id: SessionId): boolean {
    return this.controls.canSendFollowUp(id);
  }
  getSessionToken(id: SessionId): string | null {
    return this.controls.getSessionToken(id);
  }
  endSession(id: SessionId): void {
    return this.controls.endSession(id);
  }
  closeSession(id: SessionId): Promise<void> {
    return this.controls.closeSession(id);
  }
  /**
   * Never closes the native thread. The broadcaster calls this at stream exit
   * because a Claude query has one long-lived stream; each Codex turn is its
   * own stream and the thread outlives every turn (8k-5 finding 3). The
   * turn stream owns mid-turn detachment (`drainInterruptedTurn`);
   * `endSession`, `reset` and `dispose` close explicitly. A user Stop
   * interrupts the current turn while retaining the native thread.
   * `false` makes the broadcaster clear turn state, as after the first turn.
   */
  endSessionIfTokenMatches(_id: SessionId, _token: string): Promise<boolean> {
    return this.controls.endSessionIfTokenMatches(_id, _token);
  }
  private close(session: Session): Promise<void> {
    this.peerQueue.rejectPending(session);
    return this.controls.close(session);
  }
  interruptCurrentTurn(id: SessionId): Promise<boolean> {
    return this.controls.interruptCurrentTurn(id);
  }
  interruptSession(
    ...[id, cause, options]: Parameters<IAgentAdapter['interruptSession']>
  ): Promise<void> {
    this.cancelQueuedAnswers(id);
    return this.controls.interruptSession(id, cause, options);
  }
  executeSlashCommand(
    ...args: Parameters<IAgentAdapter['executeSlashCommand']>
  ): Promise<AsyncIterable<FlatStreamEventUnion>> {
    return this.controls.executeSlashCommand(...args);
  }
  setSessionPermissionLevel(
    ...args: Parameters<IAgentAdapter['setSessionPermissionLevel']>
  ): Promise<void> {
    return this.controls.setSessionPermissionLevel(...args);
  }
  setSessionModel(
    ...[id, model]: Parameters<IAgentAdapter['setSessionModel']>
  ): Promise<void> {
    return this.controls.setSessionModel(id, model);
  }
  setSessionEffort(
    ...[id, effort]: Parameters<IAgentAdapter['setSessionEffort']>
  ): Promise<void> {
    return this.controls.setSessionEffort(id, effort);
  }
  setSessionIdResolvedCallback(
    cb: Parameters<IAgentAdapter['setSessionIdResolvedCallback']>[0],
  ): void {
    this.resolved = cb;
  }
  setResultStatsCallback(
    cb: Parameters<IAgentAdapter['setResultStatsCallback']>[0],
  ): void {
    this.stats = cb;
  }
  setCompactionStartCallback(
    cb: Parameters<IAgentAdapter['setCompactionStartCallback']>[0],
  ): void {
    this.compactionStart = cb;
  }
  setLiveStatsCallback(): void {
    // Resume supplies no prior assistant-message count or session-wide usage totals.
    this.unsupported('liveStats');
  }
  setWorktreeCreatedCallback(): void {
    this.unsupported('worktreeCreated');
  }
  setWorktreeRemovedCallback(): void {
    this.unsupported('worktreeRemoved');
  }
  private session(id: SessionId): TrackedSession {
    const session = this.sessions.get(id);
    if (!session || session.closing)
      throw new CodexChatAdapterError('unavailable', 'session');
    return session;
  }
  private unsupported(operation: string): never {
    throw new CodexChatAdapterError('unsupported', operation);
  }
  private failure(error: unknown, operation: string): CodexChatAdapterError {
    const failure =
      error instanceof CodexChatAdapterError
        ? error
        : new CodexChatAdapterError(
            isCodexResumeProfileChangedError(error)
              ? 'resume-profile-changed'
              : 'runtime-failed',
            operation,
            { cause: error },
          );
    if (failure.code === 'cancelled') return failure;
    this.ports.logger.error(
      `[CodexChatAdapter] ${failure.code}: ${operation}.`,
      error instanceof Error ? error : new Error(String(error)),
    );
    return failure;
  }
  private async safe<T>(
    operation: string,
    action: () => Promise<T>,
  ): Promise<T> {
    try {
      return await action();
    } catch (error) {
      if (isCodexSpawnRefusal(error)) throw error;
      throw this.failure(error, operation);
    }
  }
}
