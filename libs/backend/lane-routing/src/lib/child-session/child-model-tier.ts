import { getDiscoveredContextWindow } from '@ptah-extension/shared';
import type { ModelTier } from '../contracts/route-decide-result.schema';

export type ChildModelTier = 0 | 1 | 2 | 3;

export const MODEL_TIER_TO_CHILD_TIER: Readonly<Record<ModelTier, ChildModelTier>> = {
  haiku: 0,
  sonnet: 1,
  opus: 2,
};

export function modelTierToChildTier(tier: ModelTier): ChildModelTier {
  return MODEL_TIER_TO_CHILD_TIER[tier];
}

// Balanced families (Sonnet, Terra, Kimi, GLM) use the tier 1 fallback.
const TIER_TOKENS: Readonly<Record<Exclude<ChildModelTier, 1>, readonly string[]>> = {
  3: ['fable', 'astra'], // Claude Fable and OpenAI Astra are pin-only.
  2: ['opus', 'pro', 'large', 'strong', 'sol', 'aragon'], // Sol is Opus-level; Aragon is assumed strong.
  0: ['haiku', 'mini', 'nano', 'flash', 'small', 'lite', 'luna'], // Luna is Haiku-level.
};

export function childModelTier(model: string): ChildModelTier | undefined {
  const tokens = model.toLowerCase().split(/[-_./:\d]+/).filter(Boolean);
  if (tokens.includes('default')) return undefined;
  if (tokens.some((token) => TIER_TOKENS[3].includes(token))) return 3;
  if (tokens.some((token) => TIER_TOKENS[2].includes(token))) return 2;
  if (tokens.some((token) => TIER_TOKENS[0].includes(token))) return 0;
  return 1;
}

/** Version numbers of an id; date suffixes (`-20251001`, `-2024-08-06`, `-preview-05-06`) are not versions. */
function version(model: string): number[] {
  const undated = model
    .replace(/[-_]\d{8}(?=$|[-_])/g, '')
    .replace(/-\d{4}-\d{2}-\d{2}(?=$|[-_])/g, '')
    .replace(/(-(?:preview|exp))-\d{2}-\d{2}(?=$|[-_])/g, '$1');
  return (undated.match(/\d+/g) ?? []).map(Number);
}

export function compareChildModelVersions(a: string, b: string): number {
  const av = version(a); const bv = version(b);
  for (let index = 0; index < Math.max(av.length, bv.length); index++) {
    const difference = (bv[index] ?? 0) - (av[index] ?? 0);
    if (difference) return difference;
  }
  return a.localeCompare(b);
}

/**
 * Known context window of an id: the window the live `claude-cli` catalogue reported for it, a
 * `[1m]` id (1M by name), or the 200k families below. Other ids return undefined, so for them
 * the 1M preference cannot apply and version order alone decides.
 */
export function childModelWindow(model: string): number | undefined {
  const known =
    getDiscoveredContextWindow(model, 'claude-cli') || (/\[1m\]$/i.test(model) ? 1_000_000 : 0);
  if (known) return known;
  if (/^claude-(?:haiku-4-5|3)/i.test(model)) return 200_000;
  return undefined;
}

/**
 * Tiers to try, in order, for a target tier. Code work (1) goes up to strong when no balanced
 * model exists; deep work (2) falls back to balanced, never to small; Fable/Astra (3) are pin-only.
 */
const TIER_ORDER: Readonly<Record<ChildModelTier, readonly ChildModelTier[]>> = {
  0: [0, 1, 2],
  1: [1, 2],
  2: [2, 1],
  3: [],
};

/**
 * Split the models of one tier: a known 200k model is held in reserve when the tier has a known
 * 1M model, so it is never preferred to that model.
 */
function splitTier(models: readonly string[], tier: ChildModelTier): { preferred: string[]; reserve: string[] } {
  const candidates = [...new Set(models)].filter((model) => childModelTier(model) === tier).sort(compareChildModelVersions);
  if (!candidates.some((model) => (childModelWindow(model) ?? 0) >= 1_000_000)) return { preferred: candidates, reserve: [] };
  return {
    preferred: candidates.filter((model) => childModelWindow(model) !== 200_000),
    reserve: candidates.filter((model) => childModelWindow(model) === 200_000),
  };
}

/** The preferred models of one tier: the options a decision model may choose from. */
export function preferredChildModels(models: readonly string[], tier: ChildModelTier): string[] {
  return splitTier(models, tier).preferred;
}

/**
 * Tiers to try when a `maxTier` cap is active: keep the capped tier order, then fall back
 * downward through every lower tier (`cap 1: 1 -> 0`, `cap 2: 2 -> 1 -> 0`) so a sparse
 * catalog picks a cheaper model at or below the cap instead of falling through to the
 * uncapped host default. Tier 3 remains pin-only.
 */
function cappedTierOrder(
  effectiveFloor: ChildModelTier,
  maxTier: ChildModelTier,
): readonly ChildModelTier[] {
  if (effectiveFloor === 3) return [];
  const base = TIER_ORDER[effectiveFloor].filter((tier) => tier <= maxTier);
  const downward: ChildModelTier[] = [];
  for (let tier = effectiveFloor - 1; tier >= 0; tier -= 1) {
    if (!base.includes(tier as ChildModelTier)) {
      downward.push(tier as ChildModelTier);
    }
  }
  return [...base, ...downward];
}

/**
 * Admission order for a target tier: the preferred models of every tier in {@link TIER_ORDER},
 * then the reserve 200k models in the same tier order. Admission can refuse a whole tier or a 1M
 * model, so the next choice must stay in the list; a reserve model still beats the host default.
 * When `maxTier` is supplied, both the floor and fallback tiers are clamped to `<= maxTier` and
 * extended downward so lower-tier models are tried before giving up.
 */
export function childModelCandidates(
  models: readonly string[],
  floor: ChildModelTier,
  maxTier?: ChildModelTier,
): string[] {
  const effectiveFloor =
    maxTier !== undefined ? (Math.min(floor, maxTier) as ChildModelTier) : floor;
  const allowedTiers =
    maxTier !== undefined
      ? cappedTierOrder(effectiveFloor, maxTier)
      : TIER_ORDER[effectiveFloor];
  const tiers = allowedTiers.map((tier) => splitTier(models, tier));
  return [...tiers.flatMap((tier) => tier.preferred), ...tiers.flatMap((tier) => tier.reserve)];
}
