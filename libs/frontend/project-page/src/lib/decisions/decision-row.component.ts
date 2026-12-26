import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
} from '@angular/core';
import { CircleDollarSign, Flag, LucideAngularModule } from 'lucide-angular';
import type { ProjectValueSource } from '@ptah-extension/shared';
import {
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahStatusComponent,
  type PtahStatus,
} from '@ptah-extension/ui';
import type { DecisionStanding, DecisionView } from '../state/apply-outbox';
import { ViewDepthService } from '../depth/view-depth.service';
import { costlyLabel, decisionLede } from './decision-text';
import {
  DecisionOptionsComponent,
  type DecisionSelectionReset,
} from './decision-options.component';

interface StandingLabel {
  status: PtahStatus;
  label: string;
}

const STANDING: Record<DecisionStanding, StandingLabel> = {
  open: { status: 'needs-review', label: 'Waiting for you' },
  deferred: { status: 'pending', label: 'Kept open' },
  drafted: { status: 'pending', label: 'Answer saved on the page' },
  'in-composer': { status: 'pending', label: 'In your chat box' },
  'sent-seen': {
    status: 'pending',
    label: 'Sent, waiting for Ptah to record it',
  },
  decided: { status: 'needs-review', label: 'Decided' },
};

const SOURCE_LABEL: Record<ProjectValueSource, string | null> = {
  blueprint: 'From blueprint',
  text: 'Proposed from your text',
  agent: 'Proposed by Ptah',
  user: 'From you',
  unknown: null,
};

/**
 * One decision in "Waiting for you". Presentational: it reports what the
 * user did and writes nothing. A cheap decision expands into its options; a
 * costly one asks the parent to open the dialog. "Decide later" never
 * answers.
 */
@Component({
  selector: 'ptah-decision-row',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DecisionOptionsComponent,
    LucideAngularModule,
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahStatusComponent,
  ],
  templateUrl: './decision-row.component.html',
  styles: `
    /* Info and warn chips: pull the ink toward the text colour so the label keeps 4.5:1 in both themes. */
    .chip-contrast[data-ptah-badge][data-tone='info'] {
      --_ink: color-mix(in oklch, var(--ptah-state-info) 70%, oklch(var(--bc)));
    }
    .chip-contrast[data-ptah-badge][data-tone='warn'] {
      --_ink: color-mix(in oklch, var(--ptah-state-warn) 70%, oklch(var(--bc)));
    }
  `,
})
export class DecisionRowComponent {
  public readonly view = input.required<DecisionView>();
  public readonly choiceChanged = input(false);
  public readonly selectionReset = input<DecisionSelectionReset | null>(null);
  /** The options and actions are open. */
  public readonly expanded = input(false);
  /** The first row carries the one primary action. */
  public readonly first = input(false);
  /** "Holds up step N" when this decision blocks the next stage; `null` otherwise. */
  public readonly holdsStep = input<string | null>(null);

  public readonly toggled = output<void>();
  /** "Compare options": the user wants the full decision view. */
  public readonly compare = output<string>();
  /** A costly decision: the opener element, so the dialog can give focus back. */
  public readonly decideNow = output<HTMLElement>();
  public readonly choose = output<string>();
  public readonly later = output<void>();
  public readonly clear = output<string>();
  public readonly putBack = output<string>();
  /** "Yes, this is my choice": the option id the file holds. */
  public readonly confirm = output<string>();

  private readonly depth = inject(ViewDepthService).depth;

  protected readonly decision = computed(() => this.view().decision);
  /** The summary line: plain words in Simple view, the technical text otherwise. */
  protected readonly lede = computed(() =>
    decisionLede(this.decision(), this.depth() === 'simple'),
  );
  protected readonly bodyId = computed(
    () => `decision-body-${this.decision().id}`,
  );
  protected readonly standing = computed(() => {
    const v = this.view();
    return v.needsConfirmation
      ? {
          status: 'needs-review' as PtahStatus,
          label: 'Recorded by Ptah, not answered on the page',
        }
      : STANDING[v.standing];
  });
  /** A row in this list is open by definition: only a different standing is worth a badge. */
  protected readonly showStanding = computed(
    () => this.view().needsConfirmation || this.view().standing !== 'open',
  );
  protected readonly sourceLabel = computed(
    () => SOURCE_LABEL[this.decision().source],
  );
  /** `expensive` or `expensiveAfter`: the word for the marker, or `null` for a cheap decision. */
  protected readonly costly = computed(() => costlyLabel(this.decision()));
  protected readonly CircleDollarSign = CircleDollarSign;
  protected readonly Flag = Flag;
  protected readonly pendingLabel = computed(() =>
    this.optionLabel(this.view().pendingOptionId),
  );
  protected readonly recordedLabel = computed(() =>
    this.optionLabel(this.decision().answer ?? null),
  );

  protected decide(event: Event): void {
    this.decideNow.emit(event.currentTarget as HTMLElement);
  }

  private optionLabel(optionId: string | null): string | null {
    if (optionId === null) return null;
    return (
      this.decision().options.find((o) => o.id === optionId)?.label ?? null
    );
  }
}
