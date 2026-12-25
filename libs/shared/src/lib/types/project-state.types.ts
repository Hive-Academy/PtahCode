/**
 * Project state: the `.ptah/project-state.json` contract behind the New
 * Project page. Plain types and constants only, so the renderer can import it
 * without `zod`. Schemas, the merge and the seed live in the sibling
 * `project-state.*.ts` modules, which are exported through
 * `@ptah-extension/shared/schemas` and never through the main barrel.
 */

export const PROJECT_STATE_SCHEMA_VERSION = 1 as const;
export const PROJECT_STATE_RELATIVE_PATH = '.ptah/project-state.json';
export const PROJECT_STATE_TOOL_NAME = 'ptah_project_state_update';
export const PROJECT_STATE_CHANGED_MESSAGE = 'project-state:changed';

/**
 * Size limits. `maxItems` applies to each of the six lists on its own.
 * `maxStateChars` bounds the whole serialised state, so a full read always
 * fits the tool result budget.
 */
export const PROJECT_STATE_LIMITS = {
  maxFileBytes: 262_144,
  maxStateChars: 96_000,
  maxItems: 120,
  maxText: 1_500,
  maxId: 48,
  maxIssues: 20,
  maxDigestChars: 6_000,
} as const;

/** Where a value came from. `user` is set by the host only. */
export type ProjectValueSource =
  'text' | 'blueprint' | 'user' | 'agent' | 'unknown';
export type ProjectPartClass = 'build' | 'adopt' | 'outside';
/** Palette slots; the renderer maps them to theme tokens. */
export type ProjectPartColor =
  'c1' | 'c2' | 'c3' | 'c4' | 'c5' | 'c6' | 'c7' | 'c8' | 'outside';
/** `sent` and `answered` are renderer-local overlays, never file states. */
export type ProjectDecisionStatus = 'open' | 'deferred' | 'decided';
export type ProjectStatus = 'working' | 'waiting' | 'ready';

/** How the product is built; the answer of the `build-path` decision. */
export const PROJECT_BUILD_PATHS = ['supabase', 'convex', 'custom'] as const;
export type ProjectBuildPath = (typeof PROJECT_BUILD_PATHS)[number];
/** How one part is done on one build path. */
export type ProjectPathCoverage = 'covered' | 'partly' | 'custom' | 'gap';
export interface ProjectPathMapEntry {
  how: ProjectPathCoverage;
  note: string;
}
export type ProjectPathMap = Partial<
  Record<ProjectBuildPath, ProjectPathMapEntry>
>;

export type ProjectRiskKind = 'time' | 'money' | 'other';
export type ProjectRiskLevel = 'low' | 'medium' | 'high';

/** Plain words for a non-technical reader. */
export interface ProjectSimpleText {
  what: string;
  /** What it means for customers, money or time. */
  meaning: string;
  why?: string;
  example?: string;
}

export interface ProjectLearnMore {
  explain: string;
  compare?: string[];
  mistakes?: string[];
  /** Text for the composer; never sent by the page. */
  ask: string;
  sources?: { title: string; url?: string }[];
}

/** A technical word used in Simple text, with its plain meaning. */
export interface ProjectTerm {
  id: string;
  term: string;
  plain: string;
}

export interface ProjectRisk {
  id: string;
  label: string;
  kind: ProjectRiskKind;
  level: ProjectRiskLevel;
  why: string;
  decisionId?: string;
  /** `blueprint` for a risk the blueprint seed wrote; absent when the agent wrote it. */
  source?: ProjectValueSource;
}

/** An estimate, not a promise: `source` says who gave the number. */
export interface ProjectDeadline {
  label: string;
  weeks: number;
  source: ProjectValueSource;
}

/** An optional feature (courses, events calendar, ...) the user can include. */
export interface ProjectFeature {
  id: string;
  label: string;
  description: string;
  /** Part ids the feature needs. */
  partIds: string[];
  /** Roadmap item ids that deliver it. */
  roadmapItemIds: string[];
  included: boolean;
  recommended: boolean;
  source: ProjectValueSource;
}

export interface ProjectJourney {
  id: string;
  label: string;
  steps: { label: string; partId?: string }[];
}

/** Data ownership view: which part owns a kind of data. */
export interface ProjectEntity {
  id: string;
  name: string;
  ownerPartId: string;
  /** Entity ids. */
  relatesTo: string[];
  note?: string;
}

/** `draft` blueprint content is not yet checked against a real project. */
export type ProjectBlueprintStatus = 'draft' | 'reviewed';

export interface ProjectBlueprintRef {
  id: string;
  version: string;
  /** Set by the blueprint seed; the page shows a draft label. */
  status?: ProjectBlueprintStatus;
  /** Why the days, weeks and cost words are estimates. */
  estimateNote?: string;
}

/** A concern that touches every part (sign-in, tax, backups) and how it is met. */
export interface ProjectCrossCutting {
  id: string;
  concern: string;
  approach: string;
  decisionId?: string;
}

/** What the first version contains and what waits, each with its unblock condition. */
export interface ProjectScope {
  v1: string[];
  v1Note?: string;
  notYet: { item: string; reason: string; unblocks: string }[];
}

export interface ProjectFact {
  id: string;
  label: string;
  value: string | null;
  source: ProjectValueSource;
  /** With `source: 'user'`: the value the user changed. User alone means "You added". */
  editedFrom?: string;
  quote?: string;
  why?: string;
  simple?: ProjectSimpleText;
}

