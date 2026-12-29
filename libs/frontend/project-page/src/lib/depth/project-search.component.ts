import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { optionalPartIds } from '../sections/section-labels';
import type {
  DecisionStanding,
  DecisionView,
  ProjectView,
  QuestionView,
} from '../state/apply-outbox';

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

let nextSearchId = 0;

const DECISION_STANDING_NOTE: Record<DecisionStanding, string> = {
  open: 'Waiting for you',
  deferred: 'On hold',
  drafted: 'Answer saved on the page',
  'in-composer': 'In your chat box',
  'sent-seen': 'Sent, waiting for Ptah to record it',
  decided: 'Decided',
};

function decisionNote(view: DecisionView): string {
  if (view.needsConfirmation) {
    return 'Recorded by Ptah, not answered on the page';
  }
  return DECISION_STANDING_NOTE[view.standing];
}

function questionNote(view: QuestionView): string {
  if (view.question.answer !== null) return 'Answered';
  if (!view.entry) return 'Waiting for you';
  switch (view.entry.phase) {
    case 'drafted':
      return 'On the page, not sent yet';
    case 'in-composer':
      return 'In your chat box';
    case 'sent-seen':
      return 'Sent, waiting for Ptah to record it';
  }
}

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
    <div
      #searchRoot
      role="search"
      class="relative w-full"
      (keydown.escape)="onEscape($event)"
      (focusin)="onFocusIn()"
      (focusout)="onFocusOut($event)"
    >
      <label [attr.for]="fieldId" class="sr-only">
        Search parts, decisions, questions and words
      </label>
      <input
        #field
        [id]="fieldId"
        type="search"
        autocomplete="off"
        placeholder="Search this page"
        class="np-body h-8 w-full rounded-full border border-base-content/30 bg-base-100 px-4 text-base-content placeholder:text-base-content-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        [value]="query()"
        (input)="onInput($event)"
      />
      <p class="sr-only" role="status" data-testid="search-status">{{ status() }}</p>
      @if (open() && term().length > 0) {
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
  public readonly view = input.required<ProjectView>();

  /** The user picked a result. */
  public readonly selected = output<ProjectSearchSelection>();

  protected readonly fieldId = `ptah-project-search-field-${++nextSearchId}`;
  protected readonly query = signal('');
  protected readonly open = signal(false);
  protected readonly term = computed(() => this.query().trim());

  private readonly searchRoot =
    viewChild.required<ElementRef<HTMLElement>>('searchRoot');
  private readonly field =
    viewChild.required<ElementRef<HTMLInputElement>>('field');

  protected readonly groups = computed((): SearchGroup[] => {
    const q = this.term().toLowerCase();
    if (q.length === 0) return [];
    const view = this.view();
    const state = view.state;
    const optional = optionalPartIds(state);
    const found: SearchGroup[] = [
      {
        kind: 'part',
        heading: 'Parts',
        hits: view.parts
          .filter(({ part }) => part.included || optional.has(part.id))
          .filter(({ part }) =>
            matches(q, part.name, part.role, part.simple?.what),
          )
          .map(({ part, removalEntry }) => ({
            id: part.id,
            title: part.name,
            note: removalEntry
              ? 'Removal not sent yet'
              : (part.simple?.what ?? part.role),
          })),
      },
      {
        kind: 'decision',
        heading: 'Decisions',
        hits: view.decisions
          .filter(
            ({ decision: d }) =>
              matches(q, d.title, d.explain, d.simple?.what) ||
              d.options.some((o) => matches(q, o.label)),
          )
          .map((item) => ({
            id: item.decision.id,
            title: item.decision.title,
            note: decisionNote(item),
          })),
      },
      {
        kind: 'question',
        heading: 'Questions',
        hits: view.questions
          .filter(({ question: x }) =>
            matches(q, x.label, x.why, x.answer, x.simple?.what),
          )
          .map((item) => ({
            id: item.question.id,
            title: item.question.label,
            note: questionNote(item),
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
    if (!this.open() || this.term().length === 0) return '';
    const total = this.groups().reduce((sum, g) => sum + g.hits.length, 0);
    return total === 0
      ? 'No match'
      : `${total} ${total === 1 ? 'match' : 'matches'}`;
  });

  protected onInput(event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.query.set(value);
    this.open.set(value.trim().length > 0);
  }

  protected onFocusIn(): void {
    if (this.term().length > 0) this.open.set(true);
  }

  protected onFocusOut(event: FocusEvent): void {
    const next = event.relatedTarget;
    if (next instanceof Node && this.searchRoot().nativeElement.contains(next)) {
      return;
    }
    this.open.set(false);
  }

  protected onEscape(event: Event): void {
    if (!this.open() && this.query().length === 0) return;
    event.stopPropagation();
    this.open.set(false);
    this.query.set('');
    this.field().nativeElement.focus();
  }

  protected choose(kind: ProjectSearchKind, id: string): void {
    this.selected.emit({ kind, id });
    this.open.set(false);
    this.query.set('');
  }
}
