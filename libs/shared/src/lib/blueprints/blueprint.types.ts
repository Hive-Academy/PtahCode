/**
 * Blueprint types: a versioned, reviewed starting point for a kind of project
 * (paid community, B2B workspace, online store). A blueprint is a proposal,
 * never consent: the seed (`blueprint.seed.ts`) turns it into a
 * `ProjectState` whose costly decisions are all still open.
 *
 * Plain types and constants only, so the renderer can import them through the
 * main barrel without `zod`. The schema, the registry, the seed and the data
 * files live next to this file and are exported through
 * `@ptah-extension/shared/schemas` only.
 */

import type {
  ProjectBlueprintStatus,
  ProjectBuildPath,
  ProjectDecisionOption,
  ProjectLearnMore,
  ProjectRiskLevel,
  ProjectPartClass,
  ProjectPartColor,
  ProjectPathMap,
  ProjectSimpleText,
  ProjectTerm,
} from '../types/project-state.types';

export const BLUEPRINT_SCHEMA_VERSION = 1 as const;

/** `draft` content is not yet checked against a real project; the page says so. */
export type BlueprintStatus = ProjectBlueprintStatus;

export interface BlueprintProvenance {
  status: BlueprintStatus;
  maintainer: string;
  /** ISO date (`YYYY-MM-DD`). */
  reviewedOn: string;
  /** The one "From blueprint" label a section shows. */
  sourceLabel: string;
  note: string;
  /** Shown beside every cost word: days, weeks and cost words are estimates. */
  estimateNote: string;
}

export interface BlueprintNotFor {
  when: string;
  instead: string;
}

export interface BlueprintJourney {
  id: string;
  title: string;
  steps: string[];
}

export interface BlueprintGroup {
  id: string;
  label: string;
  description: string;
  journeys: BlueprintJourney[];
}

/** One part of the product. `pathMap` names all three build paths. */
export interface BlueprintPart {
  id: string;
  name: string;
  class: ProjectPartClass;
  vendorClass?: string;
  role: string;
  talksTo: string[];
  removable: boolean;
  /** Palette slot; the renderer maps it to a theme token. */
  color: ProjectPartColor;
  glyph: string;
  grid: { col: number; row: number };
  simple: ProjectSimpleText;
  pathMap: Required<ProjectPathMap>;
}

export interface BlueprintEntity {
  id: string;
  name: string;
  /** Part id. */
  ownerPartId: string;
  note: string;
  /** Entity ids. */
  relatesTo?: string[];
}

export interface BlueprintDecision {
  id: string;
  title: string;
  explain: string;
  simple: ProjectSimpleText;
  expensive: boolean;
  /** Costly after this point (for example `first-users`). */
  expensiveAfter?: string;
  /** Part ids. */
  affects: string[];
  /** 2 to 4 options. */
  options: ProjectDecisionOption[];
  /** Plain explanation, compare, mistakes and a composer text. */
  learn?: ProjectLearnMore;
  /** `build-path`: option ids are the three build paths (`PROJECT_BUILD_PATHS`). */
  kind?: 'build-path';
  /** While the decision is open, the stage cannot be raised past the current one. */
  blocksStage?: boolean;
}

/** A risk the blueprint names before the first question. Always an estimate. */
export interface BlueprintRisk {
  id: string;
  label: string;
  kind: 'time' | 'money';
  level: ProjectRiskLevel;
  /** Plain words; says it is an estimate. A tax or legal risk says Ptah gives no advice. */
  why: string;
  /** Decision id the risk belongs to. */
  decisionId?: string;
}

export interface BlueprintCrossCutting {
  id: string;
  concern: string;
  approach: string;
  decisionId?: string;
}

export type BlueprintGapKind = 'text' | 'list' | 'features';

/** A question the blueprint cannot answer for the user. */
export interface BlueprintGap {
  id: string;
  label: string;
  kind: BlueprintGapKind;
  why: string;
  /** Suggested entries of a `list` gap. */
  prefill?: string[];
}

export type BlueprintFeatureKind = 'core' | 'optional';

/** Optional features are off in the first version; core ones are always on. */
export interface BlueprintFeature {
  id: string;
  label: string;
  summary: string;
  kind: BlueprintFeatureKind;
  /** Part ids the feature needs. */
  partIds: string[];
  /** Roadmap item ids that deliver it. */
  roadmapItemIds: string[];
  weeksAdded?: number;
}

export interface BlueprintScope {
  v1: string[];
  v1Note: string;
  notYet: { item: string; reason: string; unblocks: string }[];
}

export interface BlueprintRoadmapItem {
  id: string;
  label: string;
  weeks: string;
  items: string[];
  dependsOnDecisions: string[];
  dependsOnParts: string[];
  /** Starts after the optional items, so their weeks shift it. */
  followsOptional?: boolean;
  /** Absent means every build path. */
  paths?: ProjectBuildPath[];
  /** Whole weeks from the start (1 to 52), stored here, never parsed at run time. */
  startWeek: number;
  endWeek: number;
}

/** How much a product kind needs of one trait that separates the build paths. */
export type BuildPathNeedLevel = 'high' | 'medium' | 'low';

/**
 * What this kind of product needs, as product-kind knowledge. It is one input
 * of the build-path suggestion (`build-path.suggestion.ts`). The user's own
 * facts override it: a need only counts where the user stated nothing.
 */
export interface BuildPathNeeds {
  /** Relational data and reports: members, plans, orders, invoices. */
  relationalData: BuildPathNeedLevel;
  /** Screens that several people watch and change at the same time. */
  liveScreens: BuildPathNeedLevel;
  /** Pricing, payout or back-office rules that no platform covers. */
  specialRules: BuildPathNeedLevel;
}

export interface Blueprint {
  schemaVersion: typeof BLUEPRINT_SCHEMA_VERSION;
  id: string;
  version: string;
  provenance: BlueprintProvenance;
  title: string;
  shortName: string;
  summary: string;
  /** Words in free text that make the page offer this blueprint. Never auto-selects. */
  matchHints: string[];
  forWhom: string[];
  notFor: BlueprintNotFor[];
  groups: BlueprintGroup[];
  parts: BlueprintPart[];
  entities: BlueprintEntity[];
  decisions: BlueprintDecision[];
  crossCutting: BlueprintCrossCutting[];
  gaps: BlueprintGap[];
  /** Product-kind needs; one input of the build-path suggestion. */
  needs: BuildPathNeeds;
  features: BlueprintFeature[];
  scope: BlueprintScope;
  roadmap: BlueprintRoadmapItem[];
  /** 2 to 4 risks, each an estimate. */
  risks?: BlueprintRisk[];
  /** Plain meanings of the technical words the Simple text uses. */
  terms: ProjectTerm[];
}

/** One row of the blueprint registry; no content of the blueprint itself. */
export interface BlueprintSummary {
  id: string;
  version: string;
  title: string;
  shortName: string;
  summary: string;
  forWhom: string[];
  notFor: BlueprintNotFor[];
  status: BlueprintStatus;
}
