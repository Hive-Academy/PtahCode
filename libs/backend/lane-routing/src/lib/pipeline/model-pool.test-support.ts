import {
  classifyOwnerModelLimits,
  FRESHNESS_MS,
  MODEL_POOLS,
  modelPoolKeys,
  NEAR_LIMIT_PERCENT,
  type PlanLimitOwnerSnapshot,
  type PlanLimitWindow,
} from '@ptah-extension/shared';
import type { RouteLimitEvidence } from '../route-candidate-source.port';

export const POOL_NOW = Date.UTC(2026, 9, 4, 12);

export function antigravityLimits(geminiPercent: number, noMeter = false, claudePercent = 100): RouteLimitEvidence {
  const owner = { key: 'antigravity#account:test', providerId: 'antigravity', identityKind: 'account', label: 'test' } as const;
  const window = (group: string, percent: number): PlanLimitWindow => ({
    key: 'five_hour',
    kind: 'five_hour',
    label: '5-hour',
    group,
    used: { kind: 'percent', percent },
    usedSource: 'provider-unofficial',
    resetsAt: POOL_NOW + 3_600_000,
    resetSource: 'provider-unofficial',
    observedAt: POOL_NOW,
    lastResetAt: POOL_NOW - 60_000,
  });
  const snapshot: PlanLimitOwnerSnapshot = {
    owner,
    status: noMeter ? 'no-usage-source' : 'available',
    windowSetEstablished: !noMeter,
    readAt: POOL_NOW,
    windows: noMeter ? [] : [window('Claude and GPT models', claudePercent), window('Gemini Models', geminiPercent)],
    ownerEvidence: noMeter ? [{
      source: 'error-derived', observedAt: POOL_NOW, resetsAt: POOL_NOW + 60_000,
      modelScope: 'antigravity/claude-gpt',
    }] : [],
  };
  const context = { now: POOL_NOW, nearLimitPercent: NEAR_LIMIT_PERCENT, freshnessMs: FRESHNESS_MS };
  return {
    state: 'at-limit',
    lookup: 'ok',
    status: snapshot.status,
    readAt: POOL_NOW,
    modelLimits: {
      owner,
      snapshot,
      context,
      pools: modelPoolKeys(owner.providerId).map((key) => ({
        key,
        label: MODEL_POOLS[owner.providerId]?.[key]?.label ?? key,
        state: classifyOwnerModelLimits(owner, snapshot, key, context).state,
      })),
    },
  };
}

export const ANTIGRAVITY_MODELS = [
  { id: 'claude-sonnet-4-6', provenance: 'reported' },
  { id: 'gemini-3-pro', provenance: 'reported' },
] as const;
