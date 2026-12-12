/**
 * Provider and model attribution for usage rows (ledger, analytics, chat stats).
 *
 * Usage rows are written by several producers that name the same vendor
 * differently (`claude`, `claude-cli`, `anthropic`; `codex`, `openai-codex`).
 * Grouping by the raw id splits one vendor into several rows and defeats the
 * replay/live dedup, so every writer and reader maps ids through
 * {@link canonicalUsageProviderId} first.
 */

/** Provider id written when a producer did not know the provider. */
export const UNKNOWN_USAGE_PROVIDER_ID = 'unknown';

/** Model id for a usage event that named no model. */
export const UNATTRIBUTED_MODEL_ID = '__unattributed__';

/** Model id for reported session cost not covered by per-model rows. */
export const SESSION_RESIDUAL_MODEL_ID = '__session_residual__';

/** Alias provider id -> canonical provider id. SQL readers build their CASE from this map. */
export const USAGE_PROVIDER_ALIASES: Readonly<Record<string, string>> = {
  claude: 'anthropic',
  'claude-cli': 'anthropic',
  'claude-code': 'anthropic',
  'claude-subscription': 'anthropic',
  codex: 'openai-codex',
  'codex-cli': 'openai-codex',
  'codex-api': 'openai-codex',
  'antigravity-cli': 'antigravity',
  // Usage family only: the credential and quota owner stay `gemini-api`.
  'gemini-api': 'antigravity',
  kimi: 'kimi-cli',
};

/** Claude model ids (`claude-*`, `anthropic/claude-*`) and display names (`Opus 5.5`). */
const CLAUDE_MODEL = /^(?:anthropic\/)?claude[-_.]|^(?:opus|sonnet|haiku)\s*\d/i;

function vendorFromModel(modelId: string | null | undefined): string | null {
  return modelId && CLAUDE_MODEL.test(modelId.trim()) ? 'anthropic' : null;
}

/** Grok records the build alias on disk and the public model ID in ACP. */
export function canonicalUsageModelId(providerId: string | null | undefined, modelId: string): string {
  return providerId === 'grok' && modelId === 'grok-4.5-build' ? 'grok-4.5' : modelId;
}

/**
 * The canonical provider id for a usage row. Aliases map to one id. A row
 * with no or an `unknown` provider is attributed to `anthropic` only when its
 * model is a Claude model; otherwise it stays `unknown`.
 */
export function canonicalUsageProviderId(
  providerId: string | null | undefined,
  modelId?: string | null,
): string {
  const id = providerId?.trim().toLowerCase();
  if (!id || id === UNKNOWN_USAGE_PROVIDER_ID) {
    return vendorFromModel(modelId) ?? UNKNOWN_USAGE_PROVIDER_ID;
  }
  return USAGE_PROVIDER_ALIASES[id] ?? id;
}

/** True for the synthetic model ids the usage ledger writes. */
export function isUsageSentinelModelId(modelId: string | null | undefined): boolean {
  return modelId === UNATTRIBUTED_MODEL_ID || modelId === SESSION_RESIDUAL_MODEL_ID;
}

/** A readable label for a synthetic model id, or `null` for a real model id. */
export function usageSentinelModelLabel(modelId: string | null | undefined): string | null {
  if (modelId === UNATTRIBUTED_MODEL_ID) return 'Unattributed model';
  if (modelId === SESSION_RESIDUAL_MODEL_ID) return 'Session overhead';
  return null;
}
