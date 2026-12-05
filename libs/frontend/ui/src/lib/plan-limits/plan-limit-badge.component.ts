import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { LimitBadgeIcon, LimitBadgeVm } from '@ptah-extension/shared';
import {
  Clock,
  Info,
  LucideAngularModule,
  OctagonAlert,
  Radio,
  ShieldCheck,
  ShieldQuestionMark,
  Sigma,
  TriangleAlert,
  type LucideIconData,
} from 'lucide-angular';
import { PtahBadgeDirective } from '../badge/badge.directive';
import { PtahTooltipDirective } from '../button/tooltip.directive';

const ICONS: Readonly<Record<Exclude<LimitBadgeIcon, null>, LucideIconData>> = {
  'octagon-alert': OctagonAlert,
  'triangle-alert': TriangleAlert,
  clock: Clock,
  'shield-check': ShieldCheck,
  'shield-question': ShieldQuestionMark,
  sigma: Sigma,
  radio: Radio,
  info: Info,
};

/**
 * One plan-limit status badge (design-spec §6): icon + word, never colour
 * alone. Not a button; focusable so keyboard users reach its tooltip.
 */
@Component({
  selector: 'ptah-plan-limit-badge',
  standalone: true,
  imports: [LucideAngularModule, PtahBadgeDirective, PtahTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'inline-flex shrink-0' },
  template: `
    <span
      ptahBadge
      size="xs"
      [tone]="badge().tone"
      class="inline-flex items-center gap-0.5 whitespace-nowrap focus-visible:outline focus-visible:outline-base-content"
      role="group"
      tabindex="0"
      [attr.aria-label]="badge().text + '. ' + badge().title"
      [ptahTooltip]="badge().title"
      [attr.data-badge]="badge().id"
      data-testid="plan-limit-badge"
    >
      @if (icon(); as img) {
        <lucide-angular [img]="img" class="size-2.5" aria-hidden="true" />
      }
      {{ badge().text }}
    </span>
  `,
})
export class PlanLimitBadgeComponent {
  readonly badge = input.required<LimitBadgeVm>();
  protected readonly icon = computed(() => {
    const icon = this.badge().icon;
    return icon === null ? null : ICONS[icon];
  });
}
