import type {
  BackgroundEligibilityDecisionOptions,
  BackgroundEligibilityService,
} from '@ptah-extension/agent-sdk';
import {
  ANTHROPIC_DIRECT_PROVIDER_ID,
  mapBackgroundAdmissionCause,
  providerRuntimeFor,
  type BackgroundAdmissionCause,
  type BackgroundRole,
  type BackgroundRoleCell,
} from '@ptah-extension/shared';
import { RpcUserError } from '@ptah-extension/vscode-core';

export class BackgroundPinNotSaveableError extends RpcUserError {
  readonly refusal: ReturnType<typeof mapBackgroundAdmissionCause>;

  constructor(
    override readonly cause: BackgroundAdmissionCause,
    readonly blockingCell?: BackgroundRoleCell,
  ) {
    const refusal = mapBackgroundAdmissionCause(cause);
    const reason = 'code' in refusal.router ? refusal.router.code : cause;
    const detail = blockingCell ? `${blockingCell}: ${reason}` : reason;
    super(
      `The background provider cannot be saved (${detail}).`,
      refusal.router.cause === 'auth' ? 'AUTH_REQUIRED' : 'MODEL_NOT_AVAILABLE',
    );
    this.refusal = refusal;
  }
}

export async function assertBackgroundPinSaveable(
  eligibility: Pick<BackgroundEligibilityService, 'decideRole'>,
  role: BackgroundRole,
  value: unknown,
  options?: Omit<BackgroundEligibilityDecisionOptions, 'isSavedPin'>,
): Promise<void> {
  if (value == null) return;
  if (typeof value !== 'string') {
    throw new RpcUserError(
      'The background provider must be a string.',
      'INVALID_PARAMS',
    );
  }
  const pin = value.trim();
  if (!pin) return;

  // Direct Anthropic uses the Claude picker id in the matrix. Persist the
  // original pin, just as the router retains its original target id.
  const providerId = pin === ANTHROPIC_DIRECT_PROVIDER_ID ? 'claude-cli' : pin;
  let decision;
  try {
    decision = await eligibility.decideRole(role, providerId, options);
  } catch {
    throw new RpcUserError(
      'Could not check background provider eligibility.',
      'MODEL_NOT_AVAILABLE',
    );
  }
  if (decision.saveable) return;

  const error = new BackgroundPinNotSaveableError(
    decision.cause ?? 'unsupported-on-host',
    decision.blockingCell,
  );
  // Existing SDK pins can be saved before credentials are available. The
  // shared decision checks role and host support before reaching these causes.
  if (
    providerRuntimeFor(providerId) === 'claude-sdk' &&
    (error.refusal.router.cause === 'auth' || error.refusal.router.cause === 'unreachable')
  ) {
    return;
  }
  throw error;
}
