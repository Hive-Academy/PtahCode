import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import {
  CircleCheck,
  CircleDot,
  CircleDollarSign,
  Flag,
  LucideAngularModule,
  Pause,
  Scale,
  TriangleAlert,
  Minus,
  TrendingDown,
  TrendingUp,
} from 'lucide-angular';
import { PtahButtonDirective } from '@ptah-extension/ui';
import type {
  ProjectDecision,
  ProjectDecisionOption,
  ProjectPart,
} from '@ptah-extension/shared';
import type { DecisionView, ProjectView } from '../state/apply-outbox';
import { LearnMoreComponent } from '../depth/learn-more.component';
import { ViewDepthService } from '../depth/view-depth.service';
import {
  ProjectOutboxService,
  PUT_BACK_MESSAGE,
} from '../state/project-outbox.service';
import { CostBarComponent } from './cost-bar.component';
import { CostlyDecisionDialogComponent } from './costly-decision-dialog.component';
import {
  costlyLabel,
  decisionLede,
  optionMeaning,
  optionTitle,
  PROFILE_LINES,
  stageAnswer,
  taxNotice,
  unconfirmedItems,
} from './decision-text';
import { PathMatrixComponent, type PathWork } from './path-matrix.component';

/**
 * One decision in full: what it means, the options side by side with cost
 * now against cost later (estimates), and, for the build path, what each
 * option covers. "Choose this option" only stages the answer in the chat
 * box; the user presses Send there. A costly decision asks in the costly
 * dialog first. "Decide later" never answers.
 */
@Component({
  selector: 'ptah-decision-view',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    LearnMoreComponent,
    CostBarComponent,
    CostlyDecisionDialogComponent,
    LucideAngularModule,
    PathMatrixComponent,
    PtahButtonDirective,
  ],
  styleUrl: './decision-view.component.css',
  templateUrl: './decision-view.component.html',
})
export class DecisionViewComponent {
  private readonly outbox = inject(ProjectOutboxService);
  private readonly depth = inject(ViewDepthService).depth;

  public readonly view = input.required<ProjectView>();
  /** The decision to show. An id the page does not know shows nothing. */
  public readonly decisionId = input.required<string>();
  /** `normalizeProjectRoot` of the workspace folder. */
  public readonly rootKey = input.required<string>();
  /** The wizard tab whose chat box receives the answer. `null`: it stays on the page. */
  public readonly tabId = input<string | null>(null);

  /** The user asked to go back to the page. */
  public readonly back = output<void>();
  /** "Ask Ptah about this" put a question in the chat box. */
  public readonly composerFilled = output<void>();
  /** An answer was staged: the decision id and the option id. */
  public readonly staged = output<{ decisionId: string; optionId: string }>();

  protected readonly CircleDollarSign = CircleDollarSign;
  protected readonly Pause = Pause;
  protected readonly CircleDot = CircleDot;
  protected readonly Flag = Flag;
  protected readonly Scale = Scale;
  protected readonly TrendingUp = TrendingUp;
  protected readonly TrendingDown = TrendingDown;
  protected readonly Minus = Minus;
  protected readonly TriangleAlert = TriangleAlert;
  protected readonly CircleCheck = CircleCheck;
  protected readonly profileLines = PROFILE_LINES;

  protected readonly dialogOpen = signal(false);
  protected readonly dialogOption = signal<string | null>(null);
  protected readonly opener = signal<HTMLElement | null>(null);
  /** Speaks once per staged answer. */
  protected readonly stagedNote = signal('');
  /** What to tell the user about an answer in the chat box: why it was refused, or that its text may remain. */
  protected readonly clearBlock = signal('');

  private readonly refusedChoice = signal<{
    view: ProjectView;
    optionId: string;
  } | null>(null);
  protected readonly refusedOptionId = computed(() => {
    const refused = this.refusedChoice();
    return refused?.view === this.view() ? refused.optionId : null;
  });

