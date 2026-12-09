import { z } from 'zod';
import {
  childModelCandidates,
  childModelTier,
  modelTierToChildTier,
  preferredChildModels,
  type ChildModelTier,
} from './child-model-tier';
import {
  PHASE_KINDS,
  type EffortLevel,
  type PhaseKind,
  type RoutingRule,
} from '@ptah-extension/shared';
import type { DecisionModelConfig } from '../decision-model/decision-model.config';
import { DecisionCaller } from '../decision-model/decision-caller';
import type { DecisionGuard } from '../decision-model/decision-guard';
import type { StructuredDecisionCompleter } from '../decision-model/structured-decision.port';
import type { LaneRoutingLogger } from '../lane-routing-logger';
import { runFixedRequest } from '../pipeline/model-refine';
import {
  DECISION_REQUEST_TIMEOUT_MS,
  REQUEST_SIZE_LIMIT_BYTES,
} from '../routing-constants';
import {
  matchRoutingRule,
  type RoutingRulesSetting,
} from '../scope/routing-rules-setting';
import {
  rankChildSettings,
  type ChildSettingChoice,
} from './child-setting-rule';

const Input = z.object({
  brief: z.string(),
  phaseKind: z.string().optional(),
  workKind: z.enum(['coordination', 'code', 'investigation', 'design', 'security']).optional(),
  // One malformed catalog id must not drop the whole route (and with it the effort floor).
  models: z
    .array(z.string())
    .transform((ids) => ids.filter((id) => id.length >= 1 && id.length <= 200)),
  model: z.string().optional(),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
  workspaceRoot: z.string().optional(),
});
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
const PHASE_KIND_SET: ReadonlySet<string> = new Set(PHASE_KINDS);

function toPhaseKind(phaseKind: string | undefined): PhaseKind | undefined {
  return phaseKind !== undefined && PHASE_KIND_SET.has(phaseKind)
    ? (phaseKind as PhaseKind)
    : undefined;
}

function matchChildRoutingRule(
  phaseKind: string | undefined,
  rules: readonly RoutingRule[],
): RoutingRule | undefined {
  const validKind = toPhaseKind(phaseKind);
  if (validKind !== undefined) {
    // Child sessions carry no taskType, shape, or role; skip rules scoped to a taskType.
    const eligible = rules.filter((rule) => rule.match.taskType === undefined);
    return matchRoutingRule({ kind: validKind }, 'FEATURE', eligible);
  }
  // Without a valid phaseKind, only global rules (no kind/shape/taskType/role) apply.
  return rules.find(
    (rule) =>
      rule.match.kind === undefined &&
      rule.match.shape === undefined &&
      rule.match.taskType === undefined &&
      rule.match.role === undefined,
  );
}

export interface ChildSettingRouterSettings {
  keywordPromotion(): boolean;
}

export class ChildSettingRouterService {
  private readonly caller: DecisionCaller;

  constructor(
    config: DecisionModelConfig,
    private readonly logger: LaneRoutingLogger,
    structured: StructuredDecisionCompleter | undefined,
    guard: DecisionGuard,
    private readonly rules?: Pick<RoutingRulesSetting, 'read'>,
    private readonly settings?: ChildSettingRouterSettings,
  ) {
    this.caller = new DecisionCaller({
      config,
      logger,
      ...(structured ? { structured } : {}),
      guard,
    });
  }

  private async resolveMaxTier(
    phaseKind: string | undefined,
    workspaceRoot: string | undefined,
  ): Promise<ChildModelTier | undefined> {
    if (this.rules === undefined) return undefined;
    try {
      const read =
        workspaceRoot !== undefined
          ? await this.rules.read(workspaceRoot)
          : await this.rules.read();
      const matched = matchChildRoutingRule(phaseKind, read.rules);
      return matched?.set.maxTier !== undefined
        ? modelTierToChildTier(matched.set.maxTier)
        : undefined;
    } catch (error: unknown) {
      // degradation-audit: reported - unreadable routing rules leave child tier uncapped.
      this.logger.warn('[child-setting-router] routing rules read failed', {
        code: error instanceof Error ? error.name : 'UNKNOWN',
      });
      return undefined;
    }
  }

