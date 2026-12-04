import { ANTHROPIC_PROVIDERS, type AnthropicProvider } from '../providers/provider-registry';
import { ANTHROPIC_RATE_CARD } from './anthropic-rate-card';
import { CODEX_RATE_CARD } from './codex-rate-card';
import { DEFAULT_MODEL_PRICING, formatClaudeModelDisplayName } from './pricing.utils';

export interface PricingInventoryEntry {
  readonly provider: string;
  readonly modelId: string;
}

function models(provider: string, ids: readonly string[]): PricingInventoryEntry[] {
  return ids.map((modelId) => ({ provider, modelId }));
}

// Observed agy 1.5.14 catalog (antigravity-cli.adapter.spec.ts), plus base
// IDs and the display spelling recorded by the usage ledger.
const antigravityIds = [
  ...['neon', 'hydrogen'].flatMap((name) =>
    ['low', 'medium', 'high', 'xhigh'].map((effort) => `gemini-4-${name}-${effort}`)),
  ...['gemini-4-carbon', 'gemini-4-argon', 'gemini-3.8-flash', 'claude-opus-5-5', 'claude-sonnet-5-5']
    .flatMap((id) => [id, ...['low', 'medium', 'high'].map((effort) => `${id}-${effort}`)]),
  'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-pro-orchestrator',
  'gemini-pro-orchestrator-neon', 'gemini-pro-orchestrator-argon',
  'gpt-oss-120b-medium', 'Opus 5.5 (medium)', 'Sonnet 5', 'Haiku 5.5',
];

// Native Claude selection aliases are mutable; resolved runtime IDs and
// human-readable labels are separate values that can appear in old usage.
const ratedClaudeIds = [...Object.keys(ANTHROPIC_RATE_CARD), 'claude-haiku-5-5'];
const claudeIds = [
  ...ratedClaudeIds,
  'claude-haiku-4-5-20251001',
  'claude-3-5-sonnet', 'claude-3-5-sonnet-latest', 'claude-3-5-sonnet-20241022',
  'opus', 'sonnet', 'haiku',
];

const entries = [
  ...(ANTHROPIC_PROVIDERS as readonly AnthropicProvider[])
    .flatMap((entry) => models(entry.id, Object.values(entry.defaultTiers ?? {}))),
  ...models('anthropic', [
    ...claudeIds, ...ratedClaudeIds.map(formatClaudeModelDisplayName),
    'Claude Opus 5.5', 'Claude Sonnet 5', 'Claude Haiku 5.5', 'Fable 5.2',
  ]),
  ...models('openai-codex', [...Object.keys(CODEX_RATE_CARD), 'gpt-5.3-codex']),
  ...models('openai', Object.keys(DEFAULT_MODEL_PRICING).filter((id) =>
    DEFAULT_MODEL_PRICING[id].provider === 'openai' && !Object.hasOwn(CODEX_RATE_CARD, id))),
  ...models('antigravity', antigravityIds),
  // Kimi profile, SDK model resolver fixtures and lane capability seed.
  ...models('kimi-cli', [
    'kimi-k2.5', 'kimi-k2.6', 'kimi-k2.7-code', 'kimi-k2-turbo-preview', 'kimi-k3',
    'kimi-k3.1-pro', 'kimi-for-coding', 'kimi-for-coding-highspeed',
    'kimi-code/kimi-for-coding', 'kimi-code/kimi-for-coding-highspeed',
    'k3', 'k3-256k', 'k3.1-pro', 'kimi-code/k3.1-pro',
  ]),
  ...models('grok', ['grok-4.7', 'grok-4.7-mini']),
  // Live discovery has no finite static catalog on these surfaces.
  ...models('cursor', ['composer-2', 'composer-2.5']),
  ...models('opencode', ['anthropic/claude-sonnet-4-5', 'openai/gpt-4o']),
];

/** Static defaults and concrete IDs evidenced in repo captures. */
export const PRICING_MODEL_INVENTORY: readonly PricingInventoryEntry[] = [
  ...new Map(entries.map((entry) => [`${entry.provider}/${entry.modelId}`, entry])).values(),
];

/** Model IDs with intentionally unavailable offline pricing. */
export const KNOWN_UNPRICED_MODELS: Readonly<Record<string, string>> = {
  'opus': 'Claude CLI selection alias whose resolved model depends on the account and version.',
  'sonnet': 'Claude CLI selection alias whose resolved model depends on the account and version.',
  'haiku': 'Claude CLI selection alias whose resolved model depends on the account and version.',
  'claude-3-5-sonnet': 'Legacy model without a bundled exact tariff in the current card.',
  'claude-3-5-sonnet-latest': 'Legacy moving alias without an independently identified tariff.',
  'claude-3-5-sonnet-20241022': 'Retired snapshot omitted by the current Anthropic pricing table.',
  'gpt-5.3-codex': 'Published ordinary rates omit an exact cache-write rate used by Codex.',
  'gemini-pro-orchestrator': 'Internal Antigravity route without a published API tariff.',
  'gemini-pro-orchestrator-neon': 'Internal Antigravity route without a published API tariff.',
  'gemini-pro-orchestrator-argon': 'Internal Antigravity route without a published API tariff.',
  'kimi-k2-turbo-preview': 'Legacy preview without a matching rate in the current catalogs checked.',
  k3: 'Kimi Code quota ID can route to K2.8 when thinking is disabled.',
  'k3-256k': 'Kimi Code short-context quota ID can route to K2.8 when thinking is disabled.',
  'k3.1-pro': 'Kimi Code selector lacks a confirmed matching API tariff for its CLI usage.',
  'kimi-code/k3.1-pro': 'Kimi ACP selector lacks a confirmed matching API tariff for its CLI usage.',
  'grok-4.7': 'Published rates depend on context and speed tier; the bundled map has no Grok tier selection.',
  'grok-4.7-mini': 'No matching tier published by xAI or listed by OpenRouter.',
  'composer-2': 'Cursor controls Composer usage and does not provide a matching shared catalog rate.',
  'composer-2.5': 'Cursor controls Composer usage and does not provide a matching shared catalog rate.',
  'glm-5.2': 'Native Z.AI plan and OpenRouter routes have separate tariffs.',
  'glm-5.3': 'Native Z.AI and OpenCode tariffs are separate from OpenRouter routing prices.',
  'glm-5.3-flash': 'Native Z.AI and OpenCode tariffs are separate from OpenRouter routing prices.',
  'qwen3:8b': 'Local Ollama uses a route-level zero API cost.',
  devstral: 'Local Ollama uses a route-level zero API cost.',
  'qwen3:32b': 'Local Ollama uses a route-level zero API cost.',
  'gpt-oss:20b-cloud': 'Ollama Cloud gets usage and pricing from its own account route.',
  'kimi-k2.6:cloud': 'Ollama Cloud gets usage and pricing from its own account route.',
  'glm-5.3:cloud': 'Ollama Cloud gets usage and pricing from its own account route.',
  fugu: 'Sakana does not publish a token tariff in its model discovery API.',
  'fugu-ultra': 'Sakana does not publish a token tariff in its model discovery API.',
};
