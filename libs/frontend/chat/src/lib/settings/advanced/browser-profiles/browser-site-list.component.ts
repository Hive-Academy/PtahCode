import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import type { BrowserPolicyRejectedEntryView } from '@ptah-extension/shared';
import {
  PtahButtonDirective,
  PtahFieldComponent,
  PtahInputDirective,
} from '@ptah-extension/ui';
import { parseSite } from './browser-profiles-policy';

/** One list of sites of a profile, for example the sites that agents may read. */
@Component({
  selector: 'ptah-browser-site-list',
  standalone: true,
  imports: [PtahButtonDirective, PtahFieldComponent, PtahInputDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'flex min-w-0 flex-col gap-[var(--ptah-gap-controls)]',
    role: 'group',
    '[attr.aria-label]': 'groupLabel()',
  },
  template: `
    <div class="flex flex-col gap-[var(--ptah-gap-label)]">
      <h4 class="text-sm font-semibold">{{ heading() }}</h4>
      <p class="text-xs text-base-content-muted">{{ description() }}</p>
    </div>
    @if (sites().length > 0) {
      <ul
        class="flex flex-col divide-y divide-base-content/10 border-y border-base-content/10"
      >
        @for (site of sites(); track site) {
          <li
            class="flex min-w-0 items-center gap-[var(--ptah-gap-controls)] py-[var(--ptah-gap-label)]"
          >
            <span
              class="min-w-0 flex-1 font-mono text-xs [overflow-wrap:anywhere]"
              dir="ltr"
              >{{ site }}</span
            >
            <button
              type="button"
              ptahButton
              variant="ghost"
              size="xs"
              [attr.aria-label]="'Remove ' + site + ' from ' + groupLabel()"
              (click)="remove(site)"
            >
              Remove
            </button>
          </li>
        }
      </ul>
    } @else {
      <p class="text-sm font-medium" data-testid="browser-site-list-empty">
        Nothing is allowed
      </p>
    }
    @for (entry of rejected(); track $index) {
      <p
        class="text-xs text-state-err [overflow-wrap:anywhere]"
        data-testid="browser-site-rejected"
      >
        Ignored: <span class="font-mono" dir="ltr">{{ entry.value }}</span
        >. {{ entry.reason }}
      </p>
    }
    <div
      class="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-[var(--ptah-gap-controls)]"
    >
      <ptah-field label="Site" [error]="error()" errorRole="alert">
        <input
          #field
          type="text"
          ptahInput
          tone="mono"
          class="w-full min-w-0"
          autocomplete="off"
          spellcheck="false"
          dir="ltr"
          placeholder="https://example.com"
          [attr.aria-label]="'Site to add to ' + groupLabel()"
          [value]="value()"
          (input)="onInput(field.value)"
          (keydown.enter)="$event.preventDefault(); add()"
        />
      </ptah-field>
      <button
        type="button"
        ptahButton
        variant="secondary"
        class="[--ptah-control-h-sm:var(--ptah-field-h-md)]"
        [attr.aria-label]="'Add site to ' + groupLabel()"
        (click)="add()"
      >
        Add
      </button>
    </div>
  `,
})
export class BrowserSiteListComponent {
  readonly profileId = input.required<string>();
  readonly heading = input.required<string>();
  readonly description = input.required<string>();
  readonly sites = input.required<readonly string[]>();
  readonly rejected = input<readonly BrowserPolicyRejectedEntryView[]>([]);
  readonly sitesChange = output<readonly string[]>();

  protected readonly value = signal('');
  protected readonly error = signal<string | null>(null);
  protected readonly groupLabel = computed(
    () => `${this.heading()} for ${this.profileId()}`,
  );
  private readonly field =
    viewChild.required<ElementRef<HTMLInputElement>>('field');

  protected onInput(value: string): void {
    this.value.set(value);
    this.error.set(null);
  }

  protected add(): void {
    const site = parseSite(this.value());
    if (site === null) {
      this.error.set(
        'Enter only the scheme and the host, for example https://example.com or https://*.example.com.',
      );
    } else if (this.sites().includes(site)) {
      this.error.set('This site is already in the list.');
    } else {
      this.value.set('');
      this.sitesChange.emit([...this.sites(), site]);
    }
    this.field().nativeElement.focus();
  }

  protected remove(site: string): void {
    this.sitesChange.emit(this.sites().filter((entry) => entry !== site));
    // The removed row held the focus.
    this.field().nativeElement.focus();
  }
}
