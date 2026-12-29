/**
 * OutputStyleVisualReportsToggleComponent — the "Visual reports" switch row of the output-style section.
 *
 * Presentational: the parent owns the stored value and the write. The switch is a native checkbox
 * (`ptahToggle` gives it `role="switch"`). It is controlled: a click sets the box back to the bound value at
 * once and emits the requested value, so a refused or failed write never leaves the box flipped. A click on the
 * label text is a click on the switch.
 *
 * - Blocked (the "Visual Reports" style is selected): natively disabled, shown off, with the reason in
 *   `aria-describedby`. The stored value is not changed, so it shows again when another style is selected.
 * - Not ready (the first list reply has not arrived, or it failed): natively disabled, with no reason line.
 * - Busy: `ptahBusyDisabled` keeps focus on the switch and refuses the click.
 * - Failed: an inline `role="alert"` line under the description.
 */

import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import { PtahToggleDirective } from '@ptah-extension/ui';
import { SettingsBusyDisabledDirective } from '../feedback/busy-disabled.directive';

export const VISUAL_REPORTS_BLOCKED_REASON =
  "Off while the 'Visual Reports' style is selected. It has the same rules.";
export const VISUAL_REPORTS_FAILED =
  'Could not change the Visual reports setting.';

const TOGGLE_ID = 'output-style-visual-reports-toggle';
const LABEL_ID = 'output-style-visual-reports-label';
const DESCRIPTION_ID = 'output-style-visual-reports-description';
const REASON_ID = 'output-style-visual-reports-blocked';

@Component({
  selector: 'ptah-output-style-visual-reports-toggle',
  standalone: true,
  imports: [PtahToggleDirective, SettingsBusyDisabledDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0' },
  template: `
    <div
      class="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-[var(--ptah-gap-controls)] gap-y-[var(--ptah-gap-label)] py-[var(--ptah-gap-controls)]"
      data-testid="output-style-visual-reports-row"
    >
      <input
        type="checkbox"
        ptahToggle
        [id]="toggleId"
        size="sm"
        [checked]="shownOn()"
        [disabled]="blocked() || !ready()"
        [ptahBusyDisabled]="saving()"
        (change)="onChange($event)"
        [attr.aria-labelledby]="labelId"
        [attr.aria-describedby]="describedBy()"
        data-testid="output-style-visual-reports-toggle"
      />
      <label
        [id]="labelId"
        [attr.for]="toggleId"
        class="min-w-0 justify-self-start text-sm font-medium text-base-content"
        >Visual reports</label
      >
      <span
        [id]="descriptionId"
        class="col-start-2 min-w-0 text-[length:var(--ptah-text-hint-size)] text-base-content-muted"
        data-testid="output-style-visual-reports-description"
        >Shows results as visual blocks and report pages in your chat. Works
        with any style. Applies to new and resumed chats.</span
      >
      @if (blocked()) {
        <span
          [id]="reasonId"
          class="col-start-2 min-w-0 text-[length:var(--ptah-text-hint-size)] text-base-content-muted"
          data-testid="output-style-visual-reports-blocked"
          >{{ blockedReason }}</span
        >
      }
      @if (failed()) {
        <span
          role="alert"
          class="col-start-2 min-w-0 text-[length:var(--ptah-text-hint-size)] text-error"
          data-testid="output-style-visual-reports-error"
          >{{ failedText }}</span
        >
      }
    </div>
  `,
})
export class OutputStyleVisualReportsToggleComponent {
  /** The stored switch value. */
  readonly enabled = input.required<boolean>();
  /** The "Visual Reports" style is selected: the switch is disabled and shown off. */
  readonly blocked = input(false);
  /** The stored value and the blocked state are known. Until then the switch is disabled, without a reason. */
  readonly ready = input(true);
  /** A write runs: the switch keeps focus and refuses the click. */
  readonly saving = input(false);
  /** The last switch write failed. */
  readonly failed = input(false);
  /** The value the user asked for. */
  readonly toggled = output<boolean>();

  protected readonly toggleId = TOGGLE_ID;
  protected readonly labelId = LABEL_ID;
  protected readonly descriptionId = DESCRIPTION_ID;
  protected readonly reasonId = REASON_ID;
  protected readonly blockedReason = VISUAL_REPORTS_BLOCKED_REASON;
  protected readonly failedText = VISUAL_REPORTS_FAILED;

  protected readonly shownOn = computed(
    () => this.enabled() && !this.blocked(),
  );
  protected readonly describedBy = computed(() =>
    this.blocked() ? `${DESCRIPTION_ID} ${REASON_ID}` : DESCRIPTION_ID,
  );

  protected onChange(event: Event): void {
    const box = event.target as HTMLInputElement;
    const requested = box.checked;
    // Controlled: the bound value decides what shows; the parent's store moves it.
    box.checked = this.shownOn();
    if (this.blocked() || !this.ready() || this.saving()) return;
    this.toggled.emit(requested);
  }
}
