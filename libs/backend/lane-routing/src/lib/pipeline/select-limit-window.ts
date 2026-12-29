import { deriveLaneBurn } from '@ptah-extension/shared';
import type { RouteLimitWindow } from '../route-candidate-source.port';

const pressureRank = { none: 0, elevated: 1, high: 2 } as const;

/** Use the same ordering within a lane, within a pool and across possible pools. */
export function selectLimitWindow(
  windows: readonly (RouteLimitWindow | undefined)[],
  now: number,
  burnRatePenalty = true,
): RouteLimitWindow | undefined {
  let best: RouteLimitWindow | undefined;
  let bestRank = -1;
  for (const window of windows) {
    if (!window) continue;
    const burn = burnRatePenalty ? deriveLaneBurn(window, now) : undefined;
    const rank = pressureRank[burn?.pressure ?? 'none'];
    if (rank > bestRank || (rank === bestRank && (window.usedPct ?? -1) > (best?.usedPct ?? -1))) {
      best = window;
      bestRank = rank;
    }
  }
  return best;
}
