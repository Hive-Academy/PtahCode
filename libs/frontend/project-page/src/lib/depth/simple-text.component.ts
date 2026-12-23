import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import type { ProjectSimpleText, ProjectTerm } from '@ptah-extension/shared';
import { splitTerms, type TextSegment } from './split-terms';
import { TermButtonComponent } from './term-button.component';

interface SimpleRow {
  key: string;
  label: string;
  segments: TextSegment[];
}

/**
 * The plain-words text of a part, decision, question or fact: what it is,
 * what it means, why, and an example. Listed terms become term buttons. The
 * text is shown as text and is never bound as HTML.
 */
@Component({
  selector: 'ptah-simple-text',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TermButtonComponent],
  template: `
    <dl
      class="np-body m-0 grid gap-x-3 gap-y-1 text-base-content sm:grid-cols-[auto_1fr]"
    >
      @for (row of rows(); track row.key) {
        <dt
          class="np-meta m-0 font-semibold text-base-content-muted"
          [attr.data-label]="row.key"
        >
          {{ row.label }}
        </dt>
        <dd class="m-0">
          @for (segment of row.segments; track $index) {
            @if (segment.kind === 'term') {
              <ptah-term-button [term]="segment.term" [label]="segment.text" />
            } @else {
              {{ segment.text }}
            }
          }
        </dd>
      }
    </dl>
  `,
})
export class SimpleTextComponent {
  public readonly text = input.required<ProjectSimpleText>();
  /** The glossary (`state.terms`). A listed word in the text gets a term button. */
  public readonly terms = input<readonly ProjectTerm[]>([]);

  protected readonly rows = computed((): SimpleRow[] => {
    const text = this.text();
    const terms = this.terms();
    const wanted: [string, string, string | undefined][] = [
      ['what', 'What it is', text.what],
      ['meaning', 'What it means for you', text.meaning],
      ['why', 'Why', text.why],
      ['example', 'Example', text.example],
    ];
    return wanted
      .filter((entry): entry is [string, string, string] => !!entry[2]?.trim())
      .map(([key, label, value]) => ({
        key,
        label,
        segments: splitTerms(value, terms),
      }));
  });
}
