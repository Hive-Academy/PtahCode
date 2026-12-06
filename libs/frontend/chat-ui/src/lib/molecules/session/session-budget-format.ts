import { formatNumber } from '@angular/common';
import type { SessionBudgetState } from '@ptah-extension/shared';
import type { PtahMeterTone } from '@ptah-extension/ui';
import type { UsageTotal } from './session-usage-totals';
import {
  floorDecimal,
  formatUsageCost,
  formatUsageTokens,
  LOWER_BOUND_UNDER_CENT,
  usdCents,
} from './session-usage-format';
import {
  formatOptionalTokens,
  formatTokens,
} from './session-stats-format';

/**
 * Text the stats chips add for a session budget (TASK_2026_597 N7).
 * Pure functions: a `null` budget, or a measure a helper does not cover,
 * returns `null` so the chip stays exactly as without a budget.
 */

/** The figures the chips already show, used as the budget numerator. */
export interface BudgetChipFigures {
  /** The TOKENS chip label (`14.9M`, or `—`). */
  readonly tokensLabel: string;
  /** The snapshot's session cost; `null` when unknown. */
  readonly totalCost: number | null;
}

/** A configured dollar limit: `$30`, or `$12.50` when it has cents (shared cents rounding). */
export function formatBudgetUsd(limit: number): string {
  return Number.isInteger(limit) ? `$${limit}` : usdCents(limit).text;
}

/**
 * One cents result for a used dollar amount: the visible text and the spoken
 * form come from the same rounding, so the face and the detail never differ
 * ($1.005 is $1.01 in both). A lower bound under half a cent is the shared
 * `<$0.01+` form, which already says "lower bound" (`marked`), so the caller
 * adds no `≥` / "at least" of its own.
 */
export function budgetUsdAmount(
  value: number,
  lowerBound = false,
): { text: string; spoken: string; marked: boolean } {
  const { text, lessThanCent } = usdCents(value);
  if (lessThanCent && lowerBound) return { ...LOWER_BOUND_UNDER_CENT, marked: true };
  return lessThanCent
    ? { text: `<${text}`, spoken: `less than ${text}`, marked: false }
    : { text, spoken: text, marked: false };
}

/** A lower-bound dollar amount with its own `≥` mark unless the text already carries one. */
function lowerBoundUsd(value: number, mark: string): string {
  const amount = budgetUsdAmount(value, true);
  return amount.marked ? amount.text : `${mark}${amount.text}`;
}

/** `/ 50.0M` beside TOKENS when the budget is counted in tokens. */
export function tokensBudgetSuffix(
  budget: SessionBudgetState | null,
): string | null {
  return budget?.measure === 'tokens' || budget?.measure === 'weighted-tokens'
    ? `/ ${formatTokens(budget.limit)}`
    : null;
}

/** `/ $30` beside the COST badge when the budget is counted in dollars. */
export function costBudgetSuffix(
  budget: SessionBudgetState | null,
): string | null {
  return budget?.measure === 'cost'
    ? `/ ${formatBudgetUsd(budget.limit)}`
    : null;
}

/**
 * Replaces the COST value for the two fallbacks the snapshot cannot show:
 * a lower bound when some models are unpriced, and a weighted token
 * estimate when none is. `null` keeps the badge.
 */
export function costBudgetText(
  budget: SessionBudgetState | null,
): string | null {
  if (!budget || budget.used === null) return null;
  if (budget.measure === 'cost-lower-bound') {
    return `${lowerBoundUsd(budget.used, '≥ ')} / ${formatBudgetUsd(budget.limit)} (some models have no price)`;
  }
  if (budget.measure === 'weighted-fallback') {
    return `est. ${formatTokens(budget.used)} / ${formatTokens(budget.limit)} weighted tokens (no price for this model)`;
  }
  return null;
}

/**
 * "Session budget: …" line. The numerator is the chip's own figure for
 * `tokens` and `cost`; only the two fallbacks use the budget's `used`.
 */
