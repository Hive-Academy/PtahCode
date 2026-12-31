/* Design not approved; built from existing chat patterns. */

import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import type {
  BotConversationPhase,
  BotRecord,
  BotRecordState,
  BotRunState,
  BotSessionLinkState,
  BotSummary,
} from '@ptah-extension/shared';
import {
  PtahAlertComponent,
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahDisclosureComponent,
  PtahSkeletonComponent,
  PtahStatePanelComponent,
  PtahStatusComponent,
  PtahTextareaDirective,
  type PtahAlertTone,
  type PtahStatus,
} from '@ptah-extension/ui';
import {
  ArrowRightLeft,
  Clock,
  LucideAngularModule,
  Send,
  Square,
  Zap,
} from 'lucide-angular';
import { BotConversationStore } from './bot-conversation.store';
import { botRunErrorMessage } from './bot-error-messages';

let nextPanelId = 0;

const RUN_STATUS_MAP: Readonly<Record<BotRunState, PtahStatus>> = {
  queued: 'queued',
  starting: 'running',
  running: 'running',
  completed: 'completed',
  failed: 'failed',
  stopped: 'offline',
  steered: 'completed',
  interrupted: 'warning',
  cancelled: 'offline',
};

const LINK_STATUS_MAP: Readonly<Record<BotSessionLinkState, PtahStatus>> = {
  candidate: 'pending',
  active: 'online',
  superseded: 'completed',
  failed: 'failed',
};

function recordState(bot: BotSummary | BotRecord): BotRecordState {
  if (bot.archivedAt != null) return 'archived';
  return bot.enabled ? 'enabled' : 'disabled';
}

function capitalize(value: string): string {
  return value ? value[0].toUpperCase() + value.slice(1) : '';
}

@Component({
  selector: 'ptah-bot-conversation-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    LucideAngularModule,
    PtahAlertComponent,
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahDisclosureComponent,
    PtahSkeletonComponent,
    PtahStatePanelComponent,
    PtahStatusComponent,
    PtahTextareaDirective,
  ],
  styleUrl: './bot-conversation-panel.css',
  templateUrl: './bot-conversation-panel.component.html',
})
export class BotConversationPanelComponent {
  protected readonly convStore = inject(BotConversationStore);
  protected readonly sendIcon = Send;
  protected readonly steerIcon = Zap;
  protected readonly stopIcon = Square;
  protected readonly clockIcon = Clock;
  protected readonly rolloverIcon = ArrowRightLeft;

  public readonly bot = input<BotSummary | BotRecord | null>(null);
  public readonly workspaceRoot = input<string>('');
  public readonly executionAvailable = input<boolean>(false);
  public readonly editBot = output<void>();

  protected readonly composerId = `bot-conversation-input-${++nextPanelId}`;
  protected readonly draft = signal('');
  protected readonly linksOpen = signal(true);

  private lastIdentityKey: string | null = null;
  private lastBot: BotSummary | BotRecord | null = null;
  private conversationGeneration = 0;
  private draftRevision = 0;

  protected readonly displayName = computed(
    () => this.convStore.conversation()?.botName ?? this.bot()?.name ?? 'Bot',
  );
  protected readonly displayRevision = computed(
    () =>
      this.convStore.conversation()?.currentRevision ??
      this.bot()?.revision ??
      0,
  );
  protected readonly disabledReason = computed<string | null>(() => {
    if (!this.executionAvailable()) {
      return 'Bot execution is not available on this host or client.';
    }
    const bot = this.bot();
    if (!bot) return 'Select a bot to talk to it.';
    // The store hears of changes made elsewhere and gets each newer input, so
    // its state wins when it knows this bot.
    const known = this.convStore.botState();
    const state = known?.botId === bot.id ? known.state : recordState(bot);
    if (state === 'deleted') return 'This bot was deleted.';
    if (state === 'archived') {
      return 'This bot is archived. Restore it before talking to it.';
    }
    if (state === 'disabled') {
      return 'This bot is disabled. Enable it before talking to it.';
    }
    if (!this.workspaceRoot().trim()) {
      return 'Open a workspace folder before talking to this bot.';
    }
    return null;
  });

  protected readonly displayedPhase = computed<BotConversationPhase | null>(
    () =>
      this.convStore.rollingOver() ? 'rolling-over' : this.convStore.phase(),
  );

