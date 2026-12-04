import {
  SESSION_RESIDUAL_MODEL_ID,
  UNATTRIBUTED_MODEL_ID,
} from '@ptah-extension/shared';
import type { SessionStatsRepository } from '@ptah-extension/persistence-sqlite';
import { readSessionStatsRangeFromLedger } from './session-stats-ledger-reader';

describe('readSessionStatsRangeFromLedger', () => {
  it('labels synthetic models, includes their costs, and ranks only real models', async () => {
    const row = {
      input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, has_unpriced: 0,
    };
    const repository = {
      getSessionStats: jest.fn().mockResolvedValue({}),
      getSessionModelUsage: jest.fn().mockResolvedValue([
        { ...row, model_id: UNATTRIBUTED_MODEL_ID, known_cost_micro_usd: 3_000_000 },
        { ...row, model_id: SESSION_RESIDUAL_MODEL_ID, known_cost_micro_usd: 2_000_000 },
        { ...row, model_id: 'claude-sonnet-4', known_cost_micro_usd: 1_000_000 },
      ]),
      getSessionUsageEventCount: jest.fn().mockResolvedValue(1),
    } as unknown as SessionStatsRepository;

    const stats = await readSessionStatsRangeFromLedger(repository, 'session-a', '/workspace', 0, 100);

    expect(stats).toMatchObject({
      model: 'claude-sonnet-4',
      totalCost: 6,
      modelUsageList: [
        { model: 'Unattributed model', costUSD: 3 },
        { model: 'Session overhead', costUSD: 2 },
        { model: 'claude-sonnet-4', costUSD: 1 },
      ],
    });
  });
});
