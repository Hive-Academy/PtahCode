/**
 * SubagentMessageDispatcher specs.
 *
 * Verifies that:
 *   - stopSubagent wraps Query.stopTask failures in RpcUserError('TASK_NOT_FOUND')
 *   - sendToSubagent wraps streamInput failures in RpcUserError('SESSION_ENDED')
 *     and shapes the coordinator-nudge payload (SendMessage instruction when
 *     the registry record has an agentId, generic nudge otherwise)
 *   - sendToSubagent bounds a never-settling streamInput with
 *     SUBAGENT_SEND_TIMEOUT_MS and reports RpcUserError('SEND_TIMEOUT')
 *     without wedging the per-session push chain
 *   - backgroundTask delegates to Query.backgroundTasks and surfaces
 *     SESSION_NOT_FOUND / SESSION_ENDED
 */

import 'reflect-metadata';

import { RpcUserError } from '@ptah-extension/vscode-core';
import {
  SubagentMessageDispatcher,
  SUBAGENT_SEND_TIMEOUT_MS,
} from './subagent-message-dispatcher';
import { FalseCancellationGuard } from './session-lifecycle/false-cancellation-guard';
import type { SDKMessage } from '../types/sdk-types/claude-sdk.types';
import type { SessionLifecycleManager } from './session-lifecycle-manager';
import type { Logger } from '@ptah-extension/vscode-core';
import type { SubagentRegistryService } from '@ptah-extension/vscode-core';

// ---------------------------------------------------------------------------
// Typed mock helpers
// ---------------------------------------------------------------------------

function makeLogger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

function makeRegistry(
  record: { agentType: string; status?: string; agentId?: string } | null = {
    agentType: 'Explore',
  },
): SubagentRegistryService {
  return {
    get: jest.fn().mockReturnValue(record),
  } as unknown as SubagentRegistryService;
}

/**
 * Build a lifecycle mock that returns the given query object as an active session.
 */
function makeLifecycleWithQuery(query: object): SessionLifecycleManager {
  return {
    find: jest.fn().mockReturnValue({ query }),
    recordSubagentStop: jest.fn(),
    recordSubagentSteering: jest.fn(),
  } as unknown as SessionLifecycleManager;
}

function buildDispatcher(
  lifecycle: SessionLifecycleManager,
  registry: SubagentRegistryService = makeRegistry(),
): SubagentMessageDispatcher {
  return new SubagentMessageDispatcher(makeLogger(), lifecycle, registry);
}

// ---------------------------------------------------------------------------
// stopSubagent — TASK_NOT_FOUND on Query.stopTask failure
// ---------------------------------------------------------------------------

