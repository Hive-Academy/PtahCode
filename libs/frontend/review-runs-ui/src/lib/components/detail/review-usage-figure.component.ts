import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import type { UsageFigure } from '../review-usage-format';

/**
 * One usage value as a bold tabular figure. When the visible text is shorter than the
 * spoken sentence (compact tokens, `≥` lower bounds, `—`), the visible text is hidden
 * from screen readers and the full sentence is read instead; the sentence is also the tooltip.
 */
@Component({
  selector: 'ptah-review-usage-figure',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'font-semibold tabular-nums', '[attr.title]': 'figure().srText' },
  template: `<span [attr.aria-hidden]="figure().text === figure().srText ? null : 'true'">{{ figure().text }}</span>@if (figure().text !== figure().srText) {<span class="sr-only">{{ figure().srText }}</span>}`,
})
export class ReviewUsageFigureComponent {
  public readonly figure = input.required<UsageFigure>();
}
