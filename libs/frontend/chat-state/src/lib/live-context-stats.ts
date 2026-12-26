import {
  contextFillPercent,
  normalizeModelKey,
  trustedContextWindow,
  type SessionStatsLiveContext,
  type SessionStatsEntry,
} from '@ptah-extension/shared';
import type { LiveModelStatsPayload } from './tab-state.types';

/**
 * The prior live reading with `tokens` as its context fill, or `null` when
 * there is no prior reading for a named model or `tokens` is not a positive
 * finite count.
 *
 * The window is the prior reading's own capacity, used only when that
 * capacity names the same model and comes from a trusted source (SDK-native,
 * or a provider catalog with a provider id); otherwise the window is unknown
 * (`0`) and the percent is `0`.
 */
export function contextFillStats(
  prior: Pick<LiveModelStatsPayload, 'model' | 'contextCapacity'> | null | undefined,
  tokens: number | undefined,
): LiveModelStatsPayload | null {
  if (
    typeof tokens !== 'number' ||
    !Number.isFinite(tokens) ||
    tokens <= 0 ||
    prior == null ||
    prior.model.length === 0
  ) {
    return null;
  }
  const capacity = prior.contextCapacity;
  // SessionStatsLiveContext needs a number: 0 with contextWindow: 0 means "window unknown"; sessionContextCue controls display (implementation-plan.md Component 19).
  const contextWindow = trustedContextWindow(capacity, prior.model) ?? 0;
  return {
    model: prior.model,
    contextKnown: true,
    contextCapacity: capacity,
    contextUsed: tokens,
    contextWindow,
    contextPercent: contextFillPercent(tokens, contextWindow) ?? 0,
  };
}

/**
 * The live reading a `session:stats-live` estimate's `context` implies for a
 * tab. Antigravity reports its native capacity on the first model call and
 * may correct a stale window before the next result arrives.
 */
export function liveContextStats(
  prior: LiveModelStatsPayload | null | undefined,
  context: SessionStatsLiveContext,
  reading?: SessionStatsEntry['contextSnapshot'],
): LiveModelStatsPayload | null {
  if (
    prior &&
    normalizeModelKey(prior.model) !== normalizeModelKey(context.model)
  )
    return null;
  const capacity = reading?.contextCapacity;
  if (
    reading?.model === context.model &&
    reading.contextTokens === context.contextTokens &&
    capacity?.source === 'sdk-native' &&
    trustedContextWindow(capacity, context.model) !== null
  ) {
    return contextFillStats(reading, context.contextTokens);
  }
  return contextFillStats(prior, context.contextTokens);
}
