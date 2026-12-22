import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  linkedSignal,
} from '@angular/core';
import { PtahButtonDirective } from '@ptah-extension/ui';
import { ProjectOutboxService } from '../state/project-outbox.service';
import type { OutboxEntry, ProjectView } from '../state/apply-outbox';

function entriesOf(view: ProjectView | null): OutboxEntry[] {
  if (!view) return [];
  const found: (OutboxEntry | null)[] = [
    ...view.decisions.map((v) => v.entry),
    ...view.questions.map((v) => v.entry),
    ...view.parts.map((v) => v.removalEntry),
  ];
  return found.filter((e): e is OutboxEntry => e !== null);
}

function plural(count: number): string {
  return `${count} ${count === 1 ? 'answer' : 'answers'}`;
}

/**
 * The bar that says how many answers wait on the page. "Put in chat box"
 * puts the drafted sentences in the chat box; the page never sends them.
 * Place it at page level (it sticks to the bottom of the scroll area).
 * One `role="status"` region speaks only when the number of unsent answers
 * grows.
 */
@Component({
  selector: 'ptah-answers-outbox',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PtahButtonDirective],
  template: `
    <p class="sr-only" role="status">{{ liveText() }}</p>
    @if (unsent() > 0) {
      <div
        class="sticky bottom-3 z-10 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border border-primary/40 bg-base-200 p-4 shadow-md"
      >
        <span class="np-body">{{ message() }}</span>
        @if (drafted() > 0) {
          <button
            ptahButton
            type="button"
            size="sm"
            variant="primary"
            [disabled]="tabId() === null"
            (click)="compose()"
          >
            Put in chat box
          </button>
        }
      </div>
    }
    @if (outbox.storageNotice(); as notice) {
      <p class="np-meta m-0 mt-2 text-base-content-muted">{{ notice }}</p>
    }
  `,
})
export class AnswersOutboxComponent {
  protected readonly outbox = inject(ProjectOutboxService);

  public readonly view = input.required<ProjectView | null>();
  public readonly rootKey = input.required<string>();
  /** The wizard tab whose chat box receives the text. `null`: the button stays off. */
  public readonly tabId = input<string | null>(null);

  private readonly entries = computed(() => entriesOf(this.view()));
  protected readonly drafted = computed(
    () => this.entries().filter((e) => e.phase === 'drafted').length,
  );
  private readonly inComposer = computed(
    () => this.entries().filter((e) => e.phase === 'in-composer').length,
  );
  protected readonly unsent = computed(
    () => this.drafted() + this.inComposer(),
  );

  protected readonly message = computed(() => {
    const drafted = this.drafted();
    const inComposer = this.inComposer();
    if (drafted === 0) {
      return `${plural(inComposer)} in your chat box. Press Send there when you are ready.`;
    }
    const tail =
      inComposer > 0 ? ` ${plural(inComposer)} already in your chat box.` : '';
    return `${plural(drafted)} on the page, not sent to Ptah yet. You send them.${tail}`;
  });

  protected readonly liveText = linkedSignal<number, string>({
    source: this.unsent,
    computation: (count, previous) => {
      if (count === 0) return '';
      if (previous && count <= previous.source) return previous.value;
      return count === 1
        ? 'Answer saved on the page. Not sent yet.'
        : `Answer saved on the page. ${count} answers not sent yet.`;
    },
  });

  protected compose(): void {
    const tabId = this.tabId();
    if (tabId === null) return;
    this.outbox.composeDrafted(this.rootKey(), tabId);
  }
}
