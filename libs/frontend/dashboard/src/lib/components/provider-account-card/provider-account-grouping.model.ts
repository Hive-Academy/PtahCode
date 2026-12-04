import {
  activeWindowExhaustion,
  activeEstimatedExhaustion,
  isActiveLimitEvidence,
  planOwnerProviderId,
  usedPercent,
  type PlanLimitOwnerSnapshot,
  type LocalTimeOptions,
} from '@ptah-extension/shared';
import { type PlanTileView, buildPlanTile } from './plan-tile-view.model';
import { isUnreadClaudeOwner } from './plan-owner.model';
export interface GroupedProviderAccount {
  readonly owner: PlanLimitOwnerSnapshot;
  readonly view: PlanTileView;
  readonly isSelectedProvider: boolean;
  readonly group: 'selected' | 'other' | 'withoutReadings';
  readonly groupingReason: string;
}
export function groupProviderAccounts(
  owners: readonly PlanLimitOwnerSnapshot[],
  activeProviderId: string,
  now: number,
  time: LocalTimeOptions,
) {
  // The chat provider id names a runtime (`antigravity-cli`); its plan owners
  // carry the provider-session profile (`antigravity`).
  const selectedOwnerId = planOwnerProviderId(activeProviderId);
  const seen = new Set<string>();
  const unique = owners.filter((owner) => {
    if (seen.has(owner.owner.key)) return false;
    seen.add(owner.owner.key);
    return true;
  });
  // One provider can list several accounts (a signed-out Claude account next
  // to the current one). Only the account in use is "Selected"; the rest are
  // grouped like any other account.
  const selectedKey = activeAccountKey(
    unique.filter(
      (owner) => owner.owner.providerId === selectedOwnerId && !isUnreadClaudeOwner(owner),
    ),
  );
  const records = unique
    .map<GroupedProviderAccount>((owner) => {
      const view = buildPlanTile(owner, now, time);
      const isSelectedProvider = owner.owner.key === selectedKey;
      const unreadClaude = isUnreadClaudeOwner(owner);
      const hasReading =
        owner.windows.some(
          (window) =>
            usedPercent(window.used) !== undefined ||
            (window.used?.kind === 'amount' && Number.isFinite(window.used.amount)) ||
            activeWindowExhaustion(window, now) !== undefined ||
            activeEstimatedExhaustion(window, now) !== undefined,
        ) ||
        view.accounting.length > 0 ||
        owner.ownerEvidence.some((evidence) =>
          isActiveLimitEvidence(evidence, now),
        ) ||
        (owner.cooldown?.until ?? 0) > now;
      const group = isSelectedProvider
        ? 'selected'
        : hasReading || unreadClaude
          ? 'other'
          : 'withoutReadings';
      return {
        owner,
        view,
        isSelectedProvider,
        group,
        groupingReason: isSelectedProvider
          ? 'Selected for chat'
          : hasReading
            ? 'Reported usage or active evidence'
            : unreadClaude
              ? 'No recent reading'
              : 'Without usage readings',
      };
    });
  return {
    selected: records.filter((record) => record.group === 'selected'),
    other: records.filter((record) => record.group === 'other'),
    withoutReadings: records.filter(
      (record) => record.group === 'withoutReadings',
    ),
  };
}

/**
 * The key of the account in use among one provider's owners. The snapshot
 * names no active account, so the account with a current reading wins over a
 * stale or session-less one, then the newest reading; a tie keeps snapshot
 * order (the first listed owner, as the chat plan ring does).
 */
function activeAccountKey(
  owners: readonly PlanLimitOwnerSnapshot[],
): string | null {
  let best: PlanLimitOwnerSnapshot | null = null;
  for (const owner of owners) {
    if (best === null || compareCurrency(owner, best) > 0) best = owner;
  }
  return best?.owner.key ?? null;
}

function compareCurrency(
  a: PlanLimitOwnerSnapshot,
  b: PlanLimitOwnerSnapshot,
): number {
  const current = Number(isCurrentReading(a)) - Number(isCurrentReading(b));
  if (current !== 0) return current;
  return readingTime(a) - readingTime(b);
}

function isCurrentReading(owner: PlanLimitOwnerSnapshot): boolean {
  return (
    owner.status === 'available' &&
    owner.staleSince === undefined &&
    owner.unavailableReason === undefined
  );
}

function readingTime(owner: PlanLimitOwnerSnapshot): number {
  const time = owner.readAt ?? owner.fetchedAt;
  return time !== undefined && Number.isFinite(time) ? time : -Infinity;
}
