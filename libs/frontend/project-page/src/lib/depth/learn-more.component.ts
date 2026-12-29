import {
  afterEveryRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  input,
  linkedSignal,
  output,
  signal,
} from '@angular/core';
import { ComposerRestoreService } from '@ptah-extension/chat';
import type { ProjectLearnMore } from '@ptah-extension/shared';
import { PtahButtonDirective } from '@ptah-extension/ui';

function normalizeLines(value: string): string {
  return value.replace(/\r\n?/g, '\n');
}

/**
 * Whether `question` sits in `text` as its own line or multi-line block
 * (bounded by start/newline before and newline/end after), matching how
 * `ComposerRestoreService` and `ChatInputComponent` join restored texts.
 */
function hasQuestionBlock(text: string, question: string): boolean {
  const target = normalizeLines(question).trim();
  if (target.length === 0) return false;
  const source = normalizeLines(text);
  let from = 0;
  for (;;) {
    const at = source.indexOf(target, from);
    if (at < 0) return false;
    const end = at + target.length;
    const startsLine = at === 0 || source[at - 1] === '\n';
    const endsLine = end === source.length || source[end] === '\n';
    if (startsLine && endsLine) return true;
    from = at + 1;
  }
}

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
      @if (inComposer()) {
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
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly destroyRef = inject(DestroyRef);
  private readonly draftText = signal('');
  private attachedHost: Element | null = null;
  private detachHostListeners: (() => void) | null = null;

  private readonly resetKey = (): string =>
    `${this.tabId() ?? ''}\0${JSON.stringify(this.learn())}`;
  protected readonly status = linkedSignal<string, string>({
    source: this.resetKey,
    computation: () => '',
  });
  protected readonly inComposer = computed(() => {
    const tabId = this.tabId();
    if (tabId === null) return false;
    return this.questionPresent(tabId, this.learn().ask, this.draftText());
  });

  public constructor() {
    this.destroyRef.onDestroy(() => {
      this.detachHostListeners?.();
      this.detachHostListeners = null;
    });
    afterEveryRender(() => this.syncComposerState());
  }

  protected ask(): void {
    const tabId = this.tabId();
    if (tabId === null) return;
    this.syncComposerState();
    const question = this.learn().ask;
    const alreadyPresent = this.questionPresent(
      tabId,
      question,
      this.currentDraftText(),
    );
    if (!alreadyPresent) {
      this.composer.restore(tabId, [question]);
    }
    this.status.set(
      alreadyPresent
        ? 'Your question is already in the chat box. Nothing was sent.'
        : 'Your question is in the chat box. Nothing was sent.',
    );
    this.composerFilled.emit();
  }

  private pendingText(tabId: string): string {
    return typeof this.composer.pendingFor === 'function'
      ? (this.composer.pendingFor(tabId) ?? '')
      : '';
  }

  private questionPresent(
    tabId: string,
    question: string,
    draft: string,
  ): boolean {
    return (
      hasQuestionBlock(this.pendingText(tabId), question) ||
      hasQuestionBlock(draft, question)
    );
  }

  private composerHost(): Element | null {
    return this.host.nativeElement.closest('ptah-project-page-host');
  }

  private currentDraftText(): string {
    const textarea = this.composerHost()?.querySelector<HTMLTextAreaElement>(
      'ptah-session-embed ptah-chat-input textarea',
    );
    return textarea?.value ?? '';
  }

  private syncComposerState(): void {
    const host = this.composerHost();
    if (host !== this.attachedHost) {
      this.detachHostListeners?.();
      this.detachHostListeners = null;
      this.attachedHost = host;
      if (host) {
        const onInput = (event: Event) => {
          if (
            event.target instanceof HTMLTextAreaElement &&
            event.target.matches('ptah-session-embed ptah-chat-input textarea')
          ) {
            this.syncDraftText();
          }
        };
        host.addEventListener('input', onInput);
        host.addEventListener('change', onInput);
        this.detachHostListeners = () => {
          host.removeEventListener('input', onInput);
          host.removeEventListener('change', onInput);
        };
      }
    }
    this.syncDraftText();
  }

  private syncDraftText(): void {
    const next = this.currentDraftText();
    if (next !== this.draftText()) {
      this.draftText.set(next);
    }
    // Pending text may have been consumed before this render wrote the textarea.
    // Only clear the announcement after reading the rendered composer again.
    if (!this.inComposer()) {
      this.status.set('');
    }
  }
}
