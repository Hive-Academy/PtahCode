import {
  Component,
  ElementRef,
  afterRenderEffect,
  effect,
  input,
  computed,
  signal,
  viewChild,
  ChangeDetectionStrategy,
} from '@angular/core';
import type { EditToolInput } from '@ptah-extension/shared';
import {
  getLanguageFromPath,
  getLanguageLabel,
} from '../../utils/tool-language.utils';
import {
  approvalTextParts,
  type ApprovalTextPart,
} from '../permissions/browser-approval';

/** One rendered diff row: removed rows first, then added rows. */
interface DiffRow {
  kind: 'removed' | 'added';
  /**
   * 1-based line number within the old (removed) or new (added) snippet, not
   * within the file: the Edit input carries no file offset (decision #132).
   */
  lineNumber: number;
  text: string;
  parts?: readonly ApprovalTextPart[];
}

/**
 * Lines of an Edit string; an empty string has none. By default line
 * terminators are CRLF, CR or LF so no `\r` is left in a row's text. When
 * `keepCarriageReturn` is true (permission cards), `\r` stays so CRLF-only
 * edits remain visible via hidden-character markers.
 */
function splitLines(
  value: string | undefined,
  keepCarriageReturn = false,
): string[] {
  if (!value) return [];
  return keepCarriageReturn ? value.split('\n') : value.split(/\r\n|\r|\n/);
}

function endsWithLineBreak(
  value: string,
  keepCarriageReturn: boolean,
): boolean {
  return keepCarriageReturn
    ? value.endsWith('\n')
    : /(?:\r\n|\r|\n)$/.test(value);
}

function stripOneTrailingBreak(
  value: string,
  keepCarriageReturn: boolean,
): string {
  return keepCarriageReturn
    ? value.replace(/\n$/, '')
    : value.replace(/(?:\r\n|\r|\n)$/, '');
}

/**
 * Splits old/new strings into lines while dropping a redundant final empty row
 * when a trailing line break is unchanged (or is a new/deleted file's normal
 * final newline), keeping any real trailing-newline addition or removal visible.
 * When a one-sided (new or deleted file) trailing break is stripped, returns a
 * short note so `"x"` and `"x\n"` remain distinguishable.
 */
function splitDiffPair(
  oldValue: string | undefined,
  newValue: string | undefined,
  keepCarriageReturn: boolean,
): {
  oldLines: string[];
  newLines: string[];
  trailingBreakNote: string | null;
} {
  const oldStr = oldValue ?? '';
  const newStr = newValue ?? '';
  const oldHasBreak = endsWithLineBreak(oldStr, keepCarriageReturn);
  const newHasBreak = endsWithLineBreak(newStr, keepCarriageReturn);
  const canStrip =
    (oldHasBreak && newHasBreak) ||
    (oldStr === '' && newHasBreak) ||
    (newStr === '' && oldHasBreak);
  if (!canStrip) {
    return {
      oldLines: splitLines(oldStr, keepCarriageReturn),
      newLines: splitLines(newStr, keepCarriageReturn),
      trailingBreakNote: null,
    };
  }
  const strippedOld = oldStr
    ? stripOneTrailingBreak(oldStr, keepCarriageReturn)
    : '';
  const strippedNew = newStr
    ? stripOneTrailingBreak(newStr, keepCarriageReturn)
    : '';
  // Guard against collapsing a single-newline string into zero lines ("Empty file").
  if (
    (oldStr !== '' && strippedOld === '') ||
    (newStr !== '' && strippedNew === '')
  ) {
    return {
      oldLines: splitLines(oldStr, keepCarriageReturn),
      newLines: splitLines(newStr, keepCarriageReturn),
      trailingBreakNote: null,
    };
  }
  const trailingBreakNote =
    oldStr === '' && newHasBreak
      ? 'Ends with trailing newline'
      : newStr === '' && oldHasBreak
        ? 'Ended with trailing newline'
        : null;
  return {
    oldLines: splitLines(strippedOld, keepCarriageReturn),
    newLines: splitLines(strippedNew, keepCarriageReturn),
    trailingBreakNote,
  };
}

