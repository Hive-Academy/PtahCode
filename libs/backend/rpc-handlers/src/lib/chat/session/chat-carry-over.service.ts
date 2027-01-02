/**
 * Provider carry-over (TASK_2026_865): after the workspace switched provider,
 * start a new chat on the active provider whose first turn holds the old
 * conversation's bounded, redacted transcript.
 *
 * The old session is only read: no metadata write, no resume, and `prepare`
 * never receives its stored identity. After the new chat started, the old
 * session is ended if it is still live on the same tab. Every outcome is a
 * result with fixed text; logs carry ids and error class names only, never transcript text.
 */
import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { inject, injectable } from 'tsyringe';

import {
  SDK_TOKENS,
  hasBackgroundUseOff,
  type SessionHistoryRouter,
  type SessionMetadataStore,
} from '@ptah-extension/agent-sdk';
import {
  AUTH_PROVIDERS_TOKENS,
  NativeApiKeyAccess,
  type ActiveProviderResolver,
  type ICodexAuthService,
  type WorkspaceProviderProfileResolver,
} from '@ptah-extension/auth-providers';
import {
  SESSION_ORGANIZATION_TOKENS,
  type SessionOrganizationService,
} from '@ptah-extension/session-organization';
import {
  SETTINGS_TOKENS,
  type ModelSettings,
} from '@ptah-extension/settings-core';
import {
  CARRY_OVER_LATE_RESOLUTION_MS,
  CARRY_OVER_RESOLUTION_DEADLINE_MS,
  CHAT_ADMISSION_RPC_TIMEOUT_MS,
  getAnthropicProvider,
  isClaudeConnectionProviderId,
  isCodexConnectionId,
  isCustomAcpProviderId,
  loggableErrorName,
  sameStoredProvider,
  type CarryOverResolutionTags,
  type ChatCarryOverCheckParams,
  type ChatCarryOverCheckResult,
  type ChatCarryOverFailureReason,
  type ChatCarryOverParams,
  type ChatCarryOverResult,
  type ProviderSessionProfileId,
  type SessionId,
} from '@ptah-extension/shared';
import {
  TOKENS,
  type GitInfoService,
  type Logger,
} from '@ptah-extension/vscode-core';

import type { ProviderSessionAuthStatusProbe } from '../provider-session-host/provider-session-auth-status';
import type { DetachedTab } from '../streaming/chat-stream-broadcaster.service';
import { CHAT_TOKENS } from '../tokens';
import { withCarryOverDeadline } from './chat-carry-over-deadline';
import { saveCarryOverCopy } from './chat-carry-over-file';
import { readCarryOverHostFacts } from './chat-carry-over-host-facts';
import type {
  ChatCarryOverOldSession,
  OldSessionTurnWatch,
} from './chat-carry-over-old-session';
import {
  CARRY_OVER_NATIVE_MAX_ITEM_PAGES,
  CARRY_OVER_NATIVE_MAX_TURN_PAGES,
  CARRY_OVER_NATIVE_MAX_TURNS,
  CARRY_OVER_PROVIDER_SESSION_READ_TIMEOUT_MS,
  CARRY_OVER_READ_TAIL_BYTES,
  CARRY_OVER_READ_TIMEOUT_MS,
  holdsWholeHistory,
  redactCarryOverTranscript,
  renderCarryOverCopy,
  renderCarryOverPrompt,
  type RedactedCarryOverTranscript,
} from './chat-carry-over-transcript';
import {
  mergeVisibleTurns,
  visibleTranscript,
} from './chat-carry-over-visible-turns';
import type { ChatHistoryReadService } from './chat-history-read.service';
import {
  resolveClaudeExecution,
  storedChatRuntimeIdentity,
  type ChatRuntimeProfileService,
} from './chat-runtime-profile.service';
import {
  CARRY_OVER_PROVIDER_CHANGED,
  CARRY_OVER_SESSION_BUSY,
  CarryOverSessionBusyError,
  type ChatSessionService,
} from './chat-session.service';

