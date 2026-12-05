import type { LimitBadgeVm, LimitPoolVm } from '@ptah-extension/shared';
import type { PtahDescriptionItem } from '../patterns/description-list/description-list.component';

/** A host-defined card action ("Go to chat", "Open Settings"). */
export interface PlanLimitCardAction {
  readonly kind: string;
  readonly label: string;
  readonly providerId: string;
}

/** One usage figure of a usage-only card ("Cost", "$0.0123", "est. API rates"). */
export interface PlanLimitUsageCell {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  readonly caption: string | null;
  /** Muted value text (e.g. "Cost unavailable"). */
  readonly muted: boolean;
}

/** Body of a provider that reports usage but no plan limits (design-spec §5.4). */
export interface PlanLimitUsageOnlyVm {
  /** "Grok does not report plan limits. Showing usage from this machine." */
  readonly reason: string;
  readonly cells: readonly PlanLimitUsageCell[];
  /** Dense one-liner: "Usage only · $0.0123 · 14.2k tok". */
  readonly summary: string;
}

/** Everything one plan-limit card renders; built by the host adapters. */
export interface PlanLimitCardVm {
  readonly id: string;
  readonly providerId: string;
  /** Visible provider/owner name. */
  readonly title: string;
  /** Plan and account line ("Max 20x · a6b0"); comfortable density only. */
  readonly accountLine: string | null;
  /** Short account chip ("#c91f"); dense density only. */
  readonly accountChip: string | null;
  readonly selected: boolean;
  /** One worst-state badge for the card header, or none. */
  readonly status: LimitBadgeVm | null;
  readonly sourceBadge: LimitBadgeVm | null;
  readonly pools: readonly LimitPoolVm[];
  readonly usageOnly: PlanLimitUsageOnlyVm | null;
  /** A retry cooldown or status notice that must stay visible. */
  readonly notice: string | null;
  readonly updatedText: string | null;
  readonly updatedTitle: string | null;
  readonly details: readonly PtahDescriptionItem[];
  readonly action: PlanLimitCardAction | null;
  /** Pooled provider: may span two grid columns with pools side by side. */
  readonly wide: boolean;
}
