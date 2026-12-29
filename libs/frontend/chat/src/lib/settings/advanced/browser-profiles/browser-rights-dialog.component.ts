import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { NativeModalComponent, PtahButtonDirective } from '@ptah-extension/ui';
import { BrowserProfilesStore } from './browser-profiles.store';

/** Lists the rights that a save would add, word for word. Only its confirm button allows them. */
@Component({
  selector: 'ptah-browser-rights-dialog',
  standalone: true,
  imports: [NativeModalComponent, PtahButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ptah-native-modal
      [isOpen]="store.wideningsToConfirm() !== null"
      layout="shell"
      ariaLabelledby="browser-rights-dialog-title"
      (closed)="store.cancelSave()"
    >
      <h2
        modal-header
        id="browser-rights-dialog-title"
        class="text-base font-semibold"
      >
        Give agents these rights?
      </h2>
      <div
        class="flex flex-col gap-[var(--ptah-gap-field)] text-sm"
        data-testid="browser-rights-dialog"
      >
        <p>
          Your change gives agents more rights. Read the full list. Ptah saves
          the change only if you allow all of it.
        </p>
        <ul
          class="list-disc ps-[var(--ptah-gap-group)] font-mono text-xs [overflow-wrap:anywhere]"
        >
          @for (right of store.wideningsToConfirm() ?? []; track $index) {
            <li>{{ right }}</li>
          }
        </ul>
      </div>
      <!-- Cancel is the first control, so it gets the first focus. -->
      <div
        modal-footer
        class="flex flex-wrap justify-end gap-[var(--ptah-gap-controls)]"
      >
        <button
          type="button"
          ptahButton
          variant="ghost"
          data-testid="browser-rights-cancel"
          (click)="store.cancelSave()"
        >
          Cancel
        </button>
        <button
          type="button"
          ptahButton
          variant="primary"
          data-testid="browser-rights-confirm"
          (click)="store.confirmSave()"
        >
          Allow and save
        </button>
      </div>
    </ptah-native-modal>
  `,
})
export class BrowserRightsDialogComponent {
  protected readonly store = inject(BrowserProfilesStore);
}
