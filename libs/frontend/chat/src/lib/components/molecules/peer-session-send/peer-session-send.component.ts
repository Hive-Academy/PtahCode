import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterEveryRender,
  computed,
  inject,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { LucideAngularModule, MessageSquare } from 'lucide-angular';
import type {
  PeerSessionRow,
  PeerSessionSendResult,
} from '@ptah-extension/shared';
import { TabManagerService } from '@ptah-extension/chat-state';
import { PeerSessionFacade } from '@ptah-extension/core';
import { ChatStore } from '../../../services/chat.store';
import { SESSION_CONTEXT } from '../../../tokens/session-context.token';
import { BOT_PEER_SEND_REASON } from '../bot-tab-banner/bot-tab-labels';
import { PeerSessionSendDialogComponent } from './peer-session-send-dialog.component';
import { PeerSessionSendState } from './peer-session-send-state';

/**
 * PeerSessionSendComponent — smart orchestrator molecule providing the
 * "Peer" send affordance in a chat session.
 *
 * Requirements & Invariants (TASK_2026_402 §11):
 * - Criterion 4: The outcome is reported strictly as 'accepted' or 'refused',
 *   NEVER 'delivered'. `acceptanceCaveat` is carried on the result and rendered
 *   prominently by the dialog.
 * - Criterion 5: Surfaces the two costs (`costsATurn`, `modelMayDecline`)
 *   BEFORE the send.
 * - Criterion 6: On picker open (`opened` event), refreshes the list via
 *   `PeerSessionFacade.refreshSessions()` excluding the current session.
 * - Host surface: chat orchestrator scoped to active tab / SESSION_CONTEXT.
 */
/** How many renders the focus restore waits for an inert host to open. */
const RESTORE_ATTEMPTS = 6;

@Component({
  selector: 'ptah-peer-session-send',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(focusin)': 'onFocusIn()',
    '(focusout)': 'onFocusOut($event)',
    '(document:pointerdown)': 'onDocumentPointerDown($event)',
  },
  imports: [LucideAngularModule, PeerSessionSendDialogComponent],
  template: `
    <!-- Composer status-line pill -->
    <button
      type="button"
      class="inline-flex items-center gap-1 h-6 px-1.5 compact:min-h-11 compact:min-w-11 compact:justify-center rounded-full text-xs font-normal min-w-0 text-base-content-muted hover:text-base-content hover:bg-base-content/5 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-base-content/30"
      (click)="open($event)"
      [title]="triggerTooltip()"
      [attr.aria-label]="triggerTooltip()"
      data-testid="peer-session-send-trigger"
    >
      <lucide-angular
        [img]="MessageSquareIcon"
        class="w-3.5 h-3.5 flex-shrink-0"
      />
      <span class="ptah-composer-label">Peer</span>
    </button>

    <!-- Presentational dialog -->
    <ptah-peer-session-send-dialog
      [isOpen]="isOpen()"
      [sessions]="sessions()"
      [selectedSessionId]="selectedSessionId()"
      [message]="message()"
      [isSending]="isSending()"
      [sendResult]="lastResult()"
      [sendError]="sendError()"
      [canSend]="canSend()"
      [cannotSendReason]="cannotSendReason()"
      (pickerOpened)="onPickerOpened()"
      (sessionSelected)="onSessionSelected($event)"
      (messageChange)="onMessageChange($event)"
      (sendRequested)="onSendRequested()"
      (closed)="close()"
      (resetOutcome)="resetOutcome()"
    />
  `,
  styles: [
    `
      :host {
        display: inline-flex;
        align-items: center;
      }
    `,
  ],
})
export class PeerSessionSendComponent {
  private readonly peerSessionFacade = inject(PeerSessionFacade);
  private readonly tabManager = inject(TabManagerService);
  private readonly chatStore = inject(ChatStore);
  private readonly sessionContext = inject(SESSION_CONTEXT, {
    optional: true,
  });

  readonly MessageSquareIcon = MessageSquare;

