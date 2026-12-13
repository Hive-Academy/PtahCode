import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';
import { LogOut, LucideAngularModule } from 'lucide-angular';
import {
  NativePopoverComponent,
  PtahIconButtonDirective,
  PtahInlineConfirmComponent,
} from '@ptah-extension/ui';

let nextCloseId = 0;

/**
 * Closes the current Command Center session: stops the voice loop, detaches
 * it as the current session and returns to the start page. History and
 * running children are untouched — the coordinator's own `openStart` already
 * does exactly that. Always visible (unlike Stop work); a turn running asks
 * for confirmation first, in a popover anchored to this control so it never
 * covers the orb or the composer. `NativePopoverComponent` already restores
 * focus to this trigger once the popover closes, so no manual focus code is
 * needed here.
 */
@Component({
  selector: 'ptah-command-close-session-control',
  standalone: true,
  imports: [LucideAngularModule, NativePopoverComponent, PtahIconButtonDirective, PtahInlineConfirmComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  styles: `
    .close-confirm { border-radius: var(--glass-radius-inner, 0.875rem); min-width: 260px; }
  `,
  template: `
    <ptah-native-popover [isOpen]="confirming()" placement="bottom-end" [hasBackdrop]="true"
      backdropClass="transparent" (closed)="onPopoverClosed()">
      <button trigger type="button" ptahIconButton variant="ghost" size="sm"
        data-testid="dock-close-session" label="Close session" title="Close session"
        (click)="onClick()">
        <lucide-angular [img]="LogOut" class="h-4 w-4" aria-hidden="true" />
      </button>
      <div content data-glass-surface="overlay" data-composer-overlay class="close-confirm p-3">
        <span class="sr-only" [id]="detailId">{{ detail }}</span>
        <ptah-inline-confirm tone="danger"
          message="Close this Command Center session?" [detail]="detail"
          confirmLabel="Close session" cancelLabel="Keep going" buttonSize="sm"
          confirmTestId="close-session-confirm" cancelTestId="close-session-keep"
          [attr.aria-describedby]="detailId"
          (confirm)="onConfirm()" (cancelled)="onPopoverClosed()" />
      </div>
    </ptah-native-popover>
  `,
})
export class CommandCloseSessionControlComponent {
  protected readonly LogOut = LogOut;
  protected readonly detailId = `command-close-detail-${++nextCloseId}`;
  protected readonly detail =
    'Your last message stays in the chat. History and running agents are kept.';

  /** True while Ptah's turn or delegated work can be stopped; gates the confirmation. */
  public readonly turnAbortable = input(false);

  /** Emitted once per confirmed (or, while idle, immediate) close. */
  public readonly closeSession = output<void>();

  protected readonly confirming = signal(false);

  protected onClick(): void {
    if (this.confirming()) return;
    if (this.turnAbortable()) {
      this.confirming.set(true);
      return;
    }
    this.closeSession.emit();
  }

  protected onConfirm(): void {
    if (!this.confirming()) return;
    this.confirming.set(false);
    this.closeSession.emit();
  }

  protected onPopoverClosed(): void {
    this.confirming.set(false);
  }
}
