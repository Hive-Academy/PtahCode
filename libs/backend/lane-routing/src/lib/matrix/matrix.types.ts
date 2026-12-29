import type {
  Effort,
  Observation,
  OutcomeTaskKind,
  StrengthTag,
} from '@ptah-extension/shared';
import type { ModelEffort } from '../contracts/route-decide-result.schema';

/**
 * Capability matrix (part A §3, Requirement 6).
 *
 * One profile per lane family, model and effort bucket. A profile whose model is
 * `FAMILY_PROFILE_MODEL` is the family-level profile, used when the chosen
 * model is `lane-default`, an automatic entry, or a model with no profile of
 * its own (Requirement 11.3). Every profile holds one cell per task kind.
 * A cell is `unknown` or an evidenced value with its provenance.
 */

/** Model key of the family-level profile. */
export const FAMILY_PROFILE_MODEL = '*';

/**
 * Where a value came from. Resolution precedence is user, then local, then
 * seed (Requirement 6 preamble).
 */
export const MATRIX_CELL_SOURCES = ['seed', 'user', 'local'] as const;

export type MatrixCellSource = (typeof MATRIX_CELL_SOURCES)[number];

/** Version of the serialized matrix shape. */
export const CAPABILITY_MATRIX_VERSION = 1;

/** Derived offline. The packaged asset carries no underlying cohort ranks. */
export type PackagedPrior = Omit<Observation, 'rank' | 'population'> & {
  readonly score: number;
};

/** Resolution metadata only. Keep it out of the serialized v1 matrix. */
export interface StrengthProfile {
  readonly modelId: string;
  readonly taskKind: OutcomeTaskKind;
  readonly effort: Effort | 'unspecified';
  readonly score: number;
  readonly tags: readonly StrengthTag[];
  readonly confidence: number;
  readonly match: 'exact' | 'lineage' | 'series';
  readonly estimatedEffort: boolean;
  readonly contributions: readonly (Pick<Observation, 'board' | 'row' | 'asOf'> & {
    readonly sourceId: string;
  })[];
}

export interface UnknownMatrixCell {
  readonly kind: 'unknown';
}

export interface ValueMatrixCell {
  readonly kind: 'value';
  /** Integer on the routing score scale (`SCORE_MIN`..`SCORE_MAX`). */
  readonly score: number;
  readonly source: MatrixCellSource;
  /**
   * Dataset or URL the value was taken from (Requirement 6.2). Required for
   * `seed`; optional for `user`; absent for `local`, whose evidence is the
   * outcome records counted in `sampleCount`.
   */
  readonly sourceRef?: string;
  /**
   * ISO date (`YYYY-MM-DD`) or ISO date-time. Seed: the result's publication
   * date. Local: the newest contributing outcome record.
   */
  readonly asOf: string;
  /** `now - asOf > STALENESS_AGE_MS` when the cell was built. */
  readonly stale: boolean;
  /** What the value measures, when narrower than the task kind. */
  readonly note?: string;
  /** Verified runs behind a `local` value; only `local` cells carry it. */
  readonly sampleCount?: number;
  /** Stable id of the benchmark source, e.g. `swe-bench-verified`. Seed only. */
  readonly sourceId?: string;
  /** SPDX id of the source data license, or `NOASSERTION` when not verified. Seed only. */
  readonly licenseId?: string;
  /** When the row was read from the source (ISO date or date-time). Seed only. */
  readonly fetchedAt?: string;
  /** Row reference inside the source, as the board names it. Seed only. */
  readonly sourceRow?: string;
}

export type MatrixCell = UnknownMatrixCell | ValueMatrixCell;

/** One cell per task kind; a missing kind is a malformed profile. */
export type MatrixCells = Readonly<Record<OutcomeTaskKind, MatrixCell>>;

export interface MatrixProfileKey {
  /** Lane family as `laneFamilyOf` returns it (`@ptah-extension/shared`). */
  readonly family: string;
  /** Model id as the lane lists it, or `FAMILY_PROFILE_MODEL`. */
  readonly model: string;
}

export interface MatrixProfile extends MatrixProfileKey {
  /** Absent means the effort bucket `*`. */
  readonly effort?: ModelEffort;
  readonly cells: MatrixCells;
}

export interface CapabilityMatrix {
  readonly version: typeof CAPABILITY_MATRIX_VERSION;
  readonly profiles: readonly MatrixProfile[];
}