/** Fixed result texts. None of them ever holds transcript content. */
const NOT_ELIGIBLE_TEXT =
  "This conversation can't be continued with the current provider.";
const IN_FLIGHT_TEXT = 'This conversation is already being continued.';
const HISTORY_UNREADABLE_TEXT = "Couldn't read this conversation's history.";

/** Where the old conversation's transcript is read from; logged on success. */
type CarryOverSource = 'claude-jsonl' | 'codex-native' | 'provider-session';

/** Longest wait for the saved copy; the switch goes on without it after it. */
const SAVE_TIMEOUT_MS = 5_000;
/** Longest wait for an install and sign-in check on the click. */
const PROVIDER_SESSION_PROBE_TIMEOUT_MS = 10_000;

/** The bound of a native Codex read; the router refuses a native read without it. */
const NATIVE_BOUND = {
  maxTurns: CARRY_OVER_NATIVE_MAX_TURNS,
  maxTurnPages: CARRY_OVER_NATIVE_MAX_TURN_PAGES,
  maxItemPages: CARRY_OVER_NATIVE_MAX_ITEM_PAGES,
} as const;

interface CarriedHistory {
  readonly transcript: RedactedCarryOverTranscript;
  /** `'visible-turns'`: the host read failed and the tab's own prose replaced it. */
  readonly source: CarryOverSource | 'visible-turns';
}

interface CarryOverOrigin {
  readonly folder: string;
  readonly source: CarryOverSource;
  /** The provider the old chat ran with. */
  readonly providerId: string;
}

interface EligibleCarryOver {
  /** The session's own folder: the read and the new session both use it. */
  readonly folder: string;
  readonly source: CarryOverSource;
  readonly activeId: string;
  readonly providerName: string;
}

type CarryOverFailure = Extract<ChatCarryOverResult, { success: false }>;

/**
 * A launch's request ID, waiting for its tab's next session resolution.
 *
 * `tagUntil` never passes the renderer's release of the tab. The renderer
 * holds an accepted launch for `CARRY_OVER_RESOLUTION_DEADLINE_MS` after the
 * accepted result arrives, which is after admission, and an indeterminate
 * one until `CHAT_ADMISSION_RPC_TIMEOUT_MS + CARRY_OVER_RECOVERY_MS` after
 * it sent the RPC, which is before the host received it. So the tag ends at
 * the earlier of admission + `CARRY_OVER_RESOLUTION_DEADLINE_MS` and receipt
 * + `CHAT_ADMISSION_RPC_TIMEOUT_MS`: no later than the renderer's release
 * on either path, by the IPC latency on the first and by at least
 * `CARRY_OVER_RECOVERY_MS` on the second.
 */
interface ResolutionTicket {
  readonly requestId: string;
  /** `Date.now()` up to which the tab's next resolution carries `requestId`. */
  readonly tagUntil: number;
  /**
   * `Date.now()` up to which a new launch on the tab is refused: the launch
   * may still resolve late, and it must not claim a retry's request ID.
   */
  readonly blockUntil: number;
}

/** `'offer'`: the eligibility check, with no lasting side effect. `'launch'`: the click. */
type ProbePurpose = 'offer' | 'launch';

/**
 * Whether resolving a new Claude session on `providerId` starts or binds a
 * pooled proxy (`WorkspaceProviderProfileResolver.buildProxyProviderProfile`).
 * Codex is excluded: its native path never reaches the pool, and the legacy
 * path is refused before any acquisition.
 */
function acquiresProxyOnProbe(providerId: string): boolean {
  return (
    providerId !== 'openai-codex' &&
    getAnthropicProvider(providerId)?.requiresProxy === true
  );
}

