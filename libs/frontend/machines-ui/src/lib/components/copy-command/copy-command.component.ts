import { Clipboard } from '@angular/cdk/clipboard';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  input,
  linkedSignal,
} from '@angular/core';
import { Check, Copy, LucideAngularModule } from 'lucide-angular';
import { PtahButtonDirective } from '@ptah-extension/ui';

const COPY_FEEDBACK_MS = 2000;
type CopyFeedback = '' | 'Copied' | 'Copy failed';

/**
 * A command in a mono box with a Copy button (design 4.2, 4.4). The command
 * text is bound by interpolation; callers pass display-safe text.
 */
@Component({
  selector: 'ptah-copy-command',
  standalone: true,
  imports: [PtahButtonDirective, LucideAngularModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="flex min-w-0 items-center gap-2 rounded-md border border-surface-border bg-base-100 px-3 py-1.5"
    >
      <code
        class="min-w-0 flex-1 break-all font-mono text-xs text-base-content"
        data-testid="copy-command-text"
        >{{ command() }}</code
      >
      <button
        type="button"
        ptahButton
        variant="ghost"
        size="xs"
        [attr.aria-label]="label() + ': ' + command()"
        data-testid="copy-command-button"
        (click)="copy()"
      >
        <lucide-angular
          [img]="feedback() === 'Copied' ? CheckIcon : CopyIcon"
          class="h-3.5 w-3.5"
          aria-hidden="true"
        />
        {{ feedback() || 'Copy' }}
      </button>
      <span class="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {{ feedback() }}
      </span>
    </div>
  `,
})
export class CopyCommandComponent {
  private readonly clipboard = inject(Clipboard);
  private readonly destroyRef = inject(DestroyRef);

  public readonly command = input.required<string>();
  /** Accessible name prefix of the button. */
  public readonly label = input('Copy command');

  protected readonly feedback = linkedSignal<string, CopyFeedback>({
    source: this.command,
    computation: () => '',
  });
  protected readonly CopyIcon = Copy;
  protected readonly CheckIcon = Check;

  private timer: ReturnType<typeof setTimeout> | undefined;
  private attempt = 0;

  public constructor() {
    this.destroyRef.onDestroy(() => clearTimeout(this.timer));
  }

  protected async copy(): Promise<void> {
    const command = this.command();
    const attempt = ++this.attempt;
    clearTimeout(this.timer);
    this.feedback.set('');

    let copied = false;
    try {
      copied = await this.clipboard.copy(command);
    } catch {
      // A clipboard error may contain the copied text.
    }
    if (
      this.destroyRef.destroyed ||
      attempt !== this.attempt ||
      command !== this.command()
    )
      return;

    this.feedback.set(copied ? 'Copied' : 'Copy failed');
    this.timer = setTimeout(() => this.feedback.set(''), COPY_FEEDBACK_MS);
  }
}
