export const REMOTE_ACCESS_PORTS = {
  packaged: { local: 47811, tailnet: 47812 },
  dev: { local: 47821, tailnet: 47822 },
} as const;

export const BIND_HOST = '127.0.0.1' as const;

export const PAIRING = {
  codeTtlDefaultSec: 300,
  codeTtlMinSec: 60,
  codeTtlMaxSec: 900,
  attemptsPerCode: 5,
  globalFailureWindowMs: 10 * 60_000,
  globalFailureLimit: 10,
  pauseMs: 10 * 60_000,
  bodyMaxBytes: 4096,
  labelMaxChars: 64,
  revocationSettleMaxMs: 5_000,
} as const;

/**
 * The `/api/pair` body reason for a correct code presented at an authority the
 * code is not scoped to. `pair.js` repeats this literal to explain the refusal,
 * and `asset-parity.spec.ts` pins the two copies together. Every other refusal
 * keeps the uniform `rejected`, which is all an unauthenticated guesser learns.
 */
export const PAIR_WRONG_ADDRESS_REASON = 'wrong-address' as const;

export const STATUS_PUSH = { maxWaitMs: 250 } as const;
/** Structural validation only. Log client IDs through a host-generated reference. */
export const SAFE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * Set from the release Host header measurement. Unmeasured permits dev only.
 * Measured 2026-12-13 (S0/E1/E2, tailscale 1.106.5): `tailscale serve` keeps
 * the client Host header on HTTP and on the WebSocket upgrade.
 */
export const SERVE_HOST_HEADER: 'preserved' | 'rewritten' | 'unmeasured' =
  'preserved';

export const TOKENS = {
  prefix: 'ptr1',
  idChars: 12,
  secretBytes: 32,
  absoluteLifetimeMs: 30 * 86_400_000,
  idleLifetimeMs: 14 * 86_400_000,
  lastSeenSaveIntervalMs: 60_000,
} as const;

export const WS_LIMITS = {
  preAuthRawBytes: 4096,
  authTimeoutMs: 5_000,
  maxPayloadBytes: 32 * 1024 * 1024,
  backlogCloseBytes: 8 * 1024 * 1024,
  outboundWarnBytes: 4 * 1024 * 1024,
  maxAuthenticated: 8,
  maxPendingAuth: 4,
  pingIntervalMs: 30_000,
  pongTimeoutMs: 10_000,
  closeGraceMs: 2_000,
  revokeCloseWithinMs: 1_000,
} as const;

export const EXPOSURE = {
  checkIntervalMs: 60_000,
  freshnessMs: 180_000,
  cliTimeoutMs: 5_000,
  cliOutputMaxBytes: 1024 * 1024,
  quitRemovalBudgetMs: 5_000,
  minCliVersion: { major: 1, minor: 52 },
} as const;

export const HTTP_LIMITS = {
  requestTimeoutMs: 10_000,
  headersTimeoutMs: 10_000,
  keepAliveTimeoutMs: 5_000,
  maxHeadersCount: 64,
  maxConnections: 64,
} as const;

export const REMOTE_CLOSE = {
  PROTOCOL: 4400,
  UNAUTHORIZED: 4401,
  SLOW_CLIENT: 4408,
  DISABLED: 4410,
  TOO_MANY: 4429,
  OPENED_ELSEWHERE: 4411,
  MESSAGE_TOO_BIG: 1009,
} as const;
export type UnauthorizedReason =
  'expired' | 'revoked' | 'invalid' | 'auth-required' | 'auth-timeout';
export type DisabledReason = 'disabled' | 'funnel' | 'quit';
export type OriginKind = 'tailnet' | 'loopback';

export const STORAGE_FILES = {
  dir: 'remote-access',
  devices: 'devices.json',
  settings: 'remote-access.json',
} as const;
export const BROWSER_STORAGE_KEYS = {
  token: 'ptah.remote.deviceToken.v1',
  state: 'ptah.remote.webviewState.v1',
} as const;
export const REMOTE_PANEL_ID = 'ptah.panel.remote';

export const REMOTE_PING = {
  feature: 'ping',
  hostRateLimitMs: 1_000,
  wakeBurstMs: 250,
  minIntervalMs: 1_250,
  timeoutMinMs: 4_000,
  timeoutInitialMs: 5_000,
  timeoutMaxMs: 8_000,
  timeoutMultiplier: 3,
  stormCooldownMs: 30_000,
} as const;