describe('SubagentMessageDispatcher.stopSubagent — Fix 3', () => {
  it('suppresses continuation when stopTask produces a top-level cancellation', async () => {
    const guard = new FalseCancellationGuard(makeLogger(), () => 0);
    const query = { stopTask: jest.fn().mockResolvedValue(undefined) };
    const lifecycle = makeLifecycleWithQuery(query);
    const session = lifecycle.find('sess-1');
    if (!session) throw new Error('Expected an active session');
    jest.mocked(lifecycle.recordSubagentStop).mockImplementation((record) => {
      guard.recordAbort(record, 'sess-1', 'subagent.stop-task');
    });

    await buildDispatcher(lifecycle).stopSubagent('sess-1', 'task-x');
    guard.observe(session, {
      type: 'user',
      session_id: 'sess-1',
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'task-tool',
            is_error: true,
            content:
              "The user doesn't want to take this action right now. STOP.",
          },
        ],
      },
    } as SDKMessage);
    expect(
      guard.observe(session, {
        type: 'result',
        subtype: 'success',
        session_id: 'sess-1',
      } as SDKMessage),
    ).toBeUndefined();
  });

  it.each([false, true])(
    'records the host stop before stopTask (recording throws: %s)',
    async (throws) => {
      const query = { stopTask: jest.fn().mockResolvedValue(undefined) };
      const lifecycle = makeLifecycleWithQuery(query);
      const record = jest
        .mocked(lifecycle.recordSubagentStop)
        .mockImplementation(() => {
          if (throws) throw new Error('Recorder failed');
        });

      await expect(
        buildDispatcher(lifecycle).stopSubagent('sess-1', 'task-x'),
      ).resolves.toBeUndefined();
      expect(record).toHaveBeenCalledWith({ query });
      expect(query.stopTask).toHaveBeenCalledWith('task-x');
      expect(record.mock.invocationCallOrder[0]).toBeLessThan(
        query.stopTask.mock.invocationCallOrder[0],
      );
    },
  );

  it('throws RpcUserError(TASK_NOT_FOUND) when stopTask rejects', async () => {
    const query = {
      stopTask: jest.fn().mockRejectedValue(new Error('task not running')),
    };
    const dispatcher = buildDispatcher(makeLifecycleWithQuery(query));

    await expect(
      dispatcher.stopSubagent('sess-1', 'task-x'),
    ).rejects.toMatchObject({
      errorCode: 'TASK_NOT_FOUND',
    });

    expect(
      (await dispatcher
        .stopSubagent('sess-1', 'task-x')
        .catch((e: unknown) => e)) instanceof RpcUserError,
    ).toBe(true);
  });

  it('wraps the original error message', async () => {
    const query = {
      stopTask: jest.fn().mockRejectedValue(new Error('task already finished')),
    };
    const dispatcher = buildDispatcher(makeLifecycleWithQuery(query));

    const err = await dispatcher
      .stopSubagent('sess-1', 'task-y')
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(RpcUserError);
    expect((err as RpcUserError).message).toContain('task already finished');
    expect((err as RpcUserError).errorCode).toBe('TASK_NOT_FOUND');
  });
});

// ---------------------------------------------------------------------------
// sendToSubagent — SESSION_ENDED on streamInput failure
// ---------------------------------------------------------------------------

describe('SubagentMessageDispatcher.sendToSubagent — Fix 3', () => {
  it('records human steering before sending directly to the SDK', async () => {
    const query = {
      streamInput: jest.fn(async () => {
        expect(lifecycle.recordSubagentSteering).toHaveBeenCalledWith({
          query,
        });
      }),
    };
    const lifecycle = makeLifecycleWithQuery(query);
    await buildDispatcher(lifecycle).sendToSubagent(
      'sess-2',
      'tool-use-abc',
      'hello',
    );
  });

  it('throws RpcUserError(SESSION_ENDED) when streamInput rejects', async () => {
    const query = {
      streamInput: jest.fn().mockRejectedValue(new Error('stream closed')),
    };
    const dispatcher = buildDispatcher(makeLifecycleWithQuery(query));

    const err = await dispatcher
      .sendToSubagent('sess-2', 'tool-use-abc', 'hello')
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(RpcUserError);
    expect((err as RpcUserError).errorCode).toBe('SESSION_ENDED');
    expect((err as RpcUserError).message).toContain('stream closed');
  });
});

// ---------------------------------------------------------------------------
// sendToSubagent — acceptance is the SDK READING the message (TASK_2026_2419)
//
// The promise `Query.streamInput()` returns is not a delivery receipt: with
// bidirectional needs (always, for a Ptah session) the SDK awaits the run end
// after writing, so it cannot settle while the parent turn is running — which
// is exactly when a user steers a running subagent. A delivered steer was
// still reported as SEND_TIMEOUT. The push now resolves when the SDK comes
// back for a next message, and the input stream is never completed so the SDK
// cannot follow it with `transport.endInput()`.
// ---------------------------------------------------------------------------

