import { NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  computed,
  inject,
  input,
  model,
  output,
  signal,
} from '@angular/core';
import { AlertTriangle, ArrowRight, LucideAngularModule } from 'lucide-angular';
import type { Blueprint } from '@ptah-extension/shared';
import {
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahToggleDirective,
} from '@ptah-extension/ui';
import { BlueprintSectionComponent } from './blueprint-section.component';
import {
  PART_CLASS_LABELS,
  PART_CLASS_MEANINGS,
  addedWeeks,
  costlyDecisions,
  costlyReason,
  countParts,
  optionalFeatures,
  optionalPartIds,
  type BlueprintDraft,
} from './blueprint-flow.model';

const SECTIONS = [
  { id: 'for-whom', label: 'Who it is for' },
  { id: 'get', label: 'What you get' },
  { id: 'map', label: 'System map' },
  { id: 'decisions', label: 'Decisions' },
  { id: 'features', label: 'Optional features' },
  { id: 'scope', label: 'First version' },
  { id: 'roadmap', label: 'Roadmap' },
  { id: 'words', label: 'Plain words' },
] as const;

const CLASS_ORDER = ['build', 'adopt', 'outside'] as const;

/**
 * The blueprint as a dashboard preview: a strip of key numbers, then one
 * collapsible section for each part of the plan. Every section carries the
 * one "From blueprint" label, every cost figure says it is an estimate, and
 * costly decisions are marked in words. Optional features are off until the
 * user turns them on.
 */