function failure(
  reason: Exclude<ChatCarryOverFailureReason, 'START_FAILED'>,
): CarryOverFailure {
  const error =
    reason === 'IN_FLIGHT'
      ? IN_FLIGHT_TEXT
      : reason === 'HISTORY_UNREADABLE'
        ? HISTORY_UNREADABLE_TEXT
        : NOT_ELIGIBLE_TEXT;
  return { success: false, reason, error };
}

function providerDisplayName(providerId: string): string {
  if (providerId === 'openai-codex') return 'Codex';
  if (isClaudeConnectionProviderId(providerId)) return 'Claude';
  return getAnthropicProvider(providerId)?.name ?? providerId;
}

@injectable()
export class ChatCarryOverService implements CarryOverResolutionTags {
  /** Session ids with a carry-over running; one at a time per session (AC 5.4). */
  private readonly inFlight = new Set<string>();
  /** The tabs of those carry-overs: two old chats must not start in one tab. */
  private readonly inFlightTabs = new Set<string>();
  /**
   * Per tab: the request ID of the latest launch the adapter was asked to
   * start, until the tab's next resolution claims it (R1). While it is held,
   * a new launch on the tab is refused. Bounded by the tabs with a carry-over
   * and pruned once `blockUntil` passes.
   */
  private readonly resolutionTickets = new Map<string, ResolutionTicket>();