  protected readonly item = computed<DecisionView | null>(
    () =>
      this.view().decisions.find((v) => v.decision.id === this.decisionId()) ??
      null,
  );
  protected readonly decision = computed(() => this.item()?.decision ?? null);
  protected readonly costly = computed(() => {
    const d = this.decision();
    return d ? costlyLabel(d) : null;
  });
  protected readonly isCostly = computed(() => this.costly() !== null);
  protected readonly notice = computed(() => {
    const d = this.decision();
    return d ? taxNotice(d) : null;
  });
  /** Simple view: plain words only. Technical view: the real labels and texts. */
  protected readonly isSimple = computed(() => this.depth() === 'simple');
  protected readonly lede = computed(() => {
    const d = this.decision();
    return d ? decisionLede(d, this.isSimple()) : '';
  });
  /** The suggestion line: the plain reason, and in Technical view the real option name first. */
  protected readonly suggestion = computed(() => {
    const d = this.decision();
    if (!d) return '';
    const why = d.simple?.why ?? '';
    const pick = d.options.find((o) => o.recommended);
    if (this.isSimple() || !pick) return why;
    return `Suggested option: ${pick.label}. ${why}`.trim();
  });
  protected readonly showDetails = computed(() => {
    const d = this.decision();
    return d?.simple !== undefined && d.explain !== this.lede();
  });
  protected readonly status = computed(() => {
    const v = this.item();
    if (!v) return { word: '', kind: 'open' as const };
    if (v.needsConfirmation) {
      return {
        word: 'Recorded by Ptah, not answered on the page',
        kind: 'open' as const,
      };
    }
    switch (v.standing) {
      case 'decided':
        return {
          word: `Decided: ${this.labelOf(v.decision.answer ?? null)}`,
          kind: 'decided' as const,
        };
      case 'deferred':
        return { word: 'On hold', kind: 'hold' as const };
      case 'drafted':
        return {
          word: 'Answer saved on the page, not sent',
          kind: 'open' as const,
        };
      case 'in-composer':
        return { word: 'In your chat box, not sent', kind: 'open' as const };
      case 'sent-seen':
        return {
          word: 'Sent, waiting for Ptah to record it',
          kind: 'open' as const,
        };
      default:
        return { word: 'Needs you', kind: 'open' as const };
    }
  });
  protected readonly holdsStep = computed(() => {
    const v = this.item();
    const stage = this.view().state.stage;
    if (
      !v ||
      v.decision.blocksStage !== true ||
      v.decision.status === 'decided'
    ) {
      return null;
    }
    return stage.index < stage.total
      ? `Holds up step ${stage.index + 1}`
      : 'Holds up the next stage';
  });
  protected readonly columns = computed(() => {
    const count = this.decision()?.options.length ?? 2;
    return count === 4 ? 2 : count;
  });
  /** Columns from 480 px of width, before there is room for all of them. */
  protected readonly columnsMid = computed(() => Math.min(this.columns(), 2));
  protected readonly touchedParts = computed<ProjectPart[]>(() => {
    const d = this.decision();
    if (!d) return [];
    const parts = this.view().state.parts;
    return d.affects
      .map((id) => parts.find((p) => p.id === id))
      .filter((p): p is ProjectPart => p !== undefined);
  });
  protected readonly isBuildPath = computed(
    () => this.decision()?.kind === 'build-path',
  );
  protected readonly matrixParts = computed(() =>
    this.isBuildPath()
      ? this.touchedParts().filter((p) => p.pathMap !== undefined)
      : [],
  );
  protected readonly work = computed<Record<string, PathWork[]>>(() => {
    const result: Record<string, PathWork[]> = {};
    for (const option of this.decision()?.options ?? []) {
      result[option.id] = this.view()
        .state.roadmap.filter(
          (r) => r.paths?.includes(option.id as never) === true,
        )
        .map((r) => ({ label: r.label, weeks: r.weeks }));
    }
    return result;
  });
  protected readonly hasProfile = computed(() =>
    (this.decision()?.options ?? []).some((o) => o.profile !== undefined),
  );
  protected readonly unconfirmed = computed(() =>
    this.isBuildPath()
      ? unconfirmedItems(this.decision()?.options ?? [], this.touchedParts())
      : [],
  );
  protected readonly canChoose = computed(() => {
    const v = this.item();
    return v !== null && !v.needsConfirmation && v.standing !== 'decided';
  });

  protected labelOf(optionId: string | null): string {
    if (optionId === null) return '';
    const option = this.decision()?.options.find((o) => o.id === optionId);
    return option ? this.titleOf(option) : '';
  }

  protected titleOf(option: ProjectDecisionOption): string {
    return optionTitle(option, this.isSimple());
  }

  protected meaningOf(option: ProjectDecisionOption): string {
    return optionMeaning(option, this.isSimple());
  }

  /** How the cost moves from now to later, as words and a direction for the icon. */
  protected delta(
    option: ProjectDecisionOption,
  ): { text: string; direction: 'up' | 'down' | 'flat' } | null {
    if (option.scoreNow === undefined || option.scoreLater === undefined)
      return null;
    const step = Math.round(option.scoreLater) - Math.round(option.scoreNow);
    const unit = Math.abs(step) === 1 ? 'step' : 'steps';
    if (step > 0) {
      return {
        text: `Costs more later than now: ${step} ${unit} more (estimate)`,
        direction: 'up',
      };
    }
    if (step < 0) {
      return {
        text: `Cheaper later than now: ${-step} ${unit} less (estimate)`,
        direction: 'down',
      };
    }
    return {
      text: 'Costs the same later as now (estimate)',
      direction: 'flat',
    };
  }

  protected choose(option: ProjectDecisionOption, event: Event): void {
    this.refusedChoice.set(null);
    if (this.isCostly()) {
      this.opener.set(event.currentTarget as HTMLElement);
      this.dialogOption.set(option.id);
      this.dialogOpen.set(true);
      return;
    }
    this.stage(option.id);
  }

  protected saveFromDialog(optionId: string): void {
    this.dialogOpen.set(false);
    this.stage(optionId);
  }

  /** Escape, backdrop and "Decide later" all mean later; none is consent. */
  protected closeDialog(): void {
    this.dialogOpen.set(false);
    this.later();
  }

  protected later(): void {
    this.outbox.defer(this.rootKey(), this.decisionId());
  }

  protected clear(entryId: string): void {
    const result = this.outbox.clearAnswer(this.rootKey(), entryId);
    this.clearBlock.set(result.message ?? '');
    if (result.cleared) this.stagedNote.set('');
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

  protected confirm(decision: ProjectDecision, optionId: string): void {
    this.outbox.confirmChoice(this.rootKey(), decision, optionId);
  }

  private stage(optionId: string): void {
    this.refusedChoice.set(null);
    const d = this.decision();
    if (!d) return;
    if (stageAnswer(this.outbox, this.rootKey(), this.tabId(), d, optionId)) {
      this.clearBlock.set('');
      this.stagedNote.set(
        this.tabId() === null
          ? 'Answer saved on the page. Not sent yet.'
          : 'Answer put in your chat box. Not sent yet. Press Send there.',
      );
      this.staged.emit({ decisionId: d.id, optionId });
    } else {
      const reason = this.outbox.draftBlockReason(
        this.rootKey(),
        'decision',
        d.id,
      );
      this.clearBlock.set(reason ?? '');
      if (reason === null)
        this.refusedChoice.set({ view: this.view(), optionId });
    }
  }
}
