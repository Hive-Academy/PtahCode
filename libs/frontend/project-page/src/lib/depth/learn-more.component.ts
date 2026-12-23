import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  linkedSignal,
  output,
} from '@angular/core';
import { ComposerRestoreService } from '@ptah-extension/chat';
import type { ProjectLearnMore } from '@ptah-extension/shared';
import { PtahButtonDirective } from '@ptah-extension/ui';

/**
 * "Learn more" for a part or a decision: a short explanation, a comparison,
 * common mistakes and sources when present. "Ask Ptah about this" only puts
 * the question into the chat box of the wizard tab. The user presses Send.
 */
@Component({
  selector: 'ptah-learn-more',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PtahButtonDirective],
  template: `
    <section
      class="np-body grid gap-4 text-base-content"
      [attr.aria-label]="heading()"
    >
      <h3 class="np-section m-0">{{ heading() }}</h3>
      <p class="m-0" data-testid="learn-explain">{{ learn().explain }}</p>
      @if (learn().compare?.length) {
        <div>
          <h4 class="np-meta m-0 mb-1 font-semibold text-base-content-muted">
            How the choices compare
          </h4>
          <ul class="m-0 list-disc pl-5">
            @for (line of learn().compare; track $index) {
              <li>{{ line }}</li>
            }
          </ul>
        </div>
      }
      @if (learn().mistakes?.length) {
        <div>
          <h4 class="np-meta m-0 mb-1 font-semibold text-base-content-muted">
            Common mistakes
          </h4>
          <ul class="m-0 list-disc pl-5">
            @for (line of learn().mistakes; track $index) {
              <li>{{ line }}</li>
            }
          </ul>
        </div>
      }
      @if (learn().sources?.length) {
        <div>
          <h4 class="np-meta m-0 mb-1 font-semibold text-base-content-muted">
            Where this comes from
          </h4>
          <ul class="m-0 list-disc pl-5" data-testid="learn-sources">
            @for (source of learn().sources; track $index) {
              <li>
                {{ source.title }}
                @if (source.url) {
                  <span class="text-base-content-muted"> ({{ source.url }})</span>
                }
              </li>
            }
          </ul>
        </div>
      }
      <div class="flex flex-wrap items-center gap-3">
        <button
          ptahButton
          type="button"
          size="sm"
          variant="secondary"
          data-testid="learn-ask"
          [disabled]="tabId() === null"
          (click)="ask()"
        >
          Ask Ptah about this
        </button>
        @if (tabId() === null) {
          <span class="np-meta text-base-content-muted"
            >Open the chat to ask.</span
          >
        }
      </div>
      <p class="sr-only" role="status" aria-live="polite">{{ status() }}</p>
      @if (asked()) {
        <p class="np-meta m-0 text-base-content-muted">
          Your question is in the chat box. Press Send when you are ready.
        </p>
      }
    </section>
  `,
})
export class LearnMoreComponent {
  public readonly learn = input.required<ProjectLearnMore>();
  /** The wizard tab whose chat box gets the question. `null` turns the button off. */
  public readonly tabId = input.required<string | null>();
  public readonly heading = input('Learn more');

  /** The question is in the chat box. The shell can focus the chat box. */
  public readonly composerFilled = output<void>();

  private readonly composer = inject(ComposerRestoreService);
  private readonly resetKey = (): string =>
    `${this.tabId() ?? ''}\0${JSON.stringify(this.learn())}`;
  protected readonly asked = linkedSignal<string, boolean>({
    source: this.resetKey,
    computation: () => false,
  });
  protected readonly status = linkedSignal<string, string>({
    source: this.resetKey,
    computation: () => '',
  });

  protected ask(): void {
    const tabId = this.tabId();
    if (tabId === null) return;
    const question = this.learn().ask;
    const pending =
      typeof this.composer.pendingFor === 'function'
        ? (this.composer.pendingFor(tabId) ?? '')
        : '';
    if (!this.asked() && !pending.includes(question)) {
      this.composer.restore(tabId, [question]);
    }
    this.status.set(
      this.asked()
        ? 'Your question is already in the chat box. Nothing was sent.'
        : 'Your question is in the chat box. Nothing was sent.',
    );
    this.asked.set(true);
    this.composerFilled.emit();
  }
}
