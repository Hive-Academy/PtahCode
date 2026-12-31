import type {
  DesktopActiveWindow,
  DesktopCaptureProof,
  DesktopGrantRefusalReason,
  DesktopGrantResult,
  DesktopGrantState,
  DesktopHandoffOutcome,
  DesktopHandoffRefusalReason,
  DesktopHandoffStartResult,
  DesktopOperationClass,
  DesktopWaitingApprovalKind,
  SessionHandle,
} from '@ptah-extension/desktop-control-contracts';
import { getRefusalMessage } from './messages';
import { MONITOR_ID_PATTERN, isWaitingApprovalKind } from './operations';

export const MAX_TIMER_DELAY_MS = 2_147_483_647;
export const MAX_BOUNDED_RETIRED_ENTRIES = 256;

/** In UTF-16 units. A longer title or application name is cut, not refused. */
const MAX_WINDOW_TEXT_LENGTH = 128;
/**
 * Refuses control, format (bidi controls, zero width, BOM), surrogate,
 * private-use and unassigned characters, line or paragraph separators, and
 * the characters that draw as blank outside those categories (the combining
 * grapheme joiner, Hangul and Khmer fillers, the blank braille pattern): they
 * could hide or reorder the target that the user confirms.
 */
const UNSAFE_WINDOW_TEXT_PATTERN =
  /[\p{C}\p{Zl}\p{Zp}]|\u034f|\u115f|\u1160|\u17b4|\u17b5|\u2800|\u3164|\uffa0/u;
const VALID_CAPTURE_MIME_TYPES: ReadonlySet<DesktopCaptureProof['mimeType']> =
  new Set(['image/png', 'image/jpeg']);

export interface HandoffWaiter {
  readonly handoffId: string;
  readonly generation: number;
  readonly promise: Promise<DesktopHandoffOutcome>;
  readonly resolve: (outcome: DesktopHandoffOutcome) => void;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isNonEmptySession(session: unknown): session is SessionHandle {
  return typeof session === 'string' && session.trim().length > 0;
}

export function isTrustedDesktopSource(source: unknown): boolean {
  try {
    return isRecord(source) && source['kind'] === 'desktop';
  } catch {
    // degradation-audit: optional-capability - a source that throws on read is
    // not trusted, so the request is refused.
    return false;
  }
}

export function validateWaitingApprovalKind(
  raw: unknown,
): DesktopWaitingApprovalKind | undefined {
  return isWaitingApprovalKind(raw) ? raw : undefined;
}

export function normalizeClasses(
  raw: unknown,
): readonly DesktopOperationClass[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) {
    return undefined;
  }
  const seen = new Set<DesktopOperationClass>();
  for (const item of raw) {
    if (item !== 'capture' && item !== 'input') {
      return undefined;
    }
    seen.add(item);
  }
  const ordered: DesktopOperationClass[] = [];
  if (seen.has('capture')) ordered.push('capture');
  if (seen.has('input')) ordered.push('input');
  return Object.freeze(ordered);
}

function clampWindowText(raw: string): string {
  const text = raw.trim();
  if (text.length <= MAX_WINDOW_TEXT_LENGTH) return text;
  // Do not leave the first half of a surrogate pair at the cut.
  return text.slice(0, MAX_WINDOW_TEXT_LENGTH).replace(/[\uD800-\uDBFF]$/, '');
}

export function validateWindowInfo(
  raw: unknown,
): DesktopActiveWindow | undefined {
  if (!isRecord(raw)) return undefined;
  const rawTitle = raw['title'];
  const rawApp = raw['application'];
  if (typeof rawTitle !== 'string' || typeof rawApp !== 'string') {
    return undefined;
  }
  const title = clampWindowText(rawTitle);
  const application = clampWindowText(rawApp);
  if (title.length === 0 && application.length === 0) {
    return undefined;
  }
  if (
    UNSAFE_WINDOW_TEXT_PATTERN.test(title) ||
    UNSAFE_WINDOW_TEXT_PATTERN.test(application)
  ) {
    return undefined;
  }
  return Object.freeze({ title, application });
}

