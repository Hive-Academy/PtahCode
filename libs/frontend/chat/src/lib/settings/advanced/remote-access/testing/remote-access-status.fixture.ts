import { signal } from '@angular/core';
import type { RemoteAccessStatusView } from '@ptah-extension/shared';
import type { PtahClock } from '@ptah-extension/ui';

/** A dummy pairing code. Specs assert that it never leaves the U2 panel (design 4.3). */
export const DUMMY_CODE = '7K3M-Q9XD';

/** A full status view (plan 4.12) for S3; each spec overrides what its state needs. */
export function makeStatus(overrides: Partial<RemoteAccessStatusView> = {}): RemoteAccessStatusView {
  return {
    revision: 1,
    state: 'tailnet-available',
    enabled: true,
    mode: 'managed',
    tailscale: { state: 'ready', version: '1.80.0', consentUrl: null },
    ports: { local: 51901, tailnet: 8443 },
    urls: {
      tailnet: 'https://my-laptop.tail1234.ts.net:8443',
      loopback: 'http://127.0.0.1:51901',
    },
    newConnectionsPaused: false,
    hostRewritten: false,
    conflict: null,
    blockedReason: null,
    funnelPort: null,
    startupCause: null,
    exposure: null,
    manual: { origin: null, exclusiveConfirmed: false, discovered: null, serveCommand: null },
    storeError: null,
    removal: null,
    pairing: { state: 'none', kind: null, expiresAt: null, canceledBy: null, storePath: null },
    pause: null,
    lastPaired: null,
    counts: { connectedSockets: 0, pairedDevices: 0 },
    notice: null,
    ...overrides,
  };
}

/** S10 as the host emits it: managed, local-only, paused, no tailnet URL (`statusView`). */
export function suspendedStatus(
  overrides: Partial<RemoteAccessStatusView> = {},
): RemoteAccessStatusView {
  return makeStatus({
    state: 'local-only',
    newConnectionsPaused: true,
    urls: { tailnet: null, loopback: 'http://127.0.0.1:51901' },
    ...overrides,
  });
}

/** The S0 (off) status. */
export function offStatus(overrides: Partial<RemoteAccessStatusView> = {}): RemoteAccessStatusView {
  return makeStatus({
    state: 'stopped',
    enabled: false,
    mode: null,
    urls: { tailnet: null, loopback: null },
    ...overrides,
  });
}

/** A fake `PTAH_CLOCK` for components that hold the shared clock. */
export function fakeClock(start = Date.now()): PtahClock & { set(ms: number): void } {
  const now = signal(start);
  return {
    now: now.asReadonly(),
    acquire: () => () => undefined,
    set: (ms: number) => now.set(ms),
  };
}
