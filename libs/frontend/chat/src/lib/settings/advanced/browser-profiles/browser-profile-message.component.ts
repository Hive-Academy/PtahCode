import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { PtahAlertComponent } from '@ptah-extension/ui';
import {
  BrowserProfilesStore,
  type MessagePlace,
} from './browser-profiles.store';

/** The result of the last action, shown beside the control that caused it. */
@Component({
  selector: 'ptah-browser-profile-message',
  standalone: true,
  imports: [PtahAlertComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0 empty:hidden' },
  template: `
    @if (message(); as message) {
      <ptah-alert
        [tone]="message.tone === 'error' ? 'error' : 'success'"
        [live]="message.tone === 'error' ? 'assertive' : 'polite'"
        [compact]="true"
        data-testid="browser-profile-message"
      >
        <p class="[overflow-wrap:anywhere]">{{ message.text }}</p>
        @if (message.items; as items) {
          <ul
            class="list-disc ps-[var(--ptah-gap-group)] font-mono [overflow-wrap:anywhere]"
          >
            @for (item of items; track $index) {
              <li>{{ item }}</li>
            }
          </ul>
        }
      </ptah-alert>
    }
  `,
})
export class BrowserProfileMessageComponent {
  private readonly store = inject(BrowserProfilesStore);
  readonly place = input.required<MessagePlace>();
  protected readonly message = computed(() => {
    const message = this.store.message();
    return message?.place === this.place() ? message : null;
  });
}
