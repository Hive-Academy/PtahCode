import type {
  PiProviderSessionOpenRequest,
  ProviderUsage,
} from '@ptah-extension/provider-session-contracts';

import type { PiTokenCounts } from './pi-inference';

export function piUsageCounts(counts: PiTokenCounts, previous?: ProviderUsage) {
  return {
    inputTokens: (previous?.inputTokens ?? 0) + counts.input,
    outputTokens: (previous?.outputTokens ?? 0) + counts.output,
    cacheReadTokens: (previous?.cacheReadTokens ?? 0) + counts.cacheRead,
    cacheWriteTokens: (previous?.cacheWriteTokens ?? 0) + counts.cacheWrite,
    ...((counts.cacheWrite1h !== undefined ||
      previous?.cacheCreation1hTokens !== undefined) && {
      cacheCreation1hTokens:
        (previous?.cacheCreation1hTokens ?? 0) + (counts.cacheWrite1h ?? 0),
    }),
  };
}

export function piBillingBasis(
  source: PiProviderSessionOpenRequest['source']['sourceId'],
): 'local' | 'api-key' {
  return source === 'unsloth-local' ? 'local' : 'api-key';
}
