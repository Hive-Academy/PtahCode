import type { EffortLevel } from '@ptah-extension/shared';

// Pi 1.10.0 models.generated.js. These exact Anthropic IDs all take images
// and support reasoning. The spec checks the snapshot against the ESM SDK.
const catalog = new Map<string, 'adaptive' | 'xhigh' | 'budget'>([
  ['claude-fable-5', 'xhigh'],
  ['claude-fable-5-1', 'xhigh'],
  ['claude-fable-5-2', 'xhigh'],
  ['claude-haiku-4-5', 'budget'],
  ['claude-haiku-4-5-20251001', 'budget'],
  ['claude-haiku-5-5', 'xhigh'],
  ['claude-opus-4-5', 'budget'],
  ['claude-opus-4-5-20251101', 'budget'],
  ['claude-opus-4-6', 'adaptive'],
  ['claude-opus-4-7', 'xhigh'],
  ['claude-opus-4-8', 'xhigh'],
  ['claude-opus-5', 'xhigh'],
  ['claude-opus-5-5', 'xhigh'],
  ['claude-sonnet-4-6', 'adaptive'],
  ['claude-sonnet-5', 'xhigh'],
  ['claude-sonnet-5-5', 'xhigh'],
]);

export function acceptsImages(source: string, model: string) {
  return source === 'anthropic' && catalog.has(model);
}

export function thinkingMode(source: string, model: string, limit: number) {
  const mode = source === 'anthropic' ? catalog.get(model) : undefined;
  return mode === 'budget' && limit < 2048 ? undefined : mode;
}

export function thinkingLevel(
  mode: ReturnType<typeof thinkingMode>,
  effort?: string,
): EffortLevel | undefined {
  if (!mode) return;
  switch (effort) {
    case 'low':
    case 'medium':
    case 'high':
      return effort;
    case 'xhigh':
      return mode === 'xhigh' ? effort : 'high';
    case 'max':
      return mode === 'budget' ? 'high' : effort;
    default:
      return;
  }
}

// Apply the relay's thinking options only after parsing the untrusted body.
// Pi's budget models share max_tokens with the answer.
export function thinkingOptions(
  source: string,
  model: string,
  limit: number,
  effort?: string,
) {
  const mode = thinkingMode(source, model, limit);
  const level = thinkingLevel(mode, effort);
  if (!level) return {};
  if (mode === 'budget') {
    const budget = level === 'low' ? 2048 : level === 'medium' ? 8192 : 16384;
    return {
      thinking: {
        type: 'enabled',
        budget_tokens: Math.min(budget, limit - 1024),
      },
    };
  }
  return {
    thinking: { type: 'adaptive', display: 'summarized' },
    output_config: { effort: level },
  };
}