  /**
   * One owner for the draft: the host's provided state when it has one, so a
   * host that moves this component keeps the dialog and its message.
   */
  private readonly state =
    inject(PeerSessionSendState, { optional: true }) ??
    new PeerSessionSendState();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);

  private readonly _isOpen = this.state.isOpen;
  private readonly _selectedSessionId = this.state.selectedSessionId;
  private readonly _message = this.state.message;
  private readonly _lastResult = this.state.lastResult;
  private readonly _sendError = this.state.sendError;

  readonly isOpen = this._isOpen.asReadonly();
  readonly selectedSessionId = this._selectedSessionId.asReadonly();
  readonly message = this._message.asReadonly();
  readonly lastResult = this._lastResult.asReadonly();
  readonly sendError = this._sendError.asReadonly();

  readonly sessions = this.peerSessionFacade.sessions;
  readonly isSending = this.peerSessionFacade.isSending;

  private readonly resolvedTabId = computed(
    () => this.sessionContext?.() ?? this.tabManager.activeTabId(),
  );

  private readonly resolvedTab = computed(() => {
    const tabId = this.resolvedTabId();
    if (!tabId) return null;
    return this.tabManager.tabs().find((t) => t.id === tabId) ?? null;
  });

  /**
   * The sending session id that will pay the turn for the model-mediated send.
   */
  readonly fromSessionId = computed<string | null>(() => {
    return (
      this.resolvedTab()?.claudeSessionId ??
      this.chatStore.currentSessionId() ??
      null
    );
  });

  /** True when attached to messaging (e.g. Telegram / Discord). */
  readonly attachedReadOnly = computed(
    () => this.resolvedTab()?.attachedBinding != null,
  );

  /** Whether sending is allowed from this tab/session context. */
  readonly canSend = computed(() => {
    return this.cannotSendReason() === null;
  });

  /** Explanation when sending cannot proceed. */
  readonly cannotSendReason = computed<string | null>(() => {
    if (this.resolvedTab()?.bot) return BOT_PEER_SEND_REASON;
    if (this.attachedReadOnly()) {
      return 'Session is attached to external messaging — read-only.';
    }
    if (!this.fromSessionId()) {
      return 'No active session in this tab yet — send a prompt first to start a session.';
    }
    return null;
  });

  readonly triggerTooltip = computed(() => {
    const reason = this.cannotSendReason();
    return reason
      ? `Message peer session (${reason})`
      : 'Message another peer session';
  });

  constructor() {
    // A host move creates this control on state that an earlier control left
    // open. If focus was inside that dialog, take it back once the view has
    // rendered. The host can still be inert for a render or two (a composer
    // that is unfolding), so the restore retries a few times. Before each try
    // it checks who owns focus: if the user already moved to another element
    // (a resize or a fold never steals focus), it stops and forgets. The same
    // path returns focus to the trigger after a close (see close()).
    if (
      (this.state.isOpen() && this.state.focusInDialog) ||
      this.state.focusTriggerPending
    ) {
      this.scheduleFocusRestore();
    }
  }

  /** Runs the restore after each render, up to RESTORE_ATTEMPTS renders. */
  private scheduleFocusRestore(): void {
    let attempts = 0;
    const ref = afterEveryRender(
      () => {
        attempts += 1;
        const done = this.tryRestoreFocus() || attempts >= RESTORE_ATTEMPTS;
        if (done) ref.destroy();
      },
      { injector: this.injector },
    );
  }

  /** True when the restore is finished (focused, or no longer wanted). */
  private tryRestoreFocus(): boolean {
    if (this.state.focusTriggerPending) return this.tryFocusTrigger();
    if (!this.state.isOpen() || !this.state.focusInDialog) return true;
    const active = this.document.activeElement;
    // The trigger that opened the dialog by keyboard still holds focus when
    // the host did not move (desktop, or an unfolded composer): the dialog is
    // not reachable from it, so focus goes on into the dialog.
    const onOpeningTrigger =
      this.state.openedByKeyboard &&
      active?.getAttribute('data-testid') === 'peer-session-send-trigger' &&
      this.host.nativeElement.contains(active);
    if (active && active !== this.document.body && !onOpeningTrigger) {
      // Focus is already inside the dialog (keep it), or the user moved on.
      if (!this.host.nativeElement.contains(active)) {
        this.state.focusInDialog = false;
      }
      return true;
    }
    const field = this.host.nativeElement.querySelector<HTMLTextAreaElement>(
      '[data-testid="peer-session-message-input"]',
    );
    if (!field || field.disabled) return false;
    field.focus();
    if (this.document.activeElement !== field) return false;
    field.setSelectionRange(field.value.length, field.value.length);
    return true;
  }

  /** After a close that took focus out of the dialog: back to the trigger. */
  private tryFocusTrigger(): boolean {
    const trigger = this.host.nativeElement.querySelector<HTMLButtonElement>(
      '[data-testid="peer-session-send-trigger"]',
    );
    const active = this.document.activeElement;
    if (active === trigger) {
      this.state.focusTriggerPending = false;
      return true;
    }
    if (active && active !== this.document.body) {
      if (!this.host.nativeElement.contains(active)) {
        // The user moved on: do not take focus.
        this.state.focusTriggerPending = false;
        return true;
      }
    }
    if (!trigger) return false;
    trigger.focus();
    if (this.document.activeElement !== trigger) return false;
    this.state.focusTriggerPending = false;
    return true;
  }

  /** Follows focus in and out of the dialog; see PeerSessionSendState. */
  protected onFocusIn(): void {
    this.state.focusInDialog = this.state.isOpen();
  }

  protected onFocusOut(event: FocusEvent): void {
    const next = event.relatedTarget as Node | null;
    // A null target is a removal or a window blur: keep the flag. A target
    // outside this control is the user moving on: clear it.
    if (next && !this.host.nativeElement.contains(next)) {
      this.state.focusInDialog = false;
    }
  }

  /** A click outside the control ends the typing position too. */
  protected onDocumentPointerDown(event: PointerEvent): void {
    if (!this.host.nativeElement.contains(event.target as Node | null)) {
      this.state.focusInDialog = false;
    }
  }

  /**
   * Opens the dialog. A click with no pointer detail is a keyboard activation
   * (Enter or Space): focus then moves to the message field, and returns to
   * the trigger on close. A pointer or touch click moves no focus. A host move
   * (the composer unfolds around the open dialog) creates the next control,
   * which finishes the move from this shared state.
   */
  open(event?: MouseEvent): void {
    const byKeyboard = !!event && event.detail === 0;
    this.state.openedByKeyboard = byKeyboard;
    this.state.focusInDialog = byKeyboard;
    this.state.focusTriggerPending = false;
    this._isOpen.set(true);
    this._sendError.set(null);
    this._lastResult.set(null);
    if (byKeyboard) this.scheduleFocusRestore();
    void this.onPickerOpened();
  }

  /**
   * Closes the dialog. After a keyboard open, focus inside the dialog would
   * drop to the body with its removal, so the trigger takes it back once the
   * view has rendered; the composer then stays unfolded while it holds focus.
   * After a pointer or touch open nothing takes focus: the composer folds
   * again, as it did before.
   */
  close(): void {
    const restoreTrigger =
      this.state.focusInDialog && this.state.openedByKeyboard;
    this._isOpen.set(false);
    this.state.focusInDialog = false;
    if (restoreTrigger) {
      this.state.focusTriggerPending = true;
      this.scheduleFocusRestore();
    }
  }

  /**
   * Criterion 6: Refreshes the session list unconditionally whenever the picker
   * or dialog opens, excluding the sender session so it cannot address itself.
   */
  async onPickerOpened(): Promise<void> {
    const fromId = this.fromSessionId();
    await this.peerSessionFacade.refreshSessions(
      fromId ? { excludeSessionId: fromId } : undefined,
    );
  }

  onSessionSelected(session: PeerSessionRow): void {
    this._selectedSessionId.set(session.sessionId);
  }

  onMessageChange(msg: string): void {
    this._message.set(msg);
  }

  resetOutcome(): void {
    this._lastResult.set(null);
    this._sendError.set(null);
    this._message.set('');
  }

  async onSendRequested(): Promise<void> {
    const fromSessionId = this.fromSessionId();
    const targetSessionId = this._selectedSessionId();
    const text = this._message().trim();

    if (
      !this.canSend() ||
      !fromSessionId ||
      !targetSessionId ||
      !text ||
      this.isSending()
    ) {
      return;
    }

    this._sendError.set(null);
    try {
      const result = await this.peerSessionFacade.send({
        sessionId: targetSessionId,
        fromSessionId,
        message: text,
      });
      this._lastResult.set(result);
    } catch (error: unknown) {
      const message =
        error instanceof Error
          ? error.message
          : 'Failed to send to peer session';
      this._sendError.set(message);
    }
  }
}
