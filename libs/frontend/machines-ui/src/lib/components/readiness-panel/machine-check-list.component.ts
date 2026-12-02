import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import type { MachineReadinessCheck } from '@ptah-extension/shared';
import { displayText } from '../../utils/display-text';
import { CopyCommandComponent } from '../copy-command/copy-command.component';

/** A check with a stable ID and display-safe label, detail and fix text. */
export type MachineCheckRow = Required<MachineReadinessCheck>;

const DETAIL_MAX = 200;

export const MACHINE_CHECK_STATUS = {
  pass: { text: 'Pass', mark: '✓', ink: 'text-state-done' },
  fail: { text: 'Fail', mark: '✗', ink: 'text-state-err' },
  warn: { text: 'Warning', mark: '!', ink: 'text-state-need' },
} as const satisfies Record<
  MachineCheckRow['status'],
  { text: string; mark: string; ink: string }
>;

/** Prepare a check for display and copy, optionally scoping its ID to its source. */
export function toMachineCheckRow(
  check: MachineReadinessCheck,
  id = check.id,
): MachineCheckRow {
  // An unknown status from a newer worker is never shown as a pass.
  const status = Object.hasOwn(MACHINE_CHECK_STATUS, check.status)
    ? check.status
    : 'warn';
  return {
    id,
    status,
    label: displayText(check.label),
    detail: displayText(check.detail, DETAIL_MAX),
    fix: displayText(check.fix, DETAIL_MAX),
  };
}

@Component({
  selector: 'ptah-machine-check-list',
  standalone: true,
  imports: [CopyCommandComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    @if (rows().length > 0) {
      <ol
        class="flex flex-col divide-y divide-surface-border rounded-box border border-surface-border bg-base-200 px-5"
        [attr.data-testid]="testIdPrefix() + '-checks'"
      >
        @for (row of rows(); track row.id) {
          @let status = statuses[row.status];
          <li
            class="flex gap-3 py-3"
            [attr.data-check-id]="row.id"
            [attr.data-status]="row.status"
            [attr.data-testid]="testIdPrefix() + '-check'"
          >
            <span
              class="w-4 shrink-0 text-center font-bold"
              [class.text-state-done]="row.status === 'pass'"
              [class.text-state-err]="row.status === 'fail'"
              [class.text-state-need]="row.status === 'warn'"
              aria-hidden="true"
              >{{ status.mark }}</span
            >
            <div class="flex min-w-0 flex-1 flex-col gap-1">
              <span class="text-sm text-base-content"
                ><b>{{ status.text }}</b> · {{ row.label }}</span
              >
              @if (row.detail) {
                <span class="text-xs text-base-content-muted">{{
                  row.detail
                }}</span>
              }
              @if (row.fix && row.status !== 'pass') {
                <ptah-copy-command
                  [command]="row.fix"
                  [label]="'Copy fix for ' + row.label"
                />
              }
            </div>
          </li>
        }
      </ol>
    }
  `,
})
export class MachineCheckListComponent {
  /** IDs must be unique within this list and stable when check results change. */
  public readonly rows = input.required<readonly MachineCheckRow[]>();
  public readonly testIdPrefix = input('machine');

  protected readonly statuses = MACHINE_CHECK_STATUS;
}
