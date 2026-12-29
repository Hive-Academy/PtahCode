import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  signal,
} from '@angular/core';
import {
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahFieldComponent,
  PtahInputDirective,
} from '@ptah-extension/ui';
import type { OutboxPhase, QuestionView } from '../state/apply-outbox';
import { ProjectOutboxService } from '../state/project-outbox.service';

const PHASE_TEXT: Record<OutboxPhase, string> = {
  drafted: 'On the page, not sent yet',
  'in-composer': 'In your chat box',
  'sent-seen': 'Sent, waiting for Ptah to record it',
};

/**
 * The open questions inside "Needs you now", each with its answer field.
 * A question never blocks anything. "Save answer" writes to the local
 * outbox only; the user sends it from the chat box.
 */
@Component({
  selector: 'ptah-waiting-questions',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahFieldComponent,
    PtahInputDirective,
  ],
  template: `
    @if (clearBlock(); as block) {
      <p
        class="np-meta m-0 mb-2 text-base-content-muted"
        role="status"
        data-testid="clear-blocked"
      >
        {{ block }}
      </p>
    }
    <ul class="m-0 grid list-none gap-3 p-0">
      @for (item of questions(); track item.question.id) {
        <li
          class="rounded-xl border border-base-content/10 bg-base-100 p-4"
          [attr.data-testid]="'waiting-question-' + item.question.id"
        >
          @if (item.entry; as entry) {
            <p class="np-item-title m-0">{{ item.question.label }}</p>
            <p class="np-body m-0 mt-1">Your answer: {{ entry.value }}</p>
            <div class="mt-2 flex flex-wrap items-center gap-2">
              <span ptahBadge tone="info">{{ phaseText(entry.phase) }}</span>
              @if (entry.phase !== 'sent-seen') {
                <button
                  ptahButton
                  type="button"
                  size="xs"
                  variant="ghost"
                  [attr.aria-label]="
                    'Clear my answer to: ' + item.question.label
                  "
                  (click)="clear(entry.id)"
                >
                  Clear my answer
                </button>
              }
            </div>
          } @else {
            <div class="flex flex-wrap items-end gap-2">
              <ptah-field
                class="min-w-0 grow basis-52"
                [label]="item.question.label"
                appearance="stacked"
                [hint]="item.question.simple?.what ?? item.question.why ?? null"
                [error]="errors()[item.question.id] ?? null"
                errorRole="alert"
              >
                <input
                  ptahInput
                  size="md"
                  class="w-full"
                  maxlength="1500"
                  placeholder="Not known yet"
                  [attr.name]="'answer-' + item.question.id"
                  [value]="drafts()[item.question.id] ?? ''"
                  (input)="onInput(item.question.id, $event)"
                  (keydown.enter)="save(item)"
                />
              </ptah-field>
              <button
                ptahButton
                type="button"
                size="sm"
                variant="outline"
                [attr.aria-label]="'Save answer to: ' + item.question.label"
                (click)="save(item)"
              >
                Save answer
              </button>
            </div>
          }
        </li>
      }
    </ul>
  `,
})
export class WaitingQuestionsComponent {
  private readonly outbox = inject(ProjectOutboxService);

  /** The questions that have no answer in the file. */
  public readonly questions = input.required<readonly QuestionView[]>();
  public readonly rootKey = input.required<string>();

  protected readonly drafts = signal<Readonly<Record<string, string>>>({});
  protected readonly errors = signal<Readonly<Record<string, string>>>({});
  /** What to tell the user about an answer in the chat box: why it was refused, or that its text may remain. */
  protected readonly clearBlock = signal('');

  protected phaseText(phase: OutboxPhase): string {
    return PHASE_TEXT[phase];
  }

  protected onInput(id: string, event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.drafts.update((current) => ({ ...current, [id]: value }));
    this.errors.update(({ [id]: _gone, ...rest }) => rest);
  }

  protected save(item: QuestionView): void {
    const id = item.question.id;
    const answer = (this.drafts()[id] ?? '').trim();
    if (answer === '') {
      this.errors.update((c) => ({
        ...c,
        [id]: 'Type an answer first, or leave the question unknown.',
      }));
      return;
    }
    if (this.outbox.draftQuestion(this.rootKey(), item.question, answer)) {
      this.clearBlock.set('');
      this.drafts.update(({ [id]: _gone, ...rest }) => rest);
    } else {
      this.clearBlock.set(
        this.outbox.draftBlockReason(this.rootKey(), 'question', id) ?? '',
      );
    }
  }

  protected clear(entryId: string): void {
    this.clearBlock.set(
      this.outbox.clearAnswer(this.rootKey(), entryId).message ?? '',
    );
  }
}