/**
 * DiffDisplayComponent - diff view for the Edit tool
 *
 * Complexity Level: 2 (Molecule with diff formatting)
 * Patterns: signal-derived rows, OnPush
 *
 * Features:
 * - One header row: "Diff", the language label, removed and added line
 *   counts, the replacement count and the gutter caption. The file is named
 *   once, in the tool-call header (with its Open button), not again here
 * - Body: old lines then new lines, each with a line-number gutter, a sign
 *   gutter (`-` / `+` glyph named "removed" / "added") and a row tint, so
 *   colour is never the only signal
 * - Height-limited (`max-h-64`, vertical scroll); lines wrap and never scroll
 *   sideways; the block is focusable and labelled
 */
@Component({
  selector: 'ptah-diff-display',
  standalone: true,
  template: `
    <div>
      <div
        class="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-h-7 text-[11px] text-base-content-muted"
      >
        <span class="font-medium" data-testid="diff-label">Diff</span>
        <span data-testid="diff-language">{{ languageLabel() }}</span>
        <span class="font-mono" data-testid="diff-counts">
          <!-- Status colour on the sign glyph only (icon contrast); the
               number is body text, so it is text-base-content -->
          <span aria-hidden="true"
            ><span class="text-error">-</span
            ><span class="text-base-content">{{ removedCount() }}</span></span
          >
          <span class="ml-1" aria-hidden="true"
            ><span class="text-success">+</span
            ><span class="text-base-content">{{ addedCount() }}</span></span
          >
          <span class="sr-only">{{ countsLabel() }}</span>
        </span>
        @if (replacements() > 0) {
          <span data-testid="diff-replacements"
            >{{ replacements() }} replacement{{
              replacements() > 1 ? 's' : ''
            }}</span
          >
        }
        <!-- Gutter numbers count within the snippet; Edit input has no file offset -->
        <span
          class="text-[11px] text-base-content-muted"
          data-testid="diff-gutter-caption"
          >Snippet lines</span
        >
        @if (showHiddenCharacters() && overflows()) {
          <span
            class="font-semibold text-base-content"
            data-testid="diff-scroll-hint"
            >Scroll to read all lines.</span
          >
        }
      </div>

      <div
        #container
        [attr.tabindex]="constrainHeight() ? 0 : null"
        role="region"
        [attr.aria-label]="blockLabel()"
        class="diff-container bg-base-300/50 rounded font-mono text-[11px] leading-normal py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-base-content"
        [class.max-h-64]="constrainHeight()"
        [class.overflow-y-auto]="constrainHeight()"
      >
        @for (row of rows(); track $index) {
          <div
            class="diff-row flex"
            [class.bg-error/10]="row.kind === 'removed'"
            [class.bg-success/10]="row.kind === 'added'"
            [attr.data-kind]="row.kind"
          >
            <span
              class="diff-line-number shrink-0 w-8 pr-1 text-right text-base-content-muted select-none"
              aria-hidden="true"
              >{{ row.lineNumber }}</span
            >
            <span
              class="diff-sign shrink-0 w-3 text-center select-none"
              role="img"
              [class.text-error]="row.kind === 'removed'"
              [class.text-success]="row.kind === 'added'"
              [attr.aria-label]="row.kind"
              >{{ row.kind === 'removed' ? '-' : '+' }}</span
            >
            @if (row.parts) {
              <span class="diff-code min-w-0 flex-1 pr-2">
                @for (part of row.parts; track $index) {
                  @if (part.marker) {
                    <span
                      class="rounded-sm border border-current px-0.5 text-[0.9em] font-semibold text-state-err"
                      data-hidden-character
                      >{{ part.text }}</span
                    >
                  } @else {
                    <ng-container>{{ part.text }}</ng-container>
                  }
                }
              </span>
            } @else {
              <span class="diff-code min-w-0 flex-1 pr-2">{{ row.text }}</span>
            }
          </div>
        } @empty {
          @if (showHiddenCharacters()) {
            <p
              class="m-0 px-2 py-1 text-base-content-muted"
              data-testid="diff-empty-note"
            >
              Empty file (no lines before or after).
            </p>
          }
        }
        @if (trailingNewlineNote(); as note) {
          <p
            class="m-0 px-2 py-0.5 text-[10px] text-base-content-muted"
            data-testid="diff-trailing-newline-note"
          >
            {{ note }}
          </p>
        }
      </div>
    </div>
  `,
  styles: [
    `
      :host .diff-container {
        border-left: 3px solid oklch(var(--bc) / 0.2);
      }
      :host .diff-code {
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }
    `,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DiffDisplayComponent {
  readonly toolInput = input.required<EditToolInput>();
  readonly replacements = input<number>(1);
  readonly showHiddenCharacters = input(false);
  readonly constrainHeight = input(true);
  protected readonly overflows = signal(false);
  private readonly container = viewChild<ElementRef<HTMLElement>>('container');

  /**
   * Get file path from tool input
   */
  readonly filePath = computed(() => this.toolInput().file_path);

  private readonly linePair = computed(() =>
    splitDiffPair(
      this.toolInput()?.old_string,
      this.toolInput()?.new_string,
      this.showHiddenCharacters(),
    ),
  );
  private readonly oldLines = computed(() => this.linePair().oldLines);
  private readonly newLines = computed(() => this.linePair().newLines);
  protected readonly trailingNewlineNote = computed(
    () => this.linePair().trailingBreakNote,
  );

  readonly removedCount = computed(() => this.oldLines().length);
  readonly addedCount = computed(() => this.newLines().length);

  /** Old lines (removed) then new lines (added), the order the tool applies. */
  readonly rows = computed((): DiffRow[] => {
    const showHidden = this.showHiddenCharacters();
    const toRow = (
      kind: 'removed' | 'added',
      text: string,
      index: number,
    ): DiffRow => ({
      kind,
      lineNumber: index + 1,
      text,
      ...(showHidden && {
        parts: approvalTextParts(text, { keepCarriageReturn: true }),
      }),
    });
    return [
      ...this.oldLines().map((text, i) => toRow('removed', text, i)),
      ...this.newLines().map((text, i) => toRow('added', text, i)),
    ];
  });

  constructor() {
    const measure = (): void => {
      const el = this.container()?.nativeElement;
      this.overflows.set(
        !!el &&
          this.showHiddenCharacters() &&
          this.constrainHeight() &&
          el.scrollHeight > el.clientHeight + 1,
      );
    };
    afterRenderEffect(() => {
      this.rows();
      this.showHiddenCharacters();
      this.constrainHeight();
      measure();
    });
    effect((onCleanup) => {
      if (!this.showHiddenCharacters() || !this.constrainHeight()) {
        this.overflows.set(false);
        return;
      }
      const el = this.container()?.nativeElement;
      if (!el || typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(measure);
      observer.observe(el);
      onCleanup(() => observer.disconnect());
    });
  }

  protected readonly languageLabel = computed(() =>
    getLanguageLabel(getLanguageFromPath(this.filePath() ?? '')),
  );

  protected readonly countsLabel = computed(() => {
    const removed = this.removedCount();
    const added = this.addedCount();
    return (
      `${removed} line${removed === 1 ? '' : 's'} removed, ` +
      `${added} line${added === 1 ? '' : 's'} added`
    );
  });

  protected readonly blockLabel = computed(() => {
    const path = (this.filePath() ?? '').replaceAll('\\', '/');
    const name = path.split('/').pop() || 'file';
    return `Diff of ${name}, line numbers count within the replaced snippet`;
  });
}