@Component({
  selector: 'ptah-blueprint-preview',
  standalone: true,
  imports: [
    NgTemplateOutlet,
    LucideAngularModule,
    BlueprintSectionComponent,
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahToggleDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ng-template #estimate>
      <span ptahBadge size="xs" tone="warn" appearance="outline">{{
        estimateLabel()
      }}</span>
    </ng-template>
    <section
      class="mx-auto max-w-[1120px] space-y-[var(--np-space-section)] p-[var(--ptah-page-gutter)]"
      aria-labelledby="blueprint-preview-title"
      data-testid="blueprint-preview"
    >
      <header class="space-y-[var(--np-space-group)]">
        <div class="flex flex-wrap items-center gap-2">
          @if (isDraft()) {
            <span ptahBadge tone="warn" data-testid="draft-badge">Draft</span>
          }
          <span ptahBadge tone="neutral" appearance="outline">{{
            blueprint().provenance.sourceLabel
          }}</span>
        </div>
        <h1 id="blueprint-preview-title" class="np-title" tabindex="-1">
          {{ blueprint().title }}
        </h1>
        <p class="np-body np-measure">{{ blueprint().summary }}</p>
        <p
          class="np-meta np-measure text-base-content-muted"
          data-testid="estimate-note"
        >
          {{ blueprint().provenance.estimateNote }}
          {{ blueprint().provenance.note }}
        </p>
      </header>

      <div class="flex flex-wrap items-center gap-2">
        <button
          ptahButton
          variant="primary"
          type="button"
          data-testid="use-blueprint"
          (click)="use.emit()"
        >
          Use this blueprint
          <lucide-angular
            [img]="icons.next"
            class="size-4"
            aria-hidden="true"
          />
        </button>
        <button
          ptahButton
          variant="ghost"
          type="button"
          data-testid="preview-back"
          (click)="back.emit()"
        >
          Back
        </button>
      </div>

      <ul
        class="m-0 grid list-none gap-[var(--np-space-item)] p-0 sm:grid-cols-2 lg:grid-cols-4"
        aria-label="Key numbers"
        data-testid="key-numbers"
      >
        <li
          class="rounded-[14px] border border-base-300 p-[var(--np-card-pad)]"
          data-glass-surface="tile"
        >
          <p class="m-0 np-meta text-base-content-muted">
            Parts in the first version
          </p>
          <p class="m-0 np-item-title" data-testid="part-total">
            {{ counts().total }}
          </p>
          <p class="m-0 np-meta text-base-content-muted">
            {{ counts().build }} built for you, {{ counts().adopt }} ready-made,
            {{ counts().outside }} outside
          </p>
        </li>
        <li
          class="rounded-[14px] border border-base-300 p-[var(--np-card-pad)]"
          data-glass-surface="tile"
        >
          <p class="m-0 np-meta text-base-content-muted">Costly decisions</p>
          <p class="m-0 np-number" data-testid="costly-total">
            {{ costly().length }}
          </p>
          <p class="m-0 np-meta text-base-content-muted">
            Hard to change later. You decide each one.
          </p>
        </li>
        <li
          class="rounded-[14px] border border-base-300 p-[var(--np-card-pad)]"
          data-glass-surface="tile"
        >
          <p class="m-0 np-meta text-base-content-muted">
            Optional features on
          </p>
          <p class="m-0 np-item-title">
            {{ featuresOn() }} of {{ optional().length }}
          </p>
          <p class="m-0 np-meta text-base-content-muted">
            All start off. The smaller first version is the recommendation.
          </p>
        </li>
        <li
          class="rounded-[14px] border border-base-300 p-[var(--np-card-pad)]"
          data-glass-surface="tile"
        >
          <p class="m-0 np-meta text-base-content-muted">Roadmap phases</p>
          <p class="m-0 np-item-title">
            {{ blueprint().roadmap.length }}
          </p>
          <p class="m-0 np-meta text-base-content-muted">
            @if (weeksFromFeatures() > 0) {
              Your features add about {{ weeksFromFeatures() }} weeks
              <ng-container *ngTemplateOutlet="estimate" />
            } @else {
              Weeks are shown for each phase
              <ng-container *ngTemplateOutlet="estimate" />
            }
          </p>
        </li>
      </ul>

      <nav aria-label="On this page" class="flex flex-wrap items-center gap-2">
        @for (section of sections; track section.id) {
          <button ptahButton size="sm" type="button" (click)="goTo(section.id)">
            {{ section.label }}
          </button>
        }
        <button
          ptahButton
          size="sm"
          variant="ghost"
          type="button"
          data-testid="toggle-all"
          (click)="toggleAll()"
        >
          {{ allOpen() ? 'Collapse all' : 'Expand all' }}
        </button>
      </nav>

      <ptah-blueprint-section
        sectionId="for-whom"
        heading="Who it is for"
        [source]="source()"
        [open]="isOpen('for-whom')"
        (openChange)="setOpen('for-whom', $event)"
      >
        <div class="grid gap-[var(--np-space-item)] md:grid-cols-2">
          <div>
            <h3 class="np-item-title">Use it when</h3>
            <ul class="m-0 list-disc space-y-1 pl-5 np-body">
              @for (item of blueprint().forWhom; track item) {
                <li>{{ item }}</li>
              }
            </ul>
          </div>
          <div>
            <h3 class="np-item-title">Do not use it when</h3>
            <ul class="m-0 list-disc space-y-1 pl-5 np-body">
              @for (item of blueprint().notFor; track item.when) {
                <li>
                  {{ item.when }}
                  <span class="text-base-content-muted"
                    >Instead: {{ item.instead }}</span
                  >
                </li>
              }
            </ul>
          </div>
        </div>
      </ptah-blueprint-section>

      <ptah-blueprint-section
        sectionId="get"
        heading="What you get"
        lead="The groups of people who use the product, and what each one does."
        [source]="source()"
        [open]="isOpen('get')"
        (openChange)="setOpen('get', $event)"
      >
        <div class="grid gap-[var(--np-space-item)] md:grid-cols-3">
          @for (group of blueprint().groups; track group.id) {
            <article>
              <h3 class="m-0 np-item-title">{{ group.label }}</h3>
              <p class="mb-2 mt-0 np-body text-base-content-muted">
                {{ group.description }}
              </p>
              @for (journey of group.journeys; track journey.id) {
                <h4 class="m-0 mt-[var(--np-space-group)] np-item-title">
                  {{ journey.title }}
                </h4>
                <ol class="mb-2 mt-1 list-decimal space-y-0.5 pl-5 np-body">
                  @for (step of journey.steps; track step) {
                    <li>{{ step }}</li>
                  }
                </ol>
              }
            </article>
          }
        </div>
      </ptah-blueprint-section>

      <ptah-blueprint-section
        sectionId="map"
        heading="System map"
        lead="The parts of the product, in three zones. The border shape and the label say who builds each part."
        [source]="source()"
        [open]="isOpen('map')"
        (openChange)="setOpen('map', $event)"
      >
        <div class="grid gap-[var(--np-space-item)] lg:grid-cols-3">
          @for (zone of zones(); track zone.cls) {
            <div [attr.data-testid]="'zone-' + zone.cls">
              <h3 class="m-0 np-item-title">
                {{ zone.label }}: {{ zone.parts.length }}
              </h3>
              <p class="mb-2 mt-0 np-meta text-base-content-muted">
                {{ zone.meaning }}
              </p>
              <ul class="m-0 list-none space-y-2 p-0">
                @for (part of zone.parts; track part.id) {
                  <li
                    class="flex items-start gap-2 rounded-lg p-2 np-body"
                    [class.border-2]="
                      partShape(zone.cls, part.optionalOff) !== 'adopt'
                    "
                    [class.border-4]="
                      partShape(zone.cls, part.optionalOff) === 'adopt'
                    "
                    [class.border-solid]="
                      partShape(zone.cls, part.optionalOff) === 'build'
                    "
                    [class.border-primary]="
                      partShape(zone.cls, part.optionalOff) === 'build'
                    "
                    [class.border-double]="
                      partShape(zone.cls, part.optionalOff) === 'adopt'
                    "
                    [class.border-info]="
                      partShape(zone.cls, part.optionalOff) === 'adopt'
                    "
                    [class.border-dashed]="
                      partShape(zone.cls, part.optionalOff) === 'outside'
                    "
                    [class.border-dotted]="
                      partShape(zone.cls, part.optionalOff) === 'dotted'
                    "
                    [class.border-base-content]="
                      partShape(zone.cls, part.optionalOff) === 'outside' ||
                      partShape(zone.cls, part.optionalOff) === 'dotted'
                    "
                  >
                    <span
                      class="flex size-6 shrink-0 items-center justify-center rounded border border-base-300 np-meta font-semibold"
                      aria-hidden="true"
                      >{{ part.glyph }}</span
                    >
                    <span>
                      <span class="font-semibold">{{ part.name }}</span>
                      @if (part.optional) {
                        <span
                          ptahBadge
                          size="xs"
                          tone="info"
                          appearance="outline"
                          class="ml-1"
                          >Optional: {{ part.optionalOff ? 'off' : 'on' }}</span
                        >
                      }
                      <span class="block text-base-content-muted">{{
                        part.what
                      }}</span>
                    </span>
                  </li>
                }
              </ul>
            </div>
          }
        </div>
        <h3 class="np-item-title">Data and who owns it</h3>
        <ul class="m-0 list-disc space-y-0.5 pl-5 np-body">
          @for (entity of blueprint().entities; track entity.id) {
            <li>
              <span class="font-semibold">{{ entity.name }}</span
              >: owned by {{ partName(entity.ownerPartId) }}. {{ entity.note }}
            </li>
          }
        </ul>
      </ptah-blueprint-section>

      <ptah-blueprint-section
        sectionId="decisions"
        heading="Decisions"
        lead="Choices to make. A costly decision is hard or expensive to change later, so it always waits for you."
        [source]="source()"
        [open]="isOpen('decisions')"
        (openChange)="setOpen('decisions', $event)"
      >
        <ul class="m-0 list-none space-y-[var(--np-space-item)] p-0">
          @for (decision of blueprint().decisions; track decision.id) {
            <li
              class="border-t border-base-content/10 pt-[var(--np-space-item)] first:border-t-0 first:pt-0"
              [attr.data-testid]="'decision-' + decision.id"
            >
              <div class="flex flex-wrap items-center gap-2">
                <h3 class="m-0 np-item-title">
                  {{ decision.title }}
                </h3>
                @if (isCostly(decision.id)) {
                  <span ptahBadge tone="err" data-testid="costly-marker">
                    <lucide-angular
                      [img]="icons.alert"
                      class="size-3"
                      aria-hidden="true"
                    />
                    Costly
                  </span>
                }
              </div>
              <p class="mb-1 mt-1 np-body">{{ decision.simple.what }}</p>
              @if (isCostly(decision.id)) {
                <p class="m-0 np-item-title">
                  {{ reason(decision.id) }}. You decide it on the project page.
                  It is never decided for you.
                </p>
              }
              <details class="mt-2">
                <summary class="min-h-[24px] cursor-pointer np-item-title">
                  Options and costs
                </summary>
                <ul class="m-0 mt-2 list-none space-y-2 p-0">
                  @for (option of decision.options; track option.id) {
                    <li class="np-body">
                      <span class="font-semibold">{{ option.label }}</span>
                      @if (option.recommended) {
                        <span ptahBadge size="xs" tone="ok" class="ml-1"
                          >Recommended</span
                        >
                      }
                      <span class="block">{{ option.description }}</span>
                      <span class="block text-base-content-muted">
                        Cost now: {{ option.costNow }}. Cost to change later:
                        {{ option.costLater }}.
                        <ng-container *ngTemplateOutlet="estimate" />
                      </span>
                    </li>
                  }
                </ul>
              </details>
            </li>
          }
        </ul>
        <h3 class="np-item-title">Concerns that touch every part</h3>
        <ul class="m-0 list-disc space-y-0.5 pl-5 np-body">
          @for (item of blueprint().crossCutting; track item.id) {
            <li>
              <span class="font-semibold">{{ item.concern }}</span
              >: {{ item.approach }}
            </li>
          }
        </ul>
      </ptah-blueprint-section>

      <ptah-blueprint-section
        sectionId="features"
        heading="Optional features"
        lead="Extras that are not in the smaller first version. Each one adds a part to the map and weeks to the roadmap."
        [source]="source()"
        [open]="isOpen('features')"
        (openChange)="setOpen('features', $event)"
      >
        <ul class="m-0 list-none space-y-2 p-0">
          @for (feature of optional(); track feature.id) {
            <li
              class="border-t border-base-content/10 pt-[var(--np-space-group)] first:border-t-0 first:pt-0"
            >
              <label class="flex cursor-pointer items-start gap-3">
                <input
                  #featureToggle
                  type="checkbox"
                  ptahToggle
                  [checked]="draft().features[feature.id] === true"
                  [attr.data-testid]="'feature-' + feature.id"
                  (change)="setFeature(feature.id, featureToggle.checked)"
                />
                <span class="np-body">
                  <span class="font-semibold">{{ feature.label }}</span>
                  <span class="ml-1 text-base-content-muted">{{
                    draft().features[feature.id] === true ? '(on)' : '(off)'
                  }}</span>
                  <span class="block">{{ feature.summary }}</span>
                  <span class="block text-base-content-muted">
                    Adds {{ feature.partIds.length }} part{{
                      feature.partIds.length === 1 ? '' : 's'
                    }}
                    @if (feature.weeksAdded) {
                      and about {{ feature.weeksAdded }} weeks
                    }
                    .
                    <ng-container *ngTemplateOutlet="estimate" />
                  </span>
                </span>
              </label>
            </li>
          }
        </ul>
      </ptah-blueprint-section>

      <ptah-blueprint-section
        sectionId="scope"
        heading="First version and later"
        [source]="source()"
        [open]="isOpen('scope')"
        (openChange)="setOpen('scope', $event)"
      >
        <div class="grid gap-[var(--np-space-item)] md:grid-cols-2">
          <div>
            <h3 class="np-item-title">In the first version</h3>
            <ul class="m-0 list-disc space-y-0.5 pl-5 np-body">
              @for (item of blueprint().scope.v1; track item) {
                <li>{{ item }}</li>
              }
            </ul>
            <p class="mt-2 np-body text-base-content-muted">
              {{ blueprint().scope.v1Note }}
            </p>
          </div>
          <div>
            <h3 class="np-item-title">Not needed yet</h3>
            <ul class="m-0 list-disc space-y-1 pl-5 np-body">
              @for (item of blueprint().scope.notYet; track item.item) {
                <li>
                  <span class="font-semibold">{{ item.item }}</span
                  >: {{ item.reason }}
                  <span class="text-base-content-muted"
                    >Needed when: {{ item.unblocks }}</span
                  >
                </li>
              }
            </ul>
          </div>
        </div>
      </ptah-blueprint-section>

      <ptah-blueprint-section
        sectionId="roadmap"
        heading="Roadmap"
        lead="The order of the work. The weeks are not a promise."
        [source]="source()"
        [open]="isOpen('roadmap')"
        (openChange)="setOpen('roadmap', $event)"
      >
        <ol class="m-0 list-none space-y-2 p-0">
          @for (
            item of blueprint().roadmap;
            track item.id;
            let index = $index
          ) {
            <li
              class="border-t border-base-content/10 pt-[var(--np-space-group)] first:border-t-0 first:pt-0"
            >
              <p class="m-0 np-item-title">
                {{ index + 1 }}. {{ item.label }}
                <span class="font-normal text-base-content-muted"
                  >about {{ item.weeks }} weeks</span
                >
                <ng-container *ngTemplateOutlet="estimate" />
              </p>
              <p class="m-0 np-body text-base-content-muted">
                {{ item.items.join(', ') }}
              </p>
            </li>
          }
        </ol>
      </ptah-blueprint-section>

      <ptah-blueprint-section
        sectionId="words"
        heading="Plain words"
        lead="What the technical words on this page mean."
        [source]="source()"
        [open]="isOpen('words')"
        (openChange)="setOpen('words', $event)"
      >
        <dl class="m-0 grid gap-1 np-body">
          @for (term of blueprint().terms; track term.id) {
            <div>
              <dt class="inline font-semibold">{{ term.term }}</dt>
              :
              <dd class="m-0 inline">{{ term.plain }}</dd>
            </div>
          }
        </dl>
      </ptah-blueprint-section>
    </section>
  `,
})
export class BlueprintPreviewComponent {
  protected readonly icons = { alert: AlertTriangle, next: ArrowRight };
  protected readonly sections = SECTIONS;
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  readonly blueprint = input.required<Blueprint>();
  readonly draft = model.required<BlueprintDraft>();
  readonly use = output<void>();
  readonly back = output<void>();

  private readonly closed = signal<ReadonlySet<string>>(new Set());

  protected readonly isDraft = computed(
    () => this.blueprint().provenance.status === 'draft',
  );
  protected readonly estimateLabel = computed(() =>
    this.isDraft() ? 'Draft estimate' : 'Estimate',
  );
  protected readonly source = computed(
    () => this.blueprint().provenance.sourceLabel,
  );
  protected readonly optional = computed(() =>
    optionalFeatures(this.blueprint()),
  );
  protected readonly costly = computed(() => costlyDecisions(this.blueprint()));
  protected readonly counts = computed(() =>
    countParts(this.blueprint(), this.draft().features),
  );
  protected readonly featuresOn = computed(
    () =>
      this.optional().filter((f) => this.draft().features[f.id] === true)
        .length,
  );
  protected readonly weeksFromFeatures = computed(() =>
    addedWeeks(this.blueprint(), this.draft().features),
  );
  protected readonly allOpen = computed(() => this.closed().size === 0);

  /** The parts in three zones by class. A part of an optional feature that is off is shown as such. */
  protected readonly zones = computed(() => {
    const blueprint = this.blueprint();
    const optionalIds = optionalPartIds(blueprint);
    const on = new Set(
      this.optional()
        .filter((f) => this.draft().features[f.id] === true)
        .flatMap((f) => f.partIds),
    );
    return CLASS_ORDER.map((cls) => ({
      cls,
      label: PART_CLASS_LABELS[cls],
      meaning: PART_CLASS_MEANINGS[cls],
      parts: blueprint.parts
        .filter((part) => part.class === cls)
        .map((part) => ({
          id: part.id,
          name: part.name,
          glyph: part.glyph,
          what: part.simple.what,
          optional: optionalIds.has(part.id),
          optionalOff: optionalIds.has(part.id) && !on.has(part.id),
        })),
    }));
  });

  protected isOpen(id: string): boolean {
    return !this.closed().has(id);
  }

  protected setOpen(id: string, open: boolean): void {
    this.closed.update((set) => {
      const next = new Set(set);
      if (open) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  protected toggleAll(): void {
    this.closed.set(
      this.allOpen() ? new Set(SECTIONS.map((s) => s.id)) : new Set(),
    );
  }

  /** Opens a section and moves keyboard focus to its heading button. */
  protected goTo(id: string): void {
    this.setOpen(id, true);
    afterNextRender(
      {
        write: () => {
          const button = this.host.nativeElement.querySelector<HTMLElement>(
            `#bp-section-${id} button`,
          );
          button?.scrollIntoView?.({ block: 'start' });
          button?.focus();
        },
      },
      { injector: this.injector },
    );
  }

  protected setFeature(id: string, on: boolean): void {
    this.draft.update((draft) => ({
      ...draft,
      features: { ...draft.features, [id]: on },
    }));
  }

  protected isCostly(decisionId: string): boolean {
    return this.costly().some((decision) => decision.id === decisionId);
  }

  protected reason(decisionId: string): string {
    const decision = this.costly().find((item) => item.id === decisionId);
    return decision ? costlyReason(decision) : '';
  }

  protected partName(partId: string): string {
    return (
      this.blueprint().parts.find((part) => part.id === partId)?.name ?? partId
    );
  }

  /** The shape of a part's frame: solid, double or dashed. Dotted marks an optional part that is off. */
  protected partShape(
    cls: 'build' | 'adopt' | 'outside',
    optionalOff: boolean,
  ): 'build' | 'adopt' | 'outside' | 'dotted' {
    return optionalOff ? 'dotted' : cls;
  }
}
