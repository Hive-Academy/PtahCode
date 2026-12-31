import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  linkedSignal,
} from '@angular/core';
import { ClaudeRpcService, SurfaceRouterService } from '@ptah-extension/core';
import { BotTabStateStore } from '@ptah-extension/chat-state';
import type { BotTabBinding } from '@ptah-extension/chat-types';
import type { BotConversation } from '@ptah-extension/shared';
import {
  PtahBadgeDirective,
  PtahButtonDirective,
  type PtahBadgeTone,
} from '@ptah-extension/ui';
import { BotTabSyncService } from '../../../services/bot-tab-sync.service';
import { BOT_ROLLOVER_RPC_TIMEOUT_MS } from '../../../services/message-sender.service';
import {
  botApprovalLabel,
  botDisplayName,
  botRolloverBlockedText,
  botRolloverErrorMessage,
  botStateLabel,
} from './bot-tab-labels';

/**
 * Header band of a bot tab: which bot answers, its state and run settings,
 * the advice to start a new session, and the actions "Edit bot" and
 * "New session".
 *
 * The live state comes only from `BotTabStateStore`. The reply to a rollover
 * goes there through `BotTabSyncService`, like the host's push, and either one
 * moves the tab to the new session.
 */
@Component({
  selector: 'ptah-bot-tab-banner',
  imports: [PtahBadgeDirective, PtahButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      class="rounded border-b border-base-content/10 bg-base-300/30 text-xs text-base-content-muted"
      [attr.aria-label]="'Bot ' + name()"
      data-test="bot-tab-banner"
    >
      <!-- Wraps in a narrow pane; the actions then take their own line. -->
      <div
        class="flex min-h-7 flex-wrap items-center gap-x-1.5 gap-y-0.5 px-2 py-0.5"
      >
        <span
          class="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-base-content"
          aria-hidden="true"
          data-test="bot-tab-avatar"
          >{{ initial() }}</span
        >
        <span
          class="min-w-0 max-w-full truncate font-semibold text-base-content"
          [title]="name()"
          data-test="bot-tab-name"
          >{{ name() }}</span
        >
        <span role="status" data-test="bot-tab-state">
          @if (stateLabel(); as state) {
            <span
              ptahBadge
              size="xs"
              class="!text-xs"
              [tone]="stateTone()"
              [appearance]="stateTone() === 'neutral' ? 'outline' : 'soft'"
              >{{ state }}</span
            >
          }
        </span>
        @if (memory(); as scope) {
          <span
            class="flex-shrink-0"
            [title]="scope.title"
            data-test="bot-tab-memory"
            >{{ scope.label }}</span
          >
        }
        @if (config(); as run) {
          <span class="flex-shrink-0" data-test="bot-tab-approval"
            >Approval: {{ approvalLabel() }}</span
          >
          <span
            class="min-w-0 max-w-40 truncate font-mono"
            [title]="run.model"
            data-test="bot-tab-model"
            >{{ run.model }}</span
          >
        }
        <span class="flex-1"></span>
        <!-- An archived bot keeps the action: the editor surface restores it. -->
        @if (unavailable() !== 'deleted') {
          <button
            type="button"
            ptahButton
            variant="ghost"
            size="xs"
            [attr.aria-label]="'Edit bot ' + name()"
            (click)="editBot()"
            data-test="bot-tab-edit"
          >
            Edit bot
          </button>
        }
        <button
          type="button"
          ptahButton
          variant="outline"
          size="xs"
          class="disabled:!border-dashed disabled:!border-base-content/60 disabled:!opacity-60"
          [disabled]="!canRollover()"
          [attr.title]="rolloverBlockedText()"
          (click)="startNewSession()"
          data-test="bot-tab-new-session"
        >
          New session
        </button>
      </div>

      @if (rolloverAdvice(); as advice) {
        <div
          class="flex flex-wrap items-center gap-2 border-t border-warning/40 bg-warning/10 px-2 py-1 text-base-content"
          role="status"
          data-test="bot-tab-rollover-advice"
        >
          <p class="min-w-0 flex-1 leading-snug">
            This session has used {{ advice.used }} of
            {{ advice.limit }} tokens. A new session keeps a summary of the
            work.
          </p>
          <button
            type="button"
            ptahButton
            variant="primary"
            size="xs"
            [disabled]="!canRollover()"
            [attr.title]="rolloverBlockedText()"
            (click)="startNewSession()"
            data-test="bot-tab-rollover-start"
          >
            Start new session
          </button>
        </div>
      }

      @if (failure(); as message) {
        <p
          class="border-t border-error/30 px-2 py-1 leading-snug text-state-err"
          role="alert"
          data-test="bot-tab-rollover-failure"
        >
          {{ message }}
        </p>
      } @else if (newSessionStarted()) {
        <p
          class="border-t border-base-content/10 px-2 py-1 leading-snug"
          role="status"
          data-test="bot-tab-new-session-note"
        >
          New session started.
        </p>
      }
    </section>
  `,
})
export class BotTabBannerComponent {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly surfaces = inject(SurfaceRouterService);
  private readonly botState = inject(BotTabStateStore);
  private readonly sync = inject(BotTabSyncService);

  /** The bot conversation of the shown tab. */
  readonly bot = input.required<BotTabBinding>();
  /** The tab shows no messages: a rollover left it with an empty transcript. */
  readonly transcriptEmpty = input(false);

  private readonly conversationId = computed(() => this.bot().conversationId);

  /**
   * The main panel reuses this instance across tabs, so what one conversation
   * started or failed at must not show on another one.
   */
  private readonly pending = linkedSignal({
    source: this.conversationId,
    computation: () => false,
  });

  private readonly snapshot = computed(() =>
    this.botState.snapshotForTab({ bot: this.bot() }),
  );

  /**
   * Stays until the next attempt, or until the tab shows another conversation
   * or session. The first snapshot (no known link before) is not a change.
   */
  private readonly requestFailure = linkedSignal<
    { conversationId: string; linkId: string | null | undefined },
    string | null
  >({
    source: () => {
      const snapshot = this.snapshot();
      return {
        conversationId: this.conversationId(),
        linkId: snapshot ? (snapshot.activeLink?.id ?? null) : undefined,
      };
    },
    computation: (current, previous) =>
      previous?.source.conversationId === current.conversationId &&
      (previous.source.linkId === undefined ||
        previous.source.linkId === current.linkId)
        ? previous.value
        : null,
  });

  protected readonly name = computed(
    () => botDisplayName({ bot: this.bot() }, this.snapshot()) ?? '',
  );
  protected readonly initial = computed(() =>
    (Array.from(this.name().trim())[0] ?? '?').toUpperCase(),
  );

  protected readonly stateLabel = computed(() =>
    botStateLabel(this.snapshot(), this.pending(), this.unavailable()),
  );
  protected readonly stateTone = computed((): PtahBadgeTone => {
    const snapshot = this.snapshot();
    if (this.unavailable()) return 'warn';
    return this.pending() || (snapshot !== null && snapshot.phase !== 'idle')
      ? 'info'
      : 'neutral';
  });

  /** Known only while a run is active: the host resolves it per run. */
  protected readonly config = computed(
    () => this.snapshot()?.activeRun?.config ?? null,
  );
  protected readonly approvalLabel = computed(() => {
    const config = this.config();
    return config ? botApprovalLabel(config.policy.mode) : '';
  });

  /** Null while the scope is unknown, so the band claims nothing about it. */
  protected readonly memory = computed(() => {
    switch (this.config()?.memoryScope.kind) {
      case 'private':
        return {
          label: 'Private bot memory',
          title: 'This bot keeps its own memory',
        };
      case 'workspace':
        return {
          label: 'Workspace memory',
          title: 'This bot uses the memory of a workspace',
        };
      default:
        return null;
    }
  });

  protected readonly rolloverAdvice = computed(() => {
    const prompt = this.snapshot()?.rolloverPrompt;
    if (!prompt) return null;
    return {
      used: prompt.usedTokens.toLocaleString(),
      limit: prompt.limitTokens.toLocaleString(),
    };
  });

  protected readonly failure = computed(() =>
    this.pending()
      ? null
      : (this.requestFailure() ?? this.snapshot()?.lastRolloverFailure ?? null),
  );

  /**
   * Only for a tab that moved to a new session in this app run: a restored
   * tab whose history did not load is empty too.
   */
  protected readonly newSessionStarted = computed(
    () =>
      this.transcriptEmpty() &&
      this.botState.isRebound(this.conversationId()) &&
      this.snapshot()?.phase === 'idle',
  );

  protected readonly unavailable = computed(() =>
    this.botState.unavailability({ bot: this.bot() }),
  );

  /**
   * Without a snapshot the action stays available and the host decides. It
   * also decides while the bot works, and the band shows its answer. An idle
   * link that has no session yet is already a new session.
   */
  private readonly rolloverBlocked = computed(() => {
    const unavailable = this.unavailable();
    if (unavailable) return unavailable;
    const snapshot = this.snapshot();
    if (this.pending() || snapshot?.phase === 'rolling-over') return 'pending';
    return snapshot?.phase === 'idle' &&
      snapshot.activeRun === null &&
      !snapshot.activeLink?.sessionId
      ? 'no-session'
      : null;
  });
  protected readonly canRollover = computed(
    () => this.rolloverBlocked() === null,
  );
  protected readonly rolloverBlockedText = computed(() => {
    const reason = this.rolloverBlocked();
    return reason && botRolloverBlockedText(reason);
  });

  protected editBot(): void {
    void this.surfaces.navigateToSurface('bots', [], {
      queryParams: { botId: this.bot().botId },
    });
  }

  protected async startNewSession(): Promise<void> {
    if (!this.canRollover()) return;
    const bot = this.bot();
    this.requestFailure.set(null);
    this.pending.set(true);

    const failure = await this.requestRollover(bot);

    if (this.conversationId() !== bot.conversationId) return;
    this.pending.set(false);
    this.requestFailure.set(failure);
  }

  /** Resolves with the text to show, or null when the session changed. */
  private async requestRollover(bot: BotTabBinding): Promise<string | null> {
    const { botId, workspaceRoot } = bot;
    const known = this.botState.snapshotForTab({ bot });
    const knownUnavailable = this.botState.unavailability({ bot });
    try {
      const result = await this.rpc.call(
        'bots:rollover',
        { botId, workspaceRoot },
        { timeout: BOT_ROLLOVER_RPC_TIMEOUT_MS },
      );
      if (!result.isSuccess()) return botRolloverErrorMessage(result.errorCode);
      const { outcome, reason, conversation } = result.data;
      const changed =
        this.botState.snapshotForTab({ bot }) !== known ||
        this.botState.unavailability({ bot }) !== knownUnavailable;
      this.applyReply(bot, conversation, changed);
      if (outcome === 'rolled-over') return null;
      return (
        reason ?? conversation.lastRolloverFailure ?? botRolloverErrorMessage()
      );
    } catch {
      return botRolloverErrorMessage();
    }
  }

  /**
   * Store the reply, because the push that carries the same result can be lost.
   *
   * The host builds the reply from the bot record it read when the rollover
   * started. When the store changed since then, its bot state and name are
   * newer than those of the reply. The reply cannot be dropped as a whole: the
   * push that announces the rollover changes the store in every rollover.
   */
  private applyReply(
    bot: BotTabBinding,
    reply: BotConversation,
    changed: boolean,
  ): void {
    const stored = this.botState.snapshotForTab({ bot });
    if (!changed || !stored) {
      this.sync.apply(reply);
      return;
    }
    const unavailable = this.botState.unavailability({ bot });
    this.sync.apply({
      ...reply,
      botName: stored.botName,
      // The store keeps the mark of a deleted bot by itself.
      botState:
        unavailable && unavailable !== 'deleted'
          ? unavailable
          : stored.botState,
    });
  }
}
