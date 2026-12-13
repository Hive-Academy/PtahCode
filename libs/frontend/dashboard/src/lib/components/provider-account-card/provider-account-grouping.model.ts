import {
  CONNECTION_DISPLAY_NAMES,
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
// Codex discovery can return the same home ref for ChatGPT and API spend.
// Match the snapshot service's connection discriminator before deduplication.
export function apiConnection(owner: PlanLimitOwnerSnapshot) {
  const id = owner.owner.providerId;
  if (id === 'gemini-api' || id === 'codex-api') return id;
  return id === 'openai-codex' && owner.apiKeyUsage ? 'codex-api' : null;
}

export function accountId(owner: PlanLimitOwnerSnapshot): string {
  return `${apiConnection(owner) ?? owner.owner.providerId}:${owner.owner.key}`;
}

export function apiAccountTile(
  owner: PlanLimitOwnerSnapshot,
  providerId: 'gemini-api' | 'codex-api',
): PlanTileView {
  const label = CONNECTION_DISPLAY_NAMES[providerId];
  return {
    key: accountId(owner), providerId, label, titleName: label,
    titleQualifier: null, identity: 'API key', planBadge: null,
    statusPill: { text: 'Recorded by Ptah', tone: 'neutral' },
    statusNotice: null,
    action: { kind: 'add-key', label: 'Settings', providerId },
    primaryWindow: null, secondaryWindows: [], accounting: [], modelUsage: [],
    provenance: [], evidence: [], cooldown: null,
  };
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
  const byAccount = new Map<string, PlanLimitOwnerSnapshot>();
  for (const owner of owners) {
    const id = accountId(owner);
    const previous = byAccount.get(id);
    if (!previous || compareCurrency(owner, previous) > 0) byAccount.set(id, owner);
  }
  const unique = [...byAccount.values()];
  // One provider can list several accounts (a signed-out Claude account next
  // to the current one). Only the account in use is "Selected"; the rest are
  // grouped like any other account.
  const selectedKey = activeAccountKey(
    unique.filter(
      (owner) => (apiConnection(owner) ?? owner.owner.providerId) === selectedOwnerId &&
        !isUnreadClaudeOwner(owner),
    ),
  );
  const records = unique
    .map<GroupedProviderAccount>((owner) => {
      const api = apiConnection(owner);
      const view = api ? apiAccountTile(owner, api) : buildPlanTile(owner, now, time);
      const isSelectedProvider = accountId(owner) === selectedKey;
      const unreadClaude = isUnreadClaudeOwner(owner);
      const hasReading =
        api !== null ||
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
  return best ? accountId(best) : null;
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
  const time = owner.apiKeyUsage?.asOf ?? owner.readAt ?? owner.fetchedAt;
  return time !== undefined && Number.isFinite(time) ? time : -Infinity;
}
