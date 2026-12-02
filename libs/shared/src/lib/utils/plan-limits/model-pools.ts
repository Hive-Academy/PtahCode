import type { PlanLimitWindow } from '../../types/plan-limit.types';

export interface ModelPool {
  readonly label: string;
  readonly groups: readonly string[];
  readonly matchesModelId: (modelId: string) => boolean;
}

/** Pool keys are globally unique and stable within each provider. */
export const MODEL_POOLS: Readonly<
  Partial<Record<string, Readonly<Record<string, ModelPool>>>>
> = {
  antigravity: {
    'antigravity/claude-gpt': {
      label: 'Claude and GPT',
      groups: ['Claude and GPT models'],
      matchesModelId: (id) =>
        /^(?:(?:anthropic\/)?claude|(?:openai\/)?gpt)(?:[-._]|$)/.test(id),
    },
    'antigravity/gemini': {
      label: 'Gemini',
      groups: ['Gemini Models'],
      matchesModelId: (id) => /^(?:google\/)?gemini(?:[-._]|$)/.test(id),
    },
  },
};

function providerPools(providerId: string): Readonly<Record<string, ModelPool>> {
  return Object.hasOwn(MODEL_POOLS, providerId) ? MODEL_POOLS[providerId] ?? {} : {};
}

export function modelPoolKeys(providerId: string): readonly string[] {
  return Object.keys(providerPools(providerId));
}

/** Resolve the actual model ID to a stable scope for windows and owner marks. */
export function modelPoolKeyForModel(
  providerId: string,
  modelId: string | null | undefined,
): string | undefined {
  const id = modelId?.trim().toLowerCase();
  if (!id) return undefined;
  return Object.entries(providerPools(providerId))
    .find(([, pool]) => pool.matchesModelId(id))?.[0];
}

export function modelPoolKeyForGroup(
  providerId: string,
  group: string,
): string | undefined {
  return Object.entries(providerPools(providerId))
    .find(([, pool]) => pool.groups.includes(group))?.[0];
}

export function isModelPoolKey(scope: string | undefined): boolean {
  return scope !== undefined &&
    Object.values(MODEL_POOLS).some((pools) => pools && Object.hasOwn(pools, scope));
}

/** Resolve a raw provider group while preserving its display label. */
export function normalizeModelPoolWindow(
  providerId: string,
  window: PlanLimitWindow,
): PlanLimitWindow {
  if (window.group === undefined) return window;
  const modelScope = modelPoolKeyForGroup(providerId, window.group);
  // An unmapped group keeps whatever scope the window already declared (or none).
  if (modelScope === undefined) return window;
  return modelScope === window.modelScope ? window : { ...window, modelScope };
}
