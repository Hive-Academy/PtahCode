import 'reflect-metadata';
import type { CodexRuntimeEvent } from '@ptah-extension/codex-runtime';
import { SessionId, type FlatStreamEventUnion } from '@ptah-extension/shared';
import { CodexSessionUsageOwner } from './codex-session-usage-owner';
import {
  streamCodexChatTurn,
  type CodexChatSession,
} from './codex-chat-turn-stream';
import { SessionTurnStateRegistry } from '../helpers/session-turn-state.registry';

describe('Codex dispatch billing', () => {
  it.each([
    ['codex-api', 'api-key', 'estimated'],
    ['openai-codex', 'subscription', 'covered-by-subscription'],
  ] as const)(
    'checkpoints the admitted %s turn before any subsequent account read',
    async (providerId, billingMode, basis) => {
      const id = SessionId.from('12345678-1234-4234-8234-123456789abc');
      const identity = {
        threadId: id,
        contextId: 'ctx',
        processGeneration: 1,
        providerId,
      };
      const usageOwner = new CodexSessionUsageOwner(id, id);
      const total = {
        uncachedInputTokens: 500,
        outputTokens: 20,
        cacheReadTokens: 30,
        cacheCreationTokens: 0,
        reasoningOutputTokens: 0,
        totalTokens: 550,
      };
      const readBillingMode = jest.fn(() => {
        throw new Error('SENTINEL_ONLY');
      });
      const session = {
        id,
        billingMode,
        usageOwner,
        abort: new AbortController(),
        messageCount: 0,
        sink: { endTurn: jest.fn() },
        context: {
          identity,
          readBillingMode,
          startTurn: async () => {
            expect(usageOwner.serialize()).not.toHaveProperty('billingMode');
            return { turnId: 'turn' };
          },
          async *events() {
            const evidence = {
              threadId: id,
              turnId: 'turn',
              total,
              last: total,
              timestamp: 1,
              modelId: 'gpt-6-luna',
              terminalState: 'completed',
              accepted: true,
              resetOrStale: false,
              epoch: 0,
              cacheSemanticsAmbiguous: false,
              lastExceedsTotal: false,
              diagnostics: [],
            };
            yield {
              ...identity,
              turnId: 'turn',
              type: 'terminal',
              sequence: 1,
              status: 'completed',
              evidence,
            };
          },
        },
      } as unknown as CodexChatSession;
      const persistUsage = jest.fn();
      const stats = jest.fn();
      const logger = { warn: jest.fn(), error: jest.fn() };
      const deps = {
        callbacks: () => ({ result: jest.fn() }),
        turnState: { markGenerating: jest.fn(), settleTurn: jest.fn() },
        completedTurn: jest.fn(),
        persistUsage,
        persistDuration: jest.fn(),
        onIdle: jest.fn(),
        stats,
        logger,
        failure: (error: unknown) => {
          throw error;
        },
      } as unknown as Parameters<typeof streamCodexChatTurn>[2];
      const events = [];
      for await (const event of streamCodexChatTurn(
        session,
        { text: 'test' },
        deps,
      ))
        events.push(event);
      expect(readBillingMode).not.toHaveBeenCalled();
      expect(persistUsage).toHaveBeenCalledTimes(1);
      const checkpoint = persistUsage.mock.calls[0][1];
      expect(checkpoint).toMatchObject({
        billingMode,
        revision: 1,
        total,
        pricing: { basis, throughRevision: 1, segments: [{ basis, turns: 1 }] },
      });
      expect(checkpoint).not.toHaveProperty('ownerKey');
      expect(stats).toHaveBeenCalledWith(
        expect.objectContaining({ costBasis: basis }),
      );
      expect(
        JSON.stringify([
          events,
          checkpoint,
          stats.mock.calls,
          logger.warn.mock.calls,
          logger.error.mock.calls,
        ]),
      ).not.toContain('SENTINEL_ONLY');
    },
  );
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
    const busyAtEnd: boolean[] = [];
    const busyAtFail: boolean[] = [];
    const ended = jest.fn(() => busyAtEnd.push(session.busy));
    const failed = jest.fn(() => busyAtFail.push(session.busy));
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
      logger: {
        warn: jest.fn(),
        error: jest.fn(),
        info: jest.fn(),
        debug: jest.fn(),
      },
      error: (code: string, operation: string) =>
        Object.assign(new Error(`${code}:${operation}`), { code, operation }),
      failure: (error: unknown) => error,
      interrupt: jest.fn(async () => true),
      close: jest.fn(async () => undefined),
      notifyCompaction: jest.fn(),
    } as unknown as Parameters<typeof streamCodexChatTurn>[2];
    return { session, deps, turnState, ended, failed, busyAtEnd, busyAtFail };
  }

  it('publishes one turnEnded from a fake Codex terminal, settling the turn', async () => {
    const h = harness({ status: 'completed' });
    let revision: number | undefined;
    for await (const _event of streamCodexChatTurn(
      h.session,
      { text: 'go' },
      h.deps,
    )) {
      revision ??= h.turnState.peekOpenTurn(id);
    }
    expect(revision).toBeDefined();
    expect(h.ended).toHaveBeenCalledTimes(1);
    expect(h.busyAtEnd).toEqual([false]);
    expect(h.ended).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: id,
        cwd: '/worktree/child',
        lastAssistantMessage: 'Hello',
        backgroundTasks: [],
        sessionCrons: [],
        terminalReason: 'completed',
        turnRevision: revision,
        timestamp: expect.any(Number),
      }),
    );
    expect(h.failed).not.toHaveBeenCalled();
    expect(h.turnState.get(id)?.phase).toBe('idle');
    expect(h.turnState.peekOpenTurn(id)).toBeUndefined();
    h.turnState.clear(id);
    let nextRevision: number | undefined;
    for await (const _event of streamCodexChatTurn(
      h.session,
      { text: 'again' },
      h.deps,
    )) {
      nextRevision ??= h.turnState.peekOpenTurn(id);
    }
    expect(nextRevision).toBeDefined();
    expect(nextRevision).toBeGreaterThan(revision ?? 0);
    expect(h.ended).toHaveBeenLastCalledWith(
      expect.objectContaining({
        turnRevision: nextRevision,
      }),
    );
  });

  it('publishes turnFailed from a fake failed Codex terminal', async () => {
    const h = harness({
      status: 'failed',
      error: { code: 'serverError', message: 'boom' },
    });
    let revision: number | undefined;
    await expect(async () => {
      for await (const _event of streamCodexChatTurn(
        h.session,
        { text: 'go' },
        h.deps,
      )) {
        revision ??= h.turnState.peekOpenTurn(id);
      }
    }).rejects.toBeDefined();
    expect(revision).toBeDefined();
    expect(h.failed).toHaveBeenCalledTimes(1);
    expect(h.busyAtFail).toEqual([false]);
    expect(h.failed).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: id,
        cwd: '/worktree/child',
        error: 'unknown',
        terminalReason: null,
        turnRevision: revision,
      }),
    );
    expect(h.ended).not.toHaveBeenCalled();
    expect(h.turnState.get(id)?.phase).toBe('failed');
  });

  it.each(['completed', 'failed'] as const)(
    'settles a detached soft stop once when the drain receives a %s terminal',
    async (status) => {
      const h = harness({ status });
      const settled = jest.spyOn(h.turnState, 'settleTurn');
      const idle = new Promise<void>((resolve) => {
        h.deps.onIdle = () => resolve();
      });
      const stream = streamCodexChatTurn(h.session, { text: 'go' }, h.deps);
      while (h.turnState.peekOpenTurn(id) === undefined) await stream.next();
      const revision = h.turnState.peekOpenTurn(id);
      h.session.stopRequested = true;
      await stream.return(undefined);
      await idle;
      expect(h.ended).toHaveBeenCalledTimes(1);
      expect(h.busyAtEnd).toEqual([false]);
      expect(h.ended).toHaveBeenCalledWith(
        expect.objectContaining({
          lastAssistantMessage: 'Hello',
          terminalReason: 'aborted_streaming',
          turnRevision: revision,
        }),
      );
      expect(h.failed).not.toHaveBeenCalled();
      expect(h.turnState.peekOpenTurn(id)).toBeUndefined();
      expect(h.turnState.get(id)?.phase).toBe('idle');
      expect(settled).toHaveBeenCalledTimes(1);
      expect(h.session.busy).toBe(false);
    },
  );

  it.each(['late result', 'timeout'] as const)(
    'defers the successful bus event until the native child drain ends: %s',
    async (outcome) => {
      jest.useFakeTimers();
      try {
        const h = harness({ status: 'completed' });
        let finishChild: (() => void) | undefined;
        let drainStarted: (() => void) | undefined;
        const draining = new Promise<void>((resolve) => {
          drainStarted = resolve;
        });
        h.session.context = {
          ...h.session.context,
          async *events(signal): AsyncGenerator<CodexRuntimeEvent> {
            yield {
              ...identity,
              turnId: 'turn',
              sequence: 1,
              type: 'textDelta',
              itemId: 'answer',
              delta: 'Root answer',
            };
            yield {
              ...identity,
              turnId: 'turn',
              sequence: 2,
              type: 'toolStarted',
              toolId: 'spawn',
              toolName: 'spawnAgent',
              agentThreadIds: ['child'],
              input: { subagent_type: 'codex', description: 'Inspect' },
            };
            yield {
              ...identity,
              turnId: 'turn',
              sequence: 3,
              type: 'toolCompleted',
              toolId: 'spawn',
              status: 'completed',
              agentThreadIds: ['child'],
              output: null,
            };
            yield {
              ...identity,
              turnId: 'turn',
              sequence: 4,
              type: 'terminal',
              status: 'completed',
            };
            await new Promise<void>((resolve) => {
              finishChild = resolve;
              signal?.addEventListener('abort', () => resolve(), {
                once: true,
              });
              drainStarted?.();
            });
            if (signal?.aborted) return;
            yield {
              ...identity,
              threadId: 'child',
              turnId: 'child-turn',
              sequence: 5,
              type: 'textFinal',
              itemId: 'answer',
              text: 'Child answer',
              parentToolUseId: 'spawn',
            };
            yield {
              ...identity,
              threadId: 'child',
              turnId: 'child-turn',
              sequence: 6,
              type: 'terminal',
              status: 'completed',
              parentToolUseId: 'spawn',
            };
          },
        };
        let revision: number | undefined;
        const output: FlatStreamEventUnion[] = [];
        const consume = (async () => {
          for await (const event of streamCodexChatTurn(
            h.session,
            { text: 'go' },
            h.deps,
          )) {
            revision ??= h.turnState.peekOpenTurn(id);
            output.push(event);
          }
        })();
        await draining;
        expect(revision).toBeDefined();
        expect(h.turnState.peekOpenTurn(id)).toBeUndefined();
        expect(h.session.busy).toBe(true);
        expect(h.ended).not.toHaveBeenCalled();
        if (outcome === 'timeout') {
          await jest.advanceTimersByTimeAsync(29_999);
          expect(h.ended).not.toHaveBeenCalled();
          await jest.advanceTimersByTimeAsync(1);
        } else {
          finishChild?.();
        }
        await consume;
        expect(h.ended).toHaveBeenCalledTimes(1);
        expect(h.ended).toHaveBeenCalledWith(
          expect.objectContaining({
            lastAssistantMessage: 'Root answer',
            terminalReason: 'completed',
            turnRevision: revision,
            backgroundTasks: [],
          }),
        );
        expect(h.failed).not.toHaveBeenCalled();
        expect(h.session.busy).toBe(false);
        if (outcome === 'late result') {
          expect(output).toContainEqual(
            expect.objectContaining({
              eventType: 'tool_result',
              toolCallId: 'spawn',
              output: 'Child answer',
            }),
          );
        }
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it('publishes one completed turnEnded when stopped during the pending-child drain', async () => {
    const h = harness({ status: 'completed' });
    let drainStarted: (() => void) | undefined;
    const draining = new Promise<void>((resolve) => {
      drainStarted = resolve;
    });
    h.session.context = {
      ...h.session.context,
      async *events(signal): AsyncGenerator<CodexRuntimeEvent> {
        yield {
          ...identity,
          turnId: 'turn',
          sequence: 1,
          type: 'textDelta',
          itemId: 'answer',
          delta: 'Root answer',
        };
        yield {
          ...identity,
          turnId: 'turn',
          sequence: 2,
          type: 'toolStarted',
          toolId: 'spawn',
          toolName: 'spawnAgent',
          agentThreadIds: ['child'],
          input: { subagent_type: 'codex', description: 'Inspect' },
        };
        yield {
          ...identity,
          turnId: 'turn',
          sequence: 3,
          type: 'toolCompleted',
          toolId: 'spawn',
          status: 'completed',
          agentThreadIds: ['child'],
          output: null,
        };
        yield {
          ...identity,
          turnId: 'turn',
          sequence: 4,
          type: 'terminal',
          status: 'completed',
        };
        await new Promise<void>((resolve) => {
          signal?.addEventListener('abort', () => resolve(), { once: true });
          drainStarted?.();
        });
      },
    };
    const stream = streamCodexChatTurn(h.session, { text: 'go' }, h.deps);
    let revision: number | undefined;
    const pump = (async () => {
      for await (const _event of stream) {
        revision ??= h.turnState.peekOpenTurn(id);
      }
    })();
    await draining;
    h.session.abort.abort();
    await pump;
    expect(h.ended).toHaveBeenCalledTimes(1);
    expect(h.busyAtEnd).toEqual([false]);
    expect(h.ended).toHaveBeenCalledWith(
      expect.objectContaining({
        lastAssistantMessage: 'Root answer',
        terminalReason: 'completed',
        turnRevision: revision,
      }),
    );
    expect(h.failed).not.toHaveBeenCalled();
    expect(h.session.busy).toBe(false);
  });
});
