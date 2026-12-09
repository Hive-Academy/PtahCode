import type { PlanLimitOwnerSnapshot } from '../types/plan-limit.types';
import type { LaneBillingMode } from '../types/lane-facts.types';

/**
 * Billing mode of a lane from its owner snapshot: API-key evidence wins,
 * any plan window means a subscription, otherwise unknown.
 */
export function laneBillingMode(
  snapshot:
    | Pick<PlanLimitOwnerSnapshot, 'statusReason' | 'apiKeyUsage' | 'windows'>
    | null
    | undefined,
): LaneBillingMode {
  if (!snapshot) return 'unknown';
  if (
    snapshot.apiKeyUsage !== undefined ||
    snapshot.statusReason === 'api-key-no-subscription-quota'
  ) {
    return 'api-key';
  }
  return snapshot.windows.length > 0 ? 'subscription' : 'unknown';
}
