import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { isCostlyDecision, type ProjectDecision } from '@ptah-extension/shared';
import { isWaitingOnUser } from '../sections/waiting-on-user';
import type { DecisionView, ProjectView } from '../state/apply-outbox';
import {
  ProjectOutboxService,
  PUT_BACK_MESSAGE,
} from '../state/project-outbox.service';
import { CostlyDecisionDialogComponent } from './costly-decision-dialog.component';
import { stageAnswer } from './decision-text';
import type { DecisionSelectionReset } from './decision-options.component';
import { DecisionRowComponent } from './decision-row.component';
import { WaitingQuestionsComponent } from './waiting-questions.component';

/** Costly first, then costly after something, then the rest. */
function rank(view: DecisionView): number {
  if (!isCostlyDecision(view.decision)) return 2;
  return view.decision.expensive ? 0 : 1;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * "Needs you now": the decisions and open questions that need the user,
 * above the map. Costly ones come first; a kept-open one moves below the others of its
 * kind. The panel writes to the local outbox only. It never sends, and
 * "Decide later" never counts as an answer.
 */
@Component({
  selector: 'ptah-waiting-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CostlyDecisionDialogComponent,
    DecisionRowComponent,
    WaitingQuestionsComponent,
  ],
  templateUrl: './waiting-panel.component.html',
})
export class WaitingPanelComponent {
  private readonly outbox = inject(ProjectOutboxService);

  public readonly view = input.required<ProjectView>();
  /** `normalizeProjectRoot` of the workspace folder. */
  public readonly rootKey = input.required<string>();
  /** The wizard tab whose chat box "Put back" uses. */
  public readonly tabId = input<string | null>(null);
  /** The user wants the full decision view (options side by side). */
  public readonly openDecision = output<string>();

  /** `undefined`: the first row is open. `null`: all closed. */
  private readonly openId = signal<string | null | undefined>(undefined);
  protected readonly dialogId = signal<string | null>(null);
  /** What to tell the user about an answer in the chat box: why it was refused, or that its text may remain. */
  protected readonly clearBlock = signal('');
  private resetKey = 0;
  private readonly refusedChoice = signal<{
    view: ProjectView;
    decisionId: string;
    optionId: string;
    changed: boolean;
    reset: DecisionSelectionReset;
  } | null>(null);
  protected readonly activeRefusal = computed(() => {
    const refused = this.refusedChoice();
    return refused?.view === this.view() ? refused : null;
  });
  protected readonly opener = signal<HTMLElement | null>(null);

  protected readonly rows = computed(() => {
    const waiting = this.view().decisions.filter((v) => v.waiting);
    const kept = (v: DecisionView): number =>
      v.standing === 'deferred' ? 1 : 0;
    return [...waiting].sort((a, b) => rank(a) - rank(b) || kept(a) - kept(b));
  });
  protected readonly openQuestionViews = computed(() =>
    this.view().questions.filter((q) => q.question.answer === null),
  );
  /**
   * What the strip above does not say: how many hold up the next step and how
   * many are saved for later. `null` when there is nothing to add.
   */
  protected readonly summary = computed((): string | null => {
    const held = this.rows().filter((r) => r.standing === 'deferred').length;
    const blockers = this.rows().filter((r) => this.holdsStep(r) !== null);
    const blocking = blockers.filter(isWaitingOnUser).length;
    const heldBlocking = blockers.length - blocking;
    const parts = [
      blocking > 0
        ? `${plural(blocking, 'decision needs', 'decisions need')} your answer before the next step.`
        : '',
      held > 0
        ? `${plural(held, 'decision is', 'decisions are')} saved for later.`
        : '',
      heldBlocking > 0
        ? `${heldBlocking} of those saved for later ${heldBlocking === 1 ? 'needs' : 'need'} an answer before the next step.`
        : '',
    ].filter((part) => part !== '');
    return parts.length > 0 ? parts.join(' ') : null;
  });
  protected readonly dialogDecision = computed(() => {
    const id = this.dialogId();
    return id === null
      ? null
      : (this.view().decisions.find((v) => v.decision.id === id)?.decision ??
          null);
  });

  /** "Holds up step N" for a decision that blocks the next stage. */
  protected holdsStep(row: DecisionView): string | null {
    if (
      row.decision.blocksStage !== true ||
      row.decision.status === 'decided'
    ) {
      return null;
    }
    const { index, total } = this.view().state.stage;
    return index < total
      ? `Holds up step ${index + 1}`
      : 'Holds up the next stage';
  }

  protected isExpanded(id: string, index: number): boolean {
    const open = this.openId();
    return open === undefined ? index === 0 : open === id;
  }

  protected toggle(id: string, index: number): void {
    this.openId.set(this.isExpanded(id, index) ? null : id);
  }

  protected openDialog(id: string, opener: HTMLElement): void {
    this.opener.set(opener);
    this.dialogId.set(id);
  }

  protected choose(view: DecisionView, optionId: string): void {
    this.stage(view.decision, optionId);
  }

  protected saveFromDialog(optionId: string): void {
    const decision = this.dialogDecision();
    if (decision) this.stage(decision, optionId);
    this.dialogId.set(null);
  }

  protected defer(decisionId: string): void {
    this.outbox.defer(this.rootKey(), decisionId);
  }

  protected deferFromDialog(): void {
    const id = this.dialogId();
    if (id !== null) this.defer(id);
    this.dialogId.set(null);
  }

  protected clear(entryId: string): void {
    this.clearBlock.set(
      this.outbox.clearAnswer(this.rootKey(), entryId).message ?? '',
    );
  }

  protected putBack(entryId: string): void {
    const tabId = this.tabId();
    if (tabId === null) return;
    this.clearBlock.set(
      this.outbox.putBack(this.rootKey(), tabId, entryId)
        ? PUT_BACK_MESSAGE
        : '',
    );
  }

  private stage(decision: ProjectDecision, optionId: string): void {
    this.refusedChoice.set(null);
    const staged = stageAnswer(
      this.outbox,
      this.rootKey(),
      this.tabId(),
      decision,
      optionId,
    );
    const reason = staged
      ? null
      : this.outbox.draftBlockReason(this.rootKey(), 'decision', decision.id);
    if (!staged) {
      const current = this.outbox
        .viewFor(this.rootKey())()
        ?.decisions.find((row) => row.decision.id === decision.id);
      this.refusedChoice.set({
        view: this.view(),
        decisionId: decision.id,
        optionId,
        changed: reason === null,
        reset: {
          key: ++this.resetKey,
          selectedId: current?.pendingOptionId ?? null,
        },
      });
    }
    this.clearBlock.set(reason ?? '');
  }

  protected confirm(decision: ProjectDecision, optionId: string): void {
    this.outbox.confirmChoice(this.rootKey(), decision, optionId);
  }
}
