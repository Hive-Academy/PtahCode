import type {
  DesktopCapabilities,
  DesktopControlError,
  DesktopErrorCode,
  DesktopGrantRefusalReason,
  DesktopHandoffRefusalReason,
  DesktopOperation,
  DesktopPlatform,
  OperationCapability,
  UnsupportedCategory,
} from '@ptah-extension/desktop-control-contracts';
import { DESKTOP_OPERATIONS } from './operations';

const KNOWN_PLATFORMS: ReadonlySet<DesktopPlatform> = new Set([
  'linux',
  'win32',
  'darwin',
  'other',
]);

const UNSUPPORTED_REASON_BUILDERS: Readonly<
  Record<UnsupportedCategory, (platform: DesktopPlatform) => string>
> = {
  'no-backend': (platform) =>
    `No desktop control backend is configured for platform '${platform}'.`,
  'not-implemented': (platform) =>
    `Desktop control operation is not implemented for platform '${platform}'.`,
  'prerequisite-missing': (platform) =>
    `Desktop control operation requires monitor listing, which is unavailable on platform '${platform}'.`,
  'backend-unavailable': (platform) =>
    `Desktop control backend is unavailable on platform '${platform}'.`,
  'delivery-not-verified': () => 'Capture delivery is not verified.',
};

const REFUSAL_MESSAGES: Readonly<Record<DesktopGrantRefusalReason, string>> = {
  'consent-required': 'User consent is required for desktop control.',
  'lease-held': 'Desktop control lease is held by another session.',
  revoked: 'Desktop control access has been revoked.',
  expired: 'Desktop control consent has expired.',
  'paused-for-user': 'Desktop control is paused for user handoff.',
  'input-not-consented':
    'Desktop input operations were not consented for this session.',
  'stale-capture':
    'A fresh desktop capture is required before pointer or coordinate input can continue.',
  'challenge-invalid': 'Desktop control consent challenge is invalid or stale.',
  'grant-active': 'A desktop control grant or challenge is already active.',
  'guard-missing': 'Desktop control approval guard is not installed.',
  'not-user': 'Desktop control consent can only be granted by the local user.',
  'backend-failure': 'Desktop control backend operation failed.',
};

const ERROR_MESSAGES: Readonly<Record<DesktopErrorCode, string>> = {
  unsupported: 'Desktop control operation is not supported.',
  'invalid-argument': 'Invalid arguments for desktop control operation.',
  'monitor-not-found': 'Requested monitor was not found.',
  'out-of-bounds': 'Target coordinates or region are outside monitor bounds.',
  'consent-required': REFUSAL_MESSAGES['consent-required'],
  'session-invalid': 'Desktop control session handle is invalid.',
  'lease-held': REFUSAL_MESSAGES['lease-held'],
  revoked: REFUSAL_MESSAGES['revoked'],
  expired: REFUSAL_MESSAGES['expired'],
  'paused-for-user': REFUSAL_MESSAGES['paused-for-user'],
  'input-not-consented': REFUSAL_MESSAGES['input-not-consented'],
  'stale-capture': REFUSAL_MESSAGES['stale-capture'],
  'guard-missing': REFUSAL_MESSAGES['guard-missing'],
  'backend-failure': REFUSAL_MESSAGES['backend-failure'],
};

/** Coerces an arbitrary platform value to a known `DesktopPlatform`. */
export function normalizePlatform(platform: DesktopPlatform): DesktopPlatform {
  return KNOWN_PLATFORMS.has(platform) ? platform : 'other';
}

/** Returns fixed host-controlled text explaining an unsupported capability category. */
export function formatUnsupportedReason(
  category: UnsupportedCategory,
  platform: DesktopPlatform,
): string {
  const safePlatform = normalizePlatform(platform);
  return UNSUPPORTED_REASON_BUILDERS[category](safePlatform);
}

/** Returns fixed host-controlled text for a `DesktopErrorCode`. */
export function getErrorMessage(code: DesktopErrorCode): string {
  return ERROR_MESSAGES[code];
}

/** Returns fixed host-controlled text for a `DesktopGrantRefusalReason` or `'unsupported'`. */
export function getRefusalMessage(reason: DesktopHandoffRefusalReason): string {
  return reason === 'unsupported'
    ? ERROR_MESSAGES.unsupported
    : REFUSAL_MESSAGES[reason];
}

const HOST_HOLDER_LABEL_PATTERN = /^holder-[0-9a-f]{8,16}$/;

/** Returns a validated host-issued opaque holder label, or `undefined` if untrusted. */
export function sanitizeHostHolderLabel(raw: unknown): string | undefined {
  return typeof raw === 'string' && HOST_HOLDER_LABEL_PATTERN.test(raw)
    ? raw
    : undefined;
}

/** Builds a fixed-text `DesktopControlError` for the given code and operation. */
export function createDesktopError(
  code: DesktopErrorCode,
  operation: DesktopOperation,
  unsupportedCategory?: UnsupportedCategory,
  platform?: DesktopPlatform,
  holderLabel?: string,
): DesktopControlError {
  const message =
    code === 'unsupported' && unsupportedCategory !== undefined
      ? formatUnsupportedReason(unsupportedCategory, platform ?? 'other')
      : getErrorMessage(code);
  const safeHolderLabel = sanitizeHostHolderLabel(holderLabel);
  return safeHolderLabel !== undefined
    ? {
        code,
        operation,
        message,
        holderLabel: safeHolderLabel,
      }
    : {
        code,
        operation,
        message,
      };
}

/** Builds a `DesktopCapabilities` map where every operation is `backend-unavailable`. */
export function buildUnavailableCapabilities(
  platform: DesktopPlatform,
): DesktopCapabilities {
  const safePlatform = normalizePlatform(platform);
  const reason = formatUnsupportedReason('backend-unavailable', safePlatform);
  const entry: OperationCapability = {
    supported: false,
    category: 'backend-unavailable',
    reason,
  };
  const operations: Partial<Record<DesktopOperation, OperationCapability>> = {};
  for (const op of DESKTOP_OPERATIONS) {
    operations[op] = entry;
  }
  return {
    platform: safePlatform,
    operations: operations as Readonly<
      Record<DesktopOperation, OperationCapability>
    >,
  };
}
