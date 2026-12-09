import type {
  RoutingRule,
  ScheduledModelCapPort,
  ScheduledModelCapResult,
} from '@ptah-extension/shared';
import {
  childModelTier,
  modelTierToChildTier,
} from '../child-session/child-model-tier';
import type { LaneRoutingLogger } from '../lane-routing-logger';
import type { RoutingRulesSetting } from './routing-rules-setting';

/**
 * Scheduled runs (cron) have no phase kind, phase shape, task type, or role, so
 * only global routing rules — those with no `match.kind`, `match.shape`,
 * `match.taskType`, or `match.role` — apply. First matching global rule wins,
 * matching `matchRoutingRule` precedence.
 */
function matchGlobalCapRule(
  rules: readonly RoutingRule[],
): RoutingRule | undefined {
  return rules.find(
    (rule) =>
      rule.match.kind === undefined &&
      rule.match.shape === undefined &&
      rule.match.taskType === undefined &&
      rule.match.role === undefined,
  );
}

/**
 * Enforces global `routingRules` `maxTier` caps for scheduled runs (cron).
 *
 * Clamps down only: a model whose tier is at or below the cap (or an unranked
 * id such as `'default'`) is returned unchanged with `capped: false`. A model
 * above the cap (including tier-3 pin-only models such as Fable/Astra) is
 * replaced with the capped tier alias (`'haiku' | 'sonnet' | 'opus'`), which
 * `ModelResolver` maps to the active provider's concrete model.
 */
export class RoutingRulesModelCap implements ScheduledModelCapPort {
  constructor(
    private readonly rules: Pick<RoutingRulesSetting, 'read'>,
    private readonly logger?: LaneRoutingLogger,
  ) {}

  async capModel(
    model: string,
    workspaceRoot?: string,
  ): Promise<ScheduledModelCapResult> {
    let rules: readonly RoutingRule[];
    try {
      const read =
        workspaceRoot !== undefined
          ? await this.rules.read(workspaceRoot)
          : await this.rules.read();
      rules = read.rules;
    } catch (error: unknown) {
      // degradation-audit: reported - unreadable routing rules leave the model uncapped.
      this.logger?.warn('[routing-rules-model-cap] routing rules read failed', {
        code: error instanceof Error ? error.name : 'UNKNOWN',
      });
      return { model, capped: false };
    }

    const matched = matchGlobalCapRule(rules);
    const maxTierName = matched?.set.maxTier;
    if (maxTierName === undefined) {
      return { model, capped: false };
    }

    const capTier = modelTierToChildTier(maxTierName);
    const currentTier = childModelTier(model);
    if (currentTier === undefined || currentTier <= capTier) {
      return { model, capped: false };
    }

    return { model: maxTierName, capped: true };
  }
}
