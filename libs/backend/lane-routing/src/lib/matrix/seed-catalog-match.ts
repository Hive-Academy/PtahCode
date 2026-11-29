import { OUTCOME_TASK_KINDS, type OutcomeTaskKind } from '@ptah-extension/shared';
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

/**
 * A profile without an effort matches any effort. When the lane reports no
 * effort list for the model, its efforts are unknown, which is not a
 * mismatch. Only a known list that lacks the profile's effort is one.
 */
function effortMatches(lane: SeedCatalogLane, model: string, effort: string | undefined): boolean {
  if (effort === undefined) return true;
  const efforts = lane.effortsByModel?.get(model);
  return efforts === undefined || efforts.includes(effort);
}
