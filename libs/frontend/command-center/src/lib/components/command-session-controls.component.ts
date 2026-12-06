import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  linkedSignal,
  output,
  viewChild,
} from '@angular/core';
import { LucideAngularModule, Plus, Square } from 'lucide-angular';
import {
  PtahButtonDirective,
  PtahInlineConfirmComponent,
  PtahTooltipDirective,
} from '@ptah-extension/ui';

let nextWorkId = 0;

/**
 * The dock's Work group: Status, Start new and Stop work. Stop work has no shortcut and
 * always goes through an inline confirmation whose safe choice ("Keep running") takes focus
 * first. Only a confirmed stop emits `stopWork`, exactly once per confirmation.
 */
@Component({
  selector: 'ptah-command-session-controls',
  standalone: true,
  imports: [LucideAngularModule, PtahButtonDirective, PtahInlineConfirmComponent, PtahTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host { display: block; min-width: 0; }
    .work-confirm { border-radius: var(--glass-radius-inner, 0.875rem); }
  `,
  template: `
    <div class="work-group flex min-w-0 flex-wrap items-center gap-2 text-base-content"
      role="group" aria-label="Work">
      <button #statusButton type="button" ptahButton variant="ghost" size="sm"
        ptahTooltip="Ask Ptah for a status update" (click)="requestStatus.emit()">Status</button>
      <button type="button" class="session-new" ptahButton variant="ghost" size="sm"
        ptahTooltip="Start a new Command Center session" (click)="newSession.emit()">
        <lucide-angular [img]="Plus" class="h-4 w-4" aria-hidden="true" />Start new
      </button>
      @if (confirming()) {
        <span class="sr-only" [id]="detailId">{{ detail() }}</span>
        <ptah-inline-confirm class="work-confirm max-w-full" tone="danger"
          message="Stop all running work?" [detail]="detail()"
          confirmLabel="Stop work" cancelLabel="Keep running"
          confirmTestId="work-stop-confirm" cancelTestId="work-stop-keep"
          [attr.aria-describedby]="detailId"
          (confirm)="onConfirm()" (cancelled)="onCancelled()" />
      } @else {
        <button #stopButton type="button" ptahButton variant="ghost" size="sm" tone="danger"
          data-testid="work-stop" [disabled]="!turnAbortable()"
          [ptahTooltip]="turnAbortable() ? 'Stop Ptah and all running agents' : 'Nothing is running'"
          (click)="openConfirm()">
          <lucide-angular [img]="Square" class="h-4 w-4" aria-hidden="true" />Stop work
        </button>
      }
    </div>
  `,
})
export class CommandSessionControlsComponent {
  public readonly Plus = Plus;
  public readonly Square = Square;
  public readonly detailId = `command-work-detail-${++nextWorkId}`;

  /** True while Ptah's turn or delegated work can be stopped. */
  public readonly turnAbortable = input(false);
  /** Running agents besides Ptah, for the confirmation detail. */
  public readonly runningAgents = input(0);
  /** The shown session; a change closes an open confirmation so it never retargets. */
  public readonly sessionKey = input<string | null>(null);

  public readonly requestStatus = output<void>();
  public readonly newSession = output<void>();
  /** Emitted once per confirmed stop; never on Keep running or Escape. */
  public readonly stopWork = output<void>();

  public readonly confirming = linkedSignal({ source: this.sessionKey, computation: () => false });
  public readonly detail = computed(() => {
    const count = Math.max(0, Math.floor(this.runningAgents()));
    if (count === 0) return 'Ptah stops. Your draft stays.';
    return `Ptah and ${count} ${count === 1 ? 'agent' : 'agents'} stop. Your draft stays.`;
  });

  private readonly injector = inject(Injector);
  private readonly statusButton = viewChild.required<ElementRef<HTMLButtonElement>>('statusButton');
  private readonly stopButton = viewChild<ElementRef<HTMLButtonElement>>('stopButton');

  public openConfirm(): void {
    if (!this.turnAbortable() || this.confirming()) return;
    this.confirming.set(true);
  }

  public onConfirm(): void {
    if (!this.confirming()) return;
    // Focus moves to Status before the confirm is destroyed, so it never falls to body.
    this.statusButton().nativeElement.focus();
    this.confirming.set(false);
    this.stopWork.emit();
  }

  public onCancelled(): void {
    if (!this.confirming()) return;
    this.confirming.set(false);
    // The opener is re-rendered, so return focus to the new Stop work button.
    afterNextRender({ write: () => this.stopButton()?.nativeElement.focus() }, { injector: this.injector });
  }
}