  async route(raw: unknown): Promise<ChildSettingChoice> {
    const input = Input.parse(raw);
    const maxTier = await this.resolveMaxTier(input.phaseKind, input.workspaceRoot);
    const keywordPromotion = this.settings?.keywordPromotion() === true;
    const fallback = rankChildSettings({
      ...input,
      ...(maxTier !== undefined ? { maxTier } : {}),
      keywordPromotion,
    });
    if (fallback.reason.rule === 'cap-no-model') {
      this.logger.warn('[child-setting-router] no catalog model satisfies maxTier cap', {
        maxTier,
        ...(input.phaseKind ? { phaseKind: input.phaseKind } : {}),
        ...(input.workKind ? { workKind: input.workKind } : {}),
        catalogSize: input.models.length,
      });
    }
    const result: ChildSettingChoice = {
      reason: fallback.reason,
      candidates: fallback.candidates,
      ...(input.model
        ? { model: input.model }
        : fallback.model
          ? { model: fallback.model }
          : {}),
      ...(input.effort
        ? { effort: input.effort }
        : fallback.effort
          ? { effort: fallback.effort }
          : {}),
      modelSource: input.model ? 'pin' : fallback.modelSource,
      effortSource: input.effort ? 'pin' : fallback.effortSource,
    };
    if (input.model && input.effort) return result;
    const rawFloor = fallback.effort === 'low' ? 0
      : ['deep-work-kind', 'deep-work-text'].includes(fallback.reason.rule) ? 2 : 1;
    const floor = maxTier !== undefined ? Math.min(rawFloor, maxTier) : rawFloor;
    const modelOptions = input.model ? [] : [...new Set(input.models)].filter((model) => {
      const tier = childModelTier(model);
      return (
        tier !== undefined &&
        tier !== 3 &&
        tier >= floor &&
        (maxTier === undefined || tier <= maxTier) &&
        preferredChildModels(input.models, tier).includes(model)
      );
    });
    const effortOptions = input.effort ? [] : EFFORTS.filter((effort) =>
      EFFORTS.indexOf(effort) >= EFFORTS.indexOf(fallback.effort ?? 'high'),
    );
    const questions = [
      ...(modelOptions.length
        ? [
            {
              key: 'model',
              instructions: 'Choose one admitted child model for this brief.',
              criteria: Object.fromEntries(
                modelOptions.map((model, index) => [`o${index + 1}`, model]),
              ),
            },
          ]
        : []),
      ...(effortOptions.length
        ? [
            {
              key: 'effort',
              instructions: 'Choose one child effort level for this brief.',
              criteria: Object.fromEntries(
                effortOptions.map((effort, index) => [`o${index + 1}`, effort]),
              ),
            },
          ]
        : []),
    ];
    if (!questions.length) return result;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let expired = false;
    const timedOut = new Promise<never>((_, reject) => {
      deadline = setTimeout(() => {
        expired = true;
        reject(new Error('child setting decision timeout'));
      }, DECISION_REQUEST_TIMEOUT_MS);
    });
    const request = async () => {
      const opened = await this.caller.openCaller();
      if (expired) return result;
      if (opened.kind === 'unset') return result;
      if (opened.kind === 'blocked') {
        this.logger.warn('[child-setting-router] decision model unavailable', {
          cause: opened.cause,
        });
        return result;
      }
      const outcome = await runFixedRequest({
        request: input.brief.slice(0, 8000),
        questions,
        maxRequestBytes: REQUEST_SIZE_LIMIT_BYTES,
        dispatch: this.caller.dispatchFor(opened),
        logger: this.logger,
      });
      if (expired) return result;
      await this.caller.noteLive(opened, outcome);
      if (!outcome.succeeded)
        this.logger.warn('[child-setting-router] decision failed', {
          cause: outcome.requestCause,
        });
      const choice = (
        key: string,
        options: readonly string[],
      ): string | undefined => {
        const answer = outcome.answers.get(key);
        if (answer?.cause || !answer?.choice) {
          if (answer)
            this.logger.warn('[child-setting-router] invalid decision label', {
              key,
              cause: answer.cause,
            });
          return undefined;
        }
        const index = Number(answer.choice.slice(1)) - 1;
        const selected = /^o[1-9]\d*$/.test(answer.choice)
          ? options[index]
          : undefined;
        if (!selected)
          this.logger.warn('[child-setting-router] invalid decision label', {
            key,
          });
        return selected;
      };
      const model = modelOptions.length
        ? choice('model', modelOptions)
        : undefined;
      const effort = effortOptions.length
        ? (choice('effort', effortOptions) as EffortLevel | undefined)
        : undefined;
      return clampChildSettingDecision(result, { model, effort }, floor, input.models, maxTier);
    };
    const pending = request();
    pending.catch((error: unknown) => {
      this.logger.debug('[child-setting-router] late decision error', {
        name: error instanceof Error ? error.name : typeof error,
      });
    });
    try {
      return await Promise.race([pending, timedOut]);
    } catch (error: unknown) {
      this.logger.warn('[child-setting-router] decision error', {
        name: error instanceof Error ? error.name : typeof error,
      });
      return result;
    } finally {
      if (deadline) clearTimeout(deadline);
    }
  }
}

