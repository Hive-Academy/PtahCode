import type { UsageSource, UsageSourceResult } from './usage-source.types';

/**
 * Providers whose public CLI readers expose totals, not dated model/token
 * records. `ollama-cloud` is listed in both modes; `antigravity` only without
 * the session store, which otherwise reads imported Antigravity transcripts.
 */
export class CliSessionSource implements UsageSource {
  constructor(private readonly providerId: 'antigravity' | 'ollama-cloud') {}

  async read(_workspacePath: string, _since: number, _until: number): Promise<UsageSourceResult> {
    return {
      contributions: [],
      status: {
        sourceId: this.providerId, status: 'unavailable',
        reason: 'No dated local model usage history is available',
        reasonCode: 'no-dated-source', severity: 'info',
      },
    };
  }
}
