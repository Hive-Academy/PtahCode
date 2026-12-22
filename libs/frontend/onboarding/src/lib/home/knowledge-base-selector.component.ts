import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { KnowledgeStateService } from '@ptah-extension/memory-curator-ui/services';
import type { KnowledgeReleaseBranchWire } from '@ptah-extension/shared';
import {
  PtahAlertComponent,
  PtahButtonDirective,
  PtahCheckboxDirective,
  PtahSelectDirective,
  PtahSectionHeaderComponent,
} from '@ptah-extension/ui';

/**
 * The U8 disclosure, in the words the user has to agree to.
 *
 * Preparation and the search index are local. What is NOT local is the result:
 * a passage that retrieval picks is put into the prompt and therefore reaches
 * the chat model, which may be a hosted one. Saying so is the condition on
 * turning a base on, not a footnote under it.
 */
export const KNOWLEDGE_DISCLOSURE_SENTENCE =
  'Ptah prepares and indexes your documents on this machine. When a question matches them, the matching passages are added to the prompt and sent to your chat model, which may be a hosted service.';

/**
 * The four decision states, in the order they widen.
 *
 * Each releases everything the one before it did and more. The copy names what
 * the user gets, not the internal branch id, because "class-accepted" means
 * nothing to someone who has not read the design.
 */
const DECISION_CHOICES: readonly {
  readonly id: KnowledgeReleaseBranchWire;
  readonly label: string;
  readonly detail: string;
}[] = [
  {
    id: 'open',
    label: 'Still deciding',
    detail: 'Only guidance that holds whatever you choose.',
  },
  {
    id: 'proposed',
    label: 'Leaning one way',
    detail: 'Adds guidance for the direction you are leaning towards.',
  },
  {
    id: 'class-accepted',
    label: 'Settled on an approach',
    detail: 'Adds guidance tied to a kind of tool, not a named product.',
  },
  {
    id: 'product-accepted',
    label: 'Picked the products',
    detail: 'Adds guidance about the specific products you picked.',
  },
];

/**
 * The Setup Hub's knowledge base selector.
 *
 * Does three things and refuses to do a fourth:
 *   1. Lists the bases the user prepared in the Memory tab.
 *   2. Turns one on for this project, gated on the U8 disclosure.
 *   3. Records how far the project's technical decisions have got, which is
 *      what tells retrieval how much it may release.
 *
 * It does NOT create bases or add sources. That is the Knowledge library pane's
 * job, and this surface links to it rather than growing a second copy.
 *
 * Version 1 needs an open workspace: knowledge is bound per project and U11
 * defers pre-workspace binding. With no folder open the section says so instead
 * of offering a control that cannot work.
 */
