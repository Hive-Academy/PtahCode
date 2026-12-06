import type { PlanLimitWindow } from '../../types/plan-limit.types';

export interface ModelPool {
  readonly label: string;
  /** Display order among the provider's pools (lower first); stable between sessions. */
  readonly order: number;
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
      order: 1,
      groups: ['Claude and GPT models'],
      matchesModelId: (id) =>
        /^(?:(?:anthropic\/)?claude|(?:openai\/)?gpt)(?:[-._]|$)/.test(id),
    },
    'antigravity/gemini': {
      label: 'Gemini',
      order: 0,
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

/**
 * Resolve a model to a stable scope for windows and owner marks. Accepts the
 * model id (`gemini-4-hydrogen-low`), a provider-prefixed id
 * (`antigravity/gemini-4-hydrogen-low`) and the display name the session
 * carries (`Gemini 4 Hydrogen (Low)`): whitespace counts as a separator.
 */
export function modelPoolKeyForModel(
  providerId: string,
  modelId: string | null | undefined,
): string | undefined {
  const raw = modelId?.trim().toLowerCase().replace(/\s+/g, '-');
  const prefix = `${providerId.toLowerCase()}/`;
  const id = raw?.startsWith(prefix) ? raw.slice(prefix.length) : raw;
  if (!id) return undefined;
  return Object.entries(providerPools(providerId))
    .find(([, pool]) => pool.matchesModelId(id))?.[0];
}

export function modelPoolKeyForGroup(
  providerId: string,
  group: string | undefined,
  ignoreCase = false,
): string | undefined {
  if (typeof group !== 'string') return undefined;
  const name = ignoreCase ? group.trim().toLowerCase() : group;
  return Object.entries(providerPools(providerId)).find(
    ([, pool]) => pool.groups.some((entry) => (ignoreCase ? entry.toLowerCase() : entry) === name),
  )?.[0];
}

/** Resolve persisted pool scopes, including the earlier unqualified keys. */
export function modelPoolKeyForScope(
  providerId: string,
  scope: string | null | undefined,
): string | undefined {
  const id = scope?.trim().toLowerCase();
  return modelPoolKeys(providerId).find(
    (key) => key === id || key.slice(providerId.length + 1) === id,
  );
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
  const groupScope = modelPoolKeyForGroup(providerId, window.group, true);
  const modelScope = groupScope ?? modelPoolKeyForScope(providerId, window.modelScope);
  // An unmapped group keeps whatever scope the window already declared (or none).
  if (modelScope === undefined) return window;
  return modelScope === window.modelScope ? window : { ...window, modelScope };
}
