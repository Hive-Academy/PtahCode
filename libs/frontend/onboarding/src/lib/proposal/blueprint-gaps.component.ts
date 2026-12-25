import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  input,
  model,
  output,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LucideAngularModule, Plus, X } from 'lucide-angular';
import type { Blueprint } from '@ptah-extension/shared';
import {
  PtahAlertComponent,
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahFieldComponent,
  PtahInputDirective,
  PtahToggleDirective,
} from '@ptah-extension/ui';
import {
  ANSWER_MAX_CHARS,
  ITEM_MAX_CHARS,
  LIST_MAX_ITEMS,
  NAME_MAX_CHARS,
  genericGaps,
  listItemSource,
  optionalFeatures,
  validateDraft,
  type BlueprintDraft,
  type ListItem,
} from './blueprint-flow.model';

const SOURCE_BADGES = {
  blueprint: null,
  edited: { label: 'You edited', tone: 'accent' },
  added: { label: 'You added', tone: 'accent' },
} as const;

/**
 * The fill-in-the-gaps step: only the questions the blueprint cannot answer
 * for the user. The project name is required. Every other answer is optional,
 * and an unanswered one stays visibly Unknown: nothing is filled in silently.
 * The prefilled groups carry one "From blueprint" label; a value keeps its own
 * label only when it came from the user.
 */
