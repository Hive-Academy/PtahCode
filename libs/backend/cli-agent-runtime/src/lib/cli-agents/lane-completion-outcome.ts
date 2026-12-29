import { basename } from 'path';
import {
  providerSessionUsagePrice,
  LANE_DEFAULT_MODEL,
  MACHINE_CAPABILITIES,
  PHASE_KINDS,
  MAX_OUTCOME_EFFORT_LENGTH,
  laneFamilyOf,
  normalizeWorkspaceRoot,
  rateFromProvenance,
  SessionId,
} from '@ptah-extension/shared';
import type {
  AgentProcessInfo,
  CliOutputSegment,
  LaneCompletionSignal,
} from '@ptah-extension/shared';
import {
  LaneOutcomeRecorder,
  phaseKindForTaskKind,
} from '@ptah-extension/lane-outcomes';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  parseSessionUsageContribution,
  usdToMicroUsd,
  type SessionUsageContribution,
  type SessionUsageSink,
} from '@ptah-extension/agent-sdk';
import type {
  UsageMissingReason,
  UsageReconciliationTrigger,
} from '@ptah-extension/platform-core';
import {
  classifyLaneFailureClass,
  type LaneFailureClassInput,
} from './limits/lane-failure-class';
import { geminiLaunchOwner } from './limits/lane-owner.resolver';
import {
  concreteRoutedModel,
  type TrustedSpawnRouteFacts,
} from './lane-spawn-policy';
import { phaseKindFromAgentInfo } from './lane-completion-result';

let recorderUnavailableWarned = false;

function laneProvider(info: AgentProcessInfo): string | undefined {
  if (info.cli === 'antigravity')
    return info.nativeConnectionId ?? 'antigravity-cli';
  return info.providerId ?? info.quotaOwner?.providerId;
}

const MAX_OUTCOME_MODEL_LENGTH = 200;

function normalizeOutcomeValue(
  value: string | null | undefined,
  maxLength: number,
): string | null {
  return value?.trim().slice(0, maxLength) || null;
}

function derivePhaseKind(info: AgentProcessInfo) {
  return (
    phaseKindFromAgentInfo(info) ?? phaseKindForTaskKind(info.taskKind ?? null)
  );
}

/** Optional provider evidence. Never infer plans from actual input/output usage. */
interface ReportedRunFacts {
  readonly machineCapabilities?: readonly string[];
  readonly plannedTokens?: number;
  readonly phaseKind?: AgentProcessInfo['phaseKind'];
}

function completionFacts(
  info: AgentProcessInfo & ReportedRunFacts,
  signal: LaneCompletionSignal & ReportedRunFacts,
  usage: CliOutputSegment['usage'],
) {
  const route = info.routeFacts;
  const snapshot = route?.decisionSnapshot;
  // An authorized pin override changes `route.laneId` but keeps the
  // snapshot taken for the original ranking: `chosenIndex` can point at a
  // different lane's candidate now. Match on the lane that actually ran.
  const chosen =
    snapshot && route
      ? (snapshot.candidates.find(
          (candidate) => candidate.lane === route.laneId,
        ) ?? null)
      : null;
  const reported:
    | (NonNullable<AgentProcessInfo['reportedSession']> & ReportedRunFacts)
    | undefined = info.reportedSession;
  const capabilities = chosen
    ? chosen.machineCapabilities
    : (signal.machineCapabilities ??
      reported?.machineCapabilities ??
      info.machineCapabilities);
  const known = MACHINE_CAPABILITIES.filter(
    (value) => Array.isArray(capabilities) && capabilities.includes(value),
  ).sort();
  const origin = chosen ? ('host' as const) : ('agent' as const);
  // `planned_tokens` is a size planned before the run starts (leak rule in the learning-set
  // contract). The chosen candidate's `contextTokens` is the model's context-window capacity,
  // and `usage.contextTokens` is observed after the run: neither is a plan. Only a value the
  // agent itself reported counts, so this column has no host origin today.
  const tokens =
    signal.plannedTokens ?? reported?.plannedTokens ?? info.plannedTokens;
  const plannedTokens =
    typeof tokens === 'number' && Number.isSafeInteger(tokens) && tokens > 0
      ? tokens
      : null;
  const plannedTokensOrigin =
    plannedTokens === null ? null : ('agent' as const);
  // AgentProcessInfo.phaseKind is stamped from the spawn request by the host.
  const hostPhase = derivePhaseKind(info);
  const reportedPhase = signal.phaseKind ?? reported?.phaseKind;
  const phaseKind =
    hostPhase ?? PHASE_KINDS.find((value) => value === reportedPhase) ?? null;
  const verified =
    route && 'userVerifiedPin' in route ? route.userVerifiedPin : null;
  return {
    phaseKind,
    phaseKindOrigin: hostPhase
      ? ('host' as const)
      : phaseKind
        ? ('agent' as const)
        : null,
    machineCapabilities: known.length ? known : null,
    machineCapabilitiesOrigin: known.length ? origin : null,
    plannedTokens,
    plannedTokensOrigin,
    userVerifiedPin:
      route?.source === 'pin'
        ? typeof verified === 'boolean'
          ? verified
          : null
        : route
          ? false
          : null,
  };
}

