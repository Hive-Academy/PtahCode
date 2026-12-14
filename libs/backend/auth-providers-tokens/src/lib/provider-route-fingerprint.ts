import { createHash } from 'node:crypto';

/** Filesystem facts that identify a provider account home, as decimal strings. */
export interface ProviderRouteIdentity {
  readonly volumeId: string;
  readonly fileId: string;
  readonly birthtimeNs: string;
}

/** Stable identity digest of a provider account home. Input and output must never change: a
 *  changed digest would invalidate every persisted `route_fingerprint`. */
export function providerRouteFingerprint(identity: ProviderRouteIdentity): string {
  return createHash('sha256')
    .update(JSON.stringify([identity.volumeId, identity.fileId, identity.birthtimeNs]))
    .digest('hex');
}
