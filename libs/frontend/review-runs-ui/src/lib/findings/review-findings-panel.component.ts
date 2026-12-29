import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import type {
  Lens,
  ReviewFinding,
  Severity,
} from '@ptah-extension/review-contracts';
import {
  PtahButtonDirective,
  PtahFieldControlDirective,
  PtahStackedBarComponent,
  PtahStatComponent,
  PtahStatePanelComponent,
  type PtahChartSegment,
} from '@ptah-extension/ui';
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Bug,
  Info,
  ListFilter,
  LucideAngularModule,
} from 'lucide-angular';
import { ReviewInkDirective } from '../review-ink.directive';
import { ReviewFindingCardComponent } from './review-finding-card.component';
import { ReviewFindingsStore } from './review-findings.store';
import {
  FINDING_SEVERITY_STYLE,
  FINDING_TRIAGE_STYLE,
} from './review-finding-style';
import {
  filterAndSortFindings,
  openTriage,
  summarizeFindings,
  toFindingViews,
  type SortField,
  type TriageState,
} from './review-finding-view';

/**
 * Findings section of a run (design-spec D, E, R1, R6, R8): the total sentence
 * as the heading, one stat tile per severity, a stacked severity bar, triage
 * counts, one filter toolbar and the finding cards.
 */
@Component({
  selector: 'ptah-review-findings-panel',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReviewFindingCardComponent,
    LucideAngularModule,
    PtahButtonDirective,
    PtahFieldControlDirective,
    PtahStackedBarComponent,
    PtahStatComponent,
    PtahStatePanelComponent,
    ReviewInkDirective,
  ],
  template: `
    <section aria-label="Findings" class="space-y-6">
      <div class="space-y-4">
        <p
          class="text-ptah-section-title font-semibold break-words"
          data-testid="review-findings-total"
        >
          {{ totalLabel() }}
        </p>
        <div
          class="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(7.5rem,100%),1fr))] [&_.stat-title]:text-[11px] [&_.stat-title]:uppercase [&_.stat-title]:tracking-wider"
          data-testid="review-findings-tiles"
        >
          <ptah-stat
            appearance="surface"
            layout="tile"
            label="Total"
            [value]="summary().total"
            [valueTone]="summary().total ? undefined : 'muted'"
            data-testid="review-findings-tile-total"
          >
            <lucide-angular
              ptahStatIcon
              [img]="BugIcon"
              class="size-4 text-base-content-muted"
              aria-hidden="true"
            />
          </ptah-stat>
          @for (tile of severityTiles(); track tile.severity) {
            <ptah-stat
              appearance="surface"
              layout="tile"
              [label]="tile.severity"
              [value]="tile.count"
              [tone]="tile.tone"
              [valueTone]="tile.count ? tile.tone : 'muted'"
              [attr.data-testid]="'review-findings-tile-' + tile.severity"
            >
              <lucide-angular
                ptahStatIcon
                [img]="tile.icon"
                class="size-4"
                [ptahReviewInk]="
                  tile.count ? tile.ink : 'text-base-content-muted'
                "
                aria-hidden="true"
              />
            </ptah-stat>
          }
        </div>
        @if (summary().total > 0) {
          <ptah-stacked-bar
            label="Findings by severity"
            [segments]="severitySegments()"
            data-testid="review-findings-severity-bar"
          />
        }
        <ul
          class="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm"
          aria-label="Triage state"
          data-testid="review-findings-triage"
        >
          @for (chip of triageChips(); track chip.state) {
            <li
              class="inline-flex items-center gap-1.5"
              [class.text-base-content-muted]="!chip.count"
            >
              <lucide-angular
                [img]="chip.icon"
                class="size-4"
                [ptahReviewInk]="
                  chip.count ? chip.ink : 'text-base-content-muted'
                "
                aria-hidden="true"
              />
              <span
                class="text-[11px] uppercase tracking-wider text-base-content-muted"
                >{{ chip.label }}</span
              >
              <span class="font-semibold tabular-nums">{{ chip.count }}</span>
            </li>
          }
        </ul>
        <p class="flex items-start gap-1.5 text-xs text-base-content-muted">
          <lucide-angular
            [img]="InfoIcon"
            class="mt-px size-3.5 shrink-0"
            aria-hidden="true"
          />
          <span
            >Accepted and dismissed marks are kept for this session only. The
            reply on GitHub is permanent.</span
          >
        </p>
      </div>
      @if (views().length) {
        <div
          class="surface-2 rounded-box flex flex-wrap items-center gap-2 px-3 py-2"
          data-testid="review-findings-toolbar"
        >
          <lucide-angular
            [img]="ListFilterIcon"
            class="size-4 shrink-0 text-base-content-muted"
            aria-hidden="true"
          />
          <div filters class="flex flex-wrap items-center gap-2">
            <label class="sr-only" for="finding-severity">Severity</label
            ><select
              ptahFieldControl
              id="finding-severity"
              [value]="severity()"
              (change)="setSeverity($event)"
            >
              <option value="all">All severities</option>
              @for (item of severities; track item) {
                <option [value]="item">{{ item }}</option>
              }
            </select>
            <label class="sr-only" for="finding-lens">Lens</label
            ><select
              ptahFieldControl
              id="finding-lens"
              [value]="lens()"
              (change)="setLens($event)"
            >
              <option value="all">All lenses</option>
              @for (item of lenses(); track item) {
                <option [value]="item">{{ item }}</option>
              }
            </select>
            <label class="sr-only" for="finding-triage">Triage state</label
            ><select
              ptahFieldControl
              id="finding-triage"
              [value]="triageState()"
              (change)="setTriage($event)"
            >
              <option value="all">All states</option>
              <option value="open">Open</option>
              <option value="accepted">Accepted</option>
              <option value="dismissed">Dismissed</option>
            </select>
          </div>
          <div sort class="flex items-center gap-1">
            <label class="sr-only" for="finding-sort">Sort findings</label
            ><select
              ptahFieldControl
              id="finding-sort"
              [value]="sortField()"
              (change)="setSort($event)"
            >
              <option value="severity">Severity</option>
              <option value="lens">Lens</option>
              <option value="location">Location</option>
              <option value="confidence">Confidence</option>
            </select>
            <button
              ptahButton
              variant="ghost"
              size="xs"
              type="button"
              (click)="ascending.set(!ascending())"
              [attr.aria-label]="
                ascending() ? 'Sort descending' : 'Sort ascending'
              "
            >
              <lucide-angular
                [img]="ascending() ? ArrowUpIcon : ArrowDownIcon"
                class="size-4"
                aria-hidden="true"
              />
            </button>
          </div>
          <span
            class="ml-auto text-xs text-base-content-muted"
            data-testid="review-findings-showing"
            >Showing
            <span class="font-semibold tabular-nums text-base-content">{{
              visible().length
            }}</span>
            of
            <span class="font-semibold tabular-nums text-base-content">{{
              views().length
            }}</span></span
          >
        </div>
      }
      @if (store.openError()) {
        <p role="alert" class="text-sm text-error">{{ store.openError() }}</p>
      }
      @if (store.copyError()) {
        <p role="alert" class="text-sm text-error">{{ store.copyError() }}</p>
      }
      @if (store.copied()) {
        <p role="status" class="text-sm">Fix prompt copied.</p>
      }
      @if (!views().length) {
        <ptah-state-panel
          state="empty"
          body="No accepted findings for this run."
        />
      } @else if (!visible().length) {
        <ptah-state-panel
          state="empty"
          body="No matching findings."
          actionLabel="Clear filters"
          (action)="clearFilters()"
        />
      } @else {
        <div class="space-y-4">
          @for (view of visible(); track view.key) {
            <ptah-review-finding-card
              [view]="view"
              [triage]="store.triage()[view.key] ?? openTriage"
              [canOpen]="store.canOpenFile()"
              (openEvidence)="store.openEvidence($event.path, $event.line)"
              (respond)="store.respond(view, $event.action, $event.body)"
              (sendToLane)="store.sendToLane(view)"
            />
          }
        </div>
      }
    </section>
  `,
})
export class ReviewFindingsPanelComponent {
  readonly findings = input.required<readonly ReviewFinding[]>();
  /** Set only for a partial run: how many lenses ran, so "0 findings" is not read as a clean review. */
  readonly partialCoverage = input<{
    readonly completed: number;
    readonly total: number;
  } | null>(null);
  readonly store = inject(ReviewFindingsStore);
  readonly openTriage = openTriage;
  protected readonly BugIcon = Bug;
  protected readonly InfoIcon = Info;
  protected readonly ListFilterIcon = ListFilter;
  protected readonly ArrowUpIcon = ArrowUpNarrowWide;
  protected readonly ArrowDownIcon = ArrowDownWideNarrow;
  readonly severities: readonly Severity[] = [
    'Critical',
    'Major',
    'Minor',
    'Nitpick',
  ];
  readonly views = computed(() => toFindingViews(this.findings()));
  readonly lenses = computed(() => [
    ...new Set(this.views().map((view) => view.lens)),
  ]);
  readonly severity = signal<Severity | 'all'>('all');
  readonly lens = signal<Lens | 'all'>('all');
  readonly triageState = signal<TriageState | 'all'>('all');
  readonly sortField = signal<SortField>('severity');
  readonly ascending = signal(true);
  readonly summary = computed(() =>
    summarizeFindings(this.views(), this.store.triage()),
  );
  readonly totalLabel = computed(() => {
    const total = `${this.summary().total} findings`;
    const coverage = this.partialCoverage();
    if (coverage === null) return total;
    if (coverage.completed === 0 && this.summary().total === 0)
      return 'Not reviewed: no lens ran';
    if (coverage.completed === 0) return `${total} (partial review)`;
    return `${total} from ${coverage.completed} of ${coverage.total} lenses (partial review)`;
  });
  protected readonly severityTiles = computed(() =>
    this.severities.map((severity) => ({
      severity,
      count: this.summary().severity[severity],
      ...FINDING_SEVERITY_STYLE[severity],
    })),
  );
  protected readonly severitySegments = computed<readonly PtahChartSegment[]>(
    () =>
      this.severities.map((severity) => ({
        label: severity,
        value: this.summary().severity[severity],
        color: FINDING_SEVERITY_STYLE[severity].color,
      })),
  );
  protected readonly triageChips = computed(() =>
    (['open', 'accepted', 'dismissed'] as const).map((state) => ({
      state,
      count: this.summary().states[state],
      ...FINDING_TRIAGE_STYLE[state],
    })),
  );
  readonly visible = computed(() =>
    filterAndSortFindings(
      this.views(),
      {
        severity: this.severity(),
        lens: this.lens(),
        triage: this.triageState(),
        sortField: this.sortField(),
        ascending: this.ascending(),
      },
      this.store.triage(),
    ),
  );
  clearFilters(): void {
    this.severity.set('all');
    this.lens.set('all');
    this.triageState.set('all');
  }
  setSeverity(event: Event): void {
    const value = this.value(event);
    if (value === 'all' || this.severities.some((item) => item === value))
      this.severity.set(value as Severity | 'all');
  }
  setLens(event: Event): void {
    const value = this.value(event);
    if (value === 'all' || this.lenses().some((item) => item === value))
      this.lens.set(value as Lens | 'all');
  }
  setTriage(event: Event): void {
    const value = this.value(event);
    if (
      value === 'all' ||
      value === 'open' ||
      value === 'accepted' ||
      value === 'dismissed'
    )
      this.triageState.set(value);
  }
  setSort(event: Event): void {
    const value = this.value(event);
    if (
      value === 'severity' ||
      value === 'lens' ||
      value === 'location' ||
      value === 'confidence'
    )
      this.sortField.set(value);
  }
  private value(event: Event): string {
    return event.target instanceof HTMLSelectElement ? event.target.value : '';
  }
}