describe('SubagentMessageDispatcher.sendToSubagent — input-stream contract', () => {
  /** Drive the generator by hand so the test controls each read. */
  function manualReader(): {
    streamInput: jest.Mock;
    next: () => Promise<IteratorResult<unknown>>;
  } {
    let iterator: AsyncIterator<unknown> | undefined;
    const streamInput = jest.fn(async (iter: AsyncIterable<unknown>) => {
      iterator = iter[Symbol.asyncIterator]();
      await iterator.next();
    });
    return {
      streamInput,
      next: () => {
        if (!iterator) throw new Error('streamInput was never called');
        return iterator.next();
      },
    };
  }

  it('resolves once the SDK reads the message, without waiting for the run to end', async () => {
    // Mirrors the real SDK: it reads the message, writes it, comes back for
    // the next one, and its own promise stays pending until the run ends.
    const streamInput = jest.fn(async (iter: AsyncIterable<unknown>) => {
      const iterator = iter[Symbol.asyncIterator]();
      await iterator.next();
      await iterator.next();
    });
    const dispatcher = buildDispatcher(makeLifecycleWithQuery({ streamInput }));

    await expect(
      dispatcher.sendToSubagent('sess-read', 'toolu_live', 'are you there?'),
    ).resolves.toBeUndefined();
  });

  it('never completes the input stream, so the SDK cannot end the CLI stdin', async () => {
    const { streamInput, next } = manualReader();
    const dispatcher = buildDispatcher(makeLifecycleWithQuery({ streamInput }));

    await dispatcher.sendToSubagent('sess-open', 'toolu_live', 'hello');

    const settled = jest.fn();
    void next().then(settled);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    expect(settled).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// sendToSubagent — SEND_TIMEOUT bound on a push the SDK never reads
//
// A stalled transport never reads the input stream, so nothing acknowledges
// the push and the RPC handler blocks (measured 180 018 ms on 2026-08-31).
// The push is bounded by SUBAGENT_SEND_TIMEOUT_MS and reports a typed
// SEND_TIMEOUT instead.
// ---------------------------------------------------------------------------

describe('SubagentMessageDispatcher.sendToSubagent — send timeout', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('throws RpcUserError(SEND_TIMEOUT) when streamInput never settles', async () => {
    const streamInput = jest.fn(() => new Promise<void>(() => undefined));
    const dispatcher = buildDispatcher(makeLifecycleWithQuery({ streamInput }));

    const pending = dispatcher
      .sendToSubagent('sess-timeout', 'toolu_stall', 'are you there?')
      .catch((e: unknown) => e);

    await jest.advanceTimersByTimeAsync(SUBAGENT_SEND_TIMEOUT_MS);
    const err = await pending;

    expect(err).toBeInstanceOf(RpcUserError);
    expect((err as RpcUserError).errorCode).toBe('SEND_TIMEOUT');
    expect((err as RpcUserError).message).toContain('Message not accepted');
    expect(streamInput).toHaveBeenCalledTimes(1);
  });

  it('leaves no pending timer when streamInput resolves promptly', async () => {
    const streamInput = jest.fn(async () => undefined);
    const dispatcher = buildDispatcher(makeLifecycleWithQuery({ streamInput }));

    await dispatcher.sendToSubagent('sess-fast', 'toolu_ok', 'hello');

    expect(streamInput).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('still reports SESSION_ENDED when streamInput rejects', async () => {
    const streamInput = jest.fn().mockRejectedValue(new Error('stream closed'));
    const dispatcher = buildDispatcher(makeLifecycleWithQuery({ streamInput }));

    const err = await dispatcher
      .sendToSubagent('sess-closed', 'toolu_dead', 'hello')
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(RpcUserError);
    expect((err as RpcUserError).errorCode).toBe('SESSION_ENDED');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('does not wedge the per-session push chain after a timed-out push', async () => {
    const streamInput = jest
      .fn()
      // First push stalls forever and times out.
      .mockImplementationOnce(() => new Promise<void>(() => undefined))
      // Second push on the SAME session must still reach streamInput.
      .mockImplementationOnce(async () => undefined);
    const dispatcher = buildDispatcher(makeLifecycleWithQuery({ streamInput }));

    const first = dispatcher
      .sendToSubagent('sess-wedge', 'toolu_stall', 'first')
      .catch((e: unknown) => e);
    await jest.advanceTimersByTimeAsync(SUBAGENT_SEND_TIMEOUT_MS);
    expect((await first) as RpcUserError).toBeInstanceOf(RpcUserError);

    await dispatcher.sendToSubagent('sess-wedge', 'toolu_stall', 'second');

    expect(streamInput).toHaveBeenCalledTimes(2);
    expect(jest.getTimerCount()).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// pushParentMessage — the budget monitor's handoff shares the steer's lock,
// and send timeout (TASK_2026_614 D.8, A-m2).
// ---------------------------------------------------------------------------

describe('SubagentMessageDispatcher.pushParentMessage', () => {
  type Pushed = {
    message: { content: string };
    origin?: unknown;
    priority?: string;
    parent_tool_use_id: unknown;
  };

  function recordingQuery(firstPushDelay: Promise<void>) {
    const consumed: Pushed[] = [];
    let calls = 0;
    const streamInput = jest.fn(async (iter: AsyncIterable<Pushed>) => {
      calls += 1;
      // The first push is slow to be read; a push that skipped the lock
      // would overtake it.
      if (calls === 1) await firstPushDelay;
      for await (const m of iter) consumed.push(m);
    });
    return { streamInput, consumed };
  }

  it('a steer and a handoff pushed in the same tick reach streamInput in call order', async () => {
    let releaseFirst: () => void = () => undefined;
    const { streamInput, consumed } = recordingQuery(
      new Promise<void>((resolve) => (releaseFirst = resolve)),
    );
    const dispatcher = buildDispatcher(
      makeLifecycleWithQuery({ streamInput }),
      makeRegistry({ agentType: 'Explore', agentId: 'a1' }),
    );

    const steer = dispatcher.sendToSubagent('sess-order', 'toolu_1', 'steer');
    const handoff = dispatcher.pushParentMessage('sess-order', 'handoff text');
    await new Promise((resolve) => setImmediate(resolve));
    expect(streamInput).toHaveBeenCalledTimes(1);
    releaseFirst();
    await Promise.all([steer, handoff]);

    expect(consumed.map((m) => m.message.content)).toEqual([
      expect.stringContaining('steer'),
      'handoff text',
    ]);
    expect(consumed[0].origin).toEqual({ kind: 'human' });
    expect(consumed[0].priority).toBeUndefined();
    expect(consumed[1].origin).toEqual({ kind: 'coordinator' });
    expect(consumed[1].priority).toBe('later');
    expect(consumed[1].parent_tool_use_id).toBeNull();
  });

  it('passes through the explicit peer origin with parent-message priority', async () => {
    const { streamInput, consumed } = recordingQuery(Promise.resolve());
    const dispatcher = buildDispatcher(makeLifecycleWithQuery({ streamInput }));
    const origin = { kind: 'peer', from: 'lane-1', name: 'Lane one' } as const;

    await dispatcher.pushParentMessage('sess-peer', 'handoff', origin);

    expect(consumed).toEqual([
      expect.objectContaining({
        origin,
        priority: 'later',
        parent_tool_use_id: null,
      }),
    ]);
  });

  it('throws SESSION_NOT_FOUND when the session is not active', async () => {
    const dispatcher = buildDispatcher({
      find: jest.fn().mockReturnValue(undefined),
    } as unknown as SessionLifecycleManager);

    await expect(
      dispatcher.pushParentMessage('sess-gone', 'handoff'),
    ).rejects.toMatchObject({ errorCode: 'SESSION_NOT_FOUND' });
  });

  it('is bounded by the send timeout', async () => {
    jest.useFakeTimers();
    try {
      const streamInput = jest.fn(() => new Promise<void>(() => undefined));
      const dispatcher = buildDispatcher(
        makeLifecycleWithQuery({ streamInput }),
      );
      const pending = dispatcher
        .pushParentMessage('sess-stall', 'handoff')
        .catch((e: unknown) => e);
      await jest.advanceTimersByTimeAsync(SUBAGENT_SEND_TIMEOUT_MS);

      expect(await pending).toMatchObject({ errorCode: 'SEND_TIMEOUT' });
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});

// ---------------------------------------------------------------------------
// sendToSubagent — coordinator-nudge payload shape
//
// There is NO direct parent→subagent input channel: the CLI ignores
// `parent_tool_use_id` on incoming streamInput messages (verified against
// claude.exe 2.1.150). Every message is always enqueued to the root
// coordinator with `parent_tool_use_id: null`; the nudge text instructs the
// coordinator to relay via the SendMessage tool keyed by agentId.
// ---------------------------------------------------------------------------

describe('SubagentMessageDispatcher.sendToSubagent — coordinator nudge', () => {
  async function captureStreamedMessage(
    registry: SubagentRegistryService,
    parentToolUseId: string,
    text: string,
  ): Promise<Record<string, unknown>> {
    let captured: Record<string, unknown> | undefined;
    const streamInput = jest.fn(
      async (stream: AsyncIterable<Record<string, unknown>>) => {
        for await (const msg of stream) {
          captured = msg;
        }
      },
    );
    const dispatcher = buildDispatcher(
      makeLifecycleWithQuery({ streamInput }),
      registry,
    );
    await dispatcher.sendToSubagent('sess-1', parentToolUseId, text);
    if (!captured) throw new Error('streamInput never received a message');
    return captured;
  }

  it('always routes to the root coordinator with parent_tool_use_id=null and origin=human', async () => {
    const msg = await captureStreamedMessage(
      makeRegistry({ agentType: 'software-architect', agentId: 'a1b2c3d' }),
      'toolu_abc',
      'please pause and check the README',
    );

    expect(msg['parent_tool_use_id']).toBeNull();
    expect(msg['origin']).toEqual({ kind: 'human' });
    expect(msg['shouldQuery']).toBe(true);
    expect(msg['session_id']).toBe('sess-1');
  });

  it('emits a SendMessage instruction keyed by agentId when a live record has an agentId', async () => {
    const msg = await captureStreamedMessage(
      makeRegistry({
        agentType: 'software-architect',
        status: 'running',
        agentId: 'a1b2c3d',
      }),
      'toolu_abc',
      'please pause and check the README',
    );

    const wireMessage = msg['message'] as { role: string; content: string };
    expect(wireMessage.role).toBe('user');
    expect(wireMessage.content).toBe(
      "The user wants to steer the running 'software-architect' subagent (id: a1b2c3d). Use the SendMessage tool with to: 'a1b2c3d' to deliver this to it verbatim: please pause and check the README",
    );
  });

  it('routes a background subagent with an agentId via the SendMessage instruction too', async () => {
    const msg = await captureStreamedMessage(
      makeRegistry({
        agentType: 'Explore',
        status: 'background',
        agentId: 'bg99999',
      }),
      'toolu_bg',
      'keep going',
    );

    expect(msg['parent_tool_use_id']).toBeNull();
    const wireMessage = msg['message'] as { role: string; content: string };
    expect(wireMessage.content).toBe(
      "The user wants to steer the running 'Explore' subagent (id: bg99999). Use the SendMessage tool with to: 'bg99999' to deliver this to it verbatim: keep going",
    );
  });

  it('falls back to a generic nudge when the registry has no record', async () => {
    const msg = await captureStreamedMessage(
      makeRegistry(null),
      'toolu_missing',
      'check on this',
    );

    const wireMessage = msg['message'] as { role: string; content: string };
    expect(wireMessage.content).toBe(
      'Regarding the running subagent (toolUseId=toolu_missing): check on this',
    );
  });

  it('falls back to a generic nudge when the record has no agentId', async () => {
    const msg = await captureStreamedMessage(
      makeRegistry({ agentType: 'Explore', status: 'running' }),
      'toolu_noid',
      'still there?',
    );

    expect(msg['parent_tool_use_id']).toBeNull();
    const wireMessage = msg['message'] as { role: string; content: string };
    expect(wireMessage.content).toBe(
      'Regarding the running subagent (toolUseId=toolu_noid): still there?',
    );
  });
});

// ---------------------------------------------------------------------------
// backgroundTask — Query.backgroundTasks delegation + error paths
// ---------------------------------------------------------------------------

describe('SubagentMessageDispatcher.backgroundTask', () => {
  it('returns the result of Query.backgroundTasks and forwards the toolUseId', async () => {
    const backgroundTasks = jest.fn().mockResolvedValue(true);
    const dispatcher = buildDispatcher(
      makeLifecycleWithQuery({ backgroundTasks }),
    );

    await expect(dispatcher.backgroundTask('sess-1', 'toolu_fg')).resolves.toBe(
      true,
    );
    expect(backgroundTasks).toHaveBeenCalledWith('toolu_fg');
  });

  it('backgrounds all foreground tasks when no toolUseId is given', async () => {
    const backgroundTasks = jest.fn().mockResolvedValue(true);
    const dispatcher = buildDispatcher(
      makeLifecycleWithQuery({ backgroundTasks }),
    );

    await expect(dispatcher.backgroundTask('sess-1')).resolves.toBe(true);
    expect(backgroundTasks).toHaveBeenCalledWith(undefined);
  });

  it('returns false when the toolUseId matched no foreground task', async () => {
    const backgroundTasks = jest.fn().mockResolvedValue(false);
    const dispatcher = buildDispatcher(
      makeLifecycleWithQuery({ backgroundTasks }),
    );

    await expect(
      dispatcher.backgroundTask('sess-1', 'toolu_none'),
    ).resolves.toBe(false);
  });

  it('throws RpcUserError(SESSION_NOT_FOUND) when the session is not active', async () => {
    const lifecycle = {
      find: jest.fn().mockReturnValue(undefined),
    } as unknown as SessionLifecycleManager;
    const dispatcher = buildDispatcher(lifecycle);

    const err = await dispatcher
      .backgroundTask('sess-missing')
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(RpcUserError);
    expect((err as RpcUserError).errorCode).toBe('SESSION_NOT_FOUND');
  });

  it('throws RpcUserError(SESSION_ENDED) when backgroundTasks rejects', async () => {
    const backgroundTasks = jest
      .fn()
      .mockRejectedValue(new Error('session already done'));
    const dispatcher = buildDispatcher(
      makeLifecycleWithQuery({ backgroundTasks }),
    );

    const err = await dispatcher
      .backgroundTask('sess-1', 'toolu_fg')
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(RpcUserError);
    expect((err as RpcUserError).errorCode).toBe('SESSION_ENDED');
    expect((err as RpcUserError).message).toContain('session already done');
  });
});

describe('SubagentMessageDispatcher — bot sessions', () => {
  function makeBotLifecycle(streamInput: jest.Mock): SessionLifecycleManager {
    return {
      find: jest.fn().mockReturnValue({
        query: { streamInput },
        tabId: 'tab-bot',
        realSessionId: 'sess-bot',
        config: { botId: 'bot-1' },
      }),
      recordSubagentSteering: jest.fn(),
    } as unknown as SessionLifecycleManager;
  }

  it('refuses a steer into a bot session with a coded BOT_SESSION_OWNED error', async () => {
    const streamInput = jest.fn();
    const dispatcher = buildDispatcher(makeBotLifecycle(streamInput));

    const result = dispatcher.sendToSubagent('sess-bot', 'toolu_1', 'steer');

    await expect(result).rejects.toBeInstanceOf(RpcUserError);
    await expect(result).rejects.toMatchObject({
      errorCode: 'BOT_SESSION_OWNED',
    });
    expect(streamInput).not.toHaveBeenCalled();
  });

  it('refuses a parent message into a bot session with a coded BOT_SESSION_OWNED error', async () => {
    const streamInput = jest.fn();
    const dispatcher = buildDispatcher(makeBotLifecycle(streamInput));

    const result = dispatcher.pushParentMessage('sess-bot', 'handoff');

    await expect(result).rejects.toBeInstanceOf(RpcUserError);
    await expect(result).rejects.toMatchObject({
      errorCode: 'BOT_SESSION_OWNED',
    });
    expect(streamInput).not.toHaveBeenCalled();
  });

  it('refuses to background a task of a bot session with a coded BOT_SESSION_OWNED error', async () => {
    const backgroundTasks = jest.fn().mockResolvedValue(true);
    const dispatcher = buildDispatcher({
      find: jest.fn().mockReturnValue({
        query: { backgroundTasks },
        tabId: 'tab-bot',
        realSessionId: 'sess-bot',
        config: { botId: 'bot-1' },
      }),
    } as unknown as SessionLifecycleManager);

    const result = dispatcher.backgroundTask('sess-bot', 'toolu_fg');

    await expect(result).rejects.toBeInstanceOf(RpcUserError);
    await expect(result).rejects.toMatchObject({
      errorCode: 'BOT_SESSION_OWNED',
    });
    expect(backgroundTasks).not.toHaveBeenCalled();
  });
});
