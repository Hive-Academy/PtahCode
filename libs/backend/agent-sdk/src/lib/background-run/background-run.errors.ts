import type { NetworkFailureSignal } from '../internal-query/network-failure';

export const BACKGROUND_RUN_ERROR_NAME = 'BackgroundRunError';

const messages = {
  auth: 'Background run authentication is unavailable.',
  quota: 'Background run provider quota is unavailable.',
  'not-installed': 'The background runtime is not installed.',
  'unsupported-on-host': 'The background runtime is unavailable on this host.',
  'deferred-provider': 'The provider is deferred for background runs.',
  'role-exception': 'The provider does not support this background role.',
  'phase-not-shipped': 'This background role is not available yet.',
  'model-unavailable': 'The requested background model is unavailable.',
  timeout: 'The background run timed out.',
  cancelled: 'The background run was cancelled.',
  'bad-output': 'The background run returned invalid output.',
  unreachable: 'The background run could not reach or stop its runtime.',
} as const;

export type BackgroundRunErrorCause = keyof typeof messages;
export type BackgroundRunStage = 'acquire' | 'start' | 'turn';
const sdkNetworkSignals = {
  'sdk-network-connection': 'connection',
  'sdk-network-dns': 'dns',
  'sdk-network-timeout': 'timeout',
  'sdk-network-http-5xx': 'http-5xx',
  'sdk-network-http-429': 'http-429',
} as const satisfies { [Signal in NetworkFailureSignal as `sdk-network-${Signal}`]: Signal };

export type BackgroundRunErrorCode =
  | keyof typeof sdkNetworkSignals
  | 'host-shutting-down'
  | 'ptah-mcp-unavailable'
  | 'mode-unconfirmed'
  | 'model-unconfirmed'
  | 'model-not-in-catalogue'
  | 'model-catalogue-unavailable'
  | 'signed-out'
  | 'stale-credentials'
  | 'active-provider-changed'
  | 'disconnected'
  | 'settlement-timeout'
  | 'queue-slot-timeout'
  | 'sdk-query-failed'
  | 'tool-event-limit';

export interface BackgroundRunErrorMetadata {
  readonly providerId: string;
  readonly jobId?: string;
  readonly retryAfterMs?: number;
  readonly stage?: BackgroundRunStage;
  readonly code?: BackgroundRunErrorCode;
}

export interface BackgroundRunFailure extends BackgroundRunErrorMetadata {
  readonly cause: BackgroundRunErrorCause;
}

export class BackgroundRunError extends Error implements BackgroundRunFailure {
  readonly providerId: string;
  readonly jobId?: string;
  readonly retryAfterMs?: number;
  readonly stage?: BackgroundRunStage;
  readonly code?: BackgroundRunErrorCode;

  constructor(override readonly cause: BackgroundRunErrorCause, metadata: BackgroundRunErrorMetadata) {
    super(messages[cause]);
    this.name = BACKGROUND_RUN_ERROR_NAME;
    this.providerId = metadata.providerId;
    this.jobId = metadata.jobId;
    this.retryAfterMs = metadata.retryAfterMs;
    this.stage = metadata.stage;
    this.code = metadata.code;
  }
}

export function isBackgroundRunError(error: unknown): error is BackgroundRunError {
  return error instanceof Error && error.name === BACKGROUND_RUN_ERROR_NAME;
}

/** Recover the SDK classifier's safe diagnostic signal from a routed failure. */
export function backgroundRunNetworkSignal(code: BackgroundRunErrorCode | undefined): NetworkFailureSignal | undefined {
  if (code && Object.hasOwn(sdkNetworkSignals, code)) {
    return sdkNetworkSignals[code as keyof typeof sdkNetworkSignals];
  }
  return undefined;
}

/** Keep provider failure metadata without forwarding the original error. */
export function backgroundProviderFailure(
  error: unknown,
): Pick<BackgroundRunFailure, 'cause' | 'retryAfterMs'> | undefined {
  if (!(error instanceof Error)) return undefined;
  if (error.name === 'ProviderAuthError' || error.name === 'AuthRequiredError') {
    return { cause: 'auth' };
  }
  if (error.name === 'ProviderQuotaError') {
    const retryAfterMs = 'retryAfterMs' in error ? error.retryAfterMs : undefined;
    return {
      cause: 'quota',
      retryAfterMs: typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) ? retryAfterMs : undefined,
    };
  }
  return undefined;
}
