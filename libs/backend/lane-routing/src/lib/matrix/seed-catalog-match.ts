import { OUTCOME_TASK_KINDS, type OutcomeTaskKind } from '@ptah-extension/shared';
import { DIAGNOSTIC_LINE_MAX_CHARS } from '../routing-constants';
import type { LaneRoutingLogger } from '../lane-routing-logger';
import type { CapabilityMatrix, MatrixProfile } from './matrix.types';
import { isStale } from './seed-source';

export interface SeedCatalogLane {
  readonly family: string;
  readonly modelIds: readonly string[];
  readonly effortsByModel?: ReadonlyMap<string, readonly string[]>;
}

interface MatchedSeedCell {
  readonly family: string;
  readonly model: string;
  readonly taskKind: OutcomeTaskKind;
  readonly stale: boolean;
}

export function matchSeedToCatalog(matrix: CapabilityMatrix, lanes: readonly SeedCatalogLane[], nowMs: number) {
  const matched: MatchedSeedCell[] = [];
  const unmatchedProfiles: MatrixProfile[] = [];
  const freshFamilies = new Set<string>();
  for (const profile of matrix.profiles) {
    const { family, model, effort } = profile;
    if (!lanes.some(lane => lane.family === family && lane.modelIds.includes(model) &&
      effortMatches(lane, model, effort))) {
      unmatchedProfiles.push(profile);
      continue;
    }
    for (const taskKind of OUTCOME_TASK_KINDS) {
      const cell = profile.cells[taskKind];
      if (cell.kind !== 'value') continue;
      const stale = cell.stale || isStale(cell.asOf, nowMs);
      matched.push({ family, model, taskKind, stale });
      if (!stale) freshFamilies.add(family);
    }
  }
  return { matched, unmatchedProfiles, freshMatchedFamilies: freshFamilies.size };
}

export function catalogDiagnostics(
  seed: { readonly measured: CapabilityMatrix; readonly hasSeedOverride: boolean },
  nowMs: number,
  logger?: LaneRoutingLogger,
) {
  const detail = seed.hasSeedOverride ? 'effort' : 'model';
  return (lanes: readonly SeedCatalogLane[], incompleteFamilies?: ReadonlySet<string>) => {
    const diagnostic = formatUnmatchedSeedCatalog(seed.measured, lanes, nowMs, incompleteFamilies, detail);
    if (diagnostic === undefined) return undefined;
    logger?.debug('[lane-routing] seed profiles with no installed lane', {
      unmatched: diagnostic.identifiers,
    });
    return diagnostic.reason;
  };
}

export function formatUnmatchedSeedCatalog(
  matrix: CapabilityMatrix,
  lanes: readonly SeedCatalogLane[],
  nowMs: number,
  incompleteFamilies?: ReadonlySet<string>,
  detail: 'model' | 'effort' = 'model',
): { readonly identifiers: readonly string[]; readonly reason: string } | undefined {
  const { unmatchedProfiles } = matchSeedToCatalog(matrix, lanes, nowMs);
  const unmatched = new Set<string>();
  for (const { family, model, effort } of unmatchedProfiles) {
    if (incompleteFamilies?.has(family)) continue;
    const id = `${family}/${model}`;
    unmatched.add(detail === 'effort' && effort !== undefined ? `${id}/${effort}` : id);
  }
  const identifiers = [...unmatched];
  if (identifiers.length === 0) return undefined;

  const reason = `seed-catalog-unmatched: ${identifiers.join(', ')}`;
  return {
    identifiers,
    reason: reason.length <= DIAGNOSTIC_LINE_MAX_CHARS
      ? reason
      : `${reason.slice(0, DIAGNOSTIC_LINE_MAX_CHARS - 1)}\u2026`,
  };
}

export function impliedSuffixEffort(family: string, modelId: string) {
  if (family !== 'antigravity') return undefined;
  const separator = modelId.lastIndexOf('-');
  if (separator <= 0) return undefined;
  const suffix = modelId.slice(separator + 1);
  if (suffix === 'low' || suffix === 'medium' || suffix === 'high' || suffix === 'xhigh' || suffix === 'max') {
    return suffix;
  }
  return undefined;
}

/**
 * A profile without an effort matches any effort. When the lane reports no
 * effort list for the model, its efforts are unknown, which is not a
 * mismatch. A known empty Antigravity list can carry effort in the model ID.
 */
function effortMatches(lane: SeedCatalogLane, model: string, effort: string | undefined): boolean {
  if (effort === undefined) return true;
  const efforts = lane.effortsByModel?.get(model);
  if (efforts === undefined) return true;
  return efforts.length === 0
    ? impliedSuffixEffort(lane.family, model) === effort
    : efforts.includes(effort);
}
