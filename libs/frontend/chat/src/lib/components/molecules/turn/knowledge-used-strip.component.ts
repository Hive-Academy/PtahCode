import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  signal,
} from '@angular/core';
import { BookOpen, ChevronRight, LucideAngularModule } from 'lucide-angular';
import type { KnowledgeInjectionRecord } from '../../../services/knowledge-injection.store';

/** One passage row, flattened out of the injections of a turn. */
interface PassageRow {
  readonly key: string;
  readonly heading: string;
  readonly excerpt: string;
  /** `docs/pricing.md`, or `src/billing.ts:40-72` for a code citation. */
  readonly source: string;
  readonly url: string | null;
  /** `compares Stripe and Paddle`, or `''`. */
  readonly comparison: string;
  /** `applies to: managed auth`, or `''`. */
  readonly scope: string;
}

/**
 * The "Knowledge used" turn strip (U9 limit 5).
 *
 * A collapsed row that says a turn used the user's own knowledge, and expands
 * to the exact passages with their sources. It is the answer to "what did you
 * read?", which is the condition under which host injection is allowed at all.
 *
 * **What it deliberately does NOT say.** It never claims Ptah declined to
 * answer, or that it answered only from these passages. The strip reports what
 * was added to the turn; a turn with no relevant knowledge simply has no
 * strip, which is the honest shape — retrieval can tell "nothing scored high
 * enough" from "nothing is relevant" only by the score, and the evaluation
 * showed no threshold separates the two.
 *
 * Presentational: the host passes the records in and owns where they came
 * from.
 */
@Component({
  selector: 'ptah-knowledge-used-strip',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideAngularModule],
  host: { class: 'block' },
  template: `
    @if (rows().length > 0) {
      <div class="mt-2" data-testid="knowledge-used-strip">
        <button
          type="button"
          class="flex w-full min-w-0 items-center gap-1 rounded px-0.5 text-[12px] text-base-content-muted hover:text-base-content"
          [attr.aria-expanded]="open()"
          [attr.aria-controls]="panelId()"
          [attr.aria-label]="accessibleName()"
          data-testid="knowledge-used-toggle"
          (click)="open.set(!open())"
        >
          <lucide-angular
            [img]="BookOpenIcon"
            class="h-3.5 w-3.5 shrink-0"
            aria-hidden="true"
          />
          <span class="shrink-0">{{ label() }}</span>
          <lucide-angular
            [img]="ChevronRightIcon"
            class="h-3.5 w-3.5 shrink-0"
            [class.rotate-90]="open()"
            aria-hidden="true"
          />
        </button>

        @if (open()) {
          <ul
            [attr.id]="panelId()"
            class="ml-1.5 mt-1.5 flex flex-col gap-2 border-l border-[var(--surface-border-strong)] pl-3.5"
            aria-label="Knowledge used in this turn"
            data-testid="knowledge-used-panel"
          >
            @for (row of rows(); track row.key) {
              <li class="min-w-0 text-[12px]">
                <p class="font-medium text-base-content">{{ row.heading }}</p>
                <p class="mt-0.5 text-base-content-muted">{{ row.excerpt }}</p>
                @if (row.comparison) {
                  <p class="mt-0.5 italic text-base-content-muted">
                    {{ row.comparison }}
                  </p>
                }
                @if (row.scope) {
                  <p class="mt-0.5 italic text-base-content-muted">
                    {{ row.scope }}
                  </p>
                }
                <p class="mt-0.5 text-[11px] text-base-content-muted">
                  @if (row.url) {
                    <a
                      class="link link-hover"
                      [href]="row.url"
                      target="_blank"
                      rel="noopener noreferrer"
                      >{{ row.source }}</a
                    >
                  } @else {
                    {{ row.source }}
                  }
                </p>
              </li>
            }
          </ul>
        }
      </div>
    }
  `,
})
export class KnowledgeUsedStripComponent {
  protected readonly BookOpenIcon = BookOpen;
  protected readonly ChevronRightIcon = ChevronRight;

  /** The injections attributed to this turn. */
  public readonly injections = input.required<readonly KnowledgeInjectionRecord[]>();

  /** Id of the panel this strip controls (`aria-controls`). */
  public readonly panelId = input.required<string>();

  protected readonly open = signal(false);

  protected readonly rows = computed<readonly PassageRow[]>(() =>
    this.injections().flatMap((record) =>
      record.passages.map((passage) => ({
        key: `${record.injectedAt}:${passage.chunkId}`,
        heading: passage.heading,
        excerpt: passage.excerpt,
        source: sourceLabel(passage.citation),
        url: passage.citation.url,
        comparison: comparisonOf(passage.vendors),
        scope: scopeOf(passage.classes),
      })),
    ),
  );

  protected readonly label = computed(() => {
    const count = this.rows().length;
    return `Knowledge used · ${count} ${count === 1 ? 'passage' : 'passages'}`;
  });

  protected readonly accessibleName = computed(
    () => `${this.label()}, from your own documents and code`,
  );
}

/** `docs/pricing.md`, or `src/billing.ts:40-72` for a code citation. */
function sourceLabel(citation: {
  readonly relativePath: string;
  readonly startLine: number | null;
  readonly endLine: number | null;
}): string {
  if (citation.startLine === null) return citation.relativePath;
  const end = citation.endLine ?? citation.startLine;
  return `${citation.relativePath}:${citation.startLine}-${end}`;
}

/**
 * `applies to: managed auth`, or `''`.
 *
 * Mirrors {@link comparisonOf}. The gate releases a class-bound passage while
 * the choice is still open, so the strip has to show the same scope label the
 * model read, or the user sees a general recommendation where the model saw a
 * scoped one.
 */
function scopeOf(classes: readonly string[] | undefined): string {
  const named = (classes ?? []).filter((value) => value.trim() !== '');
  if (named.length === 0) return '';
  return `applies to: ${named.join(', ')}`;
}

/**
 * `compares Stripe and Paddle`, or `''`.
 *
 * The same sentence the injected block carried, so the user never reads a
 * stronger claim in the UI than the one that reached the model.
 */
function comparisonOf(vendors: readonly string[]): string {
  const named = vendors.filter((vendor) => vendor.trim() !== '');
  if (named.length < 2) return '';
  const head = named.slice(0, -1).join(', ');
  return `compares ${head} and ${named[named.length - 1]}`;
}
