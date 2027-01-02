import type {
  LocalHealthProviderId,
  LocalProviderHealthModel,
  ProviderLocalHealthResult,
} from '@ptah-extension/shared';
import { loopbackOrigin } from './loopback-origin';
import { requestLoopbackModels } from './stored-loopback-catalog';

/** The whole check, key read included, ends after this time. */
const HEALTH_TIMEOUT_MS = 8000;

/** Characters Node.js refuses in a header value (`checkInvalidHeaderChar`). */
const INVALID_HEADER_CHAR = /[^\t\x20-\x7e\x80-\xff]/;

export interface LocalProviderHealthInput {
  readonly providerId: LocalHealthProviderId;
  /** The saved or default address of the provider; a `/v1` suffix is allowed. */
  readonly baseUrl: string;
  /** The provider never serves a request without a key. */
  readonly requiresKey: boolean;
}

function baseOf(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '').replace(/\/v1$/, '');
}

/**
 * The origin to probe when `baseUrl` names a server on this computer, else
 * `undefined`. `localhost` is checked as 127.0.0.1: the saved spelling is
 * what a user copies from Unsloth Studio, and the probe still connects only
 * to a loopback literal.
 */
export function localHealthOrigin(baseUrl: string): string | undefined {
  return loopbackOrigin(baseOf(baseUrl), { mapLocalhost: true });
}

/**
 * The IPv6 loopback origin (`[::1]`, same scheme and port) to probe when
 * `baseUrl` names `localhost` and nothing answers at 127.0.0.1, because a
 * server can listen on only one of the two. `undefined` for a literal address.
 */
export function localHealthFallbackOrigin(baseUrl: string): string | undefined {
  const base = baseOf(baseUrl);
  if (!localHealthOrigin(base) || loopbackOrigin(base)) return undefined;
  // `base` is exactly `scheme://localhost[:port]`; the swap is checked again as a literal.
  return loopbackOrigin(base.replace('://localhost', '://[::1]'));
}

/**
 * `scheme://host:port` of an address that is not probed; never user info, path
 * or query. An `@` that the parser did not read as user info (such as
 * `http://user:12/34@host`) means the host can be part of a key, so nothing is shown.
 */
function shownAddress(baseUrl: string): string {
  try {
    const url = new URL(baseOf(baseUrl));
    if (baseUrl.includes('@') && !url.username && !url.password) return '';
    return url.host ? `${url.protocol}//${url.host}` : '';
  } catch {
    // degradation-audit: optional-capability — an address that does not parse is shown as empty, because its text can carry a key.
    return '';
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
 * `/v1/models` with the saved key; no retry (the user checks again). For
 * `localhost`, a second request goes to [::1] only when nothing answered at
 * 127.0.0.1, within the same time limit.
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
    // The origin that answered, once a fallback answers instead.
    let address = origin ?? shownAddress(input.baseUrl);
    const result = (
      state: ProviderLocalHealthResult['state'],
      extra: Partial<
        Pick<ProviderLocalHealthResult, 'models' | 'notLocal'>
      > = {},
    ): ProviderLocalHealthResult => ({
      providerId: input.providerId,
      state,
      address,
      ...extra,
      checkedAt: now().toISOString(),
    });
    if (!origin) return result('unavailable', { notLocal: true });

    const signal = AbortSignal.timeout(HEALTH_TIMEOUT_MS);
    const deadline = new Promise<never>((_, reject) => {
      signal.addEventListener(
        'abort',
        () => reject(Error('Health check timeout')),
        { once: true },
      );
    });
    // degradation-audit: optional-capability — the races below report the timeout; this only keeps a late rejection from being unhandled.
    deadline.catch(() => undefined);

    let key: string | undefined;
    try {
      key = await Promise.race([readKey(input.providerId), deadline]);
      signal.throwIfAborted();
    } catch {
      // degradation-audit: reported — a secret-store error or the key-read timeout is the `check-failed` state; the error text can carry secret material.
      return result('check-failed');
    }
    if (key && INVALID_HEADER_CHAR.test(key)) return result('check-failed');

    try {
      let answer = await requestLoopbackModels(origin, key, signal);
      const fallback = localHealthFallbackOrigin(input.baseUrl);
      // Only when nothing answered at 127.0.0.1 and time is left; the same signal bounds both.
      if (
        fallback &&
        'failure' in answer &&
        answer.failure === 'unreachable' &&
        !signal.aborted
      ) {
        // Set first: a broken answer that throws still came from [::1].
        address = fallback;
        const second = await requestLoopbackModels(fallback, key, signal);
        if ('failure' in second && second.failure === 'unreachable') {
          address = origin;
        } else {
          answer = second;
        }
      }
      if ('failure' in answer) {
        // Our timeout also ends the request without an answer; a busy server is not "not running".
        if (answer.failure === 'unreachable') {
          return result(signal.aborted ? 'check-failed' : 'unreachable');
        }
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
      if (anyLoaded) return result('ready', { models });
      // A dropped ID can be the loaded model, so "no model" would be a guess.
      return result(answer.skippedIds ? 'models-unrecognised' : 'no-model', {
        models,
      });
    } catch {
      // degradation-audit: reported — a broken answer is `unavailable`; running out of time while the answer arrives is `check-failed`.
      return result(signal.aborted ? 'check-failed' : 'unavailable');
    }
  };
}
