import type {
  LocalHealthProviderId,
  LocalProviderHealthModel,
  ProviderLocalHealthResult,
} from '@ptah-extension/shared';
import { requestLoopbackModels } from './stored-loopback-catalog';

/** The whole check, key read included, ends after this time. */
const HEALTH_TIMEOUT_MS = 8000;

export interface LocalProviderHealthInput {
  readonly providerId: LocalHealthProviderId;
  /** The saved or default address of the provider; a `/v1` suffix is allowed. */
  readonly baseUrl: string;
  /** The provider never serves a request without a key. */
  readonly requiresKey: boolean;
}

/**
 * The origin of `baseUrl` when it names a server on this computer by its
 * literal loopback address, else `undefined`. The literal spelling is
 * compared because URL parsing also accepts aliases and traversal.
 */
export function localHealthOrigin(baseUrl: string): string | undefined {
  const base = baseUrl.trim().replace(/\/+$/, '').replace(/\/v1$/, '');
  if (
    !/^https?:\/\/(?:127\.0\.0\.1|\[::1\])(?::[1-9][0-9]{0,4})?$/.test(base)
  ) {
    return undefined;
  }
  try {
    const origin = new URL(base).origin;
    // A port above 65535 fails to parse; a default port is dropped by URL.
    return origin;
  } catch {
    // degradation-audit: optional-capability — an address that does not parse is reported as not local; no request is made.
    return undefined;
  }
}

function modelsOf(
  rows: readonly {
    id: string;
    contextWindow: number | undefined;
    loaded?: boolean;
  }[],
): LocalProviderHealthModel[] {
  return rows.map(({ id, contextWindow, loaded }) => ({
    id,
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(loaded !== undefined ? { loaded } : {}),
  }));
}

/**
 * Health check of a built-in local model server (TASK_2027_049_93ca): is it
 * reachable, is the saved key accepted, and is a model loaded. One request to
 * `/v1/models` with the saved key; no retry (the user checks again).
 *
 * Never rejects. The key goes only to the validated loopback origin and never
 * appears in the result.
 */
export function createLocalProviderHealthProbe(
  readKey: (providerId: string) => Promise<string | undefined>,
  now: () => Date = () => new Date(),
) {
  return async function probe(
    input: LocalProviderHealthInput,
  ): Promise<ProviderLocalHealthResult> {
    const origin = localHealthOrigin(input.baseUrl);
    const result = (
      state: ProviderLocalHealthResult['state'],
      extra: Partial<
        Pick<ProviderLocalHealthResult, 'models' | 'notLocal'>
      > = {},
    ): ProviderLocalHealthResult => ({
      providerId: input.providerId,
      state,
      address: origin ?? input.baseUrl.trim(),
      ...extra,
      checkedAt: now().toISOString(),
    });
    if (!origin) return result('unavailable', { notLocal: true });

    const signal = AbortSignal.timeout(HEALTH_TIMEOUT_MS);
    try {
      const deadline = new Promise<never>((_, reject) => {
        signal.addEventListener(
          'abort',
          () => reject(Error('Health check timeout')),
          { once: true },
        );
      });
      // degradation-audit: optional-capability — the race below reports the timeout; this only keeps a late rejection from being unhandled.
      deadline.catch(() => undefined);
      const key = await Promise.race([readKey(input.providerId), deadline]);
      signal.throwIfAborted();
      const answer = await requestLoopbackModels(origin, key, signal);
      if ('failure' in answer) {
        if (answer.failure === 'unreachable') return result('unreachable');
        if (answer.failure === 'missing-key') return result('missing-key');
        if (answer.failure === 'refused') return result('bad-key');
        if (answer.failure !== 'empty') return result('unavailable');
      }
      // The server answered without a key, but chats with this provider always send one.
      if (!key && input.requiresKey) return result('missing-key');
      const models = 'models' in answer ? modelsOf(answer.models) : [];
      const reportsLoaded = models.some((model) => model.loaded !== undefined);
      const anyLoaded = reportsLoaded
        ? models.some((model) => model.loaded === true)
        : models.length > 0;
      return result(anyLoaded ? 'ready' : 'no-model', { models });
    } catch {
      // degradation-audit: reported — a broken answer, a secret-store error or the timeout is the `unavailable` state; the error text can carry secret material.
      return result('unavailable');
    }
  };
}
