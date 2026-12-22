import {
  ChangeDetectionStrategy,
  Component,
  computed,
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
import type {
  OutboxPhase,
  ProjectView,
  QuestionView,
} from '../state/apply-outbox';
import { ProjectOutboxService } from '../state/project-outbox.service';
import { SectionFrameComponent } from './section-frame.component';

const PHASE_TEXT: Record<OutboxPhase, string> = {
  drafted: 'On the page, not sent yet',
  'in-composer': 'In your chat box',
  'sent-seen': 'Sent, waiting for Ptah to record it',
};

const SAVED_NOTE = 'Answer saved on the page. Not sent yet.';

/**
 * Open questions: facts only the user can give. They block nothing. "Save
 * answer" puts the answer in the outbox as text for the chat box; the file
 * records it only after Ptah writes it. "Clear my answer" takes it back
 * until the message was seen.
 */
@Component({
  selector: 'ptah-open-questions',
  standalone: true,
  imports: [
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahFieldComponent,
    PtahInputDirective,
    SectionFrameComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './open-questions.component.html',
  styleUrls: ['./section-tokens.css', './open-questions.component.css'],
})
export class OpenQuestionsComponent {
  public readonly view = input.required<ProjectView>();
  /** The workspace key the outbox saves answers under. */
  public readonly rootKey = input.required<string>();
  public readonly startOpen = input(true);

  private readonly outbox = inject(ProjectOutboxService);

  private readonly drafts = signal<Readonly<Record<string, string>>>({});
  private readonly errors = signal<Readonly<Record<string, string>>>({});
  /** Changes only when an answer is saved or cleared, so the live region stays quiet. */
  protected readonly savedNote = signal('');
  /** Why "Clear my answer" did nothing: the text is already in the chat box. */
  protected readonly clearBlock = signal('');

  protected readonly open = computed(() =>
    this.view().questions.filter((q) => q.question.answer === null),
  );
  protected readonly heading = computed(
    () => `Open questions (${this.open().length})`,
  );

  protected draftOf(id: string): string {
    return this.drafts()[id] ?? '';
  }

  protected errorOf(id: string): string | null {
    return this.errors()[id] ?? null;
  }

  protected phaseText(item: QuestionView): string {
    return item.entry ? PHASE_TEXT[item.entry.phase] : '';
  }

  protected onInput(id: string, event: Event): void {
    this.setDraft(id, (event.target as HTMLInputElement).value);
  }

  private setDraft(id: string, value: string): void {
    this.drafts.update((current) => ({ ...current, [id]: value }));
    if (this.errors()[id]) this.setError(id, null);
  }

  protected save(item: QuestionView): void {
    const id = item.question.id;
    const answer = this.draftOf(id).trim();
    if (answer === '') {
      this.setError(id, 'Type an answer first, or leave the question unknown.');
      return;
    }
    if (this.outbox.draftQuestion(this.rootKey(), item.question, answer)) {
      this.drafts.update(({ [id]: _removed, ...rest }) => rest);
      this.setError(id, null);
      this.savedNote.set(SAVED_NOTE);
    } else {
      this.setError(id, 'The page already has this answer.');
    }
  }

  protected clear(item: QuestionView): void {
    if (!item.entry) return;
    const reason = this.outbox.withdrawBlockReason(
      this.rootKey(),
      item.entry.id,
    );
    this.clearBlock.set(reason ?? '');
    if (
      reason === null &&
      this.outbox.withdraw(this.rootKey(), item.entry.id)
    ) {
      this.savedNote.set('');
    }
  }

  private setError(id: string, message: string | null): void {
    this.errors.update(({ [id]: _removed, ...rest }) =>
      message === null ? rest : { ...rest, [id]: message },
    );
  }
}
