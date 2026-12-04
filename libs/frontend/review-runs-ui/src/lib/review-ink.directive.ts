import { Directive, input } from '@angular/core';

/** Every text ink the review run detail paints a status, tone or family with. */
export type ReviewInk =
  | 'text-state-done'
  | 'text-state-run'
  | 'text-state-need'
  | 'text-state-err'
  | 'text-state-idle'
  | 'text-base-content-muted';

/**
 * Applies one review ink as a literal class binding. A dynamic `[class]` binding cannot be
 * proven free of DaisyUI classes by the ui-class-audit; one literal binding per ink can.
 */
@Directive({
  selector: '[ptahReviewInk]',
  standalone: true,
  host: {
    '[class.text-state-done]': "ptahReviewInk() === 'text-state-done'",
    '[class.text-state-run]': "ptahReviewInk() === 'text-state-run'",
    '[class.text-state-need]': "ptahReviewInk() === 'text-state-need'",
    '[class.text-state-err]': "ptahReviewInk() === 'text-state-err'",
    '[class.text-state-idle]': "ptahReviewInk() === 'text-state-idle'",
    '[class.text-base-content-muted]': "ptahReviewInk() === 'text-base-content-muted'",
  },
})
export class ReviewInkDirective {
  public readonly ptahReviewInk = input.required<ReviewInk>();
}
