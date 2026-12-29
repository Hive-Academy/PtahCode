// Instants: parse provider-stated times to epoch ms UTC
export {
  normaliseInstant,
  parseRetryAfterDeadline,
  resolveClockTimeReset,
  resolveRelativeReset,
  windowKindFromDuration,
  type PlanWindowDescriptor,
} from './instants';
// Evidence precedence and engine constants
export {
  FRESHNESS_MS,
  LIMIT_LOOKUP_DEADLINE_MS,
  limitLookupDeadlineMs,
  SLOW_LIMIT_LOOKUP_DEADLINE_MS,
  NEAR_LIMIT_PERCENT,
  supersedes,
  type PlanLimitEvidenceStamp,
} from './evidence-precedence';
// Window state (design §2.1)
export {
  activeEstimatedExhaustion,
  activeWindowExhaustion,
  classifyOwnerEvidence,
  classifyWindow,
  isActiveLimitEvidence,
  resetPassage,
  usedPercent,
  windowObservedAt,
  type OwnerEvidenceState,
  type PlanLimitStateContext,
  type PlanWindowResetPassage,
  type PlanWindowState,
} from './window-state';
// Lane state, owner relation and scope (design §2.2, Decision 3, Req 4.5)
export {
  MODEL_POOLS,
  isModelPoolKey,
  modelPoolKeyForGroup,
  modelPoolKeyForModel,
  modelPoolKeyForScope,
  modelPoolKeys,
  normalizeModelPoolWindow,
  type ModelPool,
} from './model-pools';
export {
  applicableLimits,
  applicableOwnerEvidence,
  applicableWindows,
  classifyLaneState,
  classifyOwnerModelLimits,
  groupAlternatives,
  ownerRelation,
  windowModelScope,
  type ApplicableLimits,
  type ClassifiedWindow,
  type LaneAlternatives,
  type LaneLimitState,
  type LaneLookupFailure,
  type LanePoolState,
  type LaneStateContext,
  type LaneStateReason,
  type LaneStateResult,
  type OwnerRelation,
  type PlanWindowBlockingState,
} from './lane-state';
// Owner display labels (TASK_2026_615, FU-PHASE6)
export { ownerDisplayLabel, ownerKeySuffix } from './owner-display';
// Time and source formatting (design §0.4, §1)
export {
  formatLocalAbsolute,
  formatLocalWithRelative,
  formatRelative,
  formatSourceChips,
  formatToolInstant,
  formatToolResetText,
  formatToolSourceText,
  formatToolUtc,
  formatUsed,
  PLAN_LIMIT_SOURCE_LABELS,
  windowFieldSources,
  type LocalTimeOptions,
  type PlanLimitField,
  type PlanLimitFieldSourceGroup,
} from './plan-limit-format';
// Status reason text shared by the dashboard and the chat sidebar
export {
  MISSING_API_KEY_LABEL,
  NO_OPEN_SESSION_LABEL,
  PLAN_LIMIT_REASON_LABELS,
  planLimitReasonLabel,
  PROVIDER_REASON_LABELS,
} from './plan-limit-reason-labels';
// Elapsed time ("just now", "4m ago")
export { formatElapsed } from './format-elapsed';
// Plan-limit view model shared by Analytics and the chat sidebar (TASK_2026_2402)
export {
  atLimitBadge,
  buildLimitPools,
  buildLimitPrimary,
  dominantWindowSource,
  healthyBadge,
  IN_USE_BADGE,
  isDisabledWindow,
  limitRowId,
  limitRowLabel,
  limitsHeadline,
  nearLimitBadge,
  newestObservedAt,
  pickPrimaryRow,
  scopedLimitRowId,
  SELECTED_BADGE,
  staleBadge,
  sourceBadge,
  USAGE_ONLY_BADGE,
  type BuildLimitPoolsInput,
  type LimitBadgeIcon,
  type LimitBadgeId,
  type LimitBadgeVm,
  type LimitPoolVm,
  type LimitRowState,
  type LimitRowVm,
  type LimitsDensity,
  type LimitTone,
  type LimitUnreadableVm,
  type PlanLimitPrimaryVm,
} from './limits-view';
export { ownerLimitHitBadge, type OwnerLimitHitInput } from './owner-limit-hit';
export {
  computePace,
  formatInstantTitle,
  formatResetAbsolute,
  formatResetRelative,
  formatUpdatedAgo,
  isProviderInstant,
  type PaceInput,
  type PaceVm,
} from './limits-format';
