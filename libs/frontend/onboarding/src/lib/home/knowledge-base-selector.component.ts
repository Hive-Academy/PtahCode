import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  linkedSignal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { KnowledgeStateService } from '@ptah-extension/memory-curator-ui/services';
import type { KnowledgeReleaseBranchWire } from '@ptah-extension/shared';
import {
  PtahAlertComponent,
  PtahButtonDirective,
  PtahCheckboxDirective,
  PtahInputDirective,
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
 * What each decision area is called, and what to call the thing it settles on.
 *
 * The ids come from `KNOWLEDGE_DECISION_AREAS`; the labels live here because
 * they are UI copy, not a contract. A missing id falls back to the raw area
 * name rather than hiding the row: an area the gate asks about that the user
 * cannot set would be the worse failure.
 */
const AREA_LABELS: Readonly<
  Record<string, { readonly label: string; readonly placeholder: string }>
> = {
  'tenancy-model': {
    label: 'Tenancy model',
    placeholder: 'e.g. schema per tenant',
  },
  authentication: { label: 'Authentication', placeholder: 'e.g. Auth0' },
  'billing-model': { label: 'Billing', placeholder: 'e.g. Stripe' },
};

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
    PtahInputDirective,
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
        <p
          class="mt-3 text-sm text-base-content-muted"
          data-testid="knowledge-needs-workspace"
        >
          Open a folder first. A knowledge base is turned on per project, so
          Ptah needs to know which project you mean.
        </p>
      } @else if (state.bases().length === 0) {
        <p
          class="mt-3 text-sm text-base-content-muted"
          data-testid="knowledge-no-bases"
        >
          No knowledge base yet. Prepare your documents and local repositories
          in the Knowledge tab, then come back to turn one on.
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
            <p
              class="max-w-prose text-sm text-base-content-muted"
              data-testid="knowledge-disclosure"
            >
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
              <span
                >I understand that matching passages are sent to my chat
                model.</span
              >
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

          <!--
            The decision state, one row per area. Per AREA and not per project
            because "we picked Postgres for storage" says nothing about
            authentication, and the gate is asked per area.
          -->
          <div class="border-t border-base-300 pt-3">
            <p class="text-sm text-base-content-muted">
              How far are your technical decisions?
            </p>
            <ul
              class="mt-2 flex flex-col gap-3"
              data-testid="knowledge-decision-areas"
            >
              @for (area of areaRows(); track area.id) {
                <li class="flex flex-col gap-1 text-sm">
                  <span class="font-medium">{{ area.label }}</span>
                  <!--
                    selected per option, not a value binding on the select:
                    Angular applies a value binding BEFORE the control flow
                    renders the options, so the select would fall back to the
                    first option and show "Not set" for an area the user had
                    already set. Caught by the Electron visual check.
                  -->
                  <select
                    ptahSelect
                    size="sm"
                    class="w-full max-w-sm"
                    [name]="'decision-' + area.id"
                    (change)="onAreaBranchChange(area.id, $event)"
                    [attr.data-testid]="'knowledge-decision-select-' + area.id"
                  >
                    <option value="" [selected]="area.branch === null">
                      Not set
                    </option>
                    @for (choice of decisionChoices; track choice.id) {
                      <option
                        [value]="choice.id"
                        [selected]="choice.id === area.branch"
                      >
                        {{ choice.label }}
                      </option>
                    }
                  </select>
                  @if (area.needsName) {
                    <input
                      ptahInput
                      type="text"
                      class="w-full max-w-sm"
                      [name]="'decision-name-' + area.id"
                      [placeholder]="area.namePlaceholder"
                      [value]="area.name"
                      (change)="onAreaNameChange(area.id, $event)"
                      [attr.data-testid]="'knowledge-decision-name-' + area.id"
                    />
                  }
                  <span
                    class="max-w-prose text-xs text-base-content-muted"
                    [attr.data-testid]="'knowledge-decision-detail-' + area.id"
                    >{{ area.detail }}</span
                  >
                </li>
              }
            </ul>
          </div>
        </div>
      }

      <p class="mt-3 text-sm">
        <a
          class="link link-hover"
          routerLink="/thoth/knowledge/library"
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

  /**
   * Whether the user ticked the U8 acknowledgement in this view. It is given
   * for one project, so switching the project takes it back.
   */
  protected readonly acknowledged = linkedSignal<string | null, boolean>({
    source: this.state.workspaceRoot,
    computation: () => false,
  });

  /** The base the user picked for this project, or `null` for no pick yet. */
  private readonly picked = linkedSignal<string | null, string | null>({
    source: this.state.workspaceRoot,
    computation: () => null,
  });

  protected readonly hasWorkspace = computed(() => this.state.hasWorkspace());

  protected readonly chosenBaseId = computed(
    () => this.picked() ?? this.state.boundBaseId() ?? this.firstBaseId(),
  );

  protected readonly isOn = computed(
    () =>
      this.state.bindingEnabled() &&
      this.state.boundBaseId() === this.chosenBaseId(),
  );

  /**
   * One row per decision area, with whatever the user has set for it.
   *
   * `branch: null` is "not set", which is NOT `open`: cleared falls back to
   * the workspace decision record, and `open` is the user saying the question
   * is still open. The gate releases the same bindings either way, and the
   * search reports a different provenance for each.
   */
  protected readonly areaRows = computed(() =>
    this.state.decisionAreas().map((id) => {
      const state = this.state.decisionStateFor(id);
      const branch = state?.branch ?? null;
      const copy = AREA_LABELS[id];
      return {
        id,
        label: copy?.label ?? id,
        namePlaceholder: copy?.placeholder ?? '',
        branch,
        // The class on `class-accepted`, the product on `product-accepted`.
        // One field, because exactly one of them is ever in play.
        name: state?.className ?? state?.choice ?? '',
        needsName: branch === 'class-accepted' || branch === 'product-accepted',
        detail: detailFor(branch),
      };
    }),
  );

  public ngOnInit(): void {
    // The state service reloads the last two itself when the project changes.
    void this.state.refreshBases();
    void this.state.refreshBinding();
    void this.state.refreshDecisionStates();
  }

  protected isChecked(event: Event): boolean {
    return (event.target as HTMLInputElement).checked;
  }

  protected onBaseChange(event: Event): void {
    this.picked.set((event.target as HTMLSelectElement).value);
    // A different base is a different decision to agree to.
    this.acknowledged.set(false);
  }

  protected onAreaBranchChange(area: string, event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    if (value === '') {
      // Back to "not set", which hands the area to the decision record again.
      void this.state.setDecisionState({ area, branch: null });
      return;
    }
    const branch = value as KnowledgeReleaseBranchWire;
    // The name the user already typed is carried across a branch change, so
    // switching between "approach" and "product" does not silently lose it.
    // The store drops whichever field the new branch cannot use.
    const name = this.nameFor(area);
    void this.state.setDecisionState({
      area,
      branch,
      ...(branch === 'product-accepted' ? { choice: name } : {}),
      ...(branch === 'class-accepted' ? { className: name } : {}),
    });
  }

  protected onAreaNameChange(area: string, event: Event): void {
    const name = (event.target as HTMLInputElement).value;
    const branch = this.state.decisionStateFor(area)?.branch ?? null;
    // Nothing to attach a name to yet. Saving one against "not set" would
    // write a row the gate reads as a decision the user has not made.
    if (branch === null) return;
    void this.state.setDecisionState({
      area,
      branch,
      ...(branch === 'product-accepted' ? { choice: name } : {}),
      ...(branch === 'class-accepted' ? { className: name } : {}),
    });
  }

  private nameFor(area: string): string {
    const state = this.state.decisionStateFor(area);
    return state?.className ?? state?.choice ?? '';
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

/** The sentence under one area's select, including the "not set" case. */
function detailFor(branch: KnowledgeReleaseBranchWire | null): string {
  if (branch === null) {
    // "Not set" is its own state: the narrowest guidance, but not a choice.
    return 'Not set, so Ptah releases only guidance that holds whatever you choose.';
  }
  return DECISION_CHOICES.find((choice) => choice.id === branch)?.detail ?? '';
}
