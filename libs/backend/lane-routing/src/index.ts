/**
 * @ptah-extension/lane-routing — host-neutral decision-model lane routing.
 *
 * May import only `@ptah-extension/shared` and `@ptah-extension/platform-core`.
 *
 * Host-facing surface only: tokens, registration, ports, the route service
 * and its schemas, and the decision-model settings DTOs. Ranking, rotation,
 * matrix diagnostics and the failure classifier stay inside the library.
 */
export { LANE_ROUTING_TOKENS, type LaneRoutingDIToken } from './lib/di/tokens';
export {
  DECISION_QUESTIONS_PER_CALL,
  DECISION_REQUEST_TIMEOUT_MS,
  ROUTE_DEADLINE_MS,
  ROUTE_RETURN_RESERVE_MS,
} from './lib/routing-constants';
export { createRouteDeadline, withinBudget, type RouteDeadline } from './lib/pipeline/route-deadline';
export { skillRankingText } from './lib/decision-model/skill-ranking-caller.types';
export { SkillRankingCallerService } from './lib/decision-model/skill-ranking-caller.service';
export type {
  SkillRankingCandidate,
  SkillRankingCallerItem,
  SkillRankingCallerResult,
} from './lib/decision-model/skill-ranking-caller.types';
export {
  ChildSettingRouterService,
  type ChildSettingRouterSettings,
} from './lib/child-session/child-setting-router.service';
export type { ChildModelTier } from './lib/child-session/child-model-tier';
export type { ChildSettingInput, ChildSettingChoice, ChildSettingRuleId, ChildWorkKind } from './lib/child-session/child-setting-rule';
export { rankChildSettings } from './lib/child-session/child-setting-rule';
export type {
  LaneRoutingLogMeta,
  LaneRoutingLogger,
} from './lib/lane-routing-logger';
export {
  DecisionModelConfig,
  type SystemOneTarget,
} from './lib/decision-model/decision-model.config';
// The catalog's source and filter unions are the wire contract in
// `@ptah-extension/shared` (`rpc-decision-model-catalog.types.ts`).
export {
  DecisionModelCatalog,
  type DecisionModelCatalogResult,
} from './lib/decision-model/decision-model.catalog';
export { keyTransportAllowed } from './lib/decision-model/decision-endpoint.url';
export {
  DecisionModelKeys,
  type DecisionKeySlot,
} from './lib/decision-model/decision-model.keys';
export {
  DecisionModelSelectionSchema,
  type DecisionModelKind,
  type DecisionModelLocality,
  type DecisionModelSelection,
  type DecisionModelSelectionInput,
  type DecisionModelState,
  type DecisionModelStatusDto,
  type DecisionRoutingStatusKind,
  type DecisionRoutingTarget,
  type DecisionRoutingStatus,
} from './lib/decision-model/decision-model.types';
export type { RouteCalibration, RouteSpawnFacts, SpawnRoutingSummary } from '@ptah-extension/shared';
export {
  REMINDER_PHASES,
  type RankForSpawnInput,
  type RankForSpawnResult,
  type RankedReminderRoster,
  type RankReminderInput,
  type ReminderContext,
  type RouteRef,
} from './lib/route-spawn.types';
export {
  DecisionGuard,
  DECISION_GUARD_BACKOFF_MS,
  type DecisionGuardTargetClass,
  type DecisionGuardSkipCause,
  type DecisionGuardRequest,
  type DecisionGuardTicket,
  type DecisionGuardDecision,
  type DecisionGuardSettlement,
  type DecisionGuardSeams,
} from './lib/decision-model/decision-guard';
export type {
  StructuredDecisionCompleter,
  StructuredDecisionRequest,
} from './lib/decision-model/structured-decision.port';
export { registerLaneRoutingServices } from './lib/di/register';
export { findPackagedConflict } from './lib/matrix/strength-profile';
export type { PhaseDefinitionReader } from './lib/phase-definition-reader.port';
export { PhaseDefinitionFileReader } from './lib/phase-definition-file.reader';
export type {
  CapabilityMatrixView,
  CapabilityMatrixViewReader,
  MatrixViewCell,
  MatrixViewProfile,
  MatrixViewUnknown,
  MatrixViewValue,
} from './lib/matrix/capability-matrix.store';
export type { RotationPick, RotationStore } from './lib/ranking/rotation.store';
export { UserLanePinRegistry, userLaneInventory, type UserLaneIdentity, type UserLaneMessage } from './lib/route/user-lane-pin.registry';
export type { RotationStateReader } from './lib/route-decide.service';
export {
  gatePinAttestationKey,
  type RouteOwnershipStatus,
  type RoutePhaseContext,
  type RouteRecordReader,
  type RouteLaneFallback,
  type RouteLaneSelector,
  type SessionPhaseContext,
  type StoredSessionPhase,
  type StoredSessionPhasePin,
} from './lib/route/route-record.registry';
export { RoutingEvidenceService } from './lib/evidence/routing-evidence.service';
export type { RoutingBypassReaderPort, RoutingBypassRecorderPort } from './lib/evidence/routing-bypass.port';
export {
  RouteDecideService,
  type RouteDecideDependencies,
  type RouteDecideOutput,
} from './lib/route-decide.service';
export { toPreflightWire } from './lib/brief/preflight-wire';
export {
  BRIEF_DETAILS,
  DEPTHS,
  PHASE_KINDS,
  PHASE_SHAPES,
  PIN_REASON_MAX_LENGTH,
  PhaseHintsSchema,
  PhaseSchema,
  PhaseShapeSchema,
  PinReasonSchema,
  RouteDecideArgsSchema,
  type BriefDetail,
  type HostPhase,
  type PhaseHints,
  type PhaseShape,
  type RouteDecideArgs,
} from './lib/contracts/route-decide-args.schema';
export {
  DECIDED_BY,
  DecisionBriefSchema,
  withIgnoredLanePins,
  FALLBACK_TRIGGERS,
  REFRESH_TRIGGERS,
  RouteDecideWireSchema,
  UNAVAILABLE_STATES,
  WARNING_CODES,
  type BriefCard,
  type BriefFallback,
  type BriefReviews,
  type BriefWarning,
  type ConfidenceBrief,
  type DecidedBy,
  type DecisionBrief,
  type FallbackTrigger,
  type LaneLedgerEntry,
  type RefreshTrigger,
  type ReportPrefill,
  type RouteDecideWire,
  type SpawnDo,
  type UnavailableExecutor,
  type UnavailableState,
  type WarningCode,
} from './lib/contracts/decision-brief.schema';
export {
  resolvePhaseDefinition,
  resolvePhaseDispatch,
  parsePhaseDispatch,
  effectiveMachineCapabilities,
  PhaseDefinitionError,
  type PhaseDefinitionErrorCode,
} from './lib/contracts/phase-definition-resolver';
export {
  EXCLUSION_RULES,
  FALLBACK_CAUSES,
  GateResultSchema,
  PreflightResultSchema,
  PreflightWireSchema,
  PROVENANCE,
  RouteDecideResultSchema,
  type CandidateTrace,
  type ChosenEntry,
  type LimitEvidence,
  type ModelListStatus,
  type PreferenceSource,
  type PrunedCause,
  type ScoreParts,
  type UserRuleExclusion,
  type GateResult,
  type PreflightResult,
  type PreflightWire,
  type RouteDecideResult,
  type UnavailableEntry,
} from './lib/contracts/route-decide-result.schema';
export type {
  LaneModelEntry,
  LaneModelListing,
} from './lib/lane-model-listing.port';
export type { RouteCandidateSource, RouteLimitEvidence } from './lib/route-candidate-source.port';
export { selectLimitWindow } from './lib/pipeline/select-limit-window';
export { HostRoutingSetting } from './lib/scope/host-routing-setting';
export { RoutingRulesModelCap } from './lib/scope/routing-rules-model-cap';
export { DEFAULT_SPAWN_ROUTING_POLICY, SpawnRoutingPolicySetting } from './lib/scope/spawn-routing-policy-setting';
export {
  classifyByRules,
  TYPE_RULES,
  FALLBACK_TYPE,
  DEFAULT_DEPTH,
  type RuleClassification,
  type RuleMentionCounts,
  type RuleTaskType,
  type RuleDepth,
} from './lib/scope/rule-classifier';
export { PreflightReuseCache } from './lib/scope/preflight-reuse-cache';
export {
  ScopeCheckService,
  buildPreflightScopeSummary,
  type ScopeAssessment,
  type ScopeConversation,
} from './lib/scope/scope-check.service';
