import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { ProviderMarkComponent, SurfaceCardComponent } from '@ptah-extension/ui';

let nextNameId = 0;

@Component({
  selector: 'ptah-provider-vendor-group',
  standalone: true,
  imports: [SurfaceCardComponent, ProviderMarkComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'block min-w-0 self-start',
    role: 'group',
    '[attr.aria-labelledby]': 'nameId',
    'data-testid': 'provider-vendor-group',
  },
  template: `
    <ptah-surface-card variant="card" density="compact" tone="neutral" [spine]="false">
      <div class="grid grid-cols-1 gap-ptah-inline">
        <div
          class="flex min-h-[40px] items-center gap-ptah-inline"
          data-testid="provider-vendor-group-header"
        >
          <ptah-provider-mark size="md" [providerId]="markProviderId()" />
          <p
            [id]="nameId"
            class="break-words text-sm font-semibold leading-snug text-base-content"
            data-testid="provider-vendor-group-name"
          >
            {{ vendorLabel() }}
          </p>
        </div>
        <ng-content />
      </div>
    </ptah-surface-card>
  `,
})
export class ProviderVendorGroupComponent {
  readonly vendorLabel = input.required<string>();
  readonly markProviderId = input.required<string>();

  protected readonly nameId = `provider-vendor-group-name-${++nextNameId}`;
}
