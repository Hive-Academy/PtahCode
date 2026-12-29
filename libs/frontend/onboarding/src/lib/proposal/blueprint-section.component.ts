import {
  ChangeDetectionStrategy,
  Component,
  input,
  model,
} from '@angular/core';
import { ChevronDown, LucideAngularModule } from 'lucide-angular';
import { PtahBadgeDirective } from '@ptah-extension/ui';

/**
 * One collapsible section of the blueprint preview: a heading with a button
 * that opens and closes it, and one "From blueprint" label for the whole
 * section. The button states what it does in words; the chevron only supports
 * them.
 */
@Component({
  selector: 'ptah-blueprint-section',
  standalone: true,
  imports: [LucideAngularModule, PtahBadgeDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <section
      class="rounded-[18px] border border-base-300 p-[var(--np-card-pad)]"
      data-glass-surface="content"
      [attr.aria-labelledby]="headingId()"
      [attr.data-testid]="'blueprint-section-' + sectionId()"
    >
      <div class="flex flex-wrap items-start justify-between gap-2">
        <h2 [id]="headingId()" class="m-0 np-section">
          <button
            type="button"
            class="ptah-bp-section-toggle flex min-h-[24px] items-center gap-2 rounded-md text-left"
            [attr.aria-expanded]="open()"
            [attr.aria-controls]="bodyId()"
            (click)="open.set(!open())"
          >
            <lucide-angular
              [img]="icons.chevron"
              class="size-4 shrink-0 transition-transform motion-reduce:transition-none"
              [class.-rotate-90]="!open()"
              aria-hidden="true"
            />
            <span>{{ heading() }}</span>
            <span class="sr-only">{{ open() ? '(open)' : '(closed)' }}</span>
          </button>
        </h2>
        @if (source(); as label) {
          <span ptahBadge tone="neutral" appearance="outline">{{ label }}</span>
        }
      </div>
      @if (lead(); as text) {
        <p class="mt-1 np-body np-measure text-base-content-muted">
          {{ text }}
        </p>
      }
      <div
        [id]="bodyId()"
        class="mt-[var(--np-space-item)] space-y-[var(--np-space-item)]"
        [hidden]="!open()"
      >
        <ng-content />
      </div>
    </section>
  `,
  styles: `
    .ptah-bp-section-toggle:focus-visible {
      outline: var(--ptah-focus-ring-width, 2px) solid
        var(--ptah-focus-ring-color, currentColor);
      outline-offset: var(--ptah-focus-ring-offset, 2px);
    }
  `,
})
export class BlueprintSectionComponent {
  protected readonly icons = { chevron: ChevronDown };
  readonly sectionId = input.required<string>();
  readonly heading = input.required<string>();
  /** One plain sentence under the heading that explains the section. */
  readonly lead = input<string | null>(null);
  /** The single source label of the section, for example "From blueprint: Paid community, v1.0.0". */
  readonly source = input<string | null>(null);
  readonly open = model(true);

  protected headingId = () => `bp-section-${this.sectionId()}`;
  protected bodyId = () => `bp-section-body-${this.sectionId()}`;
}