export interface ProjectGroup {
  id: string;
  label: string;
  description?: string;
  source: ProjectValueSource;
}

export interface ProjectPart {
  id: string;
  name: string;
  class: ProjectPartClass;
  vendorClass?: string;
  role: string;
  talksTo: string[];
  removable: boolean;
  included: boolean;
  color: ProjectPartColor;
  glyph: string;
  grid?: { col: number; row: number };
  source: ProjectValueSource;
  simple?: ProjectSimpleText;
  learn?: ProjectLearnMore;
  /** How this part is done on each build path. */
  pathMap?: ProjectPathMap;
}

export interface ProjectDecisionOption {
  id: string;
  label: string;
  recommended?: boolean;
  description: string;
  costNow: string;
  costLater: string;
  simple?: { label: string; meaning: string };
  profile?: {
    cost?: string;
    limits?: string;
    lockIn?: string;
    leave?: string;
  };
  /** Allowed only in a decision with `kind: 'build-path'`. */
  examples?: { name: string; type: string }[];
  /** Relative cost, 1 (low) to 5 (high). Always an estimate. */
  scoreNow?: number;
  scoreLater?: number;
}

export interface ProjectDecision {
  id: string;
  title: string;
  /** Plain-language text for the user; never empty. */
  explain: string;
  expensive: boolean;
  expensiveAfter?: string;
  /** While `open` or `deferred`, the stage cannot be raised past the current one. */
  blocksStage?: boolean;
  /** Part ids. */
  affects: string[];
  /** 2 to 4 options. */
  options: ProjectDecisionOption[];
  status: ProjectDecisionStatus;
  /** Option id. Present exactly when `status` is `decided`. */
  answer?: string;
  source: ProjectValueSource;
  simple?: ProjectSimpleText;
  learn?: ProjectLearnMore;
  /** `build-path`: option ids are `ProjectBuildPath` values. */
  kind?: 'build-path';
}

export interface ProjectQuestion {
  id: string;
  label: string;
  why?: string;
  answer: string | null;
  source: ProjectValueSource;
  simple?: ProjectSimpleText;
}

export interface ProjectRoadmapItem {
  id: string;
  label: string;
  weeks: string;
  items: string[];
  dependsOnDecisions: string[];
  dependsOnParts: string[];
  /** Absent means every build path. */
  paths?: ProjectBuildPath[];
  /** Whole weeks from the start, for the timeline; `weeks` stays the text. */
  startWeek?: number;
  endWeek?: number;
}

export interface ProjectStage {
  index: number;
  total: number;
  label: string;
}

export interface ProjectGate {
  briefConfirmed: boolean;
  created: boolean;
}

export interface ProjectState {
  schemaVersion: typeof PROJECT_STATE_SCHEMA_VERSION;
  /** Uuid minted by the seed or by recovery; a new one means a new project. */
  stateId: string;
  /** Host-owned. */
  revision: number;
  /** Host-owned. ISO timestamp. */
  updatedAt: string;
  title?: string;
  summary?: string;
  stage: ProjectStage;
  status: ProjectStatus;
  blueprint?: ProjectBlueprintRef;
  facts: ProjectFact[];
  groups: ProjectGroup[];
  parts: ProjectPart[];
  decisions: ProjectDecision[];
  questions: ProjectQuestion[];
  roadmap: ProjectRoadmapItem[];
  gate: ProjectGate;
  terms?: ProjectTerm[];
  risks?: ProjectRisk[];
  deadline?: ProjectDeadline;
  journeys?: ProjectJourney[];
  entities?: ProjectEntity[];
  features?: ProjectFeature[];
  /** Written by the blueprint seed; the agent does not patch these two. */
  crossCutting?: ProjectCrossCutting[];
  scope?: ProjectScope;
}

export type ProjectStateArrayKey =
  'facts' | 'groups' | 'parts' | 'decisions' | 'questions' | 'roadmap';

export const PROJECT_STATE_ARRAY_KEYS = [
  'facts',
  'groups',
  'parts',
  'decisions',
  'questions',
  'roadmap',
] as const satisfies readonly ProjectStateArrayKey[];

/** Optional lists: absent until the agent writes the first item. */
export type ProjectStateOptionalListKey =
  'terms' | 'risks' | 'journeys' | 'entities' | 'features';

export const PROJECT_STATE_OPTIONAL_LIST_KEYS = [
  'terms',
  'risks',
  'journeys',
  'entities',
  'features',
] as const satisfies readonly ProjectStateOptionalListKey[];

export interface ProjectStateIssue {
  path: string;
  message: string;
}

export type ProjectStateReadResult =
  | { kind: 'ok'; state: ProjectState }
  | { kind: 'missing' }
  | { kind: 'invalid'; issues: ProjectStateIssue[]; newerVersion?: true };

/** What the tool did, as the renderer sees it. */
export type ProjectStateOutcome =
  | { kind: 'ok'; state: ProjectState }
  | { kind: 'rejected'; issues: ProjectStateIssue[]; at: string };

/** Payload of `project-state:changed`. */
export interface ProjectStateChangedNotification {
  /** `normalizeProjectRoot(callerWorkspace)`. */
  rootKey: string;
  tabId?: string;
  outcome: ProjectStateOutcome;
}
