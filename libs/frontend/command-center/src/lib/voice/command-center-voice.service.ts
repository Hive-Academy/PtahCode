import {
  DestroyRef,
  Injectable,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import {
  QueuedFollowUpStore,
  TabManagerService,
  VoiceOwnerService,
  type TerminalTurnPulse,
  type VoiceReleaseReason,
} from '@ptah-extension/chat-state';
import { QUEUED_STREAMING_STATE } from '@ptah-extension/chat-streaming';
import { ChatStore, CloudSpeechConsentService } from '@ptah-extension/chat';
import type { StreamingState } from '@ptah-extension/chat-types';
import type { FlatStreamEventUnion } from '@ptah-extension/shared';
import {
  needsFullApprovalCard,
  needsFullApprovalText,
} from '@ptah-extension/chat-ui';
import { buildStatusContext } from '../model/status-context';
import {
  computeAgesMs,
  projectOwnedWork,
  rootWorkState,
} from '../model/work-projection';
import { CommandCenterProjectionSource } from '../components/command-center-projection.source';
import {
  AppStateManager,
  ClaudeRpcService,
  injectWallClock,
  MIN_COMMAND_ENDPOINT_MS,
} from '@ptah-extension/core';
import { CommandCenterStore } from '../model/command-center.store';
import {
  type DraftSource,
  replyExcerpt,
  SpeechStreamLedger,
  spokenBlocks,
  type SubmitDraftResult,
  summarizeVoiceProviders,
  type VoiceReplySource,
  type SpeechScope,
  scopeAnd,
  voiceReplySource,
  VoiceSessionLoop,
} from '@ptah-extension/live-voice';
import { CommandCenterSessionCoordinator } from '../model/session-coordinator';
import { commandCenterVoiceSurface } from './command-center-voice-surface';
import {
  CommandCenterQuestionProvider,
  isIdleWithoutPendingRequest,
} from '../components/command-center-question.provider';
import { trackTurnStatus } from '../components/command-center-turn-status';
import { trackWorkspaceBinding } from '../components/command-center-workspace-binding';

@Injectable({ providedIn: 'root' })
export class CommandCenterVoiceService {
  private readonly store = inject(CommandCenterStore);
  private readonly tabs = inject(TabManagerService);
  private readonly queued = inject(QUEUED_STREAMING_STATE, {
    optional: true,
  });
  private readonly coordinator = inject(CommandCenterSessionCoordinator);
  private readonly workspaceBinding = trackWorkspaceBinding(
    this.tabs,
    this.store,
    this.coordinator,
  );
  private readonly rpc = inject(ClaudeRpcService);
  private readonly appState = inject(AppStateManager, { optional: true });
  private readonly destroyRef = inject(DestroyRef);
  private readonly chat = inject(ChatStore);
  private readonly followUpStore = inject(QueuedFollowUpStore, {
    optional: true,
  });
  /** The question and the answers that live voice in chat uses. */
  private readonly consent = inject(CloudSpeechConsentService);
  private readonly voiceOwner = inject(VoiceOwnerService);
  /** Set from the claim until this service gives the voice up or loses it. */
  private ownerToken: string | null = null;
  private readonly questions = new CommandCenterQuestionProvider(
    this.store,
    this.chat,
    (prompt) => this.voice.onPendingPrompt(prompt),
  );
  /** True while the marked tab's backend turn is streaming. */
  private isTurnStreaming(): boolean {
    const tabId = this.store.markedTabId();
    return (
      !!tabId &&
      this.tabs
        .tabs()
        .some((tab) => tab.id === tabId && tab.status === 'streaming')
    );
  }
  /**
   * True while the marked tab's backend turn is streaming. Drives the
   * follow-up composer, the "Sent as a follow-up" toast, the orb's working
   * state and the Close-session confirmation — every reader that means "a
   * backend turn runs", not the wider Stop-work scope below.
   */
  public readonly turnAbortable = computed(() => this.isTurnStreaming());
  /** Same signal, exposed under its own name for `trackTurnStatus`. */
  public readonly turnStreaming = this.turnAbortable;
  /**
   * True while Stop work has something to stop: a streaming backend turn, or
   * — idle at the backend — speech still queued, synthesizing or playing.
   * Drives both the Stop control's visibility and its click guard from the
   * one signal, so a shown Stop button is never a dead click. Not used by
   * any other reader: those mean an actual backend turn (`turnAbortable`).
   */
  public readonly stopAvailable = computed(
    () => this.isTurnStreaming() || this.voice.hasPendingSpeechWork,
  );
  /** Last terminal pulse seen for the marked tab, so only new replies are captioned. */
  private replyCaptionMark: { tabId: string | null; seq: number } = {
    tabId: null,
    seq: 0,
  };
  private readonly voiceTurnToken = signal<number | null>(null);
  /** Each entry belongs to the tab active at send time, even after a rebind. */
  private readonly armedTurns: {
    tabId: string;
    token: number;
    minPulseSeq: number;
    graceEligible: boolean;
    clientMessageId: string | null;
  }[] = [];
  private deliveredPulseSeq = 0;
  /** Streamed spoken chunks already handled per tab, so no sentence repeats. */
  private readonly speech = new SpeechStreamLedger();
  /** Steered `message_start` boundary ids already processed for arm collapsing. */
  private readonly seenSteeredIds = new Set<string>();
  /** Newly observed steered message ids waiting for an in-flight send or drain. */
  private readonly pendingSteeredByTab = new Map<string, Set<string>>();
  /** Client message id passed to the synchronous `armTypedTurn` call currently executing. */
  private pendingArmClientMessageId: string | null | undefined = undefined;
  /** FIFO client message ids matching turns queued inside `VoiceSessionLoop.queuedTurns`. */
  private readonly queuedArmClientIds: (string | null)[] = [];
  /** Queued client message ids that settled `'failed'` or `'withdrawn'` before promotion. */
  private readonly cancelledQueuedClientIds = new Set<string>();
  /** Active `QueuedFollowUpStore.onSettled` cancellation tokens keyed by `clientMessageId`. */
  private readonly followUpWatchers = new Map<string, { cancelled: boolean }>();
  /** Per-tab incremental scan cursor over `StreamingState` to avoid full-map rescans. */
  private readonly steeredCursors = new Map<string, SteeredScanCursor>();
  /** Snapshot of the state already settled by the latest terminal pulse per tab. */
  private readonly settledStateByTab = new Map<
    string,
    {
      readonly state: StreamingState;
      readonly eventsByMessage: StreamingState['eventsByMessage'];
      readonly currentMessageId: string | null;
      readonly messageCount: number;
      readonly eventCount: number;
      readonly currentEventsLength: number;
    }
  >();
  /** Tabs with a send RPC in flight, so a fast terminal pulse cannot steal the arm. */
  private readonly pendingSendTabs = new Set<string>();
  /**
   * A send started before any tab was marked, so its destination tab is
   * still unknown. A single flag, not a set: relies on `sendCommand` callers
   * single-flighting through `VoiceSessionLoop`'s own submit window, so at
   * most one unbound send is ever in flight at a time.
   */
  private pendingUnboundSend = false;
  /** Bumped whenever a pending send settles, so a pulse deferred during it is re-evaluated even if the send never arms a turn. */
  private readonly pendingSendSettled = signal(0);
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  private stoppedTabId: string | null = null;
  private previousMarkedTabId: string | null = null;
  public readonly ordinaryQuestion = this.questions.ordinaryQuestion;
  public readonly ordinaryChoices = this.questions.ordinaryChoices;
  public readonly permissionRequest = this.questions.permissionRequest;
  public readonly shownInput = this.questions.shownInput;
  public readonly voice: VoiceSessionLoop = new VoiceSessionLoop(
    commandCenterVoiceSurface(this.store, this.coordinator, {
      submitDraft: (text, source) => this.submitDraft(text, source),
      onVoiceSend: (token, minPulseSeq) => {
        const tabId = this.store.markedTabId() ?? '';
        const clientMessageId =
          this.pendingArmClientMessageId !== undefined
            ? this.pendingArmClientMessageId
            : (this.queuedArmClientIds.shift() ?? null);
        this.pendingArmClientMessageId = undefined;
        this.armedTurns.push({
          tabId,
          token,
          minPulseSeq:
            minPulseSeq ??
            Math.max(
              this.deliveredPulseSeq,
              this.tabs.lastTerminalPulseByTab().get(tabId)?.seq ?? 0,
            ),
          graceEligible: false,
          clientMessageId,
        });
        this.voiceTurnToken.set(this.armedTurns[0]?.token ?? null);
      },
      onCaptureOpened: (justActivated) => {
        // Baselined synchronously, in the same call stack as activation, not
        // in a deferred effect: a zoneless host schedules the effect on a
        // later tick, and a reply that finishes in that gap must still
        // speak, not be hidden behind a baseline taken after it arrived.
        // Only on the inactive-to-active transition: a later reopen (e.g.
        // the next tap/ptt utterance) must not re-baseline over a pulse an
        // already-armed turn is waiting for.
        if (justActivated) this.baselinePulseSeq();
        this.publishPresence();
      },
      onTurnsAbandoned: () => this.clearArmedTurns(),
      // Before every microphone opening, so a provider that changed to a cloud
      // one is asked about, and a refusal opens nothing.
      beforeOpenCapture: async (scope) => {
        // The question outlives a release of push-to-talk; the claim does not.
        const question = this.generationScope(scope.session);
        const capture = this.generationScope(scope);
        return (
          (await this.consent.allows(this.store.provider(), question)) &&
          capture.valid() &&
          this.claimVoice()
        );
      },
      beforeSendClip: (scope, options) =>
        this.consent.check(this.generationScope(scope), options),
      beforeSynthesis: (scope) =>
        this.consent.checkSpeech(this.generationScope(scope)),
      isStillOwner: () => this.ownsVoice(),
      onStartAbandoned: () => this.abandonClaim(),
    }),
    this.rpc,
  );

  public readonly active = this.store.voiceActive;
  private readonly pageOpen = signal(false);
  private readonly projectionEnabled = computed(
    () => this.pageOpen() || this.active(),
  );
  public readonly now = injectWallClock('coarse', this.projectionEnabled);
  private readonly projectionSource = inject(CommandCenterProjectionSource);
  public readonly projection = computed(() => {
    if (!this.projectionEnabled()) return { nodes: [], edges: [] };
    const tabId = this.store.markedTabId();
    const root = this.tabs.tabs().find((tab) => tab.id === tabId);
    const rootSessionId = root?.claudeSessionId ?? this.store.sessionId();
    if (!root) return { nodes: [], edges: [] };
    const rootQuestionPending = this.chat
      .questionRequests()
      .some(
        (request) =>
          request.tabId === root.id ||
          (!!rootSessionId && request.sessionId === rootSessionId),
      );
    if (!rootSessionId)
      return {
        nodes: [
          {
            id: `root:${root.id}`,
            kind: 'root' as const,
            parentId: null,
            label: 'Ptah',
            providerId: null,
            state: rootWorkState(root.status, rootQuestionPending),
          },
        ],
        edges: [],
      };
    return projectOwnedWork({
      ...this.projectionSource.input(
        { tabId: root.id, sessionId: rootSessionId },
        this.now(),
      ),
      rootTabStatus: root.status,
      rootQuestionPending,
    });
  });

  private heldTabId: string | null = null;
  private voiceGeneration = 0;
  private ending: Promise<void> | null = null;

  public constructor() {
    const releaseDraftRestorer = this.coordinator.setDraftRestorer?.((text) => {
      if (this.store.micState() !== 'sending') {
        this.voice.editDraft(text, { restored: true });
        return;
      }
      const existing = this.store.draft();
      this.store.setDraft({
        ...existing,
        segments: text ? [{ kind: 'user', text }] : [],
        text,
      });
    });
    const unsubscribe = this.tabs.onTabClosed(({ tabId }) => {
      this.settledStateByTab.delete(tabId);
      if (tabId === this.store.markedTabId()) void this.endVoice('tab-closed');
    });
    const onHide = () => void this.endVoice('page-hide');
    if (typeof window !== 'undefined')
      window.addEventListener('pagehide', onHide);
    this.destroyRef.onDestroy(() => {
      if (typeof window !== 'undefined')
        window.removeEventListener('pagehide', onHide);
      releaseDraftRestorer?.();
      unsubscribe();
      this.clearFollowUpWatchers();
      void this.endVoice();
    });

    // Hands-free uses the minimum 1000 ms VAD endpoint and feeds the saved
    // Fast/Normal/Patient class-wait preset. Tap and push-to-talk keep the
    // saved endpoint, capped at the send wait, so their clips end as before.
    // A live settings or mode change applies to the next pause with no restart.
    effect(() => {
      const preset = this.appState?.commandCenterHandsFreePreset();
      const micMode = this.appState?.commandCenterMicMode();
      const sendWaitMs = this.appState?.commandCenterSendWaitMs();
      const rawEndpointMs = this.appState?.commandCenterEndpointMs();
      if (
        preset === undefined ||
        micMode === undefined ||
        sendWaitMs === undefined ||
        rawEndpointMs === undefined
      )
        return;
      const endpointMs =
        micMode === 'hands-free'
          ? MIN_COMMAND_ENDPOINT_MS
          : Math.min(rawEndpointMs, sendWaitMs);
      untracked(() => {
        this.voice.setEndpointMs(endpointMs);
        this.voice.setHandsFreePreset(preset);
      });
    });

    let previousWorkspace = this.tabs.activeWorkspacePath;
    let previousSessionId: string | null = null;
    effect(() => {
      const tabId = this.store.markedTabId();
      const sessionId = this.store.sessionId();
      const workspace = this.tabs.activeWorkspacePath$();
      // A pending session refresh can leave the previous tab marked.
      // The first path after startup is not a switch: voice cannot run without a workspace.
      const switchedWorkspace =
        previousWorkspace !== null && workspace !== previousWorkspace;
      previousWorkspace = workspace;
      // A fresh tab gains its first session id on send. Only a bound id can change.
      const rebound =
        previousSessionId && previousSessionId !== sessionId && this.active();
      if (
        switchedWorkspace ||
        (this.previousMarkedTabId &&
          (tabId !== this.previousMarkedTabId || rebound))
      ) {
        this.deliveredPulseSeq = 0;
        untracked(() => void this.endVoice());
      }
      this.previousMarkedTabId = tabId;
      previousSessionId = sessionId;
    });
    effect(() => {
      const tabId = this.active() ? this.store.markedTabId() : null;
      untracked(() => {
        this.holdTab(tabId);
        // Push-to-talk can claim before a tab is bound.
        if (tabId && this.ownerToken)
          this.voiceOwner.rebind(this.ownerToken, tabId);
      });
    });
    effect(() => this.publishPresence());
    this.coordinator.setStatusContextProvider(() => {
      const { nodes } = this.projection();
      return buildStatusContext(nodes, computeAgesMs(nodes, Date.now()));
    });
    effect(() => {
      const projection = this.projection();
      const rootId = projection.nodes[0]?.id;
      if (!rootId) return;
      this.store.setProjection(rootId, projection.nodes, projection.edges);
    });
    trackTurnStatus(this.tabs, this.store, this.turnStreaming);
    effect(() => {
      const tabId = this.store.markedTabId();
      const pulse = tabId
        ? this.tabs.lastTerminalPulseByTab().get(tabId)
        : undefined;
      untracked(() => this.captionUnspokenReply(tabId, pulse));
    });
    effect(() => {
      const tabId = this.store.markedTabId();
      if (!tabId) return;
      const activeNow = this.active();
      // Tracked only to re-run once a queued arm finally receives its token.
      this.voiceTurnToken();
      // Tracked only to re-run once a pending send settles: a deferred pulse
      // must be re-evaluated even when the send never calls armTypedTurn.
      this.pendingSendSettled();
      const state = this.currentStreamingState(tabId);
      untracked(() => this.syncSteeredBoundaries(tabId, state));
      const candidate = this.tabs.lastTerminalPulseByTab().get(tabId);
      if (!candidate || candidate.seq <= this.deliveredPulseSeq) return;
      let armed = this.armedTurns[0];
      if (!armed || armed.tabId !== tabId) {
        // A backend-started turn (task notification, agent report, child
        // completion) reaches here with no prior armTypedTurn call. Arm it
        // retroactively so its reply still speaks exactly once.
        if (!activeNow) {
          this.recordSettledState(tabId, state);
          this.deliveredPulseSeq = candidate.seq;
          return;
        }
        // sendCommand's own RPC can resolve at turn-start admission, before a
        // fast reply's terminal pulse arrives, so a send already fences its
        // own minPulseSeq ahead of this pulse. Stealing it here would arm a
        // second, now-stale turn once that send finally calls armTypedTurn.
        // Leave it unconsumed; sendCommand's own arm will claim it once the
        // pending send settles (or voice deactivation marks it seen instead).
        // A send that started before any tab was marked (push-to-talk ahead
        // of binding) has no tabId to track yet, so it fences every tab.
        if (this.pendingSendTabs.has(tabId) || this.pendingUnboundSend) return;
        // Ruled out above: never a pending user send, so this reply must
        // never cancel or drop whatever the user is already hearing.
        this.armVoiceTurn(this.deliveredPulseSeq, { origin: 'backend' });
        armed = this.armedTurns[0];
        if (!armed || armed.tabId !== tabId) return;
      }
      if (!(candidate.seq > armed.minPulseSeq)) return;
      const turnToken = armed.token;
      this.clearGraceTimer();
      this.recordSettledState(tabId, state);
      this.deliveredPulseSeq = candidate.seq;
      this.armedTurns.shift();
      this.voiceTurnToken.set(this.armedTurns[0]?.token ?? null);
      if (candidate.classification === 'success') {
        const source = this.replySource(candidate);
        const remainder = this.speech.remainderWithKeysAtTurnEnd(
          tabId,
          source.text,
        );
        this.speech.clear(tabId);
        // A cut recap is unreadable aloud (mid-sentence or mid-word): caption
        // it instead of speaking it. Otherwise this pulse would go unspoken
        // for an unrelated reason (voice off, muted, no synthesis), and
        // captionUnspokenReply already captions it without this detour.
        const excerpt = source.truncated ? replyExcerpt(source.text) : '';
        const authored = spokenBlocks(source.text);
        const hasStreamRemainder =
          remainder.heardAny ||
          remainder.blocks.length !== authored.length ||
          remainder.blocks.some((block, index) => block !== authored[index]) ||
          Boolean(
            remainder.entries?.some((entry) => entry.blockKey !== undefined),
          );
        if (source.truncated && excerpt && this.voice.speaksReplies) {
          this.voice.showReplyCaption(excerpt);
          this.voice.onTurnBoundary(source.text, turnToken, false);
        } else if (hasStreamRemainder)
          this.voice.onTurnBoundary(source.text, turnToken, true, remainder);
        else this.voice.onTurnBoundary(source.text, turnToken);
      } else {
        this.speech.clear(tabId);
        this.voice.abandonTurn(
          turnToken,
          this.stoppedTabId === tabId ||
            candidate.terminalReason === 'aborted_streaming' ||
            candidate.terminalReason === 'aborted_tools'
            ? 'aborted'
            : 'failed',
        );
      }
      this.retireCancelledArmedTurns();
      this.stoppedTabId = null;
    });
    // The opening block is spoken once the work has started, while the tools still run.
    effect(() => {
      const tabId = this.store.markedTabId();
      // Tracked only to re-run once the send of the turn has armed it.
      this.voiceTurnToken();
      if (!tabId) return;
      // The page of the Command Center is not the chat surface, so the chat
      // layer holds back the tab's state there; the queued one is the newest.
      this.queued?.queuedRevision();
      const tab = this.tabs.tabs().find((entry) => entry.id === tabId);
      const state = this.queued?.queuedState(tabId) ?? tab?.streamingState;
      const streaming = tab?.status === 'streaming';
      untracked(() => {
        this.syncSteeredBoundaries(tabId, state);
        this.speakStream(tabId, state, streaming);
      });
    });
    effect(() => {
      this.voiceTurnToken();
      const armed = this.armedTurns[0];
      const tabId = this.store.markedTabId();
      const idle = isIdleWithoutPendingRequest(
        this.tabs,
        this.chat,
        tabId,
        this.store.sessionId(),
      );
      if (!armed || armed.tabId !== tabId) {
        this.clearGraceTimer();
        return;
      }
      if (!idle) {
        const status = this.tabs.tabs().find((tab) => tab.id === tabId)?.status;
        if (
          status &&
          status !== 'loaded' &&
          status !== 'fresh' &&
          status !== 'draft'
        )
          armed.graceEligible = true;
        this.clearGraceTimer();
        return;
      }
      if (!armed.graceEligible) {
        this.clearGraceTimer();
        return;
      }
      const pulseSeq = this.tabs.lastTerminalPulseByTab().get(tabId)?.seq ?? 0;
      if (pulseSeq > armed.minPulseSeq) {
        this.clearGraceTimer();
        return;
      }
      if (this.graceTimer) return;
      this.graceTimer = setTimeout(() => {
        this.graceTimer = null;
        if (
          this.armedTurns[0] !== armed ||
          this.store.markedTabId() !== tabId ||
          !isIdleWithoutPendingRequest(
            this.tabs,
            this.chat,
            tabId,
            this.store.sessionId(),
          )
        )
          return;
        this.armedTurns.shift();
        this.voiceTurnToken.set(this.armedTurns[0]?.token ?? null);
        this.speech.clear(armed.tabId);
        this.voice.abandonTurn(armed.token, 'timed-out');
        this.retireCancelledArmedTurns();
      }, 12_000);
    });
  }

  private generationScope(scope: SpeechScope): SpeechScope {
    const generation = this.voiceGeneration;
    return scopeAnd(scope, () => generation === this.voiceGeneration);
  }

  private ownsVoice(): boolean {
    return this.ownerToken !== null && this.voiceOwner.isOwner(this.ownerToken);
  }

  /** Takes the app-wide voice before the microphone opens; a chat session that has it ends first. */
  private async claimVoice(): Promise<boolean> {
    if (this.ownsVoice()) return true;
    const generation = this.voiceGeneration;
    const claim = await this.voiceOwner.claim(
      'command-center',
      this.store.markedTabId() ?? '',
      {
        toggleMute: () => this.voice.toggleOutputMute(),
        // Without a token there is no session to end, only a claim that was given up.
        release: (reason) =>
          this.ownerToken ? this.teardown(reason) : Promise.resolve(),
      },
    );
    if (!claim.ok) return false;
    this.ownerToken = claim.token;
    if (generation === this.voiceGeneration) return true;
    // Voice was ended while the claim waited.
    this.abandonClaim();
    return false;
  }

  /** Gives up a claim that never became a voice session. */
  private abandonClaim(): void {
    const token = this.ownerToken;
    this.ownerToken = null;
    if (token) void this.voiceOwner.release(token, 'error');
  }

  private publishPresence(): void {
    const active = this.active();
    const token = this.ownerToken;
    if (!token) return;
    if (!active) {
      this.voiceOwner.publishPresence(token, null);
      return;
    }
    const state = this.store.voiceState();
    this.voiceOwner.publishPresence(token, {
      state:
        state === 'listening' || state === 'speaking' || state === 'thinking'
          ? state
          : 'idle',
      micOpen: this.store.captureOpen(),
      muted: this.store.muted(),
    });
  }

  private holdTab(tabId: string | null): void {
    if (this.heldTabId === tabId) return;
    if (this.heldTabId) this.tabs.unregisterVisibleTab(this.heldTabId);
    this.heldTabId = tabId;
    if (tabId) this.tabs.registerVisibleTab(tabId);
  }

  public pageEntered(): void {
    if (!this.active()) this.store.setToast(null);
    this.pageOpen.set(true);
  }

  public pageLeft(): void {
    this.pageOpen.set(false);
  }

  public async open(): Promise<string | null> {
    const marked = this.store.markedTabId();
    const tabId =
      this.active() &&
      marked &&
      this.store.workspace() === this.tabs.activeWorkspacePath
        ? marked
        : await this.workspaceBinding.open();
    try {
      const response = await this.rpc.call(
        'voice:getProviderConfig',
        {},
        { timeout: 10_000 },
      );
      if (response.success && response.data?.ok)
        this.store.setProvider(summarizeVoiceProviders(response.data.config));
      else if (!this.active())
        this.store.setProvider(summarizeVoiceProviders(null));
    } catch {
      // degradation-audit: reported — retain confirmed readiness during an active session.
      if (!this.active()) this.store.setProvider(summarizeVoiceProviders(null));
    }
    return tabId;
  }
  public startVoice(): Promise<boolean> {
    this.stoppedTabId = null;
    if (this.store.voiceError()) {
      this.store.setVoiceError(null);
      this.store.setToast(null);
    }
    return this.voice.start();
  }
  /**
   * The only path to `coordinator.stop()` (chat:abort): a confirmed Stop work.
   * Mic, output and draft controls never abort running work.
   */
  public stopWork(): Promise<boolean> {
    this.stoppedTabId = this.store.markedTabId();
    // Queued turns are dropped with the awaited one, so none stays awaited untracked.
    this.voice.abandonAllTurns();
    this.clearArmedTurns();
    this.voice.silenceSpeech();
    // A Stop with nothing streaming (only local speech/synthesis pending)
    // has nothing for the backend to abort: skip chat:abort so a successful
    // local stop is never reported as a failure (gap c).
    if (!this.isTurnStreaming()) return Promise.resolve(true);
    return this.coordinator.stop();
  }
  /**
   * Routes one finished draft (design-spec §1.5): blank → empty; a pending
   * supported question is answered once; an unsupported question or an
   * approval is refused without a chat send; otherwise the draft is sent,
   * as a follow-up when work is running (never an abort).
   */
  public async submitDraft(
    text: string,
    source: DraftSource,
  ): Promise<SubmitDraftResult> {
    const content = text.trim();
    if (!content) return 'empty';
    const pending = this.shownInput();
    if (pending?.kind === 'question') {
      if (this.answerOrdinaryQuestion(pending.id, content)) return 'answered';
      return this.refuseDraft(
        'question',
        'Answer the pending question on the page. Your draft is kept.',
      );
    }
    if (pending?.kind === 'approval')
      return this.refuseDraft(
        'approval',
        'requiresChatReview' in pending && pending.requiresChatReview
          ? 'Review the full tool inputs in chat to approve, or deny on the page. Your draft is kept.'
          : 'Approve or deny the request on the page. Your draft is kept.',
      );
    const followUp = this.turnAbortable();
    let sent: boolean;
    try {
      // The coordinator send carries text only; `source` already set the reply origin in the loop.
      void source;
      sent = await this.sendCommand(content);
    } catch {
      // degradation-audit: reported — the draft is kept and the send error is shown
      sent = false;
    }
    if (!sent) {
      this.store.setSendError('failed');
      return 'failed';
    }
    this.store.setSendError(null);
    if (followUp)
      this.store.setToast({ message: 'Sent as a follow-up.', tone: 'info' });
    return 'sent';
  }
  private refuseDraft(
    error: 'question' | 'approval',
    message: string,
  ): SubmitDraftResult {
    this.store.setSendError(error);
    this.store.setToast({ message, tone: 'warning' });
    return 'refused';
  }
  public interruptSpeech(): void {
    this.voice.interruptSpeech();
  }
  public retrySpeech(): void {
    this.voice.retrySpeech();
  }
  public answerOrdinaryQuestion(id: string, answer: string): boolean {
    const request = this.ordinaryQuestion();
    const question = request?.questions[0];
    if (!request || !question || request.id !== id) return false;
    this.coordinator.answerQuestion({
      id,
      answers: { [question.question]: answer },
    });
    return true;
  }
  /** Click/keyboard responses from the pending card; voice drafts use submitDraft. */
  public answerPermission(id: string, answer: string): boolean {
    const request = this.permissionRequest();
    if (
      !request ||
      request.id !== id ||
      (answer === 'Approve' &&
        needsFullApprovalCard(request) &&
        !needsFullApprovalText(request.toolName)) ||
      (answer !== 'Approve' && answer !== 'Deny')
    )
      return false;
    this.chat.handlePermissionResponse({
      id,
      decision: answer === 'Approve' ? 'allow' : 'deny',
    });
    return true;
  }
  /** Sends through the coordinator and arms the reply turn for every accepted send. */
  public async sendCommand(content: string): Promise<boolean> {
    if (!this.workspaceBinding.canSend()) return false;
    this.stoppedTabId = null;
    const tabId = this.store.markedTabId();
    const generation = this.voiceGeneration;
    const workspace = this.tabs.activeWorkspacePath;
    const sessionId = this.store.sessionId();
    // No tab is marked yet (push-to-talk ahead of binding): the fence cannot
    // be read now, since it would read as 0 and let a tab's pre-existing
    // history pass as new once binding lands. Leave it undefined so the arm
    // falls back to that tab's real last pulse once it is known.
    const minPulseSeq = tabId ? this.currentPulseSeq() : undefined;
    // Work that already runs before this send (a backend-started turn) is not
    // this turn's opening. The baseline is taken before the send: the turn's
    // own stream can start before the send settles and arms the turn.
    if (tabId && !this.armedTurns.some((turn) => turn.tabId === tabId)) {
      const tab = this.tabs.tabs().find((entry) => entry.id === tabId);
      const state = this.queued?.queuedState(tabId) ?? tab?.streamingState;
      const running =
        tab?.status === 'streaming' || this.isStateRunning(tabId, state);
      this.speech.skipCurrent(
        tabId,
        state,
        running,
        running ? { wholeMessage: true } : undefined,
      );
    }
    if (tabId) {
      this.syncSteeredBoundaries(tabId);
      this.pendingSendTabs.add(tabId);
    } else this.pendingUnboundSend = true;
    const sendPromise = this.coordinator.send(content);
    let sent: boolean;
    try {
      sent = await sendPromise;
    } finally {
      if (tabId) this.pendingSendTabs.delete(tabId);
      else this.pendingUnboundSend = false;
      this.pendingSendSettled.update((version) => version + 1);
    }
    const clientMessageId =
      this.coordinator.queuedMessageIdFor?.(sendPromise) ?? null;
    const boundTabId = this.store.markedTabId();
    if (
      sent &&
      generation === this.voiceGeneration &&
      (tabId ? tabId === boundTabId : boundTabId !== null) &&
      workspace === this.tabs.activeWorkspacePath &&
      (!sessionId || sessionId === this.store.sessionId())
    ) {
      const joinedRunningTurn =
        boundTabId !== null &&
        clientMessageId !== null &&
        this.consumePendingSteeredForMessage(boundTabId, clientMessageId);
      if (boundTabId !== null) this.drainPendingSteered(boundTabId);
      this.armVoiceTurn(minPulseSeq, {
        origin: 'user',
        ...(joinedRunningTurn ? { joinedRunningTurn: true } : {}),
        ...(clientMessageId ? { clientMessageId } : {}),
      });
      if (
        !joinedRunningTurn &&
        boundTabId !== null &&
        clientMessageId !== null
      ) {
        this.watchQueuedFollowUp(boundTabId, clientMessageId);
      }
    } else if (clientMessageId !== null) {
      this.unwatchQueuedFollowUp(clientMessageId);
    }
    return sent;
  }
  public getLatencyMarks(): ReturnType<VoiceSessionLoop['getLatencyMarks']> {
    return this.voice.getLatencyMarks();
  }

  public endVoice(reason: VoiceReleaseReason = 'user'): Promise<void> {
    const token = this.ownerToken;
    return token && this.voiceOwner.isOwner(token)
      ? this.voiceOwner.release(token, reason)
      : this.teardown(reason);
  }

  /** The owner's release: everything up to the first await runs before the next owner can start. */
  private teardown(reason: VoiceReleaseReason): Promise<void> {
    this.ownerToken = null;
    this.voiceGeneration++;
    if (this.ending && !this.active()) {
      this.voice.cancelPendingStart();
      return this.ending;
    }
    this.clearArmedTurns();
    const ending = this.voice
      .exit({ keepDraft: reason === 'preempted' })
      .catch(() => {
        // degradation-audit: reported — capture shutdown failure is surfaced in the dock.
        this.store.setToast({
          message: 'Could not stop voice capture.',
          tone: 'error',
        });
      })
      .finally(() => {
        if (this.ending === ending) this.ending = null;
      });
    this.ending = ending;
    this.holdTab(null);
    return this.ending;
  }

  /**
   * Speaks streamed spoken chunks of the turn that the voice awaits. Only a
   * turn the user started has a token while it streams; a backend-started turn
   * is armed at its end and speaks at turn end. Deltas arriving before the
   * turn is armed wait until `armed` exists and are then replayed from start.
   */
  private speakStream(
    tabId: string,
    state: StreamingState | null | undefined,
    streaming: boolean,
  ): void {
    const armed = this.armedTurns[0];
    if (!this.active() || !armed || armed.tabId !== tabId) return;
    const pending = this.speech.pending(tabId, state, streaming);
    if (!pending) return;
    // A stopped or synthesis-less turn drops its chunks; muted chunks still
    // reach the loop so the block is marked cut and never resumes after unmute.
    if (this.stoppedTabId !== tabId && this.store.provider().synthesis) {
      for (const chunk of pending.chunks) {
        this.voice.speakStreamChunk(
          chunk.blockKey,
          chunk.text,
          chunk.closesBlock,
          armed.token,
        );
      }
    }
  }

  private clearArmedTurns(): void {
    this.speech.clearAll();
    this.seenSteeredIds.clear();
    this.pendingSteeredByTab.clear();
    this.pendingArmClientMessageId = undefined;
    this.queuedArmClientIds.length = 0;
    this.cancelledQueuedClientIds.clear();
    this.steeredCursors.clear();
    this.clearFollowUpWatchers();
    this.clearGraceTimer();
    this.armedTurns.length = 0;
    this.voiceTurnToken.set(null);
  }

  private armVoiceTurn(
    minPulseSeq: number | undefined,
    context: Parameters<VoiceSessionLoop['armTypedTurn']>[1],
  ): void {
    const wasActive = this.active();
    this.pendingArmClientMessageId = context.clientMessageId ?? null;
    try {
      this.voice.armTypedTurn(minPulseSeq, context);
      if (
        wasActive &&
        !context.joinedRunningTurn &&
        this.pendingArmClientMessageId !== undefined
      ) {
        this.queuedArmClientIds.push(this.pendingArmClientMessageId);
      }
    } finally {
      this.pendingArmClientMessageId = undefined;
    }
  }

  private clearFollowUpWatchers(): void {
    for (const watcher of this.followUpWatchers.values())
      watcher.cancelled = true;
    this.followUpWatchers.clear();
  }

  private unwatchQueuedFollowUp(clientMessageId: string): void {
    const watcher = this.followUpWatchers.get(clientMessageId);
    if (!watcher) return;
    watcher.cancelled = true;
    this.followUpWatchers.delete(clientMessageId);
  }

  private watchQueuedFollowUp(tabId: string, clientMessageId: string): void {
    if (!this.followUpStore || this.followUpWatchers.has(clientMessageId))
      return;
    const watcher = { cancelled: false };
    this.followUpWatchers.set(clientMessageId, watcher);
    this.followUpStore.onSettled(clientMessageId, (outcome) => {
      if (this.followUpWatchers.get(clientMessageId) === watcher) {
        this.followUpWatchers.delete(clientMessageId);
      }
      if (watcher.cancelled) return;
      if (outcome === 'steered') {
        this.handleSteeredMessageId(tabId, clientMessageId);
      } else if (outcome === 'failed' || outcome === 'withdrawn') {
        this.handleFailedOrWithdrawnFollowUp(tabId, clientMessageId);
      }
    });
  }

  private handleFailedOrWithdrawnFollowUp(
    tabId: string,
    clientMessageId: string,
  ): void {
    this.seenSteeredIds.add(clientMessageId);
    this.pendingSteeredByTab.get(tabId)?.delete(clientMessageId);
    if (!this.active()) return;
    const index = this.armedTurns.findIndex(
      (turn) =>
        turn.tabId === tabId && turn.clientMessageId === clientMessageId,
    );
    if (index >= 0) {
      const [removed] = this.armedTurns.splice(index, 1);
      this.voiceTurnToken.set(this.armedTurns[0]?.token ?? null);
      this.voice.abandonTurn(removed.token, 'aborted');
      this.retireCancelledArmedTurns();
      return;
    }
    if (this.queuedArmClientIds.includes(clientMessageId)) {
      this.cancelledQueuedClientIds.add(clientMessageId);
    }
  }

  private retireCancelledArmedTurns(): void {
    while (this.cancelledQueuedClientIds.size > 0) {
      const index = this.armedTurns.findIndex(
        (turn) =>
          turn.clientMessageId !== null &&
          this.cancelledQueuedClientIds.has(turn.clientMessageId),
      );
      if (index < 0) break;
      const [removed] = this.armedTurns.splice(index, 1);
      if (removed.clientMessageId !== null)
        this.cancelledQueuedClientIds.delete(removed.clientMessageId);
      this.voiceTurnToken.set(this.armedTurns[0]?.token ?? null);
      this.voice.abandonTurn(removed.token, 'aborted');
    }
  }

  private recordSettledState(
    tabId: string,
    state: StreamingState | null | undefined,
  ): void {
    if (!state) {
      this.settledStateByTab.delete(tabId);
      return;
    }
    const currentMessageId = state.currentMessageId ?? null;
    this.settledStateByTab.set(tabId, {
      state,
      eventsByMessage: state.eventsByMessage,
      currentMessageId,
      messageCount: state.messageEventIds?.length ?? 0,
      eventCount: state.events?.size ?? 0,
      currentEventsLength: currentMessageId
        ? (state.eventsByMessage?.get(currentMessageId)?.length ?? 0)
        : 0,
    });
  }

  private isSettledStateSnapshot(
    tabId: string,
    state: StreamingState,
  ): boolean {
    const settled = this.settledStateByTab.get(tabId);
    if (!settled) return false;
    if (
      settled.state !== state &&
      settled.eventsByMessage !== state.eventsByMessage
    )
      return false;
    const currentMessageId = state.currentMessageId ?? null;
    return (
      settled.currentMessageId === currentMessageId &&
      settled.messageCount === (state.messageEventIds?.length ?? 0) &&
      settled.eventCount === (state.events?.size ?? 0) &&
      settled.currentEventsLength ===
        (currentMessageId
          ? (state.eventsByMessage?.get(currentMessageId)?.length ?? 0)
          : 0)
    );
  }

  private isStateRunning(
    tabId: string,
    state: StreamingState | null | undefined,
  ): boolean {
    const currentMessageId = state?.currentMessageId;
    if (!state || !currentMessageId) return false;
    if (this.isSettledStateSnapshot(tabId, state)) return false;
    const events = state.eventsByMessage?.get(currentMessageId);
    if (!events?.length) return false;
    const hasTerminalComplete = events.some(
      (event) =>
        event.eventType === 'message_complete' &&
        !event.parentToolUseId &&
        event.stopReason !== 'tool_use',
    );
    return !hasTerminalComplete;
  }

  private currentStreamingState(
    tabId: string,
  ): StreamingState | null | undefined {
    this.queued?.queuedRevision();
    const tab = this.tabs.tabs().find((entry) => entry.id === tabId);
    return this.queued?.queuedState(tabId) ?? tab?.streamingState;
  }

  private syncSteeredBoundaries(
    tabId: string,
    state?: StreamingState | null,
  ): void {
    const resolved =
      state === undefined ? this.currentStreamingState(tabId) : state;
    this.collectNewSteeredIds(tabId, resolved);
    // Defer while a send is in flight so sendCommand itself can match the
    // steered boundary directly against the arm it is about to place.
    if (this.pendingSendTabs.has(tabId) || this.pendingUnboundSend) return;
    this.drainPendingSteered(tabId);
  }

  private drainPendingSteered(tabId: string): void {
    const pending = this.pendingSteeredByTab.get(tabId);
    if (!pending || pending.size === 0) return;
    const ids = [...pending];
    pending.clear();
    for (const id of ids) this.handleSteeredMessageId(tabId, id);
  }

  private consumePendingSteeredForMessage(
    tabId: string,
    clientMessageId: string,
  ): boolean {
    this.collectNewSteeredIds(
      tabId,
      untracked(() => this.currentStreamingState(tabId)),
    );
    const pending = this.pendingSteeredByTab.get(tabId);
    if (!pending?.delete(clientMessageId)) return false;
    this.seenSteeredIds.add(clientMessageId);
    this.unwatchQueuedFollowUp(clientMessageId);
    return true;
  }

  private handleSteeredMessageId(tabId: string, clientMessageId: string): void {
    if (this.seenSteeredIds.has(clientMessageId)) return;
    this.seenSteeredIds.add(clientMessageId);
    this.unwatchQueuedFollowUp(clientMessageId);
    if (!this.active()) return;
    if (!this.armedTurns.some((turn) => turn.tabId === tabId)) return;
    if (this.voice.collapseJoinedTurn(clientMessageId)) {
      const idx = this.queuedArmClientIds.indexOf(clientMessageId);
      if (idx >= 0) this.queuedArmClientIds.splice(idx, 1);
      return;
    }
    const retiredToken = this.voice.retireJoinedAwaitingTurn(clientMessageId);
    if (retiredToken !== null) {
      const index = this.armedTurns.findIndex(
        (turn) => turn.tabId === tabId && turn.token === retiredToken,
      );
      if (index >= 0) {
        this.armedTurns.splice(index, 1);
        this.voiceTurnToken.set(this.armedTurns[0]?.token ?? null);
      }
      this.retireCancelledArmedTurns();
    }
  }

  private collectNewSteeredIds(
    tabId: string,
    state: StreamingState | null | undefined,
  ): void {
    if (!state) {
      this.steeredCursors.delete(tabId);
      return;
    }
    const prev = this.steeredCursors.get(tabId);
    const eventCount = state.events?.size ?? 0;
    const messageIds = state.messageEventIds;
    const hasMessageIndex = Array.isArray(messageIds) && messageIds.length > 0;
    if (
      prev &&
      prev.state === state &&
      state.revision !== undefined &&
      prev.revision === state.revision &&
      prev.eventCount === eventCount &&
      (!hasMessageIndex || prev.messageCount === messageIds.length)
    ) {
      return;
    }

    const record = (event: FlatStreamEventUnion | undefined) => {
      if (!event) return;
      const id = steeredMessageId(event);
      if (!id || this.seenSteeredIds.has(id)) return;
      let pending = this.pendingSteeredByTab.get(tabId);
      if (!pending) {
        pending = new Set<string>();
        this.pendingSteeredByTab.set(tabId, pending);
      }
      pending.add(id);
    };

    if (hasMessageIndex) {
      const contiguous =
        prev !== undefined &&
        prev.state === state &&
        messageIds.length >= prev.messageCount &&
        (prev.messageCount === 0 ||
          messageIds[prev.messageCount - 1] === prev.lastMessageId);
      const start = contiguous ? prev.messageCount : 0;
      for (let i = start; i < messageIds.length; i++) {
        const msgId = messageIds[i];
        const bucket = state.eventsByMessage?.get(msgId);
        if (bucket) {
          for (const event of bucket) record(event);
        } else {
          record(state.events?.get(msgId));
        }
      }
      this.steeredCursors.set(tabId, {
        state,
        revision: state.revision,
        messageCount: messageIds.length,
        lastMessageId: messageIds[messageIds.length - 1],
        eventCount,
      });
      return;
    }

    // Fallback for minimal test fixtures that populate `events` or
    // `eventsByMessage` without `messageEventIds`.
    if (state.events) {
      const skip =
        prev &&
        prev.state === state &&
        prev.messageCount === 0 &&
        state.events.size >= prev.eventCount
          ? prev.eventCount
          : 0;
      let index = 0;
      for (const event of state.events.values()) {
        if (index++ >= skip) record(event);
      }
    } else if (state.eventsByMessage) {
      const skip =
        prev &&
        prev.state === state &&
        prev.messageCount === 0 &&
        prev.messageCountFallback !== undefined &&
        state.eventsByMessage.size >= prev.messageCountFallback
          ? prev.messageCountFallback
          : 0;
      let index = 0;
      for (const list of state.eventsByMessage.values()) {
        if (index++ < skip) continue;
        for (const event of list) record(event);
      }
    }
    this.steeredCursors.set(tabId, {
      state,
      revision: state.revision,
      messageCount: 0,
      lastMessageId: undefined,
      eventCount,
      messageCountFallback: state.eventsByMessage?.size ?? 0,
    });
  }

  /** The marked tab's latest terminal pulse sequence, the fence for a newly armed turn. */
  private currentPulseSeq(): number {
    const tabId = this.store.markedTabId();
    return tabId
      ? (this.tabs.lastTerminalPulseByTab().get(tabId)?.seq ?? 0)
      : 0;
  }

  /** Marks the marked tab's current pulse as already seen, so activating voice does not retroactively speak a reply that finished before it. */
  private baselinePulseSeq(): void {
    const currentSeq = this.currentPulseSeq();
    if (currentSeq > this.deliveredPulseSeq)
      this.deliveredPulseSeq = currentSeq;
  }

  private replySource(pulse: TerminalTurnPulse): VoiceReplySource {
    const tab = untracked(
      () => this.tabs.findTabByIdAcrossWorkspaces(pulse.tabId)?.tab,
    );
    return voiceReplySource(pulse, tab);
  }

  /**
   * A reply that will not be spoken (voice off, muted or no synthesis) still
   * reaches the stage caption and its live region as a short excerpt. Pulses
   * already present when a tab is bound are history, not new replies.
   */
  private captionUnspokenReply(
    tabId: string | null,
    pulse: TerminalTurnPulse | undefined,
  ): void {
    const seq = pulse?.seq ?? 0;
    if (tabId !== this.replyCaptionMark.tabId) {
      this.replyCaptionMark = { tabId, seq };
      return;
    }
    if (!pulse || seq <= this.replyCaptionMark.seq) return;
    this.replyCaptionMark = { tabId, seq };
    if (pulse.classification !== 'success' || this.voice.speaksReplies) return;
    const excerpt = replyExcerpt(this.replySource(pulse).text);
    if (excerpt) this.voice.showReplyCaption(excerpt);
  }

  private clearGraceTimer(): void {
    if (this.graceTimer) clearTimeout(this.graceTimer);
    this.graceTimer = null;
  }
}

interface SteeredScanCursor {
  readonly state: StreamingState;
  readonly revision: number | undefined;
  readonly messageCount: number;
  readonly lastMessageId: string | undefined;
  readonly eventCount: number;
  readonly messageCountFallback?: number;
}

function steeredMessageId(event: FlatStreamEventUnion): string | null {
  if (
    event.eventType !== 'message_start' ||
    event.role !== 'user' ||
    event.promptBoundary !== 'steered'
  ) {
    return null;
  }
  return event.clientMessageId ?? event.messageId ?? event.id;
}
