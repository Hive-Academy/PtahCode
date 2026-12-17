import 'reflect-metadata';
import { SessionId } from '@ptah-extension/shared';
import { CodexSessionUsageOwner } from './codex-session-usage-owner';
import { streamCodexChatTurn, type CodexChatSession } from './codex-chat-turn-stream';
import { SessionTurnStateRegistry } from '../helpers/session-turn-state.registry';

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

describe('Codex native turn lifecycle', () => {
  const id = SessionId.from('12345678-1234-4234-8234-123456789abc');
  const identity = {
    threadId: id,
    contextId: 'ctx',
    processGeneration: 1,
    providerId: 'openai-codex',
  };

  function harness(terminal: Record<string, unknown>) {
    const usageOwner = new CodexSessionUsageOwner(id, id);
    const session = {
      id,
      billingMode: 'subscription',
      usageOwner,
      abort: new AbortController(),
      messageCount: 0,
      profile: { cwd: '/worktree/child' },
      sink: { endTurn: jest.fn() },
      context: {
        identity,
        startTurn: async () => ({ turnId: 'turn' }),
        async *events() {
          yield {
            ...identity,
            turnId: 'turn',
            type: 'textDelta',
            itemId: 'answer',
            delta: 'Hello',
            sequence: 1,
          };
          yield {
            ...identity,
            turnId: 'turn',
            type: 'terminal',
            sequence: 2,
            ...terminal,
          };
        },
      },
    } as unknown as CodexChatSession;
    const turnState = new SessionTurnStateRegistry();
    const ended = jest.fn();
    const failed = jest.fn();
    const deps = {
      callbacks: () => ({
        result: jest.fn(),
        content: jest.fn(),
        live: jest.fn(),
        compaction: jest.fn(),
        error: jest.fn(),
      }),
      turnState,
      turnLifecycle: { turnEnded: ended, turnFailed: failed },
      completedTurn: jest.fn(),
      persistUsage: jest.fn(),
      persistDuration: jest.fn(),
      onIdle: jest.fn(),
      stats: jest.fn(),
      logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
      error: (code: string, operation: string) =>
        Object.assign(new Error(`${code}:${operation}`), { code, operation }),
      failure: (error: unknown) => error,
      interrupt: jest.fn(async () => true),
      close: jest.fn(async () => undefined),
      notifyCompaction: jest.fn(),
    } as unknown as Parameters<typeof streamCodexChatTurn>[2];
    return { session, deps, turnState, ended, failed };
  }

  it('publishes one turnEnded from a fake Codex terminal, settling the turn', async () => {
    const h = harness({ status: 'completed' });
    for await (const _event of streamCodexChatTurn(h.session, { text: 'go' }, h.deps)) {
      // drain
    }
    expect(h.ended).toHaveBeenCalledTimes(1);
    expect(h.ended).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: id,
        cwd: '/worktree/child',
        lastAssistantMessage: 'Hello',
        backgroundTasks: [],
        sessionCrons: [],
        terminalReason: 'completed',
        turnRevision: expect.any(Number),
        timestamp: expect.any(Number),
      }),
    );
    expect(h.failed).not.toHaveBeenCalled();
    expect(h.turnState.get(id)?.phase).toBe('idle');
  });

  it('publishes turnFailed from a fake failed Codex terminal', async () => {
    const h = harness({
      status: 'failed',
      error: { code: 'serverError', message: 'boom' },
    });
    await expect(async () => {
      for await (const _event of streamCodexChatTurn(h.session, { text: 'go' }, h.deps)) {
        // drain
      }
    }).rejects.toBeDefined();
    expect(h.failed).toHaveBeenCalledTimes(1);
    expect(h.failed).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: id,
        cwd: '/worktree/child',
        error: 'unknown',
        terminalReason: null,
        turnRevision: expect.any(Number),
      }),
    );
    expect(h.ended).not.toHaveBeenCalled();
    expect(h.turnState.get(id)?.phase).toBe('failed');
  });
});
