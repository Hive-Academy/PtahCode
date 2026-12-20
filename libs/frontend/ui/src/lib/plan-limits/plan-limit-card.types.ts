import type {
  LimitBadgeVm,
  LimitPoolVm,
  PlanLimitPrimaryVm,
} from '@ptah-extension/shared';
import type { PtahDescriptionItem } from '../patterns/description-list/description-list.component';

/**
 * Zone 2 of the card (design-spec §2.2, §11). Declared in `@ptah-extension/shared`
 * beside `buildLimitPrimary`, which builds it for limit cards: `scope:shared`
 * may not depend on `scope:webview`, so the shape cannot live here. Re-exported
 * so a card consumer imports the whole view model from one place.
 */
export type { PlanLimitPrimaryVm };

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

/** One period of an API-key spend table ("Today", "$1.23", token counts). */
export interface PlanLimitSpendRow {
  readonly key: string;
  readonly label: string;
  /** "$1.23", "Not priced" or "—" (no activity in the period). */
  readonly cost: string;
  /** Some usage in the period had no known price: `cost` is a lower bound. */
  readonly lowerBound: boolean;
  /** Muted cost text ("Not priced", "—"). */
  readonly costMuted: boolean;
  readonly costTitle: string | null;
  readonly inputTokens: string;
  readonly outputTokens: string;
  readonly cacheReadTokens: string;
  readonly cacheWriteTokens: string;
  /** Cache reads and writes as one figure, for a one-line row. */
  readonly cacheTokens?: string;
}

/** Body of a provider that reports usage but no plan limits (design-spec §5.4). */
export interface PlanLimitUsageOnlyVm {
  /** Confirmed absence of usage. Omit when the record is unavailable. */
  readonly emptyState?: 'no-usage';
  /** "Grok does not report plan limits. Showing usage from this machine." */
  readonly reason: string;
  readonly cells: readonly PlanLimitUsageCell[];
  /** Dense one-liner: "Usage only · $0.0123 · 14.2k tok". */
  readonly summary: string;
  /** API-key owner: spend recorded by Ptah per period (today, 7 days, 30 days). */
  readonly spendRows?: readonly PlanLimitSpendRow[];
  /** The first period, whose cost the card shows as its primary figure. */
  readonly promotedSpendRow?: PlanLimitSpendRow;
  /** Explains the lower-bound mark when a spend row carries it. */
  readonly spendNote?: string | null;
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
  /** One worst-state badge, rendered beside the primary metric (§1.1). */
  readonly status: LimitBadgeVm | null;
  /**
   * Zone 2: the worst window's percent, or the usage-only headline figure.
   * `null` only when the card has nothing to put there.
   */
  readonly primary: PlanLimitPrimaryVm | null;
  readonly sourceBadge: LimitBadgeVm | null;
  readonly pools: readonly LimitPoolVm[];
  readonly usageOnly: PlanLimitUsageOnlyVm | null;
  /** A retry cooldown or status notice that must stay visible. */
  readonly notice: string | null;
  readonly updatedText: string | null;
  readonly updatedTitle: string | null;
  readonly details: readonly PtahDescriptionItem[];
  readonly action: PlanLimitCardAction | null;
}
