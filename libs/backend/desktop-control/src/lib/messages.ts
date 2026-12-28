import type {
  DesktopCapabilities,
  DesktopControlError,
  DesktopErrorCode,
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

const ERROR_MESSAGES: Readonly<Record<DesktopErrorCode, string>> = {
  unsupported: 'Desktop control operation is not supported.',
  'invalid-argument': 'Invalid arguments for desktop control operation.',
  'monitor-not-found': 'Requested monitor was not found.',
  'out-of-bounds': 'Target coordinates or region are outside monitor bounds.',
  'consent-required': 'User consent is required for desktop control.',
  'session-invalid': 'Desktop control session handle is invalid.',
  'backend-failure': 'Desktop control backend operation failed.',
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

/** Builds a fixed-text `DesktopControlError` for the given code and operation. */
export function createDesktopError(
  code: DesktopErrorCode,
  operation: DesktopOperation,
  unsupportedCategory?: UnsupportedCategory,
  platform?: DesktopPlatform,
): DesktopControlError {
  const message =
    code === 'unsupported' && unsupportedCategory !== undefined
      ? formatUnsupportedReason(unsupportedCategory, platform ?? 'other')
      : getErrorMessage(code);
  return {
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
