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
  CommandCenterVoiceSessionService,
  TabManagerService,
  type TerminalTurnPulse,
} from '@ptah-extension/chat-state';
import { ChatStore } from '@ptah-extension/chat';
import { durationMsOf } from '@ptah-extension/chat-ui';
import {
  AppStateManager,
  ClaudeRpcService,
  ThemeService,
  injectWallClock,
} from '@ptah-extension/core';
import {
  CommandCenterStore,
  type CommandWorkNode,
} from '../model/command-center.store';
import { summarizeVoiceProviders } from '../model/voice-provider-summary';
import { CommandCenterSessionCoordinator } from '../model/session-coordinator';
import { buildStatusContext } from '../model/status-context';
import {
  computeAgesMs,
  projectOwnedWork,
  rootWorkState,
} from '../model/work-projection';
import type { DraftSource } from '../model/narration-draft';
import {
  CommandVoiceLoop,
  type SubmitDraftResult,
} from '../voice/command-voice-loop';
import { replyExcerpt } from '../voice/spoken-text';
import {
  CommandCenterQuestionProvider,
  isIdleWithoutPendingRequest,
} from './command-center-question.provider';
import { CommandCenterProjectionSource } from './command-center-projection.source';
import {
  shownSessionStatus,
  trackMarkedTabVisibility,
  trackTurnStatus,
} from './command-center-turn-status';
import { commandCenterSpokenSource } from './command-center-spoken-source';
import { trackWorkspaceBinding } from './command-center-workspace-binding';

/** State and transport owned by one routed page lifetime. */
// eslint-disable-next-line @angular-eslint/use-injectable-provided-in -- page-scoped provider
@Injectable()
export class CommandCenterPageController {
  public readonly store = inject(CommandCenterStore);
  public readonly tabs = inject(TabManagerService);
  public readonly coordinator = inject(CommandCenterSessionCoordinator);
  private readonly workspaceBinding = trackWorkspaceBinding(
    this.tabs,
    this.store,
    this.coordinator,
  );
  private readonly rpc = inject(ClaudeRpcService);
  private readonly theme = inject(ThemeService, { optional: true });
  public readonly darkMode = computed(() => this.theme?.isDarkMode() ?? true);

