/**
 * OpenCode Go subscription plan-window quota (used-vs-limit percent against
 * rolling/weekly/monthly windows with reset times), separate from local
 * `opencode stats` (token/cost/project accounting; no quota endpoint).
 *
 * The Bearer token comes ONLY from a stored Ptah credential
 * (`credentialRef: { kind: 'provider-key', providerId: 'opencode-go' }`,
 * resolved by `PlanCredentialSource` to `IAuthSecretsService.getProviderKey`,
 * the same slot the OpenCode Go model proxy already uses, see
 * `api-key.strategy.ts`). There is no automatic discovery from OpenCode's
 * own `auth.json` or `opencode.db`: a user must explicitly enter a Go API
 * key in Ptah (see `opencode.ai/docs/console/go/` for how to obtain one).
 *
 * A rejected stored key (HTTP 401) is a sign-in-again answer
 * (`unsupported-auth`), not a service outage. A valid key with no Go
 * subscription (HTTP 403, `EntitlementError`) is `no-usage-source`.
 */
import { z } from 'zod';
import type { PlanLimitWindow } from '@ptah-extension/shared';
import type {
  PlanUsageReader,
  PlanUsageReading,
} from './plan-usage-reader.types';

export const OPENCODE_GO_USAGE_URL =
  'https://opencode.ai/inference/go/v1/usage';
const WindowSchema = z.object({
  percent: z.number().finite(),
  resetsAt: z.string().datetime({ offset: true }),
});
const UsageSchema = z.object({
  usage: z.object({
    rolling: WindowSchema,
    weekly: WindowSchema,
    monthly: WindowSchema,
  }),
});
const noPlan = (): PlanUsageReading => ({
  status: 'no-usage-source',
  windowSetEstablished: false,
  windows: [],
});
const unavailable = (): PlanUsageReading => ({
  status: 'service-unavailable',
  windowSetEstablished: false,
  windows: [],
});
/**
 * A rejected stored credential: the account needs a sign-in again. The same
 * state the Ollama Cloud reader uses for a rejected key.
 */
const authRejected = (): PlanUsageReading => ({
  status: 'unsupported-auth',
  windowSetEstablished: false,
  windows: [],
});

export function createOpenCodeGoPlanUsageReader(
  now: () => number = Date.now,
  fetcher: typeof fetch = fetch,
): PlanUsageReader {
  return async ({ signal, target, credential }) => {
    if (signal?.aborted) return unavailable();
    if (target.ownerRef.identityKind !== 'credential') return noPlan();
    const key = credential?.reveal().trim();
    if (!key) {
      return {
        status: 'unsupported-config',
        windowSetEstablished: false,
        windows: [],
      };
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5_000);
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    try {
      const response = await fetcher(OPENCODE_GO_USAGE_URL, {
        headers: { Authorization: `Bearer ${key}` },
        redirect: 'error',
        signal: controller.signal,
      });
      if (response.status === 401) return authRejected();
      if (response.status === 403) return noPlan();
      if (!response.ok) return unavailable();
      const parsed = UsageSchema.safeParse(await response.json());
      if (!parsed.success) return unavailable();
      const observedAt = now();
      const windows: PlanLimitWindow[] = (
        [
          ['rolling', 'five_hour', 'Go · 5-hour', 300],
          ['weekly', 'weekly', 'Go · Weekly', 10080],
          ['monthly', 'monthly', 'Go · Monthly', undefined],
        ] as const
      ).map(([source, kind, label, durationMins]) => ({
        key: kind,
        kind,
        label,
        ...(durationMins && { durationMins }),
        used: {
          kind: 'percent',
          percent: Math.max(
            0,
            Math.min(100, parsed.data.usage[source].percent),
          ),
        },
        usedSource: 'provider-api',
        usedObservedAt: observedAt,
        resetsAt: Date.parse(parsed.data.usage[source].resetsAt),
        resetSource: 'provider-api',
        observedAt,
      }));
      return {
        status: 'available',
        fetchedAt: observedAt,
        windowSetEstablished: true,
        windows,
      };
    } catch {
      // Network failure, abort/timeout or an unreadable body: the usage
      // service could not answer, which the UI shows as unavailable.
      return unavailable();
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
    }
  };
}