  protected readonly phaseStatus = computed<PtahStatus>(() => {
    const phase = this.displayedPhase();
    if (phase === 'working') return 'running';
    if (phase === 'rolling-over') return 'needs-review';
    return 'pending';
  });

  protected readonly phaseLabel = computed(() => {
    const phase = this.displayedPhase();
    if (phase === 'working') return 'Working';
    if (phase === 'rolling-over') return 'Rolling over';
    return 'Idle';
  });

  protected readonly isWorking = computed(
    () =>
      this.convStore.phase() === 'working' ||
      this.convStore.activeRun() !== null,
  );

  protected readonly composerDisabled = computed(
    () =>
      this.disabledReason() !== null ||
      this.convStore.conversation() === null ||
      this.convStore.loading() ||
      this.displayedPhase() === 'rolling-over',
  );

  protected readonly canSend = computed(
    () =>
      !this.composerDisabled() &&
      !this.convStore.sending() &&
      this.draft().trim().length > 0,
  );

  protected readonly canSteer = computed(
    () =>
      this.isWorking() &&
      !this.composerDisabled() &&
      !this.convStore.sending() &&
      this.draft().trim().length > 0,
  );

  /** Cancellation stays available when execution is supported for a bot and workspace, even if disabled. */
  protected readonly canCancel = computed(() => {
    const bot = this.bot();
    const root = this.workspaceRoot().trim();
    return this.executionAvailable() && bot !== null && root.length > 0;
  });

  protected readonly canStop = computed(() => {
    if (!this.canCancel() || this.convStore.stopping()) {
      return false;
    }
    const bot = this.bot();
    const root = this.workspaceRoot().trim();
    const conv = this.convStore.conversation();
    // The store keeps the folder that this panel opened. The conversation can
    // carry another spelling of it (the repository matches Windows paths
    // without case), so compare the store target and not `conv.workspaceRoot`.
    if (
      !conv ||
      !bot ||
      this.convStore.botId() !== bot.id ||
      this.convStore.workspaceRoot() !== root
    ) {
      return false;
    }
    return (
      this.convStore.rollingOver() ||
      conv.phase === 'working' ||
      conv.phase === 'rolling-over' ||
      conv.activeRun !== null ||
      conv.queued.length > 0
    );
  });

  protected readonly canRollover = computed(() => {
    if (this.disabledReason() !== null || this.convStore.busy()) return false;
    const conv = this.convStore.conversation();
    return (
      conv !== null &&
      conv.phase === 'idle' &&
      conv.activeRun === null &&
      conv.activeLink !== null &&
      conv.activeLink.sessionId !== null
    );
  });

  protected readonly rolloverNotice = computed<{
    tone: PtahAlertTone;
    message: string;
  } | null>(() => {
    const notice = this.convStore.rolloverNotice();
    if (notice) {
      return {
        tone: notice.outcome === 'rolled-over' ? 'success' : 'warning',
        message: notice.message,
      };
    }
    const persistedFailure = this.convStore.conversation()?.lastRolloverFailure;
    if (persistedFailure) {
      return {
        tone: 'warning',
        message: persistedFailure,
      };
    }
    return null;
  });

  protected readonly isEmptyConversation = computed(
    () =>
      this.disabledReason() === null &&
      this.convStore.conversation() !== null &&
      this.convStore.activeRun() === null &&
      this.convStore.queuedRuns().length === 0 &&
      this.convStore.historyRuns().length === 0,
  );

  protected readonly composerPlaceholder = computed(() => {
    if (this.disabledReason()) return 'Conversation is disabled.';
    if (this.displayedPhase() === 'rolling-over') {
      return 'Rolling over to a fresh session…';
    }
    return this.isWorking()
      ? 'Queue a follow-up or steer the active turn…'
      : 'Send a message to this bot…';
  });

  protected readonly composerHint = computed(() =>
    this.isWorking()
      ? 'Enter queues a message · Ctrl/Cmd+Enter steers now'
      : 'Enter sends · Shift+Enter adds a newline',
  );

  protected readonly linksSummary = computed(() => {
    const count = this.convStore.links().length;
    return `${count} ${count === 1 ? 'link' : 'links'}`;
  });