export function validateCaptureProof(
  raw: unknown,
): DesktopCaptureProof | undefined {
  if (!isRecord(raw)) return undefined;
  const monitorId = raw['monitorId'];
  const raster = raw['raster'];
  const physicalSize = raw['physicalSize'];
  const mimeType = raw['mimeType'];
  const byteLength = raw['byteLength'];

  if (typeof monitorId !== 'string' || !MONITOR_ID_PATTERN.test(monitorId)) {
    return undefined;
  }
  if (
    !VALID_CAPTURE_MIME_TYPES.has(mimeType as DesktopCaptureProof['mimeType'])
  ) {
    return undefined;
  }
  if (
    typeof byteLength !== 'number' ||
    !Number.isSafeInteger(byteLength) ||
    byteLength <= 0
  ) {
    return undefined;
  }
  if (!isRecord(raster) || !isRecord(physicalSize)) {
    return undefined;
  }
  const rx = raster['x'];
  const ry = raster['y'];
  const rw = raster['width'];
  const rh = raster['height'];
  const pw = physicalSize['width'];
  const ph = physicalSize['height'];
  if (
    typeof rx !== 'number' ||
    typeof ry !== 'number' ||
    typeof rw !== 'number' ||
    typeof rh !== 'number' ||
    typeof pw !== 'number' ||
    typeof ph !== 'number' ||
    !Number.isSafeInteger(pw) ||
    !Number.isSafeInteger(ph) ||
    pw <= 0 ||
    ph <= 0
  ) {
    return undefined;
  }
  if (rx !== 0 || ry !== 0 || rw !== pw || rh !== ph) {
    return undefined;
  }
  return Object.freeze({
    monitorId,
    raster: Object.freeze({ x: rx, y: ry, width: rw, height: rh }),
    physicalSize: Object.freeze({ width: pw, height: ph }),
    mimeType: mimeType as DesktopCaptureProof['mimeType'],
    byteLength,
  });
}

export function refuseGrant<T>(
  reason: DesktopGrantRefusalReason,
  holderLabel?: string,
): DesktopGrantResult<T> {
  const message = getRefusalMessage(reason);
  return {
    ok: false,
    refusal:
      holderLabel !== undefined
        ? { reason, message, holderLabel }
        : { reason, message },
  };
}

export function refuseHandoff(
  reason: DesktopHandoffRefusalReason,
  holderLabel?: string,
): DesktopHandoffStartResult {
  const message = getRefusalMessage(reason);
  return {
    ok: false,
    refusal:
      holderLabel !== undefined
        ? { reason, message, holderLabel }
        : { reason, message },
  };
}

export function createHandoffWaiter(
  handoffId: string,
  generation: number,
): HandoffWaiter {
  let resolveFn: ((outcome: DesktopHandoffOutcome) => void) | undefined;
  let settled = false;
  const promise = new Promise<DesktopHandoffOutcome>((resolve) => {
    resolveFn = resolve;
  });
  return {
    handoffId,
    generation,
    promise,
    resolve: (outcome: DesktopHandoffOutcome) => {
      if (settled) return;
      settled = true;
      resolveFn?.(outcome);
    },
  };
}

