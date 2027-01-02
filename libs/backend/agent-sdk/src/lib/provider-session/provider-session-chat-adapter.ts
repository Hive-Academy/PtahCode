import type { LiveChatSession } from '@ptah-extension/platform-core';
import { randomUUID } from 'node:crypto';
import { realpath as fsRealpath } from 'node:fs/promises';
import { z } from 'zod';
import { RpcUserError, type Logger } from '@ptah-extension/vscode-core';
import type { ProviderSession } from '@ptah-extension/provider-session-contracts';
import {
  MAX_IMAGE_SIZE_BYTES,
  SessionId,
  isBase64Text,
  isCustomAcpProviderId,
  type AgentModelInfo,
  type AgentSessionResumeConfig,
  type AgentSessionStartConfig,
  type FlatStreamEventUnion,
  type IAgentAdapter,
  type LiveStatsCallback,
  type QueuedFollowUpSnapshot,
  type QueuedFollowUpStateChange,
  type ResultStatsCallback,
  type SessionEndCause,
  type SteerQueuedFollowUpResult,
} from '@ptah-extension/shared';
import { startUntilAdmitted } from '../codex-app-server/codex-chat-admission';
import type { NativeChatAdapter } from '../codex-app-server/routing-agent-adapter';
import type { SessionApprovalRouter } from '../codex-app-server/session-approval-router';
import type { SessionTurnStateRegistry } from '../helpers/session-turn-state.registry';
import type { SessionEndCallbackRegistry } from '../helpers/session-end-callback-registry';
import type { SessionIdResolvedCallbackRegistry } from '../helpers/session-id-resolved-callback-registry';
import { SessionAdmissionRefusedError } from '../errors/session-admission-refused.error';
import type { RestoredChildLimit } from '../permission/restore-child-limit';
import { ProviderSessionChatAdapterError } from './provider-session-chat-adapter-error';
import type {
  CustomAcpBackgroundUse,
  SessionBackgroundUseMarker,
} from '../privacy/background-use';
import { toProviderSessionChatAdapterError } from './provider-session-error-mapping';
import type {
  ProviderSessionChatPorts,
  ProviderSessionChatPrepared,
  ProviderSessionReleaseReason,
} from './provider-session-chat-ports';
import {
  ProviderSessionSessionControls,
  type ProviderSessionOpening,
} from './provider-session-session-controls';
import { ProviderSessionFollowUpQueue } from './provider-session-follow-up-queue';
import {
  createProviderSessionChatSession,
  providerSessionBinding,
} from './provider-session-chat-session';
import {
  CompactCoalesced,
  brokenSessionNotice,
  createProviderSessionUsageLedger,
  publishProviderSessionTurn,
  streamProviderSessionTurn,
  type ProviderSessionChatSession as Session,
  type ProviderSessionTurnDependencies,
  type ProviderSessionTurnInput,
  type ProviderSessionTurnOptions,
} from './provider-session-turn-stream';
import type { ProviderSessionRealpath } from './provider-session-turn-files';
import {
  createPricingGate,
  createProviderSessionUsagePersistence,
  type ProviderSessionUsagePersistence,
} from './provider-session-usage-capture';
import type { SessionUsageSink } from '../session-stats/session-usage-sink';
import type { IPricingProvider } from '../pricing.port';

/** Host ports plus what agent-sdk composition adds (logger, approval router). */
export interface ProviderSessionChatAdapterDependencies extends ProviderSessionChatPorts {
  readonly manualCompactAdmission?: ProviderSessionTurnDependencies['manualCompactAdmission'];
  readonly logger: Logger;
  readonly approvals: Pick<SessionApprovalRouter, 'register' | 'cancelPrompt'>;
  /** Canonicalises a turn's file references; `fs.promises.realpath` when absent. */
  readonly realpath?: ProviderSessionRealpath;
  /** Durable usage ledger (`SESSION_USAGE_SINK`); absent: usage stays in memory. */
  readonly usageSink?: SessionUsageSink | null;
  /** Runtime price catalog; the first priced turn waits (bounded) for it. */
  readonly pricing?: Pick<IPricingProvider, 'ensureHydrated'> | null;
  /**
   * Session marks. Without it a new session with `backgroundUse: 'off'` and
   * every resume of a custom ACP session are refused.
   */
  readonly backgroundUse?: SessionBackgroundUseMarker;
  /** Read before each turn. Absent: an open session keeps its mark. */
  readonly customAcpBackgroundUse?: CustomAcpBackgroundUse;
}

const clientMessageIdSchema = z.string().min(1).optional();
const peerOriginSchema = z
  .object({
    kind: z.literal('peer'),
    from: z.string().min(1),
    name: z.string().optional(),
  })
  .passthrough();

/**
 * Main-chat `NativeChatAdapter` for every provider session (Antigravity,
 * Grok, OpenCode). Thin consumer of the neutral `ProviderSession` contract:
 * the host pool owns processes, this adapter owns chat sessions, turns,
 * queued follow-ups and approvals. A session outlives a broken process: the
 * next send re-acquires and attaches to the same native session.
 */
export class ProviderSessionChatAdapter implements NativeChatAdapter {
  static isCompactCoalesced(error: unknown): boolean {
    return error instanceof CompactCoalesced;
  }
  private readonly sessions = new Map<SessionId, Session>();
  private readonly opening = new Map<string, ProviderSessionOpening>();
  private readonly followUps: ProviderSessionFollowUpQueue;
  private readonly controls: ProviderSessionSessionControls;
  private readonly turnDeps: ProviderSessionTurnDependencies;
  private readonly usage: ProviderSessionUsagePersistence;
  private disposed = false;
  private generation = 0;
  private resolved?: Parameters<
    IAgentAdapter['setSessionIdResolvedCallback']
  >[0];
  private stats?: ResultStatsCallback;
  private liveStats?: LiveStatsCallback;

