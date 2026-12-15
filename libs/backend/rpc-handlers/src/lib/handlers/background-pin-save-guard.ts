import type {
  BackgroundEligibilityDecisionOptions,
  BackgroundEligibilityService,
} from '@ptah-extension/agent-sdk';
import {
  BACKGROUND_PIN_SAVE_REFUSAL,
  type BackgroundPinSaveRefusal,
  mapBackgroundAdmissionCause,
  providerRuntimeFor,
  claudeConnectionProviderId,
  type BackgroundAdmissionCause,
  type BackgroundRole,
  type BackgroundRoleCell,
} from '@ptah-extension/shared';
import { RpcUserError } from '@ptah-extension/vscode-core';

export class BackgroundPinNotSaveableError extends RpcUserError implements BackgroundPinSaveRefusal {
  readonly [BACKGROUND_PIN_SAVE_REFUSAL] = true;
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

  // Translate legacy method names only for the facts lookup. The original pin
  // stays intact for workspace resolution, including ambiguous Anthropic pins.
  const providerId = pin === 'apiKey' || pin === 'claudeCli'
    ? claudeConnectionProviderId(pin)
    : pin;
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