/** Defense in depth after refinement; pins are absent from the selected fields. */
export function clampChildSettingDecision(
  result: ChildSettingChoice,
  selected: { model?: string; effort?: EffortLevel },
  floor: number,
  models: readonly string[],
  maxTier?: ChildModelTier,
): ChildSettingChoice {
  const { model, effort } = selected;
  const selectedTier = model ? childModelTier(model) : undefined;
  const effectiveFloor = maxTier !== undefined ? Math.min(floor, maxTier) : floor;
  const modelBelowFloor = !!model && (selectedTier ?? -1) < effectiveFloor;
  const modelAboveCap =
    !!model &&
    (selectedTier === 3 ||
      (maxTier !== undefined && (selectedTier === undefined || selectedTier > maxTier)));
  const modelRejected = modelBelowFloor || modelAboveCap;
  const effortBelowFloor = !!effort && EFFORTS.indexOf(effort) < EFFORTS.indexOf(result.effort ?? 'high');
  const fallbackTier = result.model !== undefined ? childModelTier(result.model) : undefined;
  const fallbackModel =
    maxTier !== undefined &&
    result.modelSource !== 'pin' &&
    result.model !== undefined &&
    (fallbackTier === undefined || fallbackTier > maxTier)
      ? childModelCandidates(models, effectiveFloor as ChildModelTier, maxTier)[0]
      : result.model;
  const chosenModel = modelRejected ? fallbackModel : model;
  const chosenEffort = effortBelowFloor ? result.effort : effort;
  const effectiveModel = chosenModel ?? fallbackModel;
  const capNoModel =
    maxTier !== undefined &&
    result.modelSource !== 'pin' &&
    models.length > 0 &&
    effectiveModel === undefined;
  const tier = chosenModel ? childModelTier(chosenModel) : undefined;
  const baseCandidates =
    tier !== undefined
      ? childModelCandidates(models, tier, maxTier)
      : maxTier !== undefined && result.modelSource !== 'pin'
        ? result.candidates.filter((candidate) => {
            const candidateTier = childModelTier(candidate);
            return candidateTier !== undefined && candidateTier <= maxTier;
          })
        : result.candidates;
  return {
    reason: capNoModel
      ? result.reason.rule === 'cap-no-model'
        ? result.reason
        : { rule: 'cap-no-model', input: `maxTier ${maxTier}; ${result.reason.input}` }
      : modelBelowFloor || effortBelowFloor
        ? { rule: 'decision-model-below-floor', input: result.reason.input }
        : result.reason,
    candidates: chosenModel ? [chosenModel, ...baseCandidates.filter((candidate) => candidate !== chosenModel)] : baseCandidates,
    ...(effectiveModel ? { model: effectiveModel } : {}),
    ...(chosenEffort || result.effort ? { effort: chosenEffort ?? result.effort } : {}),
    modelSource: capNoModel
      ? 'default'
      : modelRejected
        ? effectiveModel
          ? 'ranking'
          : 'default'
        : model
          ? 'model'
          : result.modelSource,
    effortSource: effortBelowFloor ? 'ranking' : effort ? 'model' : result.effortSource,
  };
}