  constructor(
    private readonly ports: ProviderSessionChatAdapterDependencies,
    turnState: Pick<
      SessionTurnStateRegistry,
      | 'markGenerating'
      | 'updateGeneratingActivity'
      | 'settleTurn'
      | 'recordFailure'
      | 'forceIdle'
    >,
    private readonly sessionIdResolvedRegistry?: Pick<
      SessionIdResolvedCallbackRegistry,
      'notifyAll'
    >,
    private readonly sessionEndRegistry?: Pick<
      SessionEndCallbackRegistry,
      'notifyAll'
    >,
  ) {
    this.controls = new ProviderSessionSessionControls({
      sessions: this.sessions,
      opening: this.opening,
      ports: this.ports,
      logger: this.ports.logger,
      session: (id) => this.session(id),
      acquire: (session) => this.live(session),
      turnDependencies: () => this.turnDeps,
      onIdle: (session) => this.drain(session),
      ended: (session, cause) => {
        // The Pi host announces the end itself when its session is released.
        if (session.prepared.seed.profile === 'pi') return;
        // Also for a session closed to background use: child settlement and
        // host cleanup need it. A subscriber that learns checks the mark.
        this.sessionEndRegistry?.notifyAll({
          sessionId: session.id,
          workspaceRoot: session.prepared.seed.workspacePath,
          cause,
        });
      },
      onStop: (session) => {
        session.preAdmissionAbort?.abort();
        this.followUps.noteStop(session);
      },
      onPermissionRefused: (session, error) =>
        this.followUps.refuseHeld(session, error),
      current: (session) => this.current(session),
      failure: (error, operation) => this.failure(error, operation),
      rejectQueued: (session) => this.followUps.rejectAll(session),
    });
    const realpath =
      this.ports.realpath ?? ((path: string) => fsRealpath(path));
    this.usage = createProviderSessionUsagePersistence(
      ports.usageSink,
      ports.logger,
    );
    // Started now so the catalog wait overlaps the first turn, not its end.
    const pricingReady = createPricingGate(ports.pricing, ports.logger);
    void pricingReady();
    this.followUps = new ProviderSessionFollowUpQueue({
      logger: this.ports.logger,
      realpath,
      publish: (session, input, options) =>
        this.publishTurn(session, input, options),
      failure: (error, operation) => this.failure(error, operation),
      drainIfIdle: (session) => this.drain(session),
      pendingPermission: (session) => this.controls.pendingChange(session),
      keepsOldPermission: (session) =>
        this.controls.turnKeepsOldPermission(session),
    });
    this.turnDeps = {
      manualCompactAdmission: this.ports.manualCompactAdmission,
      current: (session) => this.current(session),
      turnState,
      logger: this.ports.logger,
      realpath,
      live: (session, refreshInheritedPermission, tabId) =>
        this.live(session, refreshInheritedPermission, tabId),
      waitForLowerPermission: (session) =>
        this.controls.waitForLowerPermission(session),
      stats: (payload) => this.stats?.(payload),
      liveStats: (payload) => this.liveStats?.(payload),
      usage: this.usage,
      pricingReady,
      failure: (error, operation) => this.failure(error, operation),
      broken: (session) => this.broken(session),
      bindTab: (session, tabId) => this.bindTab(session, tabId),
      restoreTab: (session) => {
        if (!session.closing && this.sessions.get(session.id) === session)
          this.ports.setTabId?.(session.id, session.tabId);
      },
      onIdle: (session, activity) => {
        if (activity) this.recordActivity(session.id);
        this.drain(session);
      },
    };
  }

