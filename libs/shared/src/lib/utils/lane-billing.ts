import type { PlanLimitOwnerSnapshot } from '../types/plan-limit.types';
import type { LaneBillingMode } from '../types/lane-facts.types';

/**
 * Billing mode of a lane from its owner snapshot: API-key evidence wins,
 * any plan window means a subscription, otherwise unknown.
 */
export function laneBillingMode(
  snapshot:
    | Pick<PlanLimitOwnerSnapshot, 'statusReason' | 'apiKeyUsage' | 'windows'> & {
        readonly owner?: { readonly identityKind?: string };
      }
    | null
    | undefined,
): LaneBillingMode {
  if (!snapshot) return 'unknown';
  if (
    snapshot.apiKeyUsage !== undefined ||
    snapshot.statusReason === 'api-key-no-subscription-quota' ||
    // A credential owner with no bound spend ledger carries neither field above.
    snapshot.owner?.identityKind === 'credential'
  ) {
    return 'api-key';
  }
  return snapshot.windows.length > 0 ? 'subscription' : 'unknown';
}