@Component({
  selector: 'ptah-blueprint-gaps',
  standalone: true,
  imports: [
    FormsModule,
    LucideAngularModule,
    PtahAlertComponent,
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahFieldComponent,
    PtahInputDirective,
    PtahToggleDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form
      class="mx-auto max-w-[760px] space-y-[var(--np-space-section)] p-[var(--ptah-page-gutter)]"
      aria-labelledby="blueprint-gaps-title"
      data-testid="blueprint-gaps"
      [attr.aria-busy]="starting()"
      novalidate
      (ngSubmit)="submit()"
    >
      <header class="space-y-[var(--np-space-group)]">
        <span ptahBadge tone="neutral" appearance="outline">{{
          blueprint().provenance.sourceLabel
        }}</span>
        <h1 id="blueprint-gaps-title" class="np-title" tabindex="-1">
          Fill in the gaps
        </h1>
        <p class="np-body np-measure text-base-content-muted">
          The blueprint already answers most questions. These are the ones it
          cannot answer for you. Only the project name is required. An answer
          you leave empty stays <strong>Unknown</strong>. Ptah does not guess it
          and does not fill it in silently.
        </p>
      </header>

      <section
        class="space-y-[var(--np-space-item)] rounded-[22px] border border-base-300 p-[var(--np-card-pad)]"
        data-glass-surface="content"
        aria-label="Your answers"
      >
        <ptah-field
          label="Project name"
          appearance="stacked"
          [required]="true"
          [hint]="gapWhy('name')"
          [error]="errors().name"
          errorRole="alert"
        >
          <input
            ptahInput
            size="md"
            class="w-full"
            name="project-name"
            data-testid="gap-name"
            [attr.maxlength]="nameMax"
            [readOnly]="starting()"
            [ngModel]="draft().name"
            (ngModelChange)="setName($event)"
          />
        </ptah-field>

        @for (gap of gaps(); track gap.id) {
          @if (gap.kind === 'list') {
            <fieldset
              class="m-0 min-w-0 border-0 p-0"
              [attr.data-testid]="'gap-' + gap.id"
            >
              <legend
                class="mb-1 flex flex-wrap items-center gap-2 p-0 np-item-title"
              >
                {{ gap.label }}
                @if (listOf(gap.id).length === 0) {
                  <span ptahBadge tone="warn" size="xs">Unknown</span>
                } @else {
                  <span
                    ptahBadge
                    tone="neutral"
                    appearance="outline"
                    size="xs"
                    >{{ blueprint().provenance.sourceLabel }}</span
                  >
                }
              </legend>
              <p class="m-0 mb-2 np-body text-base-content-muted">
                {{ gap.why }}
              </p>
              <ul class="m-0 list-none space-y-2 p-0">
                @for (
                  item of listOf(gap.id);
                  track item.id;
                  let index = $index
                ) {
                  <li class="flex flex-wrap items-center gap-2">
                    <input
                      ptahInput
                      size="md"
                      class="min-w-[180px] grow"
                      [attr.name]="gap.id + '-' + item.id"
                      [attr.data-item-id]="item.id"
                      [attr.aria-label]="gap.label + ' ' + (index + 1)"
                      [attr.maxlength]="itemMax"
                      [ngModelOptions]="{ standalone: true }"
                      [readOnly]="starting()"
                      [ngModel]="item.text"
                      (ngModelChange)="setItem(gap.id, item.id, $event)"
                    />
                    @if (badgeOf(item); as badge) {
                      <span ptahBadge size="xs" [tone]="badge.tone">{{
                        badge.label
                      }}</span>
                    }
                    <button
                      ptahButton
                      variant="ghost"
                      size="xs"
                      type="button"
                      [attr.aria-label]="
                        'Remove ' +
                        (item.text.trim() || gap.label + ' ' + (index + 1))
                      "
                      [disabled]="starting()"
                      (click)="removeItem(gap.id, item.id)"
                    >
                      <lucide-angular
                        [img]="icons.remove"
                        class="size-3.5"
                        aria-hidden="true"
                      />
                    </button>
                  </li>
                }
              </ul>
              <button
                ptahButton
                size="sm"
                type="button"
                class="mt-2"
                [disabled]="starting() || listOf(gap.id).length >= listMax"
                [attr.data-testid]="'add-' + gap.id"
                (click)="addItem(gap.id)"
              >
                <lucide-angular
                  [img]="icons.add"
                  class="size-4"
                  aria-hidden="true"
                />
                Add to {{ gap.label.toLowerCase() }}
              </button>
            </fieldset>
          } @else {
            <ptah-field
              [label]="gap.label"
              appearance="stacked"
              [hint]="gap.why"
            >
              <input
                ptahInput
                size="md"
                class="w-full"
                [attr.name]="'gap-' + gap.id"
                [attr.data-testid]="'gap-' + gap.id"
                [attr.maxlength]="answerMax"
                [ngModelOptions]="{ standalone: true }"
                [readOnly]="starting()"
                [ngModel]="draft().texts[gap.id] ?? ''"
                (ngModelChange)="setText(gap.id, $event)"
              />
            </ptah-field>
            @if (!(draft().texts[gap.id] ?? '').trim()) {
              <p class="-mt-2 np-meta" [attr.data-testid]="'unknown-' + gap.id">
                <span ptahBadge tone="warn" size="xs">Unknown</span>
                stays open until you answer.
              </p>
            }
          }
        }

        @if (hasDeadline()) {
          <fieldset class="m-0 min-w-0 border-0 p-0" data-testid="gap-deadline">
            <legend class="mb-1 p-0 np-item-title">Deadline (optional)</legend>
            <p class="m-0 mb-2 np-body text-base-content-muted">
              How many weeks you can give to the first version. It is checked
              against the roadmap, whose weeks are estimates.
            </p>
            <div class="flex flex-wrap items-end gap-3">
              <ptah-field
                class="w-40"
                label="Weeks"
                appearance="stacked"
                [error]="errors().deadline"
                errorRole="alert"
              >
                <input
                  ptahInput
                  size="md"
                  class="w-full"
                  name="deadline-weeks"
                  inputmode="numeric"
                  maxlength="3"
                  data-testid="deadline-weeks"
                  [readOnly]="starting()"
                  [ngModel]="draft().deadlineWeeks"
                  (ngModelChange)="setWeeks($event)"
                />
              </ptah-field>
              <label class="flex min-h-[24px] items-center gap-2 np-body">
                <input
                  #deadlineUnknown
                  [disabled]="starting()"
                  type="checkbox"
                  ptahToggle
                  data-testid="deadline-unknown"
                  [checked]="draft().deadlineUnknown"
                  (change)="setDeadlineUnknown(deadlineUnknown.checked)"
                />
                I don't know yet
              </label>
            </div>
          </fieldset>
        }
      </section>

      @if (features().length > 0) {
        <section
          class="space-y-[var(--np-space-group)] rounded-[22px] border border-base-300 p-[var(--np-card-pad)]"
          data-glass-surface="content"
          aria-labelledby="gaps-features-title"
        >
          <h2 id="gaps-features-title" class="m-0 np-section">
            Features in or out
          </h2>
          <p class="m-0 np-body np-measure text-base-content-muted">
            Every optional feature starts off. The smaller first version is the
            recommendation. Each feature you turn on adds a part to the map and
            weeks to the roadmap.
          </p>
          @for (feature of features(); track feature.id) {
            <label class="flex cursor-pointer items-start gap-3 np-body">
              <input
                #featureToggle
                [disabled]="starting()"
                type="checkbox"
                ptahToggle
                [attr.data-testid]="'gap-feature-' + feature.id"
                [checked]="draft().features[feature.id] === true"
                (change)="setFeature(feature.id, featureToggle.checked)"
              />
              <span>
                <span class="font-semibold">{{ feature.label }}</span>
                <span class="ml-1 text-base-content-muted">{{
                  draft().features[feature.id] === true ? '(on)' : '(off)'
                }}</span>
                <span class="block text-base-content-muted">{{
                  feature.summary
                }}</span>
              </span>
            </label>
          }
        </section>
      }

      @if (error(); as message) {
        <ptah-alert tone="error" live="assertive" data-testid="gaps-error">{{
          message
        }}</ptah-alert>
      }

      <div class="flex flex-wrap items-center gap-2">
        <button
          ptahButton
          variant="primary"
          type="submit"
          data-testid="create-project"
          [busy]="starting()"
          [disabled]="starting() || blocked()"
        >
          {{ starting() ? 'Creating…' : 'Create project' }}
        </button>
        <button
          ptahButton
          variant="ghost"
          type="button"
          data-testid="gaps-back"
          [disabled]="starting()"
          (click)="back.emit()"
        >
          Back to the preview
        </button>
      </div>
    </form>
  `,
})
export class BlueprintGapsComponent {
  protected readonly icons = { add: Plus, remove: X };
  protected readonly nameMax = NAME_MAX_CHARS;
  protected readonly itemMax = ITEM_MAX_CHARS;
  protected readonly answerMax = ANSWER_MAX_CHARS;
  protected readonly listMax = LIST_MAX_ITEMS;

  readonly blueprint = input.required<Blueprint>();
  readonly draft = model.required<BlueprintDraft>();
  readonly starting = input(false);
  /** True while the folder check blocks the start. */
  readonly blocked = input(false);
  readonly error = input<string | null>(null);
  readonly create = output<void>();
  readonly back = output<void>();

  private readonly submitted = signal(false);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  protected readonly gaps = computed(() => genericGaps(this.blueprint()));
  protected readonly features = computed(() =>
    optionalFeatures(this.blueprint()),
  );
  protected readonly hasDeadline = computed(() =>
    this.blueprint().gaps.some((gap) => gap.id === 'deadline'),
  );
  /** The name error shows after the first try to create; the deadline error shows at once. */
  protected readonly errors = computed(() => {
    const errors = validateDraft(this.draft());
    return {
      name: this.submitted() ? errors.name : null,
      deadline: errors.deadline,
    };
  });

  protected gapWhy(id: string): string | null {
    return this.blueprint().gaps.find((gap) => gap.id === id)?.why ?? null;
  }

  protected listOf(gapId: string): ListItem[] {
    return this.draft().lists[gapId] ?? [];
  }

  protected badgeOf(item: ListItem) {
    return SOURCE_BADGES[listItemSource(item)];
  }

  protected setName(name: string): void {
    this.draft.update((draft) => ({ ...draft, name }));
  }

  protected setText(id: string, value: string): void {
    this.draft.update((draft) => ({
      ...draft,
      texts: { ...draft.texts, [id]: value },
    }));
  }

  protected setItem(gapId: string, itemId: string, text: string): void {
    this.updateList(gapId, (items) =>
      items.map((item) => (item.id === itemId ? { ...item, text } : item)),
    );
  }

  /**
   * The removed row held the focused button. Focus goes to the entry that
   * takes its place, else the one before it, else the Add button.
   */
  protected removeItem(gapId: string, itemId: string): void {
    const items = this.listOf(gapId);
    const at = items.findIndex((item) => item.id === itemId);
    const neighbour = items[at + 1] ?? items[at - 1];
    this.updateList(gapId, (list) => list.filter((item) => item.id !== itemId));
    afterNextRender(
      {
        write: () => {
          const fieldset = this.host.nativeElement.querySelector<HTMLElement>(
            `[data-testid="gap-${gapId}"]`,
          );
          const target = neighbour
            ? Array.from(
                fieldset?.querySelectorAll<HTMLElement>(
                  'input[data-item-id]',
                ) ?? [],
              ).find((input) => input.dataset['itemId'] === neighbour.id)
            : fieldset?.querySelector<HTMLElement>(
                `[data-testid="add-${gapId}"]`,
              );
          target?.focus();
        },
      },
      { injector: this.injector },
    );
  }

  protected addItem(gapId: string): void {
    this.updateList(gapId, (items) => {
      const used = new Set(items.map((item) => item.id));
      let n = items.length + 1;
      while (used.has(`${gapId}-${n}`)) n += 1;
      return [...items, { id: `${gapId}-${n}`, text: '', origin: null }];
    });
  }

  private updateList(
    gapId: string,
    change: (items: ListItem[]) => ListItem[],
  ): void {
    this.draft.update((draft) => ({
      ...draft,
      lists: { ...draft.lists, [gapId]: change(draft.lists[gapId] ?? []) },
    }));
  }

  protected setFeature(id: string, on: boolean): void {
    this.draft.update((draft) => ({
      ...draft,
      features: { ...draft.features, [id]: on },
    }));
  }

  /** Typing a number turns "I don't know yet" off; ticking it clears the number. */
  protected setWeeks(value: string): void {
    this.draft.update((draft) => ({
      ...draft,
      deadlineWeeks: value,
      deadlineUnknown: value.trim() === '',
    }));
  }

  protected setDeadlineUnknown(unknown: boolean): void {
    this.draft.update((draft) => ({
      ...draft,
      deadlineUnknown: unknown,
      deadlineWeeks: unknown ? '' : draft.deadlineWeeks,
    }));
  }

  protected submit(): void {
    this.submitted.set(true);
    const errors = validateDraft(this.draft());
    if (errors.name !== null || errors.deadline !== null) return;
    this.create.emit();
  }
}