  public constructor() {
    inject(DestroyRef).onDestroy(() => this.convStore.releaseUnopened());
    // A newer record of the same bot counts as much as a push: it repairs a
    // state in the store that is older.
    effect(() => {
      const bot = this.bot();
      const last = this.lastBot;
      this.lastBot = bot;
      if (!bot || bot.id !== last?.id) return;
      const state = recordState(bot);
      // Each state change bumps the revision, so an older record is stale.
      if (bot.revision <= last.revision) return;
      untracked(() => this.convStore.applyBotChange({ botId: bot.id, state }));
    });
    effect(() => {
      const bot = this.bot();
      const root = this.workspaceRoot().trim();
      const disabled = this.disabledReason();
      const canExecute = this.executionAvailable();
      // Read here, so that a refusal that comes after an enable push opens again.
      this.convStore.openBlocked();
      const identityKey = bot && root ? `${bot.id}\0${root}` : null;
      untracked(() => {
        if (identityKey !== this.lastIdentityKey) {
          this.lastIdentityKey = identityKey;
          this.conversationGeneration++;
          this.setDraft('');
        }
        if (disabled !== null || !bot || !root) {
          if (
            this.convStore.botId() !== null &&
            (!bot ||
              this.convStore.botId() !== bot.id ||
              this.convStore.workspaceRoot() !== root ||
              !root)
          ) {
            this.convStore.clear();
          }
          // The bot itself is off: hear when it is enabled, also elsewhere.
          if (bot && root && canExecute) this.convStore.watch(bot.id, root);
          return;
        }
        this.convStore.ensureOpen(bot.id, root);
      });
    });
  }

  private setDraft(value: string): void {
    this.draft.set(value);
    this.draftRevision++;
  }

  protected retryOpen(): void {
    const bot = this.bot();
    const root = this.workspaceRoot().trim();
    if (!bot || !root || this.disabledReason() !== null) return;
    void this.convStore.open(bot.id, root);
  }

  protected onDraftInput(event: Event): void {
    const value =
      event.target instanceof HTMLTextAreaElement ? event.target.value : '';
    this.setDraft(value);
  }

  protected onComposerKeydown(event: KeyboardEvent): void {
    if (event.isComposing) return;
    if (event.key !== 'Enter' || event.shiftKey || event.altKey) return;
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      if (this.isWorking() && this.canSteer()) {
        void this.onSteer();
      } else if (this.canSend()) {
        void this.onSend();
      }
      return;
    }
    event.preventDefault();
    if (this.canSend()) {
      void this.onSend();
    }
  }

  protected onSend(): Promise<void> {
    return this.submitDraft('queue');
  }

  protected onSteer(): Promise<void> {
    return this.submitDraft('steer');
  }

  private async submitDraft(mode: 'queue' | 'steer'): Promise<void> {
    const allowed = mode === 'steer' ? this.canSteer() : this.canSend();
    if (!allowed) return;
    const text = this.draft();
    const revision = this.draftRevision;
    const generation = this.conversationGeneration;
    if (await this.convStore.send(text, mode, revision)) {
      if (
        this.draftRevision === revision &&
        this.conversationGeneration === generation
      ) {
        this.setDraft('');
      }
    }
  }

  protected async onStop(): Promise<void> {
    if (!this.canStop()) return;
    const generation = this.conversationGeneration;
    const result = await this.convStore.stop();
    if (
      generation === this.conversationGeneration &&
      result &&
      result.cancelled.length > 0 &&
      this.convStore.botId() === result.conversation.botId &&
      this.convStore.workspaceRoot() === this.workspaceRoot().trim() &&
      this.bot()?.id === result.conversation.botId &&
      !this.draft().trim()
    ) {
      this.setDraft(result.cancelled.map((run) => run.prompt).join('\n\n'));
    }
  }

  protected onRollover(): void {
    if (!this.canRollover()) return;
    void this.convStore.rollover();
  }

  protected onLoadMore(): void {
    void this.convStore.loadMoreHistory();
  }

  protected runStatus(state: BotRunState): PtahStatus {
    return RUN_STATUS_MAP[state];
  }

  protected runStateLabel(state: BotRunState): string {
    return capitalize(state);
  }

  protected linkStatus(state: BotSessionLinkState): PtahStatus {
    return LINK_STATUS_MAP[state];
  }

  protected linkStateLabel(state: BotSessionLinkState): string {
    return capitalize(state);
  }

  protected runErrorText(error: string | null): string | null {
    return botRunErrorMessage(error);
  }

  protected assistantReply(runId: string): string | null {
    return this.convStore.assistantReplyByRunId().get(runId) ?? null;
  }
}
