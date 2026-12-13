import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { LogOut, LucideAngularModule } from 'lucide-angular';
import {
  PtahIconButtonDirective,
  PtahInlineConfirmComponent,
} from '@ptah-extension/ui';

let nextCloseId = 0;

/**
 * Closes the current Command Center session: stops the voice loop, detaches
 * it as the current session and returns to the start page. History and
 * running children are untouched — the coordinator's own `openStart` already
 * does exactly that. Always visible (unlike Stop work); a turn running asks
 * for confirmation first, same inline-confirm pattern as Stop work.
 */
@Component({
  selector: 'ptah-command-close-session-control',
  standalone: true,
  imports: [LucideAngularModule, PtahIconButtonDirective, PtahInlineConfirmComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host { display: block; min-width: 0; }
    .close-confirm { border-radius: var(--glass-radius-inner, 0.875rem); }
  `,
  template: `
    @if (confirming()) {
      <span class="sr-only" [id]="detailId">{{ detail }}</span>
      <ptah-inline-confirm class="close-confirm max-w-full" tone="danger"
        message="Close this Command Center session?" [detail]="detail"
        confirmLabel="Close session" cancelLabel="Keep going" buttonSize="sm"
        confirmTestId="close-session-confirm" cancelTestId="close-session-keep"
        [attr.aria-describedby]="detailId"
        (confirm)="onConfirm()" (cancelled)="onCancelled()" />
    } @else {
      <button #closeButton type="button" ptahIconButton variant="ghost" size="sm"
        data-testid="dock-close-session" label="Close Command Center session"
        (click)="onClick()">
        <lucide-angular [img]="LogOut" class="h-4 w-4" aria-hidden="true" />
      </button>
    }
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

  private readonly injector = inject(Injector);
  private readonly closeButton = viewChild<ElementRef<HTMLButtonElement>>('closeButton');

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

  protected onCancelled(): void {
    if (!this.confirming()) return;
    this.confirming.set(false);
    afterNextRender(
      { write: () => this.closeButton()?.nativeElement.focus() },
      { injector: this.injector },
    );
  }
}
