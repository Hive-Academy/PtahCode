import type {
  BackendCapability,
  BackendCapture,
  BackendErrorCode,
  BackendMonitor,
  BackendResult,
  CaptureResult,
  DesktopBackend,
  DesktopCapabilities,
  DesktopCaptureProof,
  DesktopControlError,
  DesktopGateGrant,
  DesktopGateRefusalReason,
  DesktopOperation,
  DesktopPlatform,
  OperationCapability,
  Result,
  SessionHandle,
} from '@ptah-extension/desktop-control-contracts';
import {
  abortedErrorCode,
  capMonitorsKeepingPrimary,
  fail,
  isBackendCapability,
  isBackendErrorCode,
  isRecord,
  isValidSession,
  validateAndCopyCapture,
  validateAndCopyMonitor,
} from './desktop-control-validators';
import {
  buildUnavailableCapabilities,
  createDesktopError,
  formatUnsupportedReason,
} from './messages';
import { deriveMonitorId } from './monitor-id';
import { DESKTOP_OPERATIONS, MONITOR_ID_PATTERN } from './operations';

const PREREQUISITE_MONITOR_OPS: ReadonlySet<DesktopOperation> = new Set([
  'captureScreen',
  'captureRegion',
  'movePointer',
  'drag',
]);

export function raceWithSignal<T>(
  rawPromise: Promise<T>,
  signal?: AbortSignal,
  trackWork?: (work: Promise<unknown>) => void,
): Promise<
  { readonly aborted: true } | { readonly aborted: false; readonly value: T }
> {
  const promise = Promise.resolve(rawPromise);
  // Observe rejection immediately so synchronous aborts never produce unhandled rejections.
  promise.catch(() => {
    // degradation-audit: optional-capability - marks the rejection as observed;
    // the branches below still reject to the caller unless the signal aborted.
    return undefined;
  });
  trackWork?.(promise);

  if (!signal) {
    return promise.then((value) => ({ aborted: false as const, value }));
  }
  if (signal.aborted) {
    return Promise.resolve({ aborted: true as const });
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      resolve({ aborted: true });
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        if (settled) return;
        settled = true;
        resolve({ aborted: false, value });
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        if (settled) return;
        settled = true;
        if (signal.aborted) {
          resolve({ aborted: true });
        } else {
          reject(err);
        }
      },
    );
  });
}

export async function fetchCapabilities(
  backend: DesktopBackend,
  platform: DesktopPlatform,
  signal?: AbortSignal,
  trackWork?: (work: Promise<unknown>) => void,
): Promise<DesktopCapabilities> {
  if (signal?.aborted) {
    return buildUnavailableCapabilities(platform);
  }
  try {
    const raced = await raceWithSignal(
      backend.getCapabilities(signal),
      signal,
      trackWork,
    );
    if (raced.aborted || signal?.aborted) {
      return buildUnavailableCapabilities(platform);
    }
    const rawCaps: unknown = raced.value;
    if (!isRecord(rawCaps)) {
      return buildUnavailableCapabilities(platform);
    }

    const parsed: Partial<Record<DesktopOperation, BackendCapability>> = {};
    for (const op of DESKTOP_OPERATIONS) {
      const value = rawCaps[op];
      if (!isBackendCapability(value)) {
        return buildUnavailableCapabilities(platform);
      }
      parsed[op] = value;
    }

    const listSupported = parsed.listMonitors === true;
    const operations: Partial<Record<DesktopOperation, OperationCapability>> =
      {};

    for (const op of DESKTOP_OPERATIONS) {
      const cap = parsed[op] as BackendCapability;
      if (cap === true) {
        if (PREREQUISITE_MONITOR_OPS.has(op) && !listSupported) {
          operations[op] = {
            supported: false,
            category: 'prerequisite-missing',
            reason: formatUnsupportedReason('prerequisite-missing', platform),
          };
        } else {
          operations[op] = { supported: true };
        }
      } else {
        operations[op] = {
          supported: false,
          category: cap,
          reason: formatUnsupportedReason(cap, platform),
        };
      }
    }

    return {
      platform,
      operations: operations as Readonly<
        Record<DesktopOperation, OperationCapability>
      >,
    };
  } catch {
    return buildUnavailableCapabilities(platform);
  }
}

export async function checkOperationPreflight(
  backend: DesktopBackend,
  platform: DesktopPlatform,
  operation: DesktopOperation,
  session: SessionHandle,
  auth: DesktopGateGrant,
): Promise<DesktopControlError | undefined> {
  const capabilities = await fetchCapabilities(
    backend,
    platform,
    auth.signal,
    auth.trackWork,
  );
  if (auth.signal.aborted) {
    return createDesktopError(abortedErrorCode(auth.signal), operation);
  }
  const capability = capabilities.operations[operation];
  if (!capability.supported) {
    return createDesktopError(
      'unsupported',
      operation,
      capability.category,
      capabilities.platform,
    );
  }
  if (!isValidSession(session)) {
    return createDesktopError('session-invalid', operation);
  }
  return undefined;
}

export function isValidMonitorId(value: unknown): value is string {
  return typeof value === 'string' && MONITOR_ID_PATTERN.test(value);
}

export function resolveMonitorById(
  monitors: readonly BackendMonitor[],
  monitorId: string,
): BackendMonitor | undefined {
  for (const monitor of monitors) {
    if (deriveMonitorId(monitor.nativeId) === monitorId) {
      return monitor;
    }
  }
  return undefined;
}