@Component({
  selector: 'ptah-knowledge-base-selector',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    PtahAlertComponent,
    PtahButtonDirective,
    PtahCheckboxDirective,
    PtahSelectDirective,
    PtahSectionHeaderComponent,
  ],
  host: { class: 'block', 'data-testid': 'knowledge-base-selector' },
  template: `
    <section class="rounded-xl border border-base-300 bg-base-200 p-4">
      <ptah-section-header
        heading="Your own knowledge"
        size="group"
        description="Turn on a knowledge base and Ptah adds matching passages from your documents and code to the prompt, with the file each one came from."
      />

      @if (state.error(); as message) {
        <ptah-alert class="mt-3 block" tone="error" live="assertive">
          <span data-testid="knowledge-selector-error">{{ message }}</span>
        </ptah-alert>
      }

      @if (!hasWorkspace()) {
        <p class="mt-3 text-sm text-base-content-muted" data-testid="knowledge-needs-workspace">
          Open a folder first. A knowledge base is turned on per project, so
          Ptah needs to know which project you mean.
        </p>
      } @else if (state.bases().length === 0) {
        <p class="mt-3 text-sm text-base-content-muted" data-testid="knowledge-no-bases">
          No knowledge base yet. Prepare your documents and local repositories in
          the Memory tab, then come back to turn one on.
        </p>
      } @else {
        <div class="mt-3 space-y-3">
          <label class="flex flex-col gap-1 text-sm">
            <span class="text-base-content-muted">Knowledge base</span>
            <select
              ptahSelect
              size="sm"
              class="w-full max-w-sm"
              name="knowledgeBase"
              [value]="chosenBaseId()"
              (change)="onBaseChange($event)"
              data-testid="knowledge-base-select"
            >
              @for (base of state.bases(); track base.id) {
                <option [value]="base.id">{{ base.name }}</option>
              }
            </select>
          </label>

          @if (isOn()) {
            <p class="text-sm text-state-done" data-testid="knowledge-on">
              On for this project. Ptah may answer from it and will name the
              document or file each time.
            </p>
            <button
              type="button"
              ptahButton
              variant="ghost"
              size="sm"
              tone="danger"
              data-testid="knowledge-turn-off"
              (click)="turnOff()"
            >
              Turn off for this project
            </button>
          } @else {
            <p class="max-w-prose text-sm text-base-content-muted" data-testid="knowledge-disclosure">
              {{ disclosure }}
            </p>
            <label class="flex items-start gap-2 text-sm">
              <input
                ptahCheckbox
                type="checkbox"
                class="mt-0.5"
                [checked]="acknowledged()"
                (change)="acknowledged.set(isChecked($event))"
                data-testid="knowledge-acknowledge"
              />
              <span>I understand that matching passages are sent to my chat model.</span>
            </label>
            <button
              type="button"
              ptahButton
              variant="primary"
              size="sm"
              [disabled]="!acknowledged() || chosenBaseId() === null"
              data-testid="knowledge-turn-on"
              (click)="turnOn()"
            >
              Turn on for this project
            </button>
          }

          <!-- The decision state. Without it the gate stays at its narrowest. -->
          <div class="border-t border-base-300 pt-3">
            <label class="flex flex-col gap-1 text-sm">
              <span class="text-base-content-muted">
                How far are your technical decisions?
              </span>
              <select
                ptahSelect
                size="sm"
                class="w-full max-w-sm"
                name="decisionBranch"
                [value]="state.decisionBranch() ?? ''"
                (change)="onDecisionChange($event)"
                data-testid="knowledge-decision-select"
              >
                <option value="" disabled>Not set</option>
                @for (choice of decisionChoices; track choice.id) {
                  <option [value]="choice.id">{{ choice.label }}</option>
                }
              </select>
            </label>
            <p class="mt-1 max-w-prose text-xs text-base-content-muted" data-testid="knowledge-decision-detail">
              {{ decisionDetail() }}
            </p>
          </div>
        </div>
      }

      <p class="mt-3 text-sm">
        <a
          class="link link-hover"
          routerLink="/thoth/memory"
          data-testid="knowledge-open-library"
          >Add or review documents in the Knowledge library</a
        >
      </p>
    </section>
  `,
})
export class KnowledgeBaseSelectorComponent implements OnInit {
  protected readonly state = inject(KnowledgeStateService);
  protected readonly disclosure = KNOWLEDGE_DISCLOSURE_SENTENCE;
  protected readonly decisionChoices = DECISION_CHOICES;

  /** Whether the user ticked the U8 acknowledgement in this view. */
  protected readonly acknowledged = signal(false);

  /** The base the select shows; `null` before the list arrives. */
  private readonly picked = signal<string | null>(null);

  protected readonly hasWorkspace = computed(() => this.state.hasWorkspace());

  protected readonly chosenBaseId = computed(
    () => this.picked() ?? this.state.boundBaseId() ?? this.firstBaseId(),
  );

  protected readonly isOn = computed(
    () =>
      this.state.bindingEnabled() &&
      this.state.boundBaseId() === this.chosenBaseId(),
  );

  protected readonly decisionDetail = computed(() => {
    const current = this.state.decisionBranch();
    if (current === null) {
      // "Not set" is its own state: the narrowest guidance, but not a choice.
      return 'Not set, so Ptah releases only guidance that holds whatever you choose.';
    }
    return (
      DECISION_CHOICES.find((choice) => choice.id === current)?.detail ?? ''
    );
  });

  public ngOnInit(): void {
    void this.state.refreshBases();
    void this.state.refreshBinding();
  }

  protected isChecked(event: Event): boolean {
    return (event.target as HTMLInputElement).checked;
  }

  protected onBaseChange(event: Event): void {
    this.picked.set((event.target as HTMLSelectElement).value);
    // A different base is a different decision to agree to.
    this.acknowledged.set(false);
  }

  protected onDecisionChange(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    const baseId = this.chosenBaseId();
    if (value === '' || baseId === null) return;
    void this.state.setDecisionBranch(
      baseId,
      value as KnowledgeReleaseBranchWire,
    );
  }

  protected turnOn(): void {
    const baseId = this.chosenBaseId();
    if (baseId === null || !this.acknowledged()) return;
    void this.state.setBinding(baseId, true, true);
  }

  protected turnOff(): void {
    const baseId = this.chosenBaseId();
    if (baseId === null) return;
    this.acknowledged.set(false);
    void this.state.setBinding(baseId, false);
  }

  private firstBaseId(): string | null {
    const bases = this.state.bases();
    return bases.length > 0 ? bases[0].id : null;
  }
}
