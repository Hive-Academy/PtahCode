import type { SessionHandle } from '@ptah-extension/desktop-control-contracts';

/**
 * Brands a host-derived session identifier as a `SessionHandle`.
 * This is the sole cast to `SessionHandle`; callers must never pass untrusted arguments here.
 */
export function toSessionHandle(value: string): SessionHandle {
  return value as SessionHandle;
}