  public toggleTheme(): void {
    this.theme?.toggleTheme();
  }
  private readonly appState = inject(AppStateManager, { optional: true });
  private readonly destroyRef = inject(DestroyRef);
  private readonly chat = inject(ChatStore);
  private readonly voiceSessions = inject(CommandCenterVoiceSessionService);
  private readonly projectionSource = inject(CommandCenterProjectionSource);
  public readonly now = injectWallClock('coarse');
  private readonly questions = new CommandCenterQuestionProvider(
    this.store,
    this.chat,
    (prompt) => this.voice.onPendingPrompt(prompt),
  );
  public readonly turnAbortable = computed(() => {
    const tabId = this.store.markedTabId();
    return (
      !!tabId &&
      this.tabs
        .tabs()
        .some((tab) => tab.id === tabId && tab.status === 'streaming')
    );
  });
  public readonly shownSessionStatus = shownSessionStatus(
    this.tabs,
    this.store,
  );
  public readonly canvasUnavailable = signal(false);
  public readonly hoveredNodeId = signal<string | null>(null);
  public readonly recordWriteFailure =
    this.tabs.commandCenterRecordWriteFailure;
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
  }[] = [];
  private deliveredPulseSeq = 0;
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  private stoppedTabId: string | null = null;
  private previousMarkedTabId: string | null = null;
  public readonly ordinaryQuestion = this.questions.ordinaryQuestion;
  public readonly ordinaryChoices = this.questions.ordinaryChoices;
  public readonly permissionRequest = this.questions.permissionRequest;
  public readonly shownInput = this.questions.shownInput;
  public readonly projection = computed(() => {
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
  public readonly voice: CommandVoiceLoop = new CommandVoiceLoop(
    this.store,
    this.coordinator,
    this.rpc,
    {
      submitDraft: (text, source) => this.submitDraft(text, source),
      onVoiceSend: (token, minPulseSeq) => {
        const tabId = this.store.markedTabId() ?? '';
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
        });
        this.voiceTurnToken.set(this.armedTurns[0]?.token ?? null);
      },
      onTurnsAbandoned: () => this.clearArmedTurns(),
    },
  );
  /** Selected Command Center session: the marked root tab's bound session. */
  public readonly selectedSessionId = computed(() => {
    const tabId = this.store.markedTabId();
    const root = this.tabs.tabs().find((tab) => tab.id === tabId);
    return root?.claudeSessionId ?? this.store.sessionId() ?? null;
  });
  /** Elapsed time of a settled run, captured once per session and anchor. */
  private readonly settledDurations = signal<
    ReadonlyMap<string, { anchor: number; elapsedMs: number }>
  >(new Map());
  private lastRunningKey: { key: string; anchor: number } | null = null;
  private readonly durationRun = computed(() => {
    const tabId = this.store.markedTabId();
    const root = this.tabs.tabs().find((tab) => tab.id === tabId);
    const sessionKey = root?.claudeSessionId ?? tabId ?? null;
    const projection = this.projection();
    const running =
      root?.status === 'streaming' || projection.nodes[0]?.state === 'running';
    const anchor = root
      ? liveDurationAnchor(root, projection.nodes, untracked(this.now))
      : null;
    return {
      sessionKey,
      anchor,
      running,
      measured: durationMsOf(root?.sessionStats ?? null),
    };
  });
  /**
   * Renderer-clock Duration for the selected session (R-P1-6c): ticks from the
   * run anchor while running, settles on the measured total (or the elapsed
   * time captured once at the terminal transition) and never reuses another
   * session's anchor.
   */
  public readonly liveDurationMs = computed<number | null>(() => {
    const run = this.durationRun();
    if (run.running)
      return run.anchor === null ? null : Math.max(0, this.now() - run.anchor);
    if (run.measured !== null) return run.measured;
    return run.sessionKey === null
      ? null
      : (this.settledDurations().get(run.sessionKey)?.elapsedMs ?? null);
  });

  public constructor() {
    effect(() =>
      this.store.setTheme(this.theme?.isDarkMode() ? 'dark' : 'light'),
    );
    if (typeof window !== 'undefined' && window.matchMedia) {
      const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
      const update = () => this.store.setReducedMotion(motion.matches);
      update();
      motion.addEventListener('change', update);
      this.destroyRef.onDestroy(() =>
        motion.removeEventListener('change', update),
      );
    }
    this.coordinator.setStatusContextProvider(() =>
      buildStatusContext(
        this.store.nodes(),
        computeAgesMs(this.store.nodes(), Date.now()),
      ),
    );
    trackMarkedTabVisibility(this.tabs, this.store);
    effect(() => {
      const projection = this.projection();
      const rootId = projection.nodes[0]?.id;
      if (!rootId) return;
      this.store.setProjection(rootId, projection.nodes, projection.edges);
      this.voice.onProjection(rootId);
    });
    effect(() => {
      const tabId = this.store.markedTabId();
      if (this.previousMarkedTabId && tabId !== this.previousMarkedTabId) {
        this.voiceSessions.deactivate(this.previousMarkedTabId);
        this.deliveredPulseSeq = 0;
        this.teardownSessionState();
        // degradation-audit: reported — voice exit failure is shown through the safe toast
        void this.voice.exit().catch(() =>
          this.store.setToast({
            message: 'Could not stop voice capture.',
            tone: 'error',
          }),
        );
      }
      this.previousMarkedTabId = tabId;
    });
    trackTurnStatus(this.tabs, this.store, this.turnAbortable);
    effect(() => {
      const run = this.durationRun();
      const previous = this.lastRunningKey;
      if (run.running && run.sessionKey !== null && run.anchor !== null) {
        this.lastRunningKey = { key: run.sessionKey, anchor: run.anchor };
        return;
      }
      this.lastRunningKey = null;
      // Settle once per run, only for the run that just ended in this selection.
      if (!previous || previous.key !== run.sessionKey || run.running) return;
      untracked(() => {
        if (
          this.settledDurations().get(previous.key)?.anchor === previous.anchor
        )
          return;
        const elapsedMs = Math.max(0, this.now() - previous.anchor);
        this.settledDurations.update((map) =>
          new Map(map).set(previous.key, {
            anchor: previous.anchor,
            elapsedMs,
          }),
        );
      });
    });
    effect(() => {
      const tabId = this.store.markedTabId();
      const pulse = tabId
        ? this.tabs.lastTerminalPulseByTab().get(tabId)
        : undefined;
      untracked(() => this.captionUnspokenReply(tabId, pulse));
    });
    effect(() => {
      const tabId = this.store.markedTabId();
      const token = this.voiceTurnToken();
      if (!tabId || token === null) return;
      const armed = this.armedTurns[0];
      if (!armed || armed.tabId !== tabId) return;
      const candidate = this.tabs.lastTerminalPulseByTab().get(tabId);
      const pulse =
        candidate &&
        candidate.seq > armed.minPulseSeq &&
        candidate.seq > this.deliveredPulseSeq
          ? candidate
          : null;
      if (!pulse) return;
      this.clearGraceTimer();
      this.deliveredPulseSeq = pulse.seq;
      this.armedTurns.shift();
      this.voiceTurnToken.set(this.armedTurns[0]?.token ?? null);
      if (pulse.classification === 'success') {
        this.voice.onTurnBoundary(this.replySource(pulse), token);
      } else
        this.voice.abandonTurn(
          token,
          this.stoppedTabId === tabId ||
            pulse.terminalReason === 'aborted_streaming' ||
            pulse.terminalReason === 'aborted_tools'
            ? 'aborted'
            : 'failed',
        );
      this.stoppedTabId = null;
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
        this.voice.abandonTurn(armed.token, 'timed-out');
      }, 12_000);
    });
    this.destroyRef.onDestroy(() => {
      this.clearGraceTimer();
      const tabId = this.store.markedTabId();
      if (tabId) this.voiceSessions.deactivate(tabId);
    });
  }

  public async open(): Promise<string | null> {
    const tabId = await this.workspaceBinding.open();
    try {
      const response = await this.rpc.call(
        'voice:getProviderConfig',
        {},
        { timeout: 10_000 },
      );
      this.store.setProvider(
        summarizeVoiceProviders(
          response.success && response.data?.ok ? response.data.config : null,
        ),
      );
    } catch {
      // degradation-audit: reported — voice remains unavailable; text and graph stay usable
      this.store.setProvider(summarizeVoiceProviders(null));
    }
    return tabId;
  }
  public startVoice(): Promise<boolean> {
    const rootTabId = this.store.markedTabId();
    this.stoppedTabId = null;
    if (this.store.voiceError()) {
      this.store.setVoiceError(null);
      this.store.setToast(null);
    }
    return this.voice.start().then((started) => {
      if (started && rootTabId && this.store.markedTabId() === rootTabId)
        this.voiceSessions.activate(rootTabId);
      return started;
    });
  }
  /**
   * The only path to `coordinator.stop()` (chat:abort): a confirmed Stop work.
   * Mic, output and draft controls never abort running work.
   */
  public async stopWork(): Promise<boolean> {
    this.stoppedTabId = this.store.markedTabId();
    // Queued turns are dropped with the awaited one, so none stays awaited untracked.
    this.voice.abandonAllTurns();
    this.clearArmedTurns();
    this.voice.silenceSpeech();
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
        'Approve or deny the request on the page. Your draft is kept.',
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
  public openVoiceSettings(): void {
    this.appState?.setCurrentView('settings');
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
  public answerPermission(id: string, answer: string): boolean {
    const request = this.permissionRequest();
    if (
      !request ||
      request.id !== id ||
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
    const minPulseSeq = tabId
      ? (this.tabs.lastTerminalPulseByTab().get(tabId)?.seq ?? 0)
      : 0;
    const sent = await this.coordinator.send(content);
    if (sent) this.voice.armTypedTurn(minPulseSeq);
    return sent;
  }
  public getLatencyMarks(): ReturnType<CommandVoiceLoop['getLatencyMarks']> {
    return this.voice.getLatencyMarks();
  }
  public exit(): Promise<void> {
    const tabId = this.store.markedTabId();
    if (tabId) this.voiceSessions.deactivate(tabId);
    this.teardownSessionState();
    return this.voice.exit();
  }
  private teardownSessionState(): void {
    this.clearArmedTurns();
  }
  private clearArmedTurns(): void {
    this.clearGraceTimer();
    this.armedTurns.length = 0;
    this.voiceTurnToken.set(null);
  }

  private replySource(pulse: TerminalTurnPulse): string {
    const tab = untracked(
      () => this.tabs.findTabByIdAcrossWorkspaces(pulse.tabId)?.tab,
    );
    return commandCenterSpokenSource(pulse, tab);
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
    const excerpt = replyExcerpt(this.replySource(pulse));
    if (excerpt) this.voice.showReplyCaption(excerpt);
  }

  private clearGraceTimer(): void {
    if (this.graceTimer) clearTimeout(this.graceTimer);
    this.graceTimer = null;
  }
}

/** Same rule as work-projection `validStart`: finite, positive, not in the future beyond skew. */
const START_CLOCK_SKEW_MS = 30_000;
function validStart(value: number | undefined, now: number): number | null {
  return value !== undefined &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= now + START_CLOCK_SKEW_MS
    ? value
    : null;
}

/**
 * Start of the selected session's run on the renderer's wall-clock time base:
 * the root tab's own start (agent start, else its first replayed message when
 * history reaches the session start), else the earliest running owned-work
 * node's start. Null when no valid timestamp exists.
 */
export function liveDurationAnchor(
  root: {
    readonly agentOrigin?: { readonly startedAt: number };
    readonly olderHistoryCursor?: string | null;
    readonly messages?: readonly { readonly timestamp?: number }[];
  },
  nodes: readonly Pick<CommandWorkNode, 'kind' | 'state' | 'startedAt'>[],
  now: number,
): number | null {
  const rootStart =
    validStart(root.agentOrigin?.startedAt, now) ??
    (typeof root.olderHistoryCursor === 'string'
      ? null
      : validStart(root.messages?.[0]?.timestamp, now));
  if (rootStart !== null) return rootStart;
  const running = nodes.flatMap((node) => {
    if (node.kind === 'root' || node.state !== 'running') return [];
    const start = validStart(node.startedAt, now);
    return start === null ? [] : [start];
  });
  return running.length ? Math.min(...running) : null;
}