  constructor(
    @inject(TOKENS.LOGGER)
    private readonly logger: Pick<Logger, 'debug' | 'info' | 'warn'>,
    @inject(CHAT_TOKENS.SESSION)
    private readonly session: Pick<ChatSessionService, 'startSession'>,
    @inject(CHAT_TOKENS.HISTORY_READ)
    private readonly historyRead: Pick<
      ChatHistoryReadService,
      'resolveSessionFolder'
    >,
    @inject(CHAT_TOKENS.CARRY_OVER_OLD_SESSION)
    private readonly oldSession: Pick<
      ChatCarryOverOldSession,
      'isBusy' | 'watchTurns' | 'detach' | 'release'
    >,
    @inject(SDK_TOKENS.SDK_SESSION_METADATA_STORE)
    private readonly metadataStore: Pick<
      SessionMetadataStore,
      'get' | 'getForWorkspace'
    > &
      Partial<Pick<SessionMetadataStore, 'isBackgroundUseOff'>>,
    @inject(SDK_TOKENS.SESSION_HISTORY_ROUTER)
    private readonly historyRouter: Pick<
      SessionHistoryRouter,
      'readCarryOverTranscript'
    >,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_WORKSPACE_PROVIDER_PROFILE_RESOLVER)
    private readonly profileResolver: Pick<
      WorkspaceProviderProfileResolver,
      'resolveStoredModel' | 'resolveProviderProfileForWorkspace'
    >,
    @inject(SETTINGS_TOKENS.MODEL_SETTINGS)
    private readonly modelSettings: Pick<ModelSettings, 'selectedModel'>,
    /** Absent: the active provider cannot be proved, so nothing is eligible. */
    @inject(AUTH_PROVIDERS_TOKENS.SDK_ACTIVE_PROVIDER_RESOLVER, {
      isOptional: true,
    })
    private readonly activeProvider?: Pick<
      ActiveProviderResolver,
      'resolveActiveAuthForPath'
    >,
    /** Absent: the readiness probe takes the Claude-only branch, as `chat:start` does. */
    @inject(CHAT_TOKENS.RUNTIME_PROFILE, { isOptional: true })
    private readonly runtimeProfile?: Pick<
      ChatRuntimeProfileService,
      'prepare' | 'assertAuthorizedFolder'
    >,
    /** Absent: a Codex target cannot be proved signed in, so it is not eligible. */
    @inject(AUTH_PROVIDERS_TOKENS.SDK_CODEX_AUTH, { isOptional: true })
    private readonly codexAuth?: Pick<ICodexAuthService, 'isAuthenticated'>,
    /** Absent: a Codex API target cannot be proved to have a key, so it is not eligible. */
    @inject(NativeApiKeyAccess, { isOptional: true })
    private readonly nativeKeys?: Pick<NativeApiKeyAccess, 'status'>,
    /** Absent or null: no CLI-backed provider session can be proved installed. */
    @inject(CHAT_TOKENS.PROVIDER_SESSION_AUTH_STATUS, { isOptional: true })
    private readonly providerSessionAuth?: Pick<
      ProviderSessionAuthStatusProbe,
      'probe' | 'readEligibility'
    > | null,
    /** The next two only add facts to the prompt; absent ones are left out. */
    @inject(TOKENS.GIT_INFO_SERVICE, { isOptional: true })
    private readonly gitInfo?: Pick<GitInfoService, 'getGitInfo'>,
    @inject(SESSION_ORGANIZATION_TOKENS.SERVICE, { isOptional: true })
    private readonly organization?: Pick<
      SessionOrganizationService,
      'queryWorkspace'
    >,
  ) {}

  /**
   * Read-only eligibility for the banner button and the /compact check. It
   * leaves nothing running: a proxy-backed provider is not probed here (see
   * {@link newSessionReady}). With `sourceOnly` it answers for the old chat
   * alone and names that chat's own provider. Never throws.
   */
  async check(
    params: ChatCarryOverCheckParams,
  ): Promise<ChatCarryOverCheckResult> {
    if (params.sourceOnly) {
      const stored = await this.evaluateSource(
        params.sessionId,
        params.workspacePath,
      );
      return stored
        ? {
            eligible: true,
            providerId: stored.providerId,
            providerName: providerDisplayName(stored.providerId),
          }
        : { eligible: false };
    }
    const eligible = await this.evaluate(
      params.sessionId,
      params.workspacePath,
      // The probe needs a tab id; no tab exists yet, so the session id labels it.
      params.sessionId,
      'offer',
    );
    return eligible
      ? {
          eligible: true,
          providerId: eligible.activeId,
          providerName: eligible.providerName,
        }
      : { eligible: false };
  }

  /**
   * Called by the `SESSION_ID_RESOLVED` broadcaster: the request ID of the
   * launch that last started a session on `tabId`, once. Any claim retires
   * the ticket, so the tab takes a new launch again; past `tagUntil` the
   * resolution goes out untagged.
   */
  claimResolutionRequestId(tabId: string): string | undefined {
    const ticket = this.resolutionTickets.get(tabId);
    if (!ticket) return undefined;
    this.resolutionTickets.delete(tabId);
    return Date.now() > ticket.tagUntil ? undefined : ticket.requestId;
  }

  /**
   * Start the carry-over chat on the active provider. Never throws. A tab
   * whose previous launch is not retired yet, or whose old session has a running
   * turn, queued input or a turn newer than the copy, is refused with `IN_FLIGHT`.
   */
  async carryOver(params: ChatCarryOverParams): Promise<ChatCarryOverResult> {
    const receivedAt = Date.now();
    const { sessionId, tabId } = params;
    if (
      this.inFlight.has(sessionId) ||
      this.inFlightTabs.has(tabId) ||
      this.holdsTicket(tabId, receivedAt) ||
      this.oldSession.isBusy(sessionId)
    ) {
      return failure('IN_FLIGHT');
    }
    this.inFlight.add(sessionId);
    this.inFlightTabs.add(tabId);
    // Before the history is read: a later turn is not in the copy.
    const turns = this.oldSession.watchTurns(sessionId);
    try {
      return await this.runCarryOver(params, receivedAt, turns);
    } finally {
      turns.stop();
      this.inFlight.delete(sessionId);
      this.inFlightTabs.delete(tabId);
    }
  }

  private async runCarryOver(
    params: ChatCarryOverParams,
    receivedAt: number,
    turns: OldSessionTurnWatch,
  ): Promise<ChatCarryOverResult> {
    const { sessionId, tabId } = params;
    const chatMoved = (): boolean =>
      turns.started() || this.oldSession.isBusy(sessionId);
    const eligible = await this.evaluate(
      sessionId,
      params.workspacePath,
      tabId,
      'launch',
    );
    if (!eligible) return failure('NOT_ELIGIBLE');
    const { folder, activeId: pinnedProviderId, providerName } = eligible;

    const [history, facts] = await Promise.all([
      this.readHistory(params, eligible),
      readCarryOverHostFacts(
        {
          git: this.gitInfo,
          organization: this.organization,
          sessions: this.metadataStore,
          onFailure: (fact, error) => this.warnStep(fact, sessionId, error),
        },
        sessionId,
        folder,
      ),
    ]);
    const copy = history && renderCarryOverCopy(history.transcript);
    if (!history || !copy) return failure('HISTORY_UNREADABLE');
    const { transcript, source } = history;

    // The provider may have switched again while the history was read.
    let activeNow: string | undefined;
    try {
      activeNow =
        this.activeProvider?.resolveActiveAuthForPath(folder).providerId;
    } catch (error: unknown) {
      this.warnStep('provider re-check', sessionId, error);
      return failure('NOT_ELIGIBLE');
    }
    if (activeNow !== pinnedProviderId) return failure('NOT_ELIGIBLE');

    const savedCopy = await this.saveCopy(folder, sessionId, copy);
    const rendered = renderCarryOverPrompt(transcript, undefined, {
      facts,
      ...(savedCopy ? { savedCopy } : {}),
    });
    if (!rendered) return failure('HISTORY_UNREADABLE');
    // Without a saved copy, only the prompt holds the old chat.
    const historyComplete =
      holdsWholeHistory(transcript) &&
      (savedCopy !== undefined || !rendered.shortened);

    const startFailed = (start?: {
      errorCode?: CarryOverFailure['errorCode'];
      providerId?: string;
    }): CarryOverFailure => ({
      success: false,
      reason: 'START_FAILED',
      error: `Couldn't start a new chat with ${providerName}.`,
      ...(start?.errorCode ? { errorCode: start.errorCode } : {}),
      ...(start?.providerId ? { providerId: start.providerId } : {}),
    });

    const { requestId } = params;
    let detached: DetachedTab | undefined;
    // Runs in one synchronous step with the adapter call. A turn may have
    // started while the history was read and the launch was prepared.
    const onAdmitted = (): void => {
      if (chatMoved()) throw new CarryOverSessionBusyError();
      detached = this.oldSession.detach(sessionId, tabId);
      if (requestId) this.issueTicket(tabId, requestId, receivedAt);
    };
    const undoLaunch = (): void => {
      detached?.reattach();
      if (requestId) this.dropTicket(tabId, requestId);
    };
    // Checked here too: a refusal now costs no preparation.
    if (chatMoved()) return failure('IN_FLIGHT');
    let start: Awaited<ReturnType<ChatSessionService['startSession']>>;
    try {
      start = await this.session.startSession(
        {
          tabId,
          workspacePath: folder,
          prompt: rendered.prompt,
          authoredText: '',
          ...(params.name !== undefined ? { name: params.name } : {}),
          ...(params.ptahUiFence !== undefined
            ? { ptahUiFence: params.ptahUiFence }
            : {}),
          ...(params.delegateFirst
            ? { delegateFirst: params.delegateFirst }
            : {}),
        },
        {
          expectedProviderId: pinnedProviderId,
          sourceSessionId: sessionId,
          onAdmitted,
        },
      );
    } catch (error: unknown) {
      // startSession result-shapes its own failures; this is a backstop.
      this.warnStep('start', sessionId, error);
      undoLaunch();
      return startFailed();
    }
    if (!start.success) {
      undoLaunch();
      if (start.error === CARRY_OVER_PROVIDER_CHANGED)
        return failure('NOT_ELIGIBLE');
      if (start.error === CARRY_OVER_SESSION_BUSY) return failure('IN_FLIGHT');
      this.logger.warn('[carry-over] start failed', {
        sessionId,
        tabId,
        ...(start.errorCode ? { errorCode: start.errorCode } : {}),
        ...(start.cancelled ? { cancelled: true } : {}),
      });
      return startFailed(start);
    }

    this.releaseOldSession(sessionId, tabId, detached);

    this.logger.info('[carry-over] started', {
      sessionId,
      tabId,
      providerId: pinnedProviderId,
      source,
      keptTurns: rendered.keptTurns,
      omittedTurns: rendered.omittedTurns,
      historyComplete,
    });
    return {
      success: true,
      providerId: pinnedProviderId,
      providerName,
      historyComplete,
    };
  }

  /** Not awaited: ending the old session must not delay or fail the switch. */
  private releaseOldSession(
    sessionId: SessionId,
    tabId: string,
    detached: DetachedTab | undefined,
  ): void {
    if (this.oldSession.isBusy(sessionId))
      this.logger.warn(
        '[carry-over] old session was in a turn or had queued input at its release',
        {
          sessionId,
          tabId,
        },
      );
    void this.oldSession
      .release(sessionId, tabId)
      .catch((error: unknown) => {
        // degradation-audit: reported - logged by class name; the new chat already runs.
        this.warnStep('old session release', sessionId, error);
      })
      .finally(() => detached?.ended());
  }

  /**
   * The old conversation, redacted; `null` when there is nothing to carry.
   * The host read always goes first. Only when it fails, times out or holds
   * no text do the turns the tab shows replace it. A provider-session read can
   * miss turns, so the ones only the tab shows are added to it. A Claude or
   * Codex read is taken as it is: their tab can word a stored turn differently.
   */
  private async readHistory(
    { sessionId, visibleTurns }: ChatCarryOverParams,
    { folder, source }: EligibleCarryOver,
  ): Promise<CarriedHistory | null> {
    try {
      // The router picks the route from the session's metadata; both bounds
      // go along so either route stays bounded. Only read, never resumed.
      const read = await withCarryOverDeadline(
        source === 'provider-session'
          ? CARRY_OVER_PROVIDER_SESSION_READ_TIMEOUT_MS
          : CARRY_OVER_READ_TIMEOUT_MS,
        (signal) =>
          this.historyRouter.readCarryOverTranscript(sessionId, folder, {
            tailBytes: CARRY_OVER_READ_TAIL_BYTES,
            nativeBound: NATIVE_BOUND,
            signal,
          }),
      );
      if (read.turns.some((turn) => turn.text.trim())) {
        const whole =
          source === 'provider-session'
            ? mergeVisibleTurns(read, visibleTurns)
            : read;
        return { transcript: redactCarryOverTranscript(whole), source };
      }
    } catch (error: unknown) {
      // degradation-audit: reported - logged by class name; the caller fails without visible turns.
      this.warnStep('history read', sessionId, error);
    }
    if (!visibleTurns?.length) return null;
    return {
      source: 'visible-turns',
      transcript: redactCarryOverTranscript(visibleTranscript(visibleTurns)),
    };
  }

  /** The saved copy's path in the folder, or `undefined` when it was not written. */
  private async saveCopy(
    folder: string,
    sessionId: SessionId,
    copy: string,
  ): Promise<string | undefined> {
    try {
      return await withCarryOverDeadline(SAVE_TIMEOUT_MS, () =>
        saveCarryOverCopy(folder, sessionId, copy),
      );
    } catch (error: unknown) {
      // degradation-audit: reported - logged by class name; the prompt names no file.
      this.warnStep('saved copy', sessionId, error);
      return undefined;
    }
  }

  /**
   * The old chat's side of the eligibility: folder and stored identity.
   * `null` means it cannot be carried over; it never throws.
   */
  private async evaluateSource(
    sessionId: SessionId,
    workspacePath: string,
  ): Promise<CarryOverOrigin | null> {
    let folder: string;
    try {
      folder = await this.historyRead.resolveSessionFolder(sessionId);
      const [sessionReal, requestedReal] = await Promise.all([
        realpath(folder),
        realpath(resolve(workspacePath)),
      ]);
      // The session's own folder only (AC 2.6).
      if (sessionReal !== requestedReal) return null;
    } catch (error: unknown) {
      // degradation-audit: reported - logged by class name; not eligible is the fail-closed answer.
      this.warnStep('folder', sessionId, error);
      return null;
    }

    try {
      let source: CarryOverSource;
      const metadata = await this.metadataStore.get(sessionId);
      if (
        hasBackgroundUseOff(metadata) ||
        (await this.metadataStore.isBackgroundUseOff?.(sessionId))
      ) {
        this.logger.debug('[carry-over] skipped; background use is off', {
          sessionId,
        });
        return null;
      }
      const identity = storedChatRuntimeIdentity(sessionId, metadata, folder);
      if (identity.runtime === 'claude-sdk') {
        // A proxy-era Codex Claude session keeps its own refusal (E2).
        if (identity.providerId === 'openai-codex') return null;
        source = 'claude-jsonl';
      } else if (identity.runtime === 'provider-session') {
        source = 'provider-session';
      } else if (isCodexConnectionId(identity.providerId)) {
        source = 'codex-native';
      } else {
        return null;
      }
      return { folder, source, providerId: identity.providerId };
    } catch (error: unknown) {
      // degradation-audit: reported - logged by class name; not eligible is the fail-closed answer.
      this.warnStep('identity', sessionId, error);
      return null;
    }
  }

  /**
   * Shared eligibility, cheapest step first (K22): folder, stored identity,
   * provider comparison, and only then the new-session readiness probe.
   * `null` means not eligible; it never throws.
   */
  private async evaluate(
    sessionId: SessionId,
    workspacePath: string,
    probeTabId: string,
    purpose: ProbePurpose,
  ): Promise<EligibleCarryOver | null> {
    const origin = await this.evaluateSource(sessionId, workspacePath);
    if (!origin || !this.activeProvider) return null;
    const { folder, source } = origin;
    let activeId: string;
    try {
      activeId =
        this.activeProvider.resolveActiveAuthForPath(folder).providerId;
    } catch (error: unknown) {
      // degradation-audit: reported - logged by class name; not eligible is the fail-closed answer.
      this.warnStep('active provider', sessionId, error);
      return null;
    }
    if (sameStoredProvider(origin.providerId, activeId)) return null;
    // A custom agent is never sent what another model was told.
    if (isCustomAcpProviderId(activeId)) return null;

    try {
      if (!(await this.newSessionReady(folder, probeTabId, activeId, purpose)))
        return null;
    } catch (error: unknown) {
      // degradation-audit: reported - logged by class name; not eligible is the fail-closed answer.
      this.warnStep('readiness probe', sessionId, error);
      return null;
    }
    return {
      folder,
      source,
      activeId,
      providerName: providerDisplayName(activeId),
    };
  }

  /**
   * The readiness check of a NEW session on the active provider: the same
   * resolution `chat:start` runs, with no stored identity (AC 2.3). A throw
   * means the active provider cannot start a chat (AC 1.3).
   *
   * An `'offer'` probe skips a proxy-backed provider: building its profile
   * acquires a pooled proxy, and the pool has no per-acquire release and no
   * idle TTL, so a check without a click would keep a credential-bearing
   * proxy alive. The click (`'launch'`) runs the full resolution and the
   * start refuses an unready provider with its own result.
   */
  private async newSessionReady(
    folder: string,
    probeTabId: string,
    activeId: string,
    purpose: ProbePurpose,
  ): Promise<boolean> {
    if (purpose === 'offer' && acquiresProxyOnProbe(activeId)) {
      // `prepare`'s own open-folder check, without the profile build: a
      // folder the launch would refuse gets no offer (R3). Without the
      // service the check cannot run, so the offer fails closed.
      if (!this.runtimeProfile) return false;
      this.runtimeProfile.assertAuthorizedFolder(folder);
      return true;
    }
    const model = this.modelSettings.selectedModel.get() || 'default';
    const execution = this.runtimeProfile
      ? await this.runtimeProfile.prepare(
          {
            tabId: probeTabId,
            workspaceId: folder,
            projectPath: folder,
            model,
          },
          undefined,
          true,
        )
      : await resolveClaudeExecution(this.profileResolver, folder, model, true);
    if (execution.runtime === 'provider-session')
      return this.providerSessionReady(execution.seed.profile, purpose);
    if (execution.runtime !== 'codex-app-server') return true;
    // Codex (API) runs on its saved key, not on the ChatGPT sign-in.
    if (execution.seed.providerId === 'codex-api')
      return (await this.nativeKeys?.status('codex-api'))?.status === 'saved';
    return this.codexAuth
      ? (await this.codexAuth.isAuthenticated()) === true
      : false;
  }

  /**
   * The checks `prepare` leaves open for a provider session: it proves that the
   * host serves the profile, that Pi has a usable model and that Gemini (API)
   * has a saved key, but not that the profile's CLI is there.
   *
   * An `'offer'` reads the host's last observation only, because a new one
   * starts the CLIs. With no observation yet it offers, as for a proxy-backed
   * provider, and the click runs the check. Antigravity can prove its sign-in
   * only by opening a session; a signed-out start then fails with its own result.
   */
  private async providerSessionReady(
    profile: ProviderSessionProfileId,
    purpose: ProbePurpose,
  ): Promise<boolean> {
    if (profile === 'pi') return true;
    const auth = this.providerSessionAuth;
    if (!auth) return false;
    let status = auth.readEligibility?.(profile);
    if (!status) {
      if (purpose === 'offer') return true;
      status = (
        await withCarryOverDeadline(PROVIDER_SESSION_PROBE_TIMEOUT_MS, () =>
          auth.probe(),
        )
      )[profile];
    }
    return (
      status?.installed === true &&
      (status.authenticated || status.authenticationCheckedOnOpen === true)
    );
  }

  /** Whether `tabId` still holds an unretired ticket; prunes lapsed ones. */
  private holdsTicket(tabId: string, now: number): boolean {
    for (const [tab, ticket] of this.resolutionTickets) {
      if (now > ticket.blockUntil) this.resolutionTickets.delete(tab);
    }
    return this.resolutionTickets.has(tabId);
  }

  /**
   * The adapter is about to start `tabId`'s session for `requestId`, which
   * the host received at `receivedAt`. See {@link ResolutionTicket}.
   */
  private issueTicket(
    tabId: string,
    requestId: string,
    receivedAt: number,
  ): void {
    const tagUntil = Math.min(
      Date.now() + CARRY_OVER_RESOLUTION_DEADLINE_MS,
      receivedAt + CHAT_ADMISSION_RPC_TIMEOUT_MS,
    );
    this.resolutionTickets.set(tabId, {
      requestId,
      tagUntil,
      blockUntil: tagUntil + CARRY_OVER_LATE_RESOLUTION_MS,
    });
  }

  /** A refused start announces nothing: drop its ticket, never a newer one. */
  private dropTicket(tabId: string, requestId: string): void {
    if (this.resolutionTickets.get(tabId)?.requestId === requestId) {
      this.resolutionTickets.delete(tabId);
    }
  }

  private warnStep(step: string, sessionId: string, error: unknown): void {
    this.logger.warn(`[carry-over] ${step} failed`, {
      sessionId,
      error: loggableErrorName(error),
    });
  }
}
