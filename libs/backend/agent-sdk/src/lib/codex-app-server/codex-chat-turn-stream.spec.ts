import 'reflect-metadata';
import { SessionId } from '@ptah-extension/shared';
import { CodexSessionUsageOwner } from './codex-session-usage-owner';
import { streamCodexChatTurn, type CodexChatSession } from './codex-chat-turn-stream';

describe('Codex dispatch billing', () => {
  it.each([
    ['codex-api', 'api-key', 'estimated'],
    ['openai-codex', 'subscription', 'covered-by-subscription'],
  ] as const)('checkpoints the admitted %s turn before any subsequent account read',
    async (providerId, billingMode, basis) => {
      const id = SessionId.from('12345678-1234-4234-8234-123456789abc');
      const identity = { threadId: id, contextId: 'ctx', processGeneration: 1, providerId };
      const usageOwner = new CodexSessionUsageOwner(id, id);
      const total = { uncachedInputTokens: 500, outputTokens: 20, cacheReadTokens: 30,
        cacheCreationTokens: 0, reasoningOutputTokens: 0, totalTokens: 550 };
      const readBillingMode = jest.fn(() => { throw new Error('SENTINEL_ONLY'); });
      const session = {
        id, billingMode, usageOwner, abort: new AbortController(), messageCount: 0,
        sink: { endTurn: jest.fn() },
        context: {
          identity, readBillingMode,
          startTurn: async () => {
            expect(usageOwner.serialize()).not.toHaveProperty('billingMode');
            return { turnId: 'turn' };
          },
          async *events() {
            const evidence = {
              threadId: id, turnId: 'turn', total, last: total, timestamp: 1,
              modelId: 'gpt-6-luna', terminalState: 'completed', accepted: true,
              resetOrStale: false, epoch: 0, cacheSemanticsAmbiguous: false,
              lastExceedsTotal: false, diagnostics: [],
            };
            yield { ...identity, turnId: 'turn', type: 'terminal', sequence: 1,
              status: 'completed', evidence };
          },
        },
      } as unknown as CodexChatSession;
      const persistUsage = jest.fn();
      const stats = jest.fn();
      const logger = { warn: jest.fn(), error: jest.fn() };
      const deps = {
        callbacks: () => ({ result: jest.fn() }),
        turnState: { markGenerating: jest.fn(), settleTurn: jest.fn() },
        completedTurn: jest.fn(), persistUsage, persistDuration: jest.fn(),
        onIdle: jest.fn(), stats, logger, failure: (error: unknown) => { throw error; },
      } as unknown as Parameters<typeof streamCodexChatTurn>[2];
      const events = [];
      for await (const event of streamCodexChatTurn(session, { text: 'test' }, deps))
        events.push(event);
      expect(readBillingMode).not.toHaveBeenCalled();
      expect(persistUsage).toHaveBeenCalledTimes(1);
      const checkpoint = persistUsage.mock.calls[0][1];
      expect(checkpoint).toMatchObject({
        billingMode, revision: 1, total,
        pricing: { basis, throughRevision: 1, segments: [{ basis, turns: 1 }] },
      });
      expect(checkpoint).not.toHaveProperty('ownerKey');
      expect(stats).toHaveBeenCalledWith(expect.objectContaining({ costBasis: basis }));
      expect(JSON.stringify([events, checkpoint, stats.mock.calls, logger.warn.mock.calls,
        logger.error.mock.calls])).not.toContain('SENTINEL_ONLY');
    });
});