/** Synchronous enqueue. Store I/O belongs to the recorder's later drain. */
export function enqueueLaneCompletionOutcome(
  recorderForCompletion: () => Pick<
    LaneOutcomeRecorder,
    'recordLaneCompletion'
  > | null,
  logger: Logger,
  info: AgentProcessInfo &
    ReportedRunFacts & { readonly routeFacts?: TrustedSpawnRouteFacts },
  runId: string,
  signal: LaneCompletionSignal & ReportedRunFacts,
  failureEvidence: Pick<
    LaneFailureClassInput,
    'authMatched' | 'rateLimited' | 'infrastructureMatched'
  >,
  resolvedParentSessionId: string | null,
  usage?: CliOutputSegment['usage'],
  onChanges?: (filesChanged: number | null) => void,
): void {
  const startedAt = Date.parse(info.startedAt);
  const endedAt = Date.parse(signal.completedAt);
  try {
    const recorder = recorderForCompletion();
    if (!recorder) {
      if (!recorderUnavailableWarned) {
        recorderUnavailableWarned = true;
        logger.warn('[LaneCompletionNotifier] Outcome recorder unavailable', {
          runId,
        });
      }
      logger.debug('[LaneCompletionNotifier] Outcome not recorded', { runId });
      return;
    }
    const { reportedSession, spawnEffort, routeFacts } = info;
    const calibration = routeFacts?.calibration;
    const resolvedModel = normalizeOutcomeValue(
      reportedSession ? reportedSession.model : info.observedModel,
      MAX_OUTCOME_MODEL_LENGTH,
    );
    const resolvedEffort = normalizeOutcomeValue(
      reportedSession?.effort,
      MAX_OUTCOME_EFFORT_LENGTH,
    );
    const failureClass = classifyLaneFailureClass({
      verdict: signal.verdict,
      status: info.status,
      failureKind: info.failureKind,
      ...failureEvidence,
    });
    const usageLimitStop =
      failureClass === 'usage-limit' && info.stopReason === 'usage-limit';
    recorder.recordLaneCompletion(
      {
        runId,
        executorKind: info.cli === 'ptah-cli' ? 'ptah-cli' : 'cli',
        laneId: info.ptahCliId ?? info.cli,
        agentId: info.agentId,
        parentSessionId: resolvedParentSessionId,
        workspaceRoot: info.workingDirectory
          ? process.platform === 'win32'
            ? normalizeWorkspaceRoot(info.workingDirectory)
            : info.workingDirectory
          : null,
        family: laneFamilyOf({
          cli: info.cli,
          ptahCliId: info.ptahCliId,
          providerId: laneProvider(info),
        }),
        provider: laneProvider(info) ?? null,
        model: info.model ?? LANE_DEFAULT_MODEL,
        modelSource: info.modelSource ?? null,
        resolvedModel,
        resolvedModelProvenance: resolvedModel === null ? 'unknown' : 'native',
        requestedEffort: normalizeOutcomeValue(
          spawnEffort?.requested,
          MAX_OUTCOME_EFFORT_LENGTH,
        ),
        effort: normalizeOutcomeValue(
          spawnEffort?.sent,
          MAX_OUTCOME_EFFORT_LENGTH,
        ),
        effortSource: spawnEffort?.source ?? null,
        effortProvenance: spawnEffort?.provenance ?? null,
        effortDisposition: spawnEffort?.disposition ?? null,
        resolvedEffort,
        resolvedEffortProvenance:
          resolvedEffort === null ? 'unknown' : 'native',
        routedModel: normalizeOutcomeValue(
          concreteRoutedModel(routeFacts?.model),
          MAX_OUTCOME_MODEL_LENGTH,
        ),
        routedEffort: normalizeOutcomeValue(
          routeFacts?.routedEffort,
          MAX_OUTCOME_EFFORT_LENGTH,
        ),
        routeId: routeFacts?.routeId ?? null,
        phaseId: routeFacts?.phaseId ?? null,
        decisionSnapshot: routeFacts?.decisionSnapshot ?? null,
        decisionModel: normalizeOutcomeValue(routeFacts?.decisionModel, 128),
        calibrationTaskType: normalizeOutcomeValue(calibration?.taskType, 128),
        calibrationDepth: normalizeOutcomeValue(calibration?.depth, 128),
        proposalTaskType: normalizeOutcomeValue(
          calibration?.proposalTaskType,
          128,
        ),
        proposalDepth: normalizeOutcomeValue(calibration?.proposalDepth, 128),
        proposalConfidence: routeFacts?.proposalConfidence ?? null,
        calibrationProposalConfidence: calibration?.proposalConfidence ?? null,
        role: info.role ?? null,
        taskKind: info.taskKind ?? null,
        ...completionFacts(info, signal, usage),
        taskId: info.taskFolder ? basename(info.taskFolder) : null,
        // Outcome rows predate the `stopped` verdict: a caller stop stays a
        // `failed` row whose status is `stopped`.
        verdict: signal.verdict === 'stopped' ? 'failed' : signal.verdict,
        failureClass,
        // Only a reset the lane's own error text gave is persisted: a reset the
        // plan-limit ledger supplied is not a parsed reset and stays null here.
        limitWindowKind: usageLimitStop ? (info.stopWindowKind ?? null) : null,
        limitResetAt:
          usageLimitStop &&
          info.stopResetSource === 'error-derived' &&
          typeof info.stopResetAt === 'number' &&
          Number.isFinite(info.stopResetAt) &&
          info.stopResetAt > 0
            ? Math.round(info.stopResetAt)
            : null,
        startedAt: Number.isFinite(startedAt) ? startedAt : null,
        endedAt: Number.isFinite(endedAt) ? endedAt : Date.now(),
        durationMs: signal.durationMs,
        inputTokens: usage?.inputTokens ?? null,
        outputTokens: usage?.outputTokens ?? null,
        costUsd: usage?.costUsd ?? null,
        routingSource: routeFacts?.source ?? info.routingSource ?? 'not-routed',
        reviseRounds: 0,
        finalReview: null,
        deliverablesDeclaredAt: null,
        status: info.status,
        failureKind: info.failureKind ?? null,
        exitCode: info.exitCode ?? null,
      },
      {
        brief: info.task,
        turnSeq: info.turnSeq,
        ...(onChanges ? { onChanges } : {}),
      },
    );
  } catch (error: unknown) {
    logger.warn('[LaneCompletionNotifier] Outcome enqueue failed', {
      runId,
      code: error instanceof Error ? error.name : 'UNKNOWN',
    });
  }
}

