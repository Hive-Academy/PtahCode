/**
 * Presentation of a lane result whose model is not resolved (TASK_2026_2402
 * review fix). `classifyLaneState` narrows such a lane to its most
 * restrictive pool, which is right for gating but wrong for display: the
 * lane may run on any pool. The display keeps every pool's windows, and a
 * limit that only some pools reached is never shown as blocking the lane.
 * Single-pool narrowing stays for a resolved model (no `poolAlternatives`).
 */
import type {
  ClassifiedWindow,
  LanePoolState,
  LaneStateResult,
} from '@ptah-extension/shared';

/** Pools that reached their limit while at least one other pool did not. */
export function partiallyExhaustedPools(
  result: LaneStateResult,
): readonly LanePoolState[] {
  const pools = result.poolAlternatives ?? [];
  const hit = pools.filter((pool) => pool.state === 'at-limit');
  return hit.length > 0 && hit.length < pools.length ? hit : [];
}

/** Every pool's windows, in pool order, each window once. */
function poolWindows(pools: readonly LanePoolState[]): ClassifiedWindow[] {
  const seen = new Set<ClassifiedWindow['window']>();
  const windows: ClassifiedWindow[] = [];
  for (const pool of pools) {
    for (const entry of pool.windows) {
      if (seen.has(entry.window)) continue;
      seen.add(entry.window);
      windows.push(entry);
    }
  }
  return windows;
}

/**
 * The lane result to display. With unresolved pools it lists every pool's
 * windows, and a limit reached by some pools only reads as "model unknown"
 * (state `unknown`), not as the lane being at its limit.
 */
export function presentLaneResult(result: LaneStateResult): LaneStateResult {
  const pools = result.poolAlternatives;
  if (!pools?.length) return result;
  const windows = poolWindows(pools);
  if (partiallyExhaustedPools(result).length > 0) {
    return {
      state: 'unknown',
      reasons: [{ kind: 'model-scope-unknown' }],
      windows,
      poolAlternatives: pools,
    };
  }
  return { ...result, windows };
}

/** "Claude and GPT at limit · model unknown" for a partially exhausted owner. */
export function partialPoolLimitText(result: LaneStateResult): string | undefined {
  const hit = partiallyExhaustedPools(result);
  if (hit.length === 0) return undefined;
  return `${hit.map((pool) => pool.label).join(', ')} at limit · model unknown`;
}