  /** Never delays or fails a turn. */
  private recordActivity(id: SessionId): void {
    void this.ports.identity.recordActivity?.(id).catch((error: unknown) => {
      // degradation-audit: reported - logged; only the time in the chat list is older.
      this.ports.logger.warn(
        '[ProviderSessionChatAdapter] Chat activity was not recorded.',
        { error: error instanceof Error ? error.message : String(error) },
      );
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
    this.cancelOpenings();
    // A failed release was logged by close(); reset still completes.
    await Promise.allSettled(
      [...this.sessions.values()].map((session) =>
        this.controls.close(session, 'reset'),
      ),
    );
    if (this.generation === generation) this.disposed = false;
  }
  dispose(): void {
    this.generation++;
    this.disposed = true;
    this.cancelOpenings();
    for (const session of this.sessions.values()) {
      session.abort.abort();
      session.approvals.dispose();
      this.followUps.rejectAll(session);
      session.live = undefined;
    }
    this.sessions.clear();
    void this.ports.releaseAll().catch((error: unknown) => {
      this.failure(error, 'releaseAll');
    });
  }

  /** Network deny requires an enforced block across the entire live session,
   * including commands and tools. Allow discloses that no such block is enforced.
   */
  effectiveRoute(sessionId: string) {
    if (!SessionId.validate(sessionId)) return undefined;
    const session = this.sessions.get(sessionId);
    if (!session || session.closing) return undefined;
    const live = this.current(session);
    return live?.guardedPrompt ? live.effectiveRoute?.() : undefined;
  }

  /** Trusted live level for a provider-session chat, including runtime changes. */
  getPermissionLevel(
    sessionId: string,
  ): 'ask' | 'auto-edit' | 'yolo' | 'plan' | undefined {
    if (!SessionId.validate(sessionId)) return undefined;
    const session = this.sessions.get(sessionId);
    return (
      session?.settings.permission ??
      session?.inheritedPermission ??
      session?.live?.getPermission?.()
    );
  }

  /** Live chat session id for a Ptah MCP caller id (tab id or session id). */
  findLiveChatSessions(callerId: string): LiveChatSession[] {
    const matches: LiveChatSession[] = [];
    for (const session of this.sessions.values()) {
      if (
        session.closing ||
        (session.id !== callerId && session.tabId !== callerId)
      )
        continue;
      const live = this.current(session);
      matches.push({
        runtime: 'provider-session',
        sessionId: session.id,
        tabId: session.tabId,
        workspaceRoot: session.prepared.seed.workspacePath,
        cwd:
          session.prepared.open?.piCwd ?? session.prepared.seed.workspacePath,
        model:
          (session.prepared.seed.profile === 'pi'
            ? live?.effectiveRoute?.()?.model
            : undefined) ??
          session.settings.model ??
          session.prepared.seed.model,
        permissionLevel:
          session.settings.permission ??
          (live ? this.ports.initialPermission?.(session.id, live) : undefined),
      });
    }
    return matches;
  }

  resolveLiveSessionId(callerId: string): SessionId | undefined {
    if (callerId.trim() === '') return undefined;
    if (SessionId.validate(callerId) && this.sessions.has(callerId))
      return callerId;
    let match: SessionId | undefined;
    for (const session of this.sessions.values()) {
      if (session.tabId !== callerId) continue;
      if (match !== undefined) return undefined;
      match = session.id;
    }
    return match;
  }

  startChatSession(
    config: AgentSessionStartConfig,
  ): Promise<AsyncIterable<FlatStreamEventUnion>> {
    return this.open(config);
  }

  private bindTab(session: Session, tabId: string): void {
    if (
      !tabId.trim() ||
      session.closing ||
      this.sessions.get(session.id) !== session
    )
      return;
    session.tabId = tabId;
    this.ports.setTabId?.(session.id, tabId);
  }

  activateSessionTab(id: SessionId, tabId: string): void {
    const session = this.sessions.get(id);
    // A running turn keeps its broadcaster and approval destination.
    if (session && !session.busy) this.bindTab(session, tabId);
  }

  async resumeSession(
    id: SessionId,
    config: AgentSessionResumeConfig = {},
  ): Promise<AsyncIterable<FlatStreamEventUnion>> {
    const session = this.sessions.get(id);
    if (!session) return this.open(config, id);
    if (session.closing)
      throw new ProviderSessionChatAdapterError('unavailable', 'resume');
    const restored = await this.restoreLimit(
      id,
      session.tabId,
      config.permissionLevel,
    );
    if (restored) {
      // The new registration replaces the old one; the old release is then a no-op.
      // Without a new one the current policy still applies, so its release stays.
      if (restored.release) {
        session.releaseChildLimit?.();
        session.releaseChildLimit = restored.release;
      }
      await this.controls.applyRestoredPermission(session, restored.level);
      config = { ...config, permissionLevel: undefined };
    }
    if (config.questionCards) session.questionCards = config.questionCards;
    const changed = (['model', 'effort', 'permissionLevel'] as const).filter(
      (key) => config[key] !== undefined,
    );
    if (changed.length > 0) {
      this.ports.logger.info(
        'Provider-session chat: session options are not reapplied to an open session.',
        { code: 'provider-session-resume-options-not-applied', keys: changed },
      );
    }
    const input = this.turnInput(
      config.prompt,
      config.files,
      config.images,
      session,
    );
    if (isEmptyTurn(input)) {
      // A reuse with a turn is checked in `live`, as every turn is.
      await this.refreshBackgroundUse(session);
      if (config.tabId) this.activateSessionTab(id, config.tabId);
      return emptyStream();
    }
    const { checkBeforeDispatch } = config;
    if (
      checkBeforeDispatch &&
      session.prepared.seed.profile === 'pi' &&
      !this.current(session)?.guardedPrompt
    )
      this.unsupported('guarded dispatch');
    if (
      checkBeforeDispatch &&
      (session.busy || this.followUps.hasHeld(session))
    )
      throw new SessionAdmissionRefusedError('busy', id);
    const slash = typedSlash(config, session);
    const first = { ...input, ...slash, tabId: config.tabId };
    const options = {
      clientMessageId:
        slash.userTypedSlash && 'clientMessageId' in config
          ? this.parseClientMessageId(config.clientMessageId)
          : undefined,
      // A typed Antigravity command runs tools like a message, so it gets
      // the saved level first. A typed Pi command keeps its own rule.
      refreshInheritedPermission:
        config.permissionLevel === undefined &&
        !(slash.userTypedSlash && session.prepared.seed.profile === 'pi'),
    };
    if (
      slash.userTypedSlash &&
      (session.busy || this.followUps.hasHeld(session))
    ) {
      throw new ProviderSessionChatAdapterError(
        'busy',
        'Wait for the current turn before sending a command.',
      );
    }
    return checkBeforeDispatch ||
      session.prepared.seed.profile === 'pi' ||
      slash.userTypedSlash
      ? startUntilAdmitted((admission) =>
          this.turn(session, first, {
            ...options,
            admission,
            checkBeforeDispatch,
          }),
        )
      : this.turn(session, first, options);
  }

  /** Fail closed: a restore error refuses the resume. */
  private async restoreLimit(
    sessionId: SessionId,
    tabId: string | undefined,
    callerLevel: AgentSessionResumeConfig['permissionLevel'],
  ): Promise<RestoredChildLimit | undefined> {
    if (!this.ports.restoreChildLimit) return undefined;
    try {
      return await this.ports.restoreChildLimit(
        sessionId,
        tabId,
        isChildLevel(callerLevel) ? callerLevel : undefined,
      );
    } catch (error) {
      throw new ProviderSessionChatAdapterError(
        'unavailable',
        'restore child permission limit',
        { cause: error },
      );
    }
  }

  private async open(
    config: AgentSessionStartConfig | AgentSessionResumeConfig,
    resumeId?: SessionId,
  ): Promise<AsyncIterable<FlatStreamEventUnion>> {
    const key = config.tabId ?? resumeId;
    if (!key || this.disposed)
      throw new ProviderSessionChatAdapterError('unavailable', 'open');
    if (this.opening.has(key) || (resumeId && this.opening.has(resumeId)))
      throw new ProviderSessionChatAdapterError('busy', 'open');
    const opening: ProviderSessionOpening = {
      cancelled: false,
      abort: new AbortController(),
    };
    this.opening.set(key, opening);
    if (resumeId) this.opening.set(resumeId, opening);
    const generation = this.generation;
    let prepared: ProviderSessionChatPrepared | undefined;
    let releaseLimit: (() => void) | undefined;
    try {
      const clientMessageId = this.parseClientMessageId(
        'clientMessageId' in config ? config.clientMessageId : undefined,
      );
      // Refused before anything spawns.
      const input = this.turnInput(config.prompt, config.files, config.images);
      const { checkBeforeDispatch, ...hostConfig } = config;
      // A resumed child takes its resolved level and limit before the profile
      // is built and before the admission, so no turn can start without them.
      const restored = resumeId
        ? await this.restoreLimit(
            resumeId,
            config.tabId,
            config.permissionLevel,
          )
        : undefined;
      releaseLimit = restored?.release;
      this.checkOpening(opening, generation);
      const profileConfig = restored
        ? { ...hostConfig, permissionLevel: restored.level }
        : hostConfig;
      prepared = await this.ports.prepare(profileConfig, resumeId);
      if (checkBeforeDispatch && isEmptyTurn(input))
        this.unsupported('guarded dispatch');
      this.checkOpening(opening, generation);
      if (resumeId && !prepared.resume)
        throw new ProviderSessionChatAdapterError('resume-failed', 'open');
      const id = resumeId ?? SessionId.create();
      const session = createProviderSessionChatSession(
        id,
        prepared,
        profileConfig,
        {
          router: this.ports.approvals,
          presentation: this.ports.presentation,
        },
      );
      await (resumeId
        ? this.restoreBackgroundUse(id, prepared)
        : this.setBackgroundUse(id, prepared));
      // Read alongside the attach; never rejects.
      const restoring = resumeId ? this.usage.restore(id) : undefined;
      await this.attach(
        session,
        opening.abort.signal,
        'tab-closed',
        () => this.checkOpening(opening, generation),
        session.settings.permission ?? session.inheritedPermission,
      );
      if (restoring)
        session.usage ??= createProviderSessionUsageLedger(
          session,
          await restoring,
        );
      if (
        opening.cancelled ||
        this.disposed ||
        generation !== this.generation
      ) {
        await this.releaseQuietly(id, 'tab-closed');
        throw new ProviderSessionChatAdapterError('cancelled', 'open');
      }
      if (this.sessions.has(id)) {
        await this.releaseQuietly(id, 'tab-closed');
        throw new ProviderSessionChatAdapterError('busy', 'open');
      }
      this.sessions.set(id, session);
      opening.session = session;
      session.releaseChildLimit = releaseLimit;
      releaseLimit = undefined;
      this.resolved?.(config.tabId, id);
      this.sessionIdResolvedRegistry?.notifyAll({
        tabId: config.tabId,
        realSessionId: id,
        ...(!resumeId ? { isNewSession: true as const } : {}),
        timestamp: Date.now(),
      });
      if (isEmptyTurn(input)) return emptyStream();
      const first = { ...input, ...typedSlash(config, session) };
      return checkBeforeDispatch ||
        prepared.seed.profile === 'pi' ||
        first.userTypedSlash
        ? await startUntilAdmitted((admission) =>
            this.turn(session, first, {
              admission,
              clientMessageId,
              checkBeforeDispatch,
            }),
          )
        : this.turn(session, first, { clientMessageId });
    } catch (error) {
      if (
        prepared?.seed.profile !== 'pi' &&
        config.checkBeforeDispatch &&
        opening.session &&
        this.sessions.get(opening.session.id) === opening.session
      ) {
        this.sessions.delete(opening.session.id);
        opening.session.releaseChildLimit?.();
        opening.session.releaseChildLimit = undefined;
        await this.releaseQuietly(opening.session.id, 'tab-closed');
      }
      releaseLimit?.();
      if (error instanceof CompactCoalesced || error instanceof RpcUserError)
        throw error;
      throw this.failure(error, 'open', prepared);
    } finally {
      this.opening.delete(key);
      if (resumeId) this.opening.delete(resumeId);
    }
  }

  /** Runs before the record exists and before any announcement of the session. */
  private async setBackgroundUse(
    id: SessionId,
    prepared: ProviderSessionChatPrepared,
  ): Promise<void> {
    const marker = this.ports.backgroundUse;
    const custom = isCustomAcpProviderId(prepared.seed.providerId);
    if (
      prepared.open?.backgroundUse === 'off' ||
      (custom && prepared.open === undefined)
    ) {
      if (!marker) throw this.noBackgroundUseMark();
      await marker.markBackgroundUseOff(id);
    } else if (custom) marker?.declareCustomSession(id, 'on');
  }

  /** Loads the stored mark for the synchronous gates; the switch can add one. */
  private async restoreBackgroundUse(
    id: SessionId,
    prepared: ProviderSessionChatPrepared,
  ): Promise<void> {
    const marker = this.ports.backgroundUse;
    if (!isCustomAcpProviderId(prepared.seed.providerId)) {
      await marker?.isBackgroundUseOff(id);
      return;
    }
    if (!marker) throw this.noBackgroundUseMark();
    marker.declareCustomSession(id);
    // For a custom session an unreadable or missing mark answers `true`.
    if (
      prepared.open?.backgroundUse === 'off' ||
      (await marker.isBackgroundUseOff(id))
    )
      await this.closeBackgroundUse(marker, id);
  }

  /** Marks an open custom session whose agent was switched off meanwhile. */
  private async refreshBackgroundUse(session: Session): Promise<void> {
    const marker = this.ports.backgroundUse;
    const { providerId } = session.prepared.seed;
    if (
      marker &&
      isCustomAcpProviderId(providerId) &&
      !marker.isKnownBackgroundUseOff(session.id) &&
      this.ports.customAcpBackgroundUse?.(providerId) === 'off'
    )
      await this.closeBackgroundUse(marker, session.id);
  }

  /**
   * Marks a stored session. The mark must hold in this process; a failed write
   * is not fatal, because every later write of the record carries the mark.
   */
  private async closeBackgroundUse(
    marker: SessionBackgroundUseMarker,
    id: SessionId,
  ): Promise<void> {
    try {
      await marker.markBackgroundUseOff(id);
    } catch (error: unknown) {
      if (!marker.isKnownBackgroundUseOff(id)) throw error;
      // Logged only: the session is already closed in memory.
      this.ports.logger.warn(
        '[ProviderSessionChatAdapter] The background-use mark was not stored.',
        {
          sessionId: id,
          error: error instanceof Error ? error.message : String(error),
        },
      );
    }
  }

  private noBackgroundUseMark(): ProviderSessionChatAdapterError {
    return new ProviderSessionChatAdapterError(
      'unavailable',
      'background-use mark',
    );
  }

  /**
   * Acquire a live process for the session, then persist its identity before
   * the first prompt. A session that has a native id always attaches to it
   * and fails the attach as `resume-failed` (plan A8).
   *
   * Called before every turn: the pool returns its live entry (and counts the
   * turn as activity), or a process it opened in place of one it closed (idle
   * close, eviction, a history read's `load`). Only a new process is
   * attached again; the same one is returned as is.
   */
  private async attach(
    session: Session,
    signal: AbortSignal,
    failReason: ProviderSessionReleaseReason,
    check?: () => void,
    openingPermission?: Session['settings']['permission'],
    // The process can ask for approval while it starts, so the host needs the
    // sending tab then. The session itself moves only on prompt admission.
    tabId = session.tabId,
  ): Promise<ProviderSession> {
    const nativeSessionId = session.nativeSessionId || undefined;
    const seed = session.prepared.seed;
    const live = await this.ports.acquire(
      {
        sessionId: session.id,
        ...(tabId ? { tabId } : {}),
        seed: session.settings.model
          ? { ...seed, model: session.settings.model }
          : seed,
        ...(nativeSessionId
          ? { resume: { nativeSessionId, onFailure: 'error' as const } }
          : {}),
        approvals: session.approvals,
        ...(session.prepared.open ? { open: session.prepared.open } : {}),
        ...(openingPermission ? { permission: openingPermission } : {}),
      },
      signal,
    );
    const previous = session.live;
    if (live === previous) {
      check?.();
      return live;
    }
    try {
      check?.();
      if (nativeSessionId && live.nativeSessionId !== nativeSessionId)
        throw new ProviderSessionChatAdapterError('resume-failed', 'attach');
      await this.ports.identity.save(
        session.id,
        providerSessionBinding(session, live),
        session.title,
        session.questionCards,
      );
      check?.();
      if (seed.profile !== 'pi' && session.settings.effort !== undefined)
        await live.setEffort(session.settings.effort);
      await this.controls.changePermission(session, async () => {
        if (seed.profile === 'pi' && Object.hasOwn(session.settings, 'effort'))
          await live.setEffort(session.settings.effort);
        const permission =
          session.settings.permission ?? session.inheritedPermission;
        if (permission !== undefined) await live.setPermission(permission);
        // An adopted history process needs the session's model.
        const model = session.settings.model ?? seed.model;
        if (nativeSessionId && model && live.capabilities().setModel)
          await live.setModel(model);
        check?.();
        // Publish the replacement before queued toggles can update it.
        if (previous) session.approvals.cancelAll('superseded');
        session.nativeSessionId = live.nativeSessionId;
        const activeModel =
          seed.profile === 'pi' ? live.effectiveRoute?.()?.model : undefined;
        if (activeModel)
          session.settings = { ...session.settings, model: activeModel };
        session.contextId = randomUUID();
        session.live = live;
        this.controls.noteAttached(session, live);
      });
    } catch (error) {
      // A session closed while its process opened is released for good, so
      // the host forgets its routing instead of keeping it for a re-acquire.
      await this.releaseQuietly(
        session.id,
        session.closing ? 'tab-closed' : failReason,
      );
      throw error;
    }
    await this.controls.waitForPermissionChanges(session);
    return live;
  }

  /**
   * The live process of a turn, always through the pool: a reused entry, a
   * re-acquire after a break (respawn + attach), or the process the pool
   * opened after closing the cached one.
   */
  private async live(
    session: Session,
    refreshInheritedPermission = false,
    tabId?: string,
  ): Promise<ProviderSession> {
    if (refreshInheritedPermission)
      await this.controls.refreshInheritedPermission(session);
    // No extra async step for the other providers.
    if (isCustomAcpProviderId(session.prepared.seed.providerId))
      await this.refreshBackgroundUse(session);
    if (session.closing || this.disposed)
      throw new ProviderSessionChatAdapterError('unavailable', 'turn');
    return this.attach(
      session,
      session.abort.signal,
      'broken',
      () => {
        if (session.closing || this.disposed)
          throw new ProviderSessionChatAdapterError('cancelled', 'turn');
      },
      refreshInheritedPermission
        ? (session.settings.permission ?? session.inheritedPermission)
        : undefined,
      tabId,
    );
  }

  /** One notice per break; the session stays addressable. */
  private broken(session: Session): void {
    if (session.closing || !session.live) return;
    session.live = undefined;
    session.approvals.cancelAll('turn-ended');
    void this.releaseQuietly(session.id, 'broken');
    void this.ports
      .publishNotice(session.id, brokenSessionNotice(session.id))
      .catch((error: unknown) => {
        // degradation-audit: reported - the notice is best effort; the failed
        // turn row already shows the error.
        this.ports.logger.warn(
          '[ProviderSessionChatAdapter] broken-session notice failed',
          {
            error: error instanceof Error ? error.message : 'unknown',
          },
        );
      });
  }

  private turn(
    session: Session,
    input: ProviderSessionTurnInput,
    options: ProviderSessionTurnOptions,
  ): AsyncIterable<FlatStreamEventUnion> {
    if (session.closing)
      throw new ProviderSessionChatAdapterError('unavailable', 'turn');
    if (session.busy) throw new ProviderSessionChatAdapterError('busy', 'turn');
    return streamProviderSessionTurn(session, input, this.turnDeps, options);
  }

  /**
   * Publish a turn through the host channel. Resolves when the provider
   * accepted the prompt; rejects when it was refused before admission.
   */
  private publishTurn(
    session: Session,
    input: ProviderSessionTurnInput,
    options: Omit<ProviderSessionTurnOptions, 'admission' | 'reserved'>,
  ): Promise<void> {
    if (session.closing || this.sessions.get(session.id) !== session)
      return Promise.reject(
        new ProviderSessionChatAdapterError('unavailable', 'turn'),
      );
    if (session.busy)
      return Promise.reject(
        new ProviderSessionChatAdapterError('busy', 'turn'),
      );
    return publishProviderSessionTurn(session, input, options, this.turnDeps, {
      publish: (id, stream) => this.ports.publish(id, stream, input.tabId),
      unreserve: () => {
        session.busy = false;
        this.drain(session);
      },
    });
  }

  /** Start the next held turn once the session is idle. */
  private drain(session: Session): void {
    if (session.busy || session.closing || this.disposed) return;
    // A refused permission change must find the held turns still in the queue.
    const change = this.controls.pendingChange(session);
    if (change) {
      const retry = () => this.drain(session);
      void change.then(retry, retry);
      return;
    }
    this.followUps.drain(session);
  }

  async sendMessageToSession(
    ...[id, text, options]: Parameters<IAgentAdapter['sendMessageToSession']>
  ): Promise<void> {
    let clientMessageId: string | undefined;
    let inboundPeer: { readonly label: string } | undefined;
    try {
      clientMessageId = clientMessageIdSchema.parse(options?.clientMessageId);
      if (options?.origin?.kind === 'peer') {
        const origin = peerOriginSchema.parse(options.origin);
        inboundPeer = { label: origin.name?.trim() || 'peer session' };
      }
    } catch (error) {
      throw this.failure(error, 'messageOptions');
    }
    const checkBeforeDispatch = options?.checkBeforeDispatch;
    const requireIdle =
      !!checkBeforeDispatch || options?.admission === 'require-idle';
    const current = this.sessions.get(id);
    // A custom ACP agent is sent the user's text only. Every notice, report and
    // parent message that the host injects carries a non-human origin.
    if (
      current &&
      options?.origin &&
      options.origin.kind !== 'human' &&
      isCustomAcpProviderId(current.prepared.seed.providerId)
    )
      this.unsupported('injected message');
    if (requireIdle) {
      if (!current || current.closing)
        throw new SessionAdmissionRefusedError('session-ended', id);
      if (current.busy || this.followUps.hasHeld(current))
        throw new SessionAdmissionRefusedError('busy', id);
    }
    const session = this.session(id);
    if (
      checkBeforeDispatch &&
      session.prepared.seed.profile === 'pi' &&
      !this.current(session)?.guardedPrompt
    )
      this.unsupported('guarded dispatch');
    const input = {
      ...this.turnInput(text, options?.files, options?.images, session),
      ...(!inboundPeer && options?.tabId?.trim()
        ? { tabId: options.tabId }
        : {}),
    };
    const held = session.busy || this.followUps.hasHeld(session);
    if (options?.queueIntent === 'next-turn' && !inboundPeer && !requireIdle) {
      if (!clientMessageId)
        throw this.failure(
          new Error('clientMessageId required'),
          'messageOptions',
        );
      // A retried send of the same follow-up is already held.
      if (this.followUps.isQueued(session, clientMessageId)) return;
      const followUp: QueuedFollowUpSnapshot = {
        clientMessageId,
        content: text,
      };
      if (held) {
        this.followUps.holdFollowUp(session, input, followUp);
        return;
      }
      await this.publishTurn(session, input, { clientMessageId });
      this.followUps.delivered(id, followUp);
      return;
    }
    if (inboundPeer && held && !requireIdle) {
      await this.followUps.holdPeer(
        session,
        {
          input,
          inboundPeer,
          ...(clientMessageId ? { clientMessageId } : {}),
        },
        options?.onQueued,
      );
      return;
    }
    if (held) throw new ProviderSessionChatAdapterError('busy', 'turn');
    await this.publishTurn(session, input, {
      checkBeforeDispatch,
      ...(clientMessageId ? { clientMessageId } : {}),
      ...(inboundPeer ? { inboundPeer } : {}),
    });
  }

  claimHeldPeerMessages(
    sessionId: SessionId,
  ): ReturnType<IAgentAdapter['claimHeldPeerMessages']> {
    this.ports.logger.warn(
      'Held peer message transfer unsupported for provider sessions',
      { sessionId },
    );
    return [];
  }

  onQueuedFollowUpState(
    listener: (change: QueuedFollowUpStateChange) => void,
  ): () => void {
    return this.followUps.onState(listener);
  }
  async withdrawQueuedFollowUp(
    id: SessionId,
    clientMessageId: string,
  ): Promise<boolean> {
    const session = this.sessions.get(id);
    return session ? this.followUps.withdraw(session, clientMessageId) : false;
  }
  listQueuedFollowUps(id: SessionId): readonly QueuedFollowUpSnapshot[] {
    const session = this.sessions.get(id);
    return session ? this.followUps.list(session) : [];
  }
  /** Turns held for this session, from every origin (follow-ups and peer messages). */
  queuedInputCount(id: SessionId): number {
    const session = this.sessions.get(id);
    return session ? this.followUps.heldCount(session) : 0;
  }
  /** Steers into the running turn only when the provider can steer. */
  async steerQueuedFollowUp(
    id: SessionId,
    clientMessageId: string,
  ): Promise<SteerQueuedFollowUpResult> {
    const session = this.sessions.get(id);
    if (!session || session.closing)
      return { ok: false, code: 'SESSION_ENDED' };
    return this.followUps.steer(session, clientMessageId);
  }

  async listSessionModels(
    sessionId: SessionId,
  ): Promise<readonly AgentModelInfo[]> {
    const live = this.current(this.session(sessionId));
    if (!live)
      throw new ProviderSessionChatAdapterError('unavailable', 'listModels');
    try {
      return (await live.listModels()).map((model) => ({
        value: model.id,
        displayName: model.name ?? model.id,
      }));
    } catch (error) {
      throw this.failure(error, 'listModels');
    }
  }

  /** The questions of this session go to the project page, not to cards. */
  asksOnPage(id: SessionId): boolean {
    return this.sessions.get(id)?.questionCards === 'page';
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
    this.controls.endSession(id);
  }
  closeSession(id: SessionId): Promise<void> {
    return this.controls.closeSession(id);
  }
  /** Never ends the session: each turn is its own stream (see Codex). */
  endSessionIfTokenMatches(): Promise<boolean> {
    return this.controls.endSessionIfTokenMatches();
  }
  interruptCurrentTurn(id: SessionId): Promise<boolean> {
    return this.controls.interruptCurrentTurn(id);
  }
  interruptSession(
    ...[id, cause, options]: Parameters<IAgentAdapter['interruptSession']>
  ): Promise<void> {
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
    ...args: Parameters<IAgentAdapter['setSessionModel']>
  ): Promise<void> {
    return this.controls.setSessionModel(...args);
  }
  setSessionEffort(
    ...args: Parameters<IAgentAdapter['setSessionEffort']>
  ): Promise<void> {
    return this.controls.setSessionEffort(...args);
  }

  setSessionIdResolvedCallback(
    cb: Parameters<IAgentAdapter['setSessionIdResolvedCallback']>[0],
  ): void {
    this.resolved = cb;
  }
  setResultStatsCallback(cb: ResultStatsCallback): void {
    this.stats = cb;
  }
  setCompactionStartCallback(): void {
    // Provider sessions carry compaction boundaries in the flat stream.
  }
  setLiveStatsCallback(cb: LiveStatsCallback): void {
    this.liveStats = cb;
  }
  setWorktreeCreatedCallback(): void {
    this.unsupported('worktreeCreated');
  }
  setWorktreeRemovedCallback(): void {
    this.unsupported('worktreeRemoved');
  }

  /**
   * The turn's text, images and file references. Images go to the provider
   * as base64 image blocks and files as resource links (ACP baseline). An
   * image for a provider that did not advertise image input is refused,
   * never dropped: here when the session's process is known, else at the
   * prompt (`streamProviderSessionTurn`) before anything is sent.
   */
  private turnInput(
    text: string | undefined,
    files: readonly string[] | undefined,
    images: ReadonlyArray<unknown> | undefined,
    session?: Session,
  ): ProviderSessionTurnInput {
    const parsedImages = turnImagesSchema.safeParse(images ?? []);
    if (!parsedImages.success)
      throw new ProviderSessionChatAdapterError(
        'unsupported-option',
        'images',
        {
          option: 'images',
          cause: parsedImages.error,
        },
      );
    const parsedFiles = turnFilesSchema.safeParse(files ?? []);
    if (!parsedFiles.success)
      throw new ProviderSessionChatAdapterError('unsupported-option', 'files', {
        option: 'files',
        cause: parsedFiles.error,
      });
    if (
      parsedImages.data.length > 0 &&
      session &&
      this.current(session)?.capabilities().images === false
    )
      throw new ProviderSessionChatAdapterError(
        'unsupported-option',
        'images',
        {
          option: 'images',
        },
      );
    return {
      text: text ?? '',
      ...(parsedImages.data.length > 0
        ? {
            images: parsedImages.data.map((image) => ({
              mimeType: image.mediaType,
              data: image.data,
            })),
          }
        : {}),
      ...(parsedFiles.data.length > 0 ? { files: parsedFiles.data } : {}),
    };
  }

  private parseClientMessageId(value: unknown): string | undefined {
    try {
      return clientMessageIdSchema.parse(value);
    } catch (error) {
      throw this.failure(error, 'messageOptions');
    }
  }

  private checkOpening(
    opening: ProviderSessionOpening,
    generation: number,
  ): void {
    if (opening.cancelled || this.disposed || generation !== this.generation)
      throw new ProviderSessionChatAdapterError('cancelled', 'open');
  }

  private cancelOpenings(): void {
    for (const opening of this.opening.values()) {
      opening.cancelled = true;
      opening.abort.abort();
    }
  }

  private async releaseQuietly(
    id: SessionId,
    reason: ProviderSessionReleaseReason,
  ): Promise<void> {
    try {
      await this.ports.release(id, reason);
    } catch (error) {
      // degradation-audit: reported - the pool still owns the process and
      // closes it on idle or shutdown; the failure is logged.
      this.failure(error, 'release');
    }
  }

  /**
   * The cached process while the pool still holds it. A process the pool
   * closed on its own (idle, eviction, history reopen) is forgotten, so a
   * setting waits for the next turn's acquire instead of reaching it.
   */
  private current(session: Session): ProviderSession | undefined {
    const live = session.live;
    if (live && !this.ports.holds(session.id, live)) session.live = undefined;
    return session.live;
  }

  private session(id: SessionId): Session {
    const session = this.sessions.get(id);
    if (!session || session.closing)
      throw new ProviderSessionChatAdapterError('unavailable', 'session');
    return session;
  }

  private unsupported(operation: string): never {
    throw new ProviderSessionChatAdapterError('unsupported-option', operation, {
      option: operation,
    });
  }

  private failure(
    error: unknown,
    operation: string,
    prepared?: ProviderSessionChatPrepared,
  ): ProviderSessionChatAdapterError {
    const failure = toProviderSessionChatAdapterError(
      error,
      operation,
      prepared?.seed,
    );
    // An adapter error is an expected refusal (busy, unavailable, ...) and was
    // logged where it was mapped; only a raw failure is logged here.
    if (failure.code === 'cancelled' || failure === error) return failure;
    this.ports.logger.error(
      `[ProviderSessionChatAdapter] ${failure.code}: ${operation}.`,
      error instanceof Error ? error : new Error(String(error)),
    );
    return failure;
  }
}

function typedSlash(
  config: AgentSessionStartConfig | AgentSessionResumeConfig,
  session: Session,
) {
  return (session.prepared.seed.profile === 'pi' ||
    session.prepared.seed.profile === 'antigravity') &&
    'userTypedSlash' in config &&
    config.userTypedSlash === true
    ? { userTypedSlash: true as const }
    : {};
}

/** At most this many images per turn, as the chat image picker allows. */
export const PROVIDER_SESSION_MAX_TURN_IMAGES = 10;

/** Longest base64 text (whole quads) of an image within `MAX_IMAGE_SIZE_BYTES`. */
const MAX_IMAGE_BASE64_CHARS = 4 * Math.ceil(MAX_IMAGE_SIZE_BYTES / 3);

/** Decoded bytes of a canonical base64 string. */
function decodedBytes(data: string): number {
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  return (data.length / 4) * 3 - padding;
}

/**
 * The chat image shape (`{ data, mediaType }`, base64 without a data: prefix).
 * Each image is canonical base64 within the chat attachment cap
 * (`MAX_IMAGE_SIZE_BYTES`, decoded), so an oversized or malformed payload is
 * refused before it is held in the queue or sent.
 */
const turnImagesSchema = z
  .array(
    z.object({
      data: z
        .string()
        .min(1)
        // Size first. `abort` ends the chain: zod v4 otherwise still runs the
        // refinements below on an oversize string.
        .max(MAX_IMAGE_BASE64_CHARS, {
          abort: true,
          message: 'image is too large',
        })
        .refine((data) => isBase64Text(data, { wholeQuads: true }), {
          message: 'image data is not base64',
        })
        .refine((data) => decodedBytes(data) <= MAX_IMAGE_SIZE_BYTES, {
          message: 'image is too large',
        }),
      mediaType: z.string().regex(/^image\/[\w.+-]+$/),
    }),
  )
  .max(PROVIDER_SESSION_MAX_TURN_IMAGES);
const turnFilesSchema = z.array(z.string().trim().min(1));

function isChildLevel(level: unknown): level is RestoredChildLimit['level'] {
  return (
    level === 'ask' ||
    level === 'auto-edit' ||
    level === 'yolo' ||
    level === 'plan'
  );
}

/** Nothing to send: an open without a first prompt. */
function isEmptyTurn(input: ProviderSessionTurnInput): boolean {
  return input.text === '' && !input.images?.length && !input.files?.length;
}

function emptyStream(): AsyncIterable<FlatStreamEventUnion> {
  return (async function* () {
    /* No prompt: the session is open, no turn runs. */
  })();
}
