import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  input,
  linkedSignal,
  output,
} from '@angular/core';
import { ComposerRestoreService } from '@ptah-extension/chat';
import { isCostlyDecision } from '@ptah-extension/shared';
import { Check, Circle, LucideAngularModule } from 'lucide-angular';
import { PtahBadgeDirective, PtahButtonDirective } from '@ptah-extension/ui';
import type { ProjectView } from '../state/apply-outbox';
import { plainTitle } from './section-labels';
import { isWaitingOnUser } from './waiting-on-user';

/** The one sentence the gate puts in the chat box. The page never sends it. */
export const CREATE_GATE_SENTENCE =
  'I reviewed the project page and I am ready to create the project.';

/**
 * What stops "Create project". `decision` names the first costly decision
 * still blocking. `build-path` means the file has no build-path decision yet:
 * there is nothing to open, the user waits for Ptah to write it.
 */
export type CreateGateBlocker =
  | { kind: 'brief' }
  | { kind: 'build-path' }
  | { kind: 'decision'; decisionId: string };

let nextGateId = 0;

interface GateCheck {
  key: string;
  label: string;
  done: boolean;
  /** Short text next to an unfinished check. */
  note: string;
  /** What the disabled button reports when this check is the first blocker. */
  blocker: CreateGateBlocker;
}

/**
 * The create gate. "Create project" works when the brief is confirmed, every
 * costly decision is decided in the file and confirmed by the user, and the
 * project is not created yet. While it does not, the button is
 * `aria-disabled`, the reasons are listed as text, and pressing it moves
 * focus to the first reason. Pressed while enabled, it puts one fixed
 * sentence in the chat box and never sends it. The page never writes `gate`:
 * Ptah sets `created` after it scaffolds.
 */
@Component({
  selector: 'ptah-create-gate',
  standalone: true,
  imports: [LucideAngularModule, PtahBadgeDirective, PtahButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './create-gate.component.html',
  styleUrls: ['./section-tokens.css', './create-gate.component.css'],
})
export class CreateGateComponent {
  public readonly view = input.required<ProjectView>();
  /** The wizard tab whose chat box gets the sentence. */
  public readonly tabId = input.required<string>();

  /** The sentence is in the chat box. The shell can focus the composer. */
  public readonly composerFilled = output<void>();
  /** The disabled button was pressed. Focus is already on the first reason in this section. */
  public readonly blockerRequested = output<CreateGateBlocker>();

  private readonly composer = inject(ComposerRestoreService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly doneIcon = Check;
  protected readonly todoIcon = Circle;
  private readonly ownId = ++nextGateId;
  protected readonly headingId = `ptah-gate-heading-${this.ownId}`;
  protected readonly whyId = `ptah-gate-why-${this.ownId}`;

  protected readonly checks = computed((): GateCheck[] => {
    const view = this.view();
    const checks: GateCheck[] = [
      {
        key: 'brief',
        label: 'Brief understood and confirmed',
        done: view.state.gate.briefConfirmed,
        note: 'Waiting for Ptah to confirm your brief',
        blocker: { kind: 'brief' },
      },
    ];
    if (view.buildPathMissing) {
      checks.push({
        key: 'build-path',
        label: 'Way to build it chosen',
        done: false,
        note: 'Blocks create',
        blocker: { kind: 'build-path' },
      });
    }
    for (const item of view.decisions) {
      if (!isCostlyDecision(item.decision)) continue;
      // Costly means `expensive` or costly after launch. Decided in the file is
      // not enough: the user must have said the same option in chat.
      const decided = item.decision.status === 'decided';
      const done =
        decided &&
        item.confirmedOptionId !== null &&
        item.confirmedOptionId === item.decision.answer;
      checks.push({
        key: `decision-${item.decision.id}`,
        label: `Decide: ${plainTitle(item.decision.title)}?`,
        done,
        note:
          decided && !done
            ? 'Recorded by Ptah. Confirm it is your choice'
            : 'Blocks create',
        blocker: { kind: 'decision', decisionId: item.decision.id },
      });
    }
    return checks;
  });

  protected readonly otherOpen = computed(
    () =>
      this.view().decisions.filter(
        (d) => !isCostlyDecision(d.decision) && isWaitingOnUser(d),
      ).length,
  );

  protected readonly created = computed(() => this.view().state.gate.created);
  protected readonly ready = computed(
    () => !this.created() && this.checks().every((c) => c.done),
  );

  /**
   * The sentence was put in the chat box by this press. It is true only for
   * the gate it was pressed on: when the gate state or the tab changes (a
   * decision moves, the project is created) the note resets, so the page never
   * claims a sentence that may no longer be in the box.
   */
  protected readonly composed = linkedSignal<string, boolean>({
    source: () =>
      [
        this.tabId(),
        this.created(),
        ...this.checks().map((c) => `${c.key}:${c.done}`),
      ].join('|'),
    computation: () => false,
  });

  protected readonly why = computed(() => {
    if (this.ready()) {
      return 'Everything that blocks is decided and confirmed. Items still open are recorded as open, not as decided.';
    }
    const blocked = this.checks().filter((c) => !c.done).length;
    return `${blocked} ${blocked === 1 ? 'item blocks' : 'items block'} create. Ptah will not choose for you, and waiting does not count as a choice.`;
  });

  protected press(): void {
    if (!this.ready()) {
      this.focusFirstBlocker();
      return;
    }
    const tabId = this.tabId();
    if (
      !(this.composer.pendingFor(tabId) ?? '').includes(CREATE_GATE_SENTENCE)
    ) {
      this.composer.restore(tabId, [CREATE_GATE_SENTENCE]);
    }
    this.composed.set(true);
    this.composerFilled.emit();
  }

  private focusFirstBlocker(): void {
    const first = this.checks().find((c) => !c.done);
    if (!first) return;
    this.host.nativeElement
      .querySelector<HTMLElement>(`[data-check="${first.key}"]`)
      ?.focus();
    this.blockerRequested.emit(first.blocker);
  }
}