export function budgetTooltip(
  budget: SessionBudgetState | null,
  figures: BudgetChipFigures,
): string | null {
  if (!budget || budget.percent === null) return null;
  let used: string;
  let limit: string;
  if (budget.measure === 'tokens' || budget.measure === 'weighted-tokens') {
    used = budget.measure === 'weighted-tokens'
      ? formatOptionalTokens(budget.used ?? undefined)
      : figures.tokensLabel;
    limit = formatTokens(budget.limit);
  } else if (budget.measure === 'weighted-fallback') {
    used = formatOptionalTokens(budget.used ?? undefined);
    limit = formatTokens(budget.limit);
  } else {
    const cost =
      budget.measure === 'cost' ? figures.totalCost : (budget.used ?? null);
    const lower = budget.measure === 'cost-lower-bound';
    used = cost === null ? '—' : lower ? lowerBoundUsd(cost, '≥ ') : budgetUsdAmount(cost).text;
    limit = formatBudgetUsd(budget.limit);
  }
  const label = budget.measure === 'tokens' ? 'Raw session tokens' : budget.measure === 'weighted-tokens' ? 'Weighted session tokens' : 'Session budget';
  return `${label}: ${Math.floor(budget.percent)}% used (${used} of ${limit}). At 50% Ptah lowers auto-compact; at 80% you can ask the agent to wrap up and hand off.`;
}

/** COST chip tooltip: the budget line unless the budget is counted in tokens. */
export function costTooltip(
  budget: SessionBudgetState | null,
  budgetLine: string | null,
): string | null {
  return budget?.measure === 'tokens' || budget?.measure === 'weighted-tokens' ? null : budgetLine;
}

/** TOKENS chip tooltip: the token breakdown, plus the budget line for `tokens`. */
export function tokensTooltip(
  budget: SessionBudgetState | null,
  budgetLine: string | null,
  breakdown: string,
): string {
  const line = budget?.measure === 'tokens' || budget?.measure === 'weighted-tokens' ? budgetLine : null;
  return line ? `${breakdown}\n\n${line}` : breakdown;
}

/** The expanded tiles use the same cents format as the rail. */
export function formatExpandedUsageCost(figure: Pick<UsageTotal, 'value' | 'state' | 'causes'>): string {
  return formatUsageCost(figure);
}

export const SDK_BUDGET_SCOPE = 'SDK usage only, CLI lanes are not counted';

export function inspectorBudgetDisplay(budget: SessionBudgetState) {
  const { measure, used, limit, percent, lowerBound, stage } = budget;
  const dollars = measure === 'cost' || measure === 'cost-lower-bound';
  const label = measure === 'weighted-fallback' ? 'Weighted tokens in place of cost'
    : measure === 'weighted-tokens' ? 'Weighted session tokens'
    : dollars ? 'Cost budget' : 'Raw session tokens';
  const compact = (value: number) => {
    if (!dollars) {
      return lowerBound ? formatUsageTokens({ value, state: 'exact', causes: [] }) : formatTokens(value);
    }
    if (!lowerBound && Number.isInteger(value)) return `$${value}`;
    return budgetUsdAmount(value, lowerBound).text;
  };
  // The `<$0.01+` amount already reads as a lower bound: no second mark.
  const usedMarked = dollars && used !== null && budgetUsdAmount(used, lowerBound).marked;
  const mark = lowerBound && !usedMarked ? '≥' : '';
  const spoken = lowerBound && !usedMarked ? 'at least ' : '';
  const percentText = percent === null ? '—' : `${Math.floor(percent)}%`;
  const numerator = used === null ? '—' : `${mark}${compact(used)}`;
  const limitText = dollars ? formatBudgetUsd(limit) : formatTokens(limit);
  const tone: PtahMeterTone = stage === 'limit' ? 'err' : stage === 'tighten' || stage === 'handoff' ? 'warn' : 'gold';
  const full = (value: number) =>
    dollars ? budgetUsdAmount(value).spoken : formatNumber(value, 'en-US', '1.0-0');
  // A token lower bound truncates; a cost lower bound uses the shared cents rounding.
  const usedFull = (value: number) => {
    if (dollars) return budgetUsdAmount(value, lowerBound).spoken;
    return full(lowerBound ? Number(floorDecimal(value, 0)) : value);
  };
  const amount = used === null ? 'Usage unavailable' : `${spoken}${usedFull(used)} of ${full(limit)}`;
  const percentDetail = percent === null ? '' : `${lowerBound ? 'at least ' : ''}${percentText} used. `;
  return {
    label, numerator, limitText, percent, percentText, stage, tone, lowerBound,
    detail: `${label}. ${percentDetail}${amount}. ${SDK_BUDGET_SCOPE}. Stage: ${stage}. At 50% Ptah lowers auto-compact; at 80% you can ask the agent to wrap up and hand off.`,
  };
}
