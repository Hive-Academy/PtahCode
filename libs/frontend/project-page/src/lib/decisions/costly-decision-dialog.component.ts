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
  /** Both reset whenever the dialog opens or shows another decision. */
  private readonly session = computed(() => ({
    open: this.isOpen(),
    id: this.decision()?.id,
    initial: this.initialOptionId(),
  }));
  protected readonly costly = computed(() => {
    const d = this.decision();
    return d ? costlyLabel(d) : null;
  });
  protected readonly lede = computed(() => {
    const d = this.decision();
    return d ? decisionLede(d, this.depth() === 'simple') : '';
  });
  protected readonly selected = linkedSignal<
    { initial: string | null },
    string | null
  >({
    source: this.session,
    computation: (source) => source.initial,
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