/**
 * Record a lane's reported turn usage with the durable session usage sink
 * (TASK_2026_870 Phase 1). Called once per terminal transition, next to
 * `enqueueLaneCompletionOutcome`, under the same `agentId:completedAt`
 * identity — a lane that continues and ends again is a new event with a new
 * key, and a repeated call for the same ending converges to the same rows.
 *
 * The usage a lane reports here is its LAST turn's own total — only adapters
 * that guarantee that set `outcomeUsageIsTurnTotal`, so one completion
 * records one turn. Lanes whose adapter carries no usage (Cursor, ACP/Grok)
 * record nothing: an absent figure is never fabricated, and `modelId` stays
 * what the lane actually reported rather than a display fallback.
 *
 * Best effort by contract: the sink never throws and owns the logging of
 * every real write failure, so this backstop only guarantees the completion
 * path survives a misbehaving adapter.
 */
export function recordLaneUsageOutcome(
  sink: SessionUsageSink | null | undefined,
  logger: Logger,
  info: AgentProcessInfo & {
    readonly codexAccount?: { readonly route?: { readonly usageRef?: string } };
  },
  completedAt: string,
  usage: CliOutputSegment['usage'],
  nativeThreadId: string | null = null,
  trigger?: UsageReconciliationTrigger,
  turnStartedAt?: string,
  workspaceKeyOverride?: string,
): void {
  const runId = String(info.agentId);
  const eventKey = `${runId}:${completedAt}`;
  const countReason = (reason: UsageMissingReason): void => {
    if (info.cli === 'codex' || info.cli === 'codex-api') {
      LaneOutcomeRecorder.countCodexUsageReason(eventKey, reason);
    }
  };
  if (!sink) {
    countReason('sink-unavailable');
    logger.warn('[LaneCompletionNotifier] Usage sink unavailable', {
      runId,
      reason: 'sink-unavailable',
    });
    return;
  }
  try {
    const inputTokens = usage?.inputTokens ?? null;
    const outputTokens = usage?.outputTokens ?? null;
    const cacheReadTokens = usage?.cacheReadTokens ?? null;
    const cacheCreationTokens = usage?.cacheWriteTokens ?? null;
    const providerId = laneProvider(info) ?? null;
    const agy = info.cli === 'antigravity';
    const api = agy && providerId === 'gemini-api';
    const launchOwner = api ? geminiLaunchOwner(info.quotaOwner) : undefined;
    const tokens =
      agy &&
      !usage?.models?.length &&
      inputTokens !== null &&
      outputTokens !== null
        ? {
            input: inputTokens,
            output: outputTokens,
            cacheHit: cacheReadTokens ?? 0,
            cacheCreation: cacheCreationTokens ?? 0,
          }
        : undefined;
    const price =
      tokens && usage?.costUsd === undefined
        ? providerSessionUsagePrice(
            'antigravity',
            usage?.model ?? '',
            tokens,
            api ? 'api-key' : 'subscription',
            usage?.contextTokens,
          )
        : undefined;
    const cost = usage?.costUsd ?? price?.totalCost;
    const knownCostMicroUsd = cost == null ? null : usdToMicroUsd(cost);
    const costBasis =
      price?.costBasis ??
      (knownCostMicroUsd === null
        ? 'unknown'
        : api
          ? 'reported'
          : 'covered-by-subscription');
    const hasCounter = [
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheCreationTokens,
    ].some((value) => value !== null);
    const missingReason: UsageMissingReason | null = !usage
      ? info.status === 'stopped'
        ? 'aborted-before-result'
        : info.status === 'failed'
          ? 'failed-before-result'
          : 'no-usage-event'
      : !hasCounter
        ? 'invalid-usage'
        : [
              inputTokens,
              outputTokens,
              cacheReadTokens,
              cacheCreationTokens,
            ].some((value) => value === null)
          ? 'partial-usage'
          : null;
    const costAuthority =
      knownCostMicroUsd === null
        ? 'unpriced'
        : price
          ? 'model-priced'
          : 'provider-reported';
    // `parentSessionId` holds the frontend tab id until the real SDK uuid
    // arrives, so a value that does not parse means the parent never
    // resolved one — the same rule the notifier's signal path follows.
    const parentSessionId = SessionId.safeParse(info.parentSessionId?.trim());
    const phaseKind = derivePhaseKind(info);
    const usageRef =
      info.cli === 'codex' ? info.codexAccount?.route?.usageRef : undefined;
    const built: SessionUsageContribution = {
      // The lane's own durable identity: its native session id when the CLI
      // reported one, else the lane id.
      executorType: 'lane',
      ...(phaseKind ? { phaseKind } : {}),
      sessionId: info.cliSessionId ?? runId,
      producer: 'cli-lane',
      ...(typeof usageRef === 'string' &&
      usageRef.trim() &&
      usageRef.length <= 128
        ? { accountRef: usageRef }
        : {}),
      runId,
      nativeThreadId,
      turnId: info.turnSeq === undefined ? null : String(info.turnSeq),
      eventKey,
      parentSessionId: parentSessionId ?? null,
      subagentId: null,
      providerId,
      ...(agy && {
        billingMode: api ? 'api-key' : 'subscription',
        totalCostBasis: costBasis,
      }),
      ...(launchOwner && { ownerKey: launchOwner.key }),
      occurredAtMs: Date.parse(completedAt) || Date.now(),
      revision: info.turnSeq ?? 0,
      models: usage?.models?.length
        ? usage.models.map((model) => ({
            modelId: model.modelId,
            inputTokens: model.inputTokens,
            outputTokens: model.outputTokens,
            cacheReadTokens: model.cacheReadTokens,
            cacheCreationTokens: model.cacheWriteTokens,
            knownCostMicroUsd: null,
            costAuthority: 'unpriced' as const,
            ...(agy && { costBasis: 'unknown' as const }),
          }))
        : [
            {
              // The requested alias is not evidence of the model that incurred cost.
              modelId: usage?.model ?? null,
              inputTokens,
              outputTokens,
              cacheReadTokens,
              cacheCreationTokens,
              knownCostMicroUsd,
              costAuthority,
              ...(agy && { costBasis }),
              // The rate this row was priced with, kept with the row (issue #1782).
              ...(price?.priceProvenance
                ? {
                    rate: rateFromProvenance(
                      price.priceProvenance,
                      usage?.contextTokens,
                    ),
                  }
                : {}),
            },
          ],
      totalCostMicroUsd: knownCostMicroUsd,
      totalCostAuthority: costAuthority,
      pricingVersion: price?.priceProvenance?.catalogVersion || null,
      // The raw path: the ledger keeps POSIX case on case-sensitive hosts.
      // A host-internal caller may key the lane under another workspace root.
      workspaceKey: workspaceKeyOverride ?? info.workingDirectory,
      host: 'cli',
      source: 'live',
      missingReason,
      billable: hasCounter,
      coverageStartMs: Number.isFinite(
        Date.parse(turnStartedAt ?? info.startedAt),
      )
        ? Date.parse(turnStartedAt ?? info.startedAt)
        : null,
      coverageEndMs: Number.isFinite(Date.parse(completedAt))
        ? Date.parse(completedAt)
        : null,
    };
    const contribution = parseSessionUsageContribution(built);
    if (contribution === null) {
      countReason('invalid-usage');
      logger.warn(
        '[LaneCompletionNotifier] Usage contribution rejected at the capture boundary',
        { runId },
      );
      return;
    }
    void Promise.resolve(sink.recordUsage(contribution))
      .then(() => {
        if (missingReason) countReason(missingReason);
        trigger?.enqueue({
          kind: 'lane-completed',
          sessionId: contribution.sessionId,
          providerId: contribution.providerId ?? info.cli,
          occurredAtMs: contribution.occurredAtMs,
        });
      })
      .catch(() => {
        countReason('sink-unavailable');
        logger.error(
          '[LaneCompletionNotifier] Usage capture failed',
          new Error('Usage sink unavailable'),
        );
      });
  } catch {
    countReason('sink-unavailable');
    logger.error(
      '[LaneCompletionNotifier] Usage capture failed; the completion signal is unaffected',
      new Error('Usage sink unavailable'),
    );
  }
}
