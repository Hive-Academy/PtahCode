import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import {
  atLimitBadge,
  healthyBadge,
  nearLimitBadge,
  staleBadge,
  type LimitBadgeIcon,
  type LimitBadgeVm,
  type LimitRowVm,
} from '@ptah-extension/shared';
import {
  CircleCheck,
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
  'circle-check': CircleCheck,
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
  styles: `
    /* The badge joins the family type scale (design-spec §4, D4/C3): 12 px at
       weight 600, the same as every other strong label on a card. Re-pointing
       the two caption custom properties on this host reaches
       \`ptah-badge.css\`, which reads them, and changes nothing outside this
       component: no new token, no global edit. */
    :host {
      max-width: 100%;
      --ptah-text-caption-size: 0.75rem;
      --ptah-text-caption-weight: 600;
    }
    [ptahBadge] {
      height: auto;
      white-space: normal;
      overflow-wrap: break-word;
    }
  `,
  template: `
    <span
      ptahBadge
      size="xs"
      [tone]="badge().tone"
      class="inline-flex items-center gap-0.5 focus-visible:outline focus-visible:outline-base-content"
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
      <span [class.sr-only]="compact() && icon() !== null">{{ badge().text }}</span>
    </span>
  `,
})
export class PlanLimitBadgeComponent {
  readonly badge = input.required<LimitBadgeVm>();
  /**
   * Icon only, with the word kept for a screen reader. For the rail's row
   * status column, which is 2.75rem wide: the word would take the width the
   * bar needs, and the card's metric zone states it in full anyway. A badge
   * with no icon keeps its word, because an empty mark says nothing.
   */
  readonly compact = input(false);
  protected readonly icon = computed(() => {
    const icon = this.badge().icon;
    return icon === null ? null : ICONS[icon];
  });
}

/**
 * Only fresh, measured readings qualify for a healthy status. `stale` is
 * checked before tone so an aged reading keeps its own cue instead of
 * reading as plain "Near limit" (code-logic-review.md finding 4). An `err`
 * tone with no row badge (for example an estimate at 100%) still gets a
 * word, never a red ring or bar with nothing beside it.
 */
export function statusBadgeFor(row: LimitRowVm): LimitBadgeVm | null {
  if (row.badges.length > 0) return row.badges[0];
  if (row.stale) return staleBadge(row.updatedTitle);
  if (row.tone === 'err') return atLimitBadge(row.resetRelative, row.resetAbsolute, row.stripes);
  if (row.tone === 'warn') return nearLimitBadge(row.measuredPercent ?? row.percent ?? 0);
  if (row.tone === 'ok' && !row.dimmed && row.percent !== null && !row.stripes) return healthyBadge();
  return null;
}
