import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { LucideAngularModule, type LucideIconData } from 'lucide-angular';
import { PtahButtonDirective } from '../button/button.directive';

export type PtahPanelState = 'loading' | 'empty' | 'error' | 'partial' | 'no-permission';

/**
 * `default` is the centered `surface-1` card. `compact` drops the card (no border, background or
 * block padding), aligns left to the container's gutter and sets the body in the 14 px body role,
 * for one-sentence empty states inside dense panes such as the Command Center rail.
 * The `partial` alert ignores density.
 */
export type PtahStatePanelDensity = 'default' | 'compact';

@Component({
  selector: 'ptah-state-panel', standalone: true, imports: [PtahButtonDirective, LucideAngularModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `@if (state() === 'partial') {
    <div class="alert alert-warning mb-4 text-xs rounded-[var(--ptah-card-radius)]" role="status"><div>
      @if (title()) { <h2 class="text-sm font-semibold">{{ title() }}</h2> }
      @if (body()) { <p class="mt-2">{{ body() }}</p> }
      @if (actionLabel()) { <button ptahButton type="button" class="mt-4" (click)="action.emit()">{{ actionLabel() }}</button> }
    </div></div>
    <ng-content />
  } @else if (density() === 'compact') { <section class="flex items-start gap-[var(--ptah-gap-inline)] text-left text-[length:var(--ptah-text-body-size)] leading-[var(--ptah-text-body-leading)] font-[number:var(--ptah-text-body-weight)]" data-density="compact" [attr.aria-busy]="state() === 'loading' ? 'true' : null" [attr.role]="state() === 'error' ? 'alert' : null">
    @if (state() === 'loading') { <h2 class="sr-only">{{ title() || 'Loading' }}</h2><div class="w-full space-y-3" aria-hidden="true"><div class="skeleton h-3 w-full"></div><div class="skeleton h-3 w-5/6"></div><div class="skeleton h-3 w-4/6"></div></div> }
    @else {
      @if (icon(); as panelIcon) { <lucide-angular [img]="panelIcon" class="size-[var(--ptah-icon-lg)] shrink-0 text-base-content-muted" aria-hidden="true" data-testid="state-panel-icon" /> }
      <div class="flex min-w-0 flex-col items-start gap-[var(--ptah-space-3)]">
        @if (title()) { <h2 class="text-[length:var(--ptah-text-group-title-size)] leading-[var(--ptah-text-group-title-leading)] font-[number:var(--ptah-text-group-title-weight)]">{{ title() }}</h2> }
        @if (body()) { <p class="m-0 text-base-content-muted">{{ body() }}</p> }
        @if (actionLabel()) { <button ptahButton variant="ghost" type="button" (click)="action.emit()">@if (actionIcon(); as btnIcon) {<lucide-angular [img]="btnIcon" aria-hidden="true" data-testid="state-panel-action-icon" />}{{ actionLabel() }}</button> }
      </div>
    }
  </section> } @else { <section class="surface-1 rounded-[var(--ptah-card-radius)] mx-auto min-h-32 max-w-sm px-4 py-10 text-center text-xs" [attr.aria-busy]="state() === 'loading' ? 'true' : null" [attr.role]="state() === 'error' ? 'alert' : null">
    @if (state() === 'loading') { <h2 class="sr-only">{{ title() || 'Loading' }}</h2><div class="space-y-3" aria-hidden="true"><div class="skeleton h-3 w-full"></div><div class="skeleton h-3 w-5/6"></div><div class="skeleton h-3 w-4/6"></div></div> }
    @else { @if (icon(); as panelIcon) { <lucide-angular [img]="panelIcon" class="mx-auto mb-3 block size-[var(--ptah-icon-lg)] text-base-content-muted" aria-hidden="true" data-testid="state-panel-icon" /> }
      @if (title()) { <h2 class="text-sm font-semibold">{{ title() }}</h2> } @if (body()) { <p class="mt-2 text-base-content-muted">{{ body() }}</p> }
      @if (actionLabel()) { <button ptahButton type="button" class="mt-4" (click)="action.emit()">{{ actionLabel() }}</button> }
    }
  </section> }`,
})
export class PtahStatePanelComponent {
  readonly state = input.required<PtahPanelState>();
  readonly title = input<string | null>(null);
  readonly body = input<string | null>(null);
  readonly actionLabel = input<string | null>(null);
  /** Optional decorative lucide icon: 20 px, muted, `aria-hidden`. Not rendered while loading or in the partial alert. */
  readonly icon = input<LucideIconData | null>(null);
  /** Layout density. `default` renders the original centered card unchanged. */
  readonly density = input<PtahStatePanelDensity>('default');
  /** Optional decorative icon for the compact action button (`aria-hidden`). Ignored by the default card. */
  readonly actionIcon = input<LucideIconData | null>(null);
  readonly action = output<void>();
}
