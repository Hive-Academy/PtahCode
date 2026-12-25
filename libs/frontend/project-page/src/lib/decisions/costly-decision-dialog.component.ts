import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  Injector,
  input,
  linkedSignal,
  output,
  untracked,
} from '@angular/core';
import type { ProjectDecision } from '@ptah-extension/shared';
import { NativeModalComponent, PtahButtonDirective } from '@ptah-extension/ui';
import { ViewDepthService } from '../depth/view-depth.service';
import { costlyLabel, decisionLede } from './decision-text';
import { DecisionOptionsComponent } from './decision-options.component';

let dialogSequence = 0;

/**
 * Asks one costly decision in a modal. No timer, and closing never answers:
 * Escape, a click on the backdrop and "Decide later" all emit `later`; only
 * "Save answer" with an option emits `saved`. The parent owns `isOpen`.
 * Focus goes back to `opener` when the dialog closes.
 */
@Component({
  selector: 'ptah-costly-decision-dialog',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DecisionOptionsComponent,
    NativeModalComponent,
    PtahButtonDirective,
  ],
  templateUrl: './costly-decision-dialog.component.html',
})
export class CostlyDecisionDialogComponent {
  private readonly injector = inject(Injector);
  private readonly depth = inject(ViewDepthService).depth;

  public readonly decision = input<ProjectDecision | null>(null);
  public readonly isOpen = input.required<boolean>();
  /** The control that opened the dialog; it gets focus back on close. */
  public readonly opener = input<HTMLElement | null>(null);
  /** An option to start with, when the user already clicked one. Still needs "Save answer". */
  public readonly initialOptionId = input<string | null>(null);

  /** The option id the user saved. */
  public readonly saved = output<string>();
  /** Escape, backdrop click or "Decide later". The decision stays open. */
  public readonly later = output<void>();

  protected readonly titleId = `costly-decision-title-${++dialogSequence}`;
  /**
   * Both reset when the dialog opens or closes, when the decision id changes
   * or when `initialOptionId` changes. A refresh hands in a new decision
   * object with the same id: the value equality keeps the user's choice then.
   */
  private readonly session = computed(
    () => ({
      open: this.isOpen(),
      id: this.decision()?.id,
      initial: this.initialOptionId(),
    }),
    {
      equal: (a, b) =>
        a.open === b.open && a.id === b.id && a.initial === b.initial,
    },
  );
  /** The option ids of the decision, as one string, so a refresh compares by value. */
  private readonly optionIds = computed(() =>
    (this.decision()?.options ?? []).map((option) => option.id).join('\u0000'),
  );
  protected readonly costly = computed(() => {
    const d = this.decision();
    return d ? costlyLabel(d) : null;
  });
  protected readonly lede = computed(() => {
    const d = this.decision();
    return d ? decisionLede(d, this.depth() === 'simple') : '';
  });
  /**
   * Starts at `initialOptionId`. It keeps the user's pick while the same
   * decision stays open, and clears it when a refresh removes that option.
   */
  protected readonly selected = linkedSignal<
    {
      session: { open: boolean; id?: string; initial: string | null };
      ids: string;
    },
    string | null
  >({
    source: () => ({ session: this.session(), ids: this.optionIds() }),
    computation: (source, previous) => {
      const before = previous?.source.session;
      const sameSession =
        before !== undefined &&
        before.open === source.session.open &&
        before.id === source.session.id &&
        before.initial === source.session.initial;
      if (!sameSession) return source.session.initial;
      const kept = previous?.value ?? null;
      return kept !== null && source.ids.split('\u0000').includes(kept)
        ? kept
        : null;
    },
  });
  protected readonly showError = linkedSignal<unknown, boolean>({
    source: this.session,
    computation: () => false,
  });

  private wasOpen = false;

  public constructor() {
    effect(() => {
      const open = this.isOpen();
      untracked(() => {
        if (this.wasOpen && !open) {
          afterNextRender(() => this.opener()?.focus(), {
            injector: this.injector,
          });
        }
        this.wasOpen = open;
      });
    });
  }

  protected pick(optionId: string): void {
    this.selected.set(optionId);
    this.showError.set(false);
  }

  protected save(): void {
    const optionId = this.selected();
    if (optionId === null) {
      this.showError.set(true);
      return;
    }
    this.saved.emit(optionId);
  }

  protected close(): void {
    if (this.isOpen()) this.later.emit();
  }
}
