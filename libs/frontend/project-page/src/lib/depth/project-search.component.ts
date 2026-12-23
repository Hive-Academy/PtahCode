import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
  signal,
} from '@angular/core';
import type { ProjectState } from '@ptah-extension/shared';

export type ProjectSearchKind = 'part' | 'decision' | 'question' | 'term';

export interface ProjectSearchSelection {
  kind: ProjectSearchKind;
  id: string;
}

interface SearchHit {
  id: string;
  title: string;
  note: string;
}

interface SearchGroup {
  kind: ProjectSearchKind;
  heading: string;
  hits: SearchHit[];
}

const DECISION_NOTE = {
  open: 'Waiting for you',
  deferred: 'Kept open',
  decided: 'Decided',
} as const;

function matches(
  query: string,
  ...fields: (string | null | undefined)[]
): boolean {
  return fields.some((field) => !!field && field.toLowerCase().includes(query));
}

/**
 * One search field over the parts, decisions, questions and words of a
 * project. Results are grouped; choosing one reports it and clears the field.
 * The page decides what to do with the choice, so the depth stays as it is.
 */
@Component({
  selector: 'ptah-project-search',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div role="search" class="relative w-full">
      <label for="ptah-project-search-field" class="sr-only">
        Search parts, decisions, questions and words
      </label>
      <input
        id="ptah-project-search-field"
        type="search"
        autocomplete="off"
        placeholder="Search this page"
        class="np-body h-8 w-full rounded-full border border-base-content/30 bg-base-100 px-4 text-base-content placeholder:text-base-content-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        [value]="query()"
        (input)="onInput($event)"
        (keydown.escape)="clear()"
      />
      <p class="sr-only" role="status" data-testid="search-status">{{ status() }}</p>
      @if (term().length > 0) {
        <div
          class="absolute left-0 right-0 top-full z-20 mt-2 max-h-80 overflow-auto rounded-xl border border-base-content/20 bg-base-200 p-2 text-base-content shadow-lg"
          data-testid="search-results"
        >
          @for (group of groups(); track group.kind) {
            <h3
              class="np-meta m-0 px-2 pt-2 font-semibold text-base-content-muted"
            >
              {{ group.heading }}
            </h3>
            <ul class="m-0 list-none p-0">
              @for (hit of group.hits; track hit.id) {
                <li>
                  <button
                    type="button"
                    class="flex min-h-8 w-full cursor-pointer flex-col items-start rounded-lg border-0 bg-transparent px-2 py-1 text-left text-base-content hover:bg-base-300 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
                    [attr.data-kind]="group.kind"
                    [attr.data-id]="hit.id"
                    (click)="choose(group.kind, hit.id)"
                  >
                    <span class="np-body">{{ hit.title }}</span>
                    <span class="np-meta text-base-content-muted">{{
                      hit.note
                    }}</span>
                  </button>
                </li>
              }
            </ul>
          } @empty {
            <p class="np-body m-0 p-2" data-testid="search-empty">
              No match for "{{ term() }}". Try a shorter word.
            </p>
          }
        </div>
      }
    </div>
  `,
})
export class ProjectSearchComponent {
  public readonly state = input.required<ProjectState>();

  /** The user picked a result. */
  public readonly selected = output<ProjectSearchSelection>();

  protected readonly query = signal('');
  protected readonly term = computed(() => this.query().trim());

  protected readonly groups = computed((): SearchGroup[] => {
    const q = this.term().toLowerCase();
    if (q.length === 0) return [];
    const state = this.state();
    const found: SearchGroup[] = [
      {
        kind: 'part',
        heading: 'Parts',
        hits: state.parts
          .filter((p) => matches(q, p.name, p.role, p.simple?.what))
          .map((p) => ({
            id: p.id,
            title: p.name,
            note: p.simple?.what ?? p.role,
          })),
      },
      {
        kind: 'decision',
        heading: 'Decisions',
        hits: state.decisions
          .filter(
            (d) =>
              matches(q, d.title, d.explain, d.simple?.what) ||
              d.options.some((o) => matches(q, o.label)),
          )
          .map((d) => ({
            id: d.id,
            title: d.title,
            note: DECISION_NOTE[d.status],
          })),
      },
      {
        kind: 'question',
        heading: 'Questions',
        hits: state.questions
          .filter((x) => matches(q, x.label, x.why, x.answer, x.simple?.what))
          .map((x) => ({
            id: x.id,
            title: x.label,
            note: x.answer ? 'Answered' : 'Waiting for you',
          })),
      },
      {
        kind: 'term',
        heading: 'Words',
        hits: (state.terms ?? [])
          .filter((t) => matches(q, t.term, t.plain))
          .map((t) => ({ id: t.id, title: t.term, note: t.plain })),
      },
    ];
    return found.filter((group) => group.hits.length > 0);
  });

  protected readonly status = computed(() => {
    if (this.term().length === 0) return '';
    const total = this.groups().reduce((sum, g) => sum + g.hits.length, 0);
    return total === 0
      ? 'No match'
      : `${total} ${total === 1 ? 'match' : 'matches'}`;
  });

  protected onInput(event: Event): void {
    this.query.set((event.target as HTMLInputElement).value);
  }

  protected clear(): void {
    this.query.set('');
  }

  protected choose(kind: ProjectSearchKind, id: string): void {
    this.selected.emit({ kind, id });
    this.query.set('');
  }
}
