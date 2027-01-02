import {
  ChangeDetectionStrategy,
  Component,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { CONNECTION_DISPLAY_NAMES } from '@ptah-extension/shared';
import {
  NativePopoverComponent,
  PtahButtonDirective,
} from '@ptah-extension/ui';
import { AGY_SPAWN_CHOICES } from './cli-matrix-rows';

/**
 * The Antigravity run payer, shown in the lane's detail section: the account that pays for one run, either the
 * subscription sign-in (the default) or the API key. It only copies the explicit spawn arguments for that run; it
 * saves nothing.
 */
@Component({
  selector: 'ptah-agy-run-payer',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NativePopoverComponent, PtahButtonDirective],
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: var(--ptah-gap-label);
      min-width: 0;
    }
    .payer-menu {
      display: flex;
      flex-direction: column;
      align-items: stretch;
      gap: var(--ptah-gap-controls);
      width: min(16rem, calc(100vw - 1rem));
    }
  `,
  template: `
    <span class="text-base-content-muted" data-testid="agy-run-payer-help">
      The account that pays for one run:
      {{ names['antigravity-cli'] }} by default, or {{ names['gemini-api'] }}.
    </span>
    <ptah-native-popover
      [isOpen]="open()"
      placement="bottom-start"
      [keepInViewport]="true"
      [hasBackdrop]="true"
      backdropClass="transparent"
      (closed)="open.set(false)"
    >
      <button
        class="compact:!min-h-11 compact:!min-w-11"
        trigger
        type="button"
        ptahButton
        variant="outline"
        size="xs"
        [disabled]="disabled()"
        [attr.aria-expanded]="open()"
        aria-label="Copy arguments for {{ names['antigravity-cli'] }} or {{
          names['gemini-api']
        }}"
        (click)="copyStatus.set(''); open.set(!open())"
      >
        Copy arguments
      </button>
      @if (open()) {
        <div content class="payer-menu text-xs whitespace-normal">
          <p>Choose which account pays for this run.</p>
          @for (choice of choices; track choice.args.nativeConnectionId) {
            <button
              class="compact:!min-h-11 compact:!min-w-11"
              type="button"
              ptahButton
              variant="outline"
              size="xs"
              [attr.aria-label]="'Copy arguments for ' + choice.label"
              (click)="copy(choice)"
            >
              {{ choice.label }}
            </button>
          }
          <span role="status" class="select-text [overflow-wrap:anywhere]">{{
            copyStatus()
          }}</span>
        </div>
      }
    </ptah-native-popover>
  `,
})
export class AgyRunPayerComponent {
  readonly disabled = input(false);
  protected readonly names = CONNECTION_DISPLAY_NAMES;
  protected readonly choices = AGY_SPAWN_CHOICES;
  protected readonly open = signal(false);
  protected readonly copyStatus = signal('');

  private readonly popover = viewChild(NativePopoverComponent);

  reattach(): void {
    this.popover()?.reattach();
  }

  protected async copy(
    choice: (typeof AGY_SPAWN_CHOICES)[number],
  ): Promise<void> {
    try {
      await navigator.clipboard.writeText(JSON.stringify(choice.args));
      this.copyStatus.set(`Copied arguments for ${choice.label}.`);
    } catch {
      // degradation-audit: reported - the status line offers the arguments to copy by hand, never the error.
      this.copyStatus.set(
        `Clipboard unavailable. Copy manually: ${JSON.stringify(choice.args)}`,
      );
    }
  }
}