export function cloneAndFreezeState(
  state: DesktopGrantState,
): DesktopGrantState {
  const classes = Object.freeze([...state.classes]);
  const holder = state.holder
    ? Object.freeze({
        label: state.holder.label,
        ...(state.holder.agentName !== undefined
          ? { agentName: state.holder.agentName }
          : {}),
      })
    : undefined;
  const snapshot: DesktopGrantState = {
    status: state.status,
    epoch: state.epoch,
    captureEpoch: state.captureEpoch,
    classes,
    ...(state.since !== undefined ? { since: state.since } : {}),
    ...(state.idleExpiresAt !== undefined
      ? { idleExpiresAt: state.idleExpiresAt }
      : {}),
    ...(holder !== undefined ? { holder } : {}),
    ...(state.challengeId !== undefined
      ? { challengeId: state.challengeId }
      : {}),
    ...(state.challengeExpiresAt !== undefined
      ? { challengeExpiresAt: state.challengeExpiresAt }
      : {}),
    ...(state.handoffId !== undefined ? { handoffId: state.handoffId } : {}),
    ...(state.handoffGeneration !== undefined
      ? { handoffGeneration: state.handoffGeneration }
      : {}),
    ...(state.handoffExpiresAt !== undefined
      ? { handoffExpiresAt: state.handoffExpiresAt }
      : {}),
    ...(state.handoffHint !== undefined
      ? { handoffHint: state.handoffHint }
      : {}),
    ...(state.waitingApprovalName !== undefined
      ? { waitingApprovalName: state.waitingApprovalName }
      : {}),
    ...(state.recoveryHint !== undefined
      ? { recoveryHint: state.recoveryHint }
      : {}),
  };
  return Object.freeze(snapshot);
}

export function boundedSetAdd<T>(
  set: Set<T>,
  value: T,
  maxSize: number = MAX_BOUNDED_RETIRED_ENTRIES,
): T | undefined {
  let evicted: T | undefined;
  if (set.has(value)) {
    set.delete(value);
  } else if (set.size >= maxSize) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) {
      set.delete(oldest);
      evicted = oldest;
    }
  }
  set.add(value);
  return evicted;
}

export function boundedMapSet<K, V>(
  map: Map<K, V>,
  key: K,
  value: V,
  maxSize: number = MAX_BOUNDED_RETIRED_ENTRIES,
  protectedKey?: K,
): K | undefined {
  let evicted: K | undefined;
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= maxSize) {
    for (const candidate of map.keys()) {
      if (protectedKey !== undefined && candidate === protectedKey) {
        continue;
      }
      map.delete(candidate);
      evicted = candidate;
      break;
    }
  }
  map.set(key, value);
  return evicted;
}

export function validatePositiveTimeout(name: string, value: number): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > MAX_TIMER_DELAY_MS
  ) {
    throw new Error(
      `${name} must be a positive safe integer <= ${MAX_TIMER_DELAY_MS}.`,
    );
  }
  return value;
}

export function fnv1aHex(input: string, seed = 0x811c9dc5): string {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

export function isProbeReady(probe: unknown): boolean {
  try {
    if (!isRecord(probe) && typeof probe !== 'object') return false;
    if (probe === null) return false;
    const isReadyFn = (probe as { isReady?: unknown }).isReady;
    if (typeof isReadyFn !== 'function') {
      return false;
    }
    return isReadyFn.call(probe) === true;
  } catch {
    // degradation-audit: optional-capability - a probe that throws counts as
    // not ready, so desktop control is refused.
    return false;
  }
}

export function readValidClockMs(nowFn: () => number): number | undefined {
  try {
    const value = nowFn();
    return typeof value === 'number' && Number.isFinite(value) && value >= 0
      ? value
      : undefined;
  } catch {
    // degradation-audit: optional-capability - a clock that throws gives no
    // time; callers refuse with backend-failure when the time is undefined.
    return undefined;
  }
}

export function generatePrefixedId(
  idGenerator: () => string,
  prefix: string,
): string | undefined {
  try {
    const raw = idGenerator();
    return typeof raw === 'string' && raw.trim().length > 0
      ? `${prefix}-${raw.trim()}`
      : undefined;
  } catch {
    // degradation-audit: optional-capability - an ID generator that throws gives
    // no ID; callers refuse the grant, challenge or handoff without one.
    return undefined;
  }
}