export function unwrapBackendResult<T>(
  raw: unknown,
  operation: DesktopOperation,
  notifyFailure: (op: DesktopOperation) => void,
): Result<T> {
  if (!isRecord(raw) || typeof raw['ok'] !== 'boolean') {
    notifyFailure(operation);
    return fail('backend-failure', operation);
  }

  if (raw['ok']) {
    return { ok: true, value: raw['value'] as T };
  }

  const rawCode = raw['code'];
  const code: BackendErrorCode = isBackendErrorCode(rawCode)
    ? rawCode
    : 'backend-failure';
  if (code === 'backend-failure') {
    notifyFailure(operation);
  }
  return fail(code, operation);
}

export async function readValidatedMonitors(
  backend: DesktopBackend,
  session: SessionHandle,
  operation: DesktopOperation,
  signal: AbortSignal,
  notifyFailure: (op: DesktopOperation) => void,
): Promise<Result<readonly BackendMonitor[]>> {
  try {
    const raw: unknown = await backend.listMonitors(session, signal);
    if (signal.aborted) {
      return fail(abortedErrorCode(signal), operation);
    }
    const normalized = unwrapBackendResult(raw, operation, notifyFailure);
    if (!normalized.ok) {
      return normalized;
    }

    if (!Array.isArray(normalized.value)) {
      notifyFailure(operation);
      return fail('backend-failure', operation);
    }

    const copied: BackendMonitor[] = [];
    const seenNativeIds = new Set<string>();
    const seenPublicIds = new Set<string>();
    let primaryCount = 0;

    for (const rawMonitor of normalized.value) {
      const monitor = validateAndCopyMonitor(rawMonitor);
      if (!monitor || seenNativeIds.has(monitor.nativeId)) {
        notifyFailure(operation);
        return fail('backend-failure', operation);
      }
      const publicId = deriveMonitorId(monitor.nativeId);
      if (seenPublicIds.has(publicId)) {
        notifyFailure(operation);
        return fail('backend-failure', operation);
      }
      seenNativeIds.add(monitor.nativeId);
      seenPublicIds.add(publicId);
      if (monitor.isPrimary) {
        primaryCount += 1;
      }
      copied.push(monitor);
    }

    if (primaryCount !== 1) {
      notifyFailure(operation);
      return fail('backend-failure', operation);
    }

    return { ok: true, value: capMonitorsKeepingPrimary(copied) };
  } catch {
    if (signal.aborted) {
      return fail(abortedErrorCode(signal), operation);
    }
    notifyFailure(operation);
    return fail('backend-failure', operation);
  }
}

export async function executeCaptureResult(
  operation: 'captureScreen' | 'captureRegion',
  monitorId: string,
  monitor: BackendMonitor,
  signal: AbortSignal,
  auth: DesktopGateGrant,
  noteFullCapture: boolean,
  revalidateGrant: (
    auth: DesktopGateGrant,
  ) => DesktopGateRefusalReason | undefined,
  notifyFailure: (op: DesktopOperation) => void,
  call: () => Promise<BackendResult<BackendCapture>>,
): Promise<Result<CaptureResult>> {
  try {
    const raw: unknown = await call();
    if (signal.aborted) {
      return fail(abortedErrorCode(signal), operation);
    }
    const normalized = unwrapBackendResult(raw, operation, notifyFailure);
    if (!normalized.ok) {
      return normalized;
    }

    const validated = validateAndCopyCapture(normalized.value, monitor);
    if (!validated) {
      notifyFailure(operation);
      return fail('backend-failure', operation);
    }

    const postError = revalidateGrant(auth);
    if (postError) {
      return fail(postError, operation);
    }

    if (noteFullCapture && validated.isFullMonitor) {
      const proof: DesktopCaptureProof = {
        monitorId,
        raster: validated.capture.raster,
        physicalSize: monitor.physicalSize,
        mimeType: validated.capture.mimeType,
        byteLength: validated.capture.data.byteLength,
      };
      const captureId = auth.completeCapture?.(proof);
      if (typeof captureId !== 'string' || captureId.length === 0) {
        notifyFailure(operation);
        return fail('backend-failure', operation);
      }
    }

    return {
      ok: true,
      value: {
        monitorId,
        monitorOrigin: {
          x: monitor.bounds.x,
          y: monitor.bounds.y,
        },
        raster: validated.capture.raster,
        scaleFactor: monitor.scaleFactor,
        mimeType: validated.capture.mimeType,
        data: validated.capture.data,
      },
    };
  } catch {
    if (signal.aborted) {
      return fail(abortedErrorCode(signal), operation);
    }
    notifyFailure(operation);
    return fail('backend-failure', operation);
  }
}

export async function executeVoid(
  operation: DesktopOperation,
  signal: AbortSignal,
  notifyFailure: (op: DesktopOperation) => void,
  call: () => Promise<BackendResult<void>>,
): Promise<Result<void>> {
  try {
    const raw: unknown = await call();
    if (signal.aborted) {
      return fail(abortedErrorCode(signal), operation);
    }
    const normalized = unwrapBackendResult(raw, operation, notifyFailure);
    if (!normalized.ok) {
      return normalized;
    }
    return { ok: true, value: undefined };
  } catch {
    if (signal.aborted) {
      return fail(abortedErrorCode(signal), operation);
    }
    notifyFailure(operation);
    return fail('backend-failure', operation);
  }
}
