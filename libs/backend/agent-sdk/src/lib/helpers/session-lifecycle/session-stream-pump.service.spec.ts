/**
 * SessionStreamPump — one-message-per-turn spec (TASK_2026_294).
 *
 * The regression these tests pin: a follow-up sent while a turn was generating
 * used to be yielded into the live SDK query immediately. The SDK classifies a
 * prompt arriving mid-turn as a queued command — it enqueues it, removes it,
 * writes it as a `queued_command` transcript attachment, and never materialises
 * it as a user turn. The message is silently lost.
 *
 * The pump now claims the turn before every yield and holds later messages
 * until `markTurnEnded` fires on the turn's `result`.
 */

import type { Logger } from '@ptah-extension/vscode-core';
import {
  formatExplicitUserStopContext,
  type AISessionConfig,
  type HeldPeerMessagesDropped,
  type SessionId,
} from '@ptah-extension/shared';

import { SdkError, SessionAdmissionRefusedError } from '../../errors';
import { SessionRegistry } from './session-registry.service';
import { takeAwaitingEcho } from './echo-identity';
import { randomUUID } from 'node:crypto';
import { SessionStreamPump } from './session-stream-pump.service';
import 'reflect-metadata';
import { SdkMessageFactory } from '../sdk-message-factory';
import type {
  SDKMessage,
  SDKUserMessage,
} from '../../types/sdk-types/claude-sdk.types';

const TAB = 'tab_pump' as SessionId;

function makeLogger(): Logger {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  } as unknown as Logger;
}

function makeMessageFactory(): SdkMessageFactory {
  return {
    createUserMessage: jest.fn(
      async ({
        content,
        origin,
      }: {
        content: string;
        origin?: SDKUserMessage['origin'];
      }): Promise<SDKUserMessage> => ({
        type: 'user',
        uuid: randomUUID(),
        session_id: TAB,
        parent_tool_use_id: null,
        origin,
        message: { role: 'user', content },
      }),
    ),
  } as unknown as SdkMessageFactory;
}

function textOf(message: SDKUserMessage): unknown {
  return message.message.content;
}

interface Harness {
  logger: Logger;
  registry: SessionRegistry;
  pump: SessionStreamPump;
  abortController: AbortController;
  iterator: AsyncIterator<SDKUserMessage>;
}

function makeHarness(): Harness {
  const logger = makeLogger();
  const registry = new SessionRegistry(logger);
  const pump = new SessionStreamPump(logger, registry, makeMessageFactory());
  const abortController = new AbortController();
  registry.register(TAB as string, {} as AISessionConfig, abortController);
  const stream = pump.createUserMessageStream(TAB, abortController);
  const iterator = stream[Symbol.asyncIterator]();
  return { logger, registry, pump, abortController, iterator };
}

/**
 * Resolve to PENDING when `p` has not settled by the end of the macrotask
 * queue. Used to assert that the iterator is genuinely parked rather than
 * about to yield.
 */
const PENDING = Symbol('pending');
function settle<T>(p: Promise<T>): Promise<T | typeof PENDING> {
  return Promise.race([
    p,
    new Promise<typeof PENDING>((resolve) =>
      setImmediate(() => resolve(PENDING)),
    ),
  ]);
}

describe('SessionStreamPump — one message per turn (TASK_2026_294)', () => {
  it('prepends the attributed explanation only to the first input after an explicit stop', async () => {
    const h = makeHarness();
    const first = h.registry.find(TAB);
    if (!first) throw new Error('missing session record');
    h.registry.recordExplicitUserStop(first, false);
    await h.pump.sendMessage(TAB, 'continue');
    await h.pump.sendMessage(TAB, 'next');
    expect((await h.iterator.next()).value?.message.content).toEqual([
      { type: 'text', text: formatExplicitUserStopContext() },
      { type: 'text', text: 'continue' },
    ]);
    h.registry.markTurnEnded(TAB);
    expect((await h.iterator.next()).value?.message.content).toBe('next');
  });

  it('keeps a slash command eligible for dispatch after a stop', async () => {
    const h = makeHarness();
    const record = h.registry.find(TAB);
    if (!record) throw new Error('missing session record');
    h.registry.recordExplicitUserStop(record, false);
    await h.pump.sendMessage(TAB, '/compact');
    expect((await h.iterator.next()).value).toMatchObject({
      shouldQuery: false,
      isSynthetic: true,
      message: { content: formatExplicitUserStopContext() },
    });
    expect((await h.iterator.next()).value?.message.content).toBe('/compact');
  });

  function observeCancellation(registry: SessionRegistry, parallel = false) {
    const rec = registry.find(TAB);
    if (!rec) throw new Error('Expected a registered session');
    const guard = registry.falseCancellation;
    if (parallel) {
      guard.observe(rec, {
        type: 'assistant',
        session_id: String(TAB),
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'read',
              name: 'Read',
              input: { file_path: 'notes.md' },
            },
            {
              type: 'tool_use',
              id: 'glob',
              name: 'Glob',
              input: { pattern: '*.md' },
            },
          ],
        },
      } as SDKMessage);
    }
    guard.observe(rec, {
      type: 'user',
      session_id: TAB,
      parent_tool_use_id: null,
      message: {
        role: 'user',
        content: (parallel ? ['read', 'glob'] : ['toolu_cancelled']).map(
          (tool_use_id) => ({
            type: 'tool_result',
            tool_use_id,
            is_error: true,
            content: "The user doesn't want to take this action right now.",
          }),
        ),
      },
    } as SDKMessage);
    return () => {
      const admission = guard.observe(rec, {
        type: 'result',
        subtype: 'success',
        session_id: String(TAB),
      } as SDKMessage);
      if (!admission) throw new Error('Expected an eligible continuation');
      return admission;
    };
  }

  it.each([false, true])(
    'merges parallel cancellation with queued task completion (completion queued first: %s)',
    async (completionFirst) => {
      const h = makeHarness();
      const rec = h.registry.find(TAB);
      if (!rec) throw new Error('Expected a registered session');
      h.registry.markTurnStarted(rec);
      const finish = observeCancellation(h.registry, true);
      const completion = () =>
        h.pump.sendMessage(
          TAB,
          'Background task completed',
          undefined,
          undefined,
          {
            origin: { kind: 'task-notification' },
          },
        );
      if (completionFirst) await completion();
      const automaticContinuation = finish();
      await h.pump.sendMessage(
        TAB,
        automaticContinuation.text,
        undefined,
        undefined,
        { automaticContinuation },
      );
      if (!completionFirst) await completion();
      h.registry.markTurnEnded(TAB);
      expect(await h.iterator.next()).toMatchObject({
        value: {
          origin: { kind: 'task-notification' },
          priority: 'later',
          message: {
            content: [
              { type: 'text', text: 'Background task completed' },
              {
                type: 'text',
                text: expect.stringContaining('The user did not deny anything'),
              },
            ],
          },
        },
      });
      expect(rec.messageQueue).toHaveLength(0);
      await h.iterator.return?.();
    },
  );

  it.each([
    'notification starts',
    'notification finishes',
    'human input',
  ] as const)(
    'checks a pending correction when the next SDK event is %s',
    async (nextEvent) => {
      const h = makeHarness();
      const rec = h.registry.find(TAB);
      if (!rec) throw new Error('Expected a registered session');
      h.registry.markTurnStarted(rec);
      const automaticContinuation = observeCancellation(h.registry, true)();
      await h.pump.sendMessage(
        TAB,
        automaticContinuation.text,
        undefined,
        undefined,
        { automaticContinuation },
      );
      h.registry.falseCancellation.observe(rec, {
        type: 'system',
        subtype: 'task_notification',
        session_id: String(TAB),
        task_id: 'background-task',
        status: 'completed',
        output_file: '',
        summary: 'Background task completed',
        uuid: randomUUID(),
      });
      if (nextEvent === 'notification finishes') {
        h.registry.falseCancellation.observe(rec, {
          type: 'result',
          subtype: 'success',
          session_id: String(TAB),
        } as SDKMessage);
      }
      if (nextEvent === 'human input')
        await h.pump.sendMessage(TAB, 'New human input');
      h.registry.markTurnEnded(TAB);
      const yielded = (await h.iterator.next()).value;
      if (nextEvent === 'human input')
        expect(yielded?.message.content).toBe('New human input');
      else {
        expect(yielded?.origin).toEqual({ kind: 'task-notification' });
        expect(yielded?.message.content).toBe(automaticContinuation.text);
      }
      expect(rec.messageQueue).toHaveLength(0);
      await h.iterator.return?.();
    },
  );

  it('keeps recovery eligible after an idempotent follow-up resend', async () => {
    const h = makeHarness();
    const options = {
      queueIntent: 'next-turn',
      clientMessageId: 'follow-up',
    } as const;
    await h.pump.sendMessage(TAB, 'Follow-up', undefined, undefined, options);
    await h.iterator.next();

    const finish = observeCancellation(h.registry);
    await h.pump.sendMessage(TAB, 'Follow-up', undefined, undefined, options);
    await h.pump.sendMessage(
      TAB,
      'Automatic continuation',
      undefined,
      undefined,
      {
        automaticContinuation: finish(),
      },
    );
    h.registry.markTurnEnded(TAB);
    expect(await settle(h.iterator.next())).toMatchObject({
      value: { message: { content: 'Automatic continuation' } },
    });
    await h.iterator.return?.();
  });

  it('preserves the hourly allowance when the pump discards queued continuations', async () => {
    const h = makeHarness();
    for (let attempt = 0; attempt < 2; attempt++) {
      const automaticContinuation = observeCancellation(h.registry)();
      await h.pump.sendMessage(
        TAB,
        'Discarded continuation',
        undefined,
        undefined,
        { automaticContinuation },
      );
      expect(h.registry.find(TAB)?.messageQueue).toHaveLength(1);
      await h.pump.sendMessage(TAB, 'Human steering');
      expect(await h.iterator.next()).toMatchObject({
        value: { message: { content: 'Human steering' } },
      });
      h.registry.markTurnEnded(TAB);
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      const automaticContinuation = observeCancellation(h.registry)();
      await h.pump.sendMessage(
        TAB,
        'Automatic continuation',
        undefined,
        undefined,
        { automaticContinuation },
      );
      expect(await settle(h.iterator.next())).toMatchObject({
        value: { message: { content: 'Automatic continuation' } },
      });
      h.registry.markTurnEnded(TAB);
    }
    await h.iterator.return?.();
  });

  it('deduplicates accepted lane delivery IDs without changing ordinary IDs', async () => {
    const h = makeHarness();
    const options = { clientMessageId: 'lane-delivery:one' };
    await h.pump.sendMessage(TAB, 'completion', undefined, undefined, options);
    await h.pump.sendMessage(TAB, 'completion', undefined, undefined, options);
    expect(h.registry.find(TAB as string)?.messageQueue).toHaveLength(1);
    await expect(
      h.pump.sendMessage(TAB, 'different', undefined, undefined, options),
    ).rejects.toThrow('Lane delivery ID reused');
    await h.pump.sendMessage(TAB, 'human', undefined, undefined, {
      clientMessageId: 'ordinary',
    });
    await h.pump.sendMessage(TAB, 'human', undefined, undefined, {
      clientMessageId: 'ordinary',
    });
    expect(h.registry.find(TAB as string)?.messageQueue).toHaveLength(3);
  });

  it('claims queued peer turns FIFO once, preserving origin and attachments', async () => {
    const h = makeHarness();
    const origin = { kind: 'peer' as const, from: 'parent' };
    await h.pump.sendMessage(
      TAB,
      'first',
      ['file'],
      [{ data: 'image', mediaType: 'image/png' }],
      { origin },
    );
    await h.pump.sendMessage(TAB, 'human');
    await h.pump.sendMessage(TAB, 'second', undefined, undefined, { origin });
    expect(h.pump.claimHeldPeerMessages(TAB)).toEqual([
      {
        content: 'first',
        origin,
        files: ['file'],
        images: [{ data: 'image', mediaType: 'image/png' }],
      },
      { content: 'second', origin, files: undefined, images: undefined },
    ]);
    expect(h.pump.claimHeldPeerMessages(TAB)).toEqual([]);
    expect(h.registry.find(TAB as string)?.messageQueue).toHaveLength(1);
  });

  it('reports the held peer messages dropped with the record once, in order', async () => {
    const h = makeHarness();
    const origin = { kind: 'peer' as const, from: 'parent' };
    const events: HeldPeerMessagesDropped[] = [];
    const states: string[] = [];
    h.pump.onHeldPeerMessagesDropped(() => {
      throw new Error('listener failed');
    });
    h.pump.onHeldPeerMessagesDropped((event) => events.push(event));
    h.pump.onQueuedFollowUpState((change) => states.push(change.state));
    const peer = (content: string) =>
      h.pump.sendMessage(TAB, content, undefined, undefined, { origin });
    await peer('claimed');
    h.pump.claimHeldPeerMessages(TAB);
    await peer('first');
    await h.pump.sendMessage(TAB, 'follow-up', undefined, undefined, {
      queueIntent: 'next-turn',
      clientMessageId: 'follow-up-1',
    });
    await peer('second');
    const record = h.registry.find(TAB as string);
    if (!record) throw new Error('expected a record');
    h.registry.bindRealSessionId(TAB as string, 'sdk-id');

    h.registry.remove(record);

    expect(events).toHaveLength(1);
    expect(events[0].sessionIds).toEqual([TAB, 'sdk-id']);
    expect(events[0].messages.map((message) => message.content)).toEqual([
      'first',
      'second',
    ]);
    expect(states).toContain('failed');
    expect(record.messageQueue).toHaveLength(0);
    expect(h.logger.warn).toHaveBeenCalledWith(
      '[SessionLifecycle] Held peer message drop listener failed',
      expect.any(Error),
    );
  });

  it('reports no drop when every held peer message was claimed', async () => {
    const h = makeHarness();
    const listener = jest.fn();
    h.pump.onHeldPeerMessagesDropped(listener);
    await h.pump.sendMessage(TAB, 'claimed', undefined, undefined, {
      origin: { kind: 'peer', from: 'parent' },
    });
    h.pump.claimHeldPeerMessages(TAB);
    const record = h.registry.find(TAB as string);
    if (!record) throw new Error('expected a record');
    h.registry.remove(record);
    expect(listener).not.toHaveBeenCalled();
  });

  it('does not claim a peer turn already yielded to the SDK', async () => {
    const h = makeHarness();
    const origin = { kind: 'peer' as const, from: 'parent' };
    await h.pump.sendMessage(TAB, 'yielded', undefined, undefined, { origin });
    expect((await h.iterator.next()).value?.message.content).toBe('yielded');
    await h.pump.sendMessage(TAB, 'held', undefined, undefined, { origin });
    expect(
      h.pump.claimHeldPeerMessages(TAB).map((message) => message.content),
    ).toEqual(['held']);
  });

  it('keeps same-payload retries idempotent and refuses changed or withdrawn IDs', async () => {
    const h = makeHarness();
    const options = {
      queueIntent: 'next-turn' as const,
      clientMessageId: 'same',
    };
    await h.pump.sendMessage(TAB, 'first', undefined, undefined, options);
    await h.pump.sendMessage(TAB, 'first', undefined, undefined, options);
    expect(h.registry.find(TAB as string)?.messageQueue).toHaveLength(1);
    await expect(
      h.pump.sendMessage(TAB, 'changed', undefined, undefined, options),
    ).rejects.toThrow('FOLLOW_UP_ID_CONFLICT');
    expect(h.pump.withdrawQueuedFollowUp(TAB, 'same')).toBe(true);
    await expect(
      h.pump.sendMessage(TAB, 'first', undefined, undefined, options),
    ).rejects.toThrow('FOLLOW_UP_ID_CONFLICT');
  });
  it('holds a message sent while a turn is in flight, then yields it on turn end', async () => {
    const h = makeHarness();

    await h.pump.sendMessage(TAB, 'first');
    const first = await h.iterator.next();
    expect(textOf(first.value as SDKUserMessage)).toBe('first');
    expect(h.registry.find(TAB as string)?.turnInFlight).toBe(true);

    // The follow-up arrives mid-turn — exactly the incident shape.
    await h.pump.sendMessage(TAB, 'follow-up');
    const pending = h.iterator.next();
    expect(await settle(pending)).toBe(PENDING);
    expect(h.registry.find(TAB as string)?.messageQueue).toHaveLength(1);

    // The turn's `result` releases it.
    expect(h.registry.markTurnEnded(TAB as string)).toBe(true);
    expect(textOf((await pending).value as SDKUserMessage)).toBe('follow-up');
  });

  it('keeps a queued follow-up held through assistant text and tool boundaries until result', async () => {
    const h = makeHarness();
    await h.pump.sendMessage(TAB, 'first');
    await h.iterator.next();
    await h.pump.sendMessage(TAB, 'follow-up', undefined, undefined, {
      queueIntent: 'next-turn',
      clientMessageId: 'follow-up-id',
    });
    const next = h.iterator.next();
    for (const boundary of [
      'assistant text',
      'tool_use',
      'tool_result',
      'assistant final text',
    ]) {
      expect(await settle(next)).toBe(PENDING);
      expect(h.registry.find(TAB as string)?.turnInFlight).toBe(true);
      expect(
        h.pump.listQueuedFollowUps(TAB).map((item) => item.clientMessageId),
      ).toEqual(['follow-up-id']);
    }
    h.registry.markTurnEnded(TAB); // SDK result
    expect(textOf((await next).value as SDKUserMessage)).toBe('follow-up');
  });

  it('yields only one of several messages queued before the turn starts', async () => {
    const h = makeHarness();

    await h.pump.sendMessage(TAB, 'a');
    await h.pump.sendMessage(TAB, 'b');

    const first = await h.iterator.next();
    expect(textOf(first.value as SDKUserMessage)).toBe('a');
    expect(h.registry.find(TAB as string)?.messageQueue).toHaveLength(1);

    expect(await settle(h.iterator.next())).toBe(PENDING);
  });

  it('does not hot-spin while a message is held (parks instead of re-looping)', async () => {
    const h = makeHarness();

    await h.pump.sendMessage(TAB, 'first');
    await h.iterator.next();
    await h.pump.sendMessage(TAB, 'held');

    const pending = h.iterator.next();
    expect(await settle(pending)).toBe(PENDING);
    // Parked, not spinning: the iterator installed a wake-up callback.
    expect(h.registry.find(TAB as string)?.resolveNext).toBeInstanceOf(
      Function,
    );

    h.registry.markTurnEnded(TAB as string);
    expect(textOf((await pending).value as SDKUserMessage)).toBe('held');
  });

  it('ends the stream when the session aborts while a message is held', async () => {
    const h = makeHarness();

    await h.pump.sendMessage(TAB, 'first');
    await h.iterator.next();
    await h.pump.sendMessage(TAB, 'held');

    const pending = h.iterator.next();
    expect(await settle(pending)).toBe(PENDING);

    h.abortController.abort();
    expect((await pending).done).toBe(true);
  });

  it('markTurnEnded on an unknown session is a no-op', () => {
    const h = makeHarness();
    expect(h.registry.markTurnEnded('nope')).toBe(false);
  });

  it('sends normally once the previous turn ended (steady state)', async () => {
    const h = makeHarness();

    await h.pump.sendMessage(TAB, 'turn-1');
    expect(textOf((await h.iterator.next()).value as SDKUserMessage)).toBe(
      'turn-1',
    );
    h.registry.markTurnEnded(TAB as string);

    await h.pump.sendMessage(TAB, 'turn-2');
    expect(textOf((await h.iterator.next()).value as SDKUserMessage)).toBe(
      'turn-2',
    );
    expect(h.registry.find(TAB as string)?.turnInFlight).toBe(true);
  });
});

/**
 * A message factory whose `createUserMessage` calls stay pending until the
 * test releases them, so a race can be staged inside the pump's await.
 */
function makeDeferredMessageFactory(): {
  factory: SdkMessageFactory;
  createUserMessage: jest.Mock;
  release: (index: number) => void;
} {
  const releases: Array<() => void> = [];
  const createUserMessage = jest.fn(
    ({ content }: { content: string }) =>
      new Promise<SDKUserMessage>((resolve) => {
        releases.push(() =>
          resolve({
            type: 'user',
            message: { role: 'user', content },
          } as unknown as SDKUserMessage),
        );
      }),
  );
  return {
    factory: {
      createUserMessage,
      withText: SdkMessageFactory.prototype.withText,
    } as unknown as SdkMessageFactory,
    createUserMessage,
    release: (index: number) => releases[index](),
  };
}

function makeDeferredHarness(): Harness & {
  createUserMessage: jest.Mock;
  release: (index: number) => void;
} {
  const logger = makeLogger();
  const registry = new SessionRegistry(logger);
  const deferred = makeDeferredMessageFactory();
  const pump = new SessionStreamPump(logger, registry, deferred.factory);
  const abortController = new AbortController();
  registry.register(TAB as string, {} as AISessionConfig, abortController);
  const stream = pump.createUserMessageStream(TAB, abortController);
  const iterator = stream[Symbol.asyncIterator]();
  return {
    logger,
    registry,
    pump,
    abortController,
    iterator,
    createUserMessage: deferred.createUserMessage,
    release: deferred.release,
  };
}

/** Let pending microtasks (the pump's post-await continuation) run. */
const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

describe('SessionStreamPump — require-idle admission (TASK_2026_538)', () => {
  it.each(['model', 'permission', 'generation'] as const)(
    'refuses an approved send when %s changes during message preparation',
    async (key) => {
      const h = makeDeferredHarness();
      const approved = {
        model: 'original',
        permission: 'ask',
        generation: 'current',
      };
      const live = { ...approved };
      const sent = h.pump.sendMessage(
        TAB,
        'instruction',
        undefined,
        undefined,
        {
          admission: 'require-idle',
          checkBeforeDispatch: () => {
            if (live[key] !== approved[key])
              throw new Error('Approval changed');
          },
        },
      );
      await flush();
      live[key] = 'changed';
      h.release(0);
      await expect(sent).rejects.toThrow('Approval changed');
      expect(h.registry.find(TAB as string)?.messageQueue).toHaveLength(0);
    },
  );

  it('runs the claim check immediately before enqueue and propagates a veto', async () => {
    const h = makeDeferredHarness();
    let claim = true;
    const beforeEnqueue = jest.fn(() => {
      if (!claim) throw new Error('claim released');
    });
    const sent = h.pump.sendMessage(TAB, '/compact', undefined, undefined, {
      admission: 'require-idle',
      beforeEnqueue,
    });
    await flush();
    claim = false;
    h.release(0);
    await expect(sent).rejects.toThrow('claim released');
    expect(beforeEnqueue).toHaveBeenCalledTimes(1);
    expect(h.registry.find(TAB as string)?.messageQueue).toHaveLength(0);
  });

  it('keeps the active session for a background require-idle send', async () => {
    const h = makeHarness();
    h.registry.register('other', {} as AISessionConfig, new AbortController());
    h.registry.markActive('other');
    await h.pump.sendMessage(TAB, '/compact', undefined, undefined, {
      admission: 'require-idle',
      background: true,
    });
    expect(h.registry.find(TAB as string)?.messageQueue).toHaveLength(1);
    expect(h.registry.getActiveSessionIds()[0]).not.toBe(TAB);
    // Control: an ordinary send does make the session active.
    await h.pump.sendMessage(TAB, 'hi');
    expect(h.registry.getActiveSessionIds()[0]).toBe(TAB);
  });

  it('ignores beforeEnqueue for ordinary admission', async () => {
    const h = makeHarness();
    const beforeEnqueue = jest.fn(() => {
      throw new Error('unexpected');
    });
    await expect(
      h.pump.sendMessage(TAB, 'hello', undefined, undefined, {
        beforeEnqueue,
      }),
    ).resolves.toBeUndefined();
    expect(beforeEnqueue).not.toHaveBeenCalled();
  });
  it('admits a message onto a live, idle session and yields it', async () => {
    const h = makeHarness();

    await h.pump.sendMessage(TAB, 'submit', undefined, undefined, {
      admission: 'require-idle',
    });

    expect(textOf((await h.iterator.next()).value as SDKUserMessage)).toBe(
      'submit',
    );
    expect(h.registry.find(TAB as string)?.turnInFlight).toBe(true);
  });

  it('forwards a trailing reminder block unchanged', async () => {
    const h = makeHarness();
    const prompt = 'more\n\n<system-reminder>\nSpeak.\n</system-reminder>';
    await h.pump.sendMessage(TAB, prompt);
    expect(textOf((await h.iterator.next()).value as SDKUserMessage)).toBe(
      prompt,
    );
  });

  it('refuses a missing session with reason session-ended', async () => {
    const h = makeHarness();

    const sent = h.pump.sendMessage(
      'tab_missing' as SessionId,
      'x',
      undefined,
      undefined,
      { admission: 'require-idle' },
    );

    await expect(sent).rejects.toBeInstanceOf(SessionAdmissionRefusedError);
    await expect(sent).rejects.toMatchObject({ reason: 'session-ended' });
  });

  it('keeps the generic SdkError for a missing session without admission', async () => {
    const h = makeHarness();

    const sent = h.pump.sendMessage('tab_missing' as SessionId, 'x');

    await expect(sent).rejects.toBeInstanceOf(SdkError);
    await expect(sent).rejects.not.toBeInstanceOf(SessionAdmissionRefusedError);
  });

  it('refuses busy up front while a turn is in flight, without building a message', async () => {
    const h = makeDeferredHarness();

    const first = h.pump.sendMessage(TAB, 'first');
    h.release(0);
    await first;
    await h.iterator.next();

    await expect(
      h.pump.sendMessage(TAB, 'submit', undefined, undefined, {
        admission: 'require-idle',
      }),
    ).rejects.toMatchObject({ reason: 'busy' });
    expect(h.createUserMessage).toHaveBeenCalledTimes(1);
    expect(h.registry.find(TAB as string)?.messageQueue).toHaveLength(0);
  });

  it('refuses session-ended when the record is removed during the await, queue untouched', async () => {
    const h = makeDeferredHarness();
    const record = h.registry.find(TAB as string);
    if (!record) throw new Error('record not registered');

    const sent = h.pump.sendMessage(TAB, 'submit', undefined, undefined, {
      admission: 'require-idle',
    });
    await flush();
    h.registry.remove(record);
    h.release(0);

    await expect(sent).rejects.toBeInstanceOf(SessionAdmissionRefusedError);
    await expect(sent).rejects.toMatchObject({ reason: 'session-ended' });
    expect(record.messageQueue).toHaveLength(0);
  });

  it('refuses session-ended when the record is displaced by a re-registration during the await', async () => {
    const h = makeDeferredHarness();
    const record = h.registry.find(TAB as string);
    if (!record) throw new Error('record not registered');

    const sent = h.pump.sendMessage(TAB, 'submit', undefined, undefined, {
      admission: 'require-idle',
    });
    await flush();
    const replacement = h.registry.register(
      TAB as string,
      {} as AISessionConfig,
      new AbortController(),
    );
    h.release(0);

    await expect(sent).rejects.toMatchObject({ reason: 'session-ended' });
    expect(record.messageQueue).toHaveLength(0);
    expect(replacement.messageQueue).toHaveLength(0);
  });

  it('refuses busy when a competing message is pushed during the await', async () => {
    const h = makeDeferredHarness();

    const submit = h.pump.sendMessage(TAB, 'submit', undefined, undefined, {
      admission: 'require-idle',
    });
    const competing = h.pump.sendMessage(TAB, 'competing');
    await flush();
    h.release(1);
    await competing;
    h.release(0);

    await expect(submit).rejects.toBeInstanceOf(SessionAdmissionRefusedError);
    await expect(submit).rejects.toMatchObject({ reason: 'busy' });
    const queue = h.registry.find(TAB as string)?.messageQueue ?? [];
    expect(queue.map(({ message }) => textOf(message))).toEqual(['competing']);
  });

  it('refuses busy when a competing message starts a turn during the await', async () => {
    const h = makeDeferredHarness();

    const submit = h.pump.sendMessage(TAB, 'submit', undefined, undefined, {
      admission: 'require-idle',
    });
    const competing = h.pump.sendMessage(TAB, 'competing');
    await flush();
    h.release(1);
    await competing;
    // The iterator drains the competing message and claims the turn, so the
    // queue is empty again but a turn is in flight.
    expect(textOf((await h.iterator.next()).value as SDKUserMessage)).toBe(
      'competing',
    );
    h.release(0);

    await expect(submit).rejects.toMatchObject({ reason: 'busy' });
    expect(h.registry.find(TAB as string)?.messageQueue).toHaveLength(0);
  });

  it('refuses when the session aborts during the await, pushing nothing', async () => {
    const h = makeDeferredHarness();
    const record = h.registry.find(TAB as string);
    if (!record) throw new Error('record not registered');

    const sent = h.pump.sendMessage(TAB, 'submit', undefined, undefined, {
      admission: 'require-idle',
    });
    await flush();
    h.abortController.abort();
    h.release(0);

    await expect(sent).rejects.toBeInstanceOf(SessionAdmissionRefusedError);
    await expect(sent).rejects.toMatchObject({ reason: 'session-ended' });
    expect(record.messageQueue).toHaveLength(0);
  });

  it('without admission, holds a message sent mid-turn as before', async () => {
    const h = makeDeferredHarness();

    const first = h.pump.sendMessage(TAB, 'first');
    h.release(0);
    await first;
    await h.iterator.next();

    const followUp = h.pump.sendMessage(TAB, 'follow-up');
    await flush();
    h.release(1);
    await expect(followUp).resolves.toBeUndefined();

    const record = h.registry.find(TAB as string);
    expect(record?.turnInFlight).toBe(true);
    expect(record?.messageQueue.map(({ message }) => textOf(message))).toEqual([
      'follow-up',
    ]);
  });
});

describe('SessionStreamPump — late-bound content (TASK_2026_2378 D18)', () => {
  it('queues the text the sender holds at enqueue, not the text at call time', async () => {
    const h = makeDeferredHarness();
    let cause = 'provider-error';
    const resolveContent = jest.fn(() => `Cause: ${cause}.`);
    const sent = h.pump.sendMessage(
      TAB,
      resolveContent(),
      undefined,
      undefined,
      {
        origin: { kind: 'peer', from: 'ptah-session:child' },
        resolveContent,
      },
    );
    await flush();
    expect(h.createUserMessage).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'Cause: provider-error.' }),
    );
    // The child's result refines the cause while the message is prepared.
    cause = 'max-turns';
    h.release(0);
    await sent;

    const queue = h.registry.find(TAB as string)?.messageQueue ?? [];
    expect(queue).toHaveLength(1);
    expect(textOf(queue[0].message)).toBe('Cause: max-turns.');
    expect(queue[0].heldPeer?.content).toBe('Cause: max-turns.');
  });
});

describe('SessionStreamPump queued input', () => {
  it('counts human, peer and task input until each is yielded', async () => {
    const h = makeHarness();
    const pump = h.pump as SessionStreamPump & {
      queuedInputCount(sessionId: SessionId): number;
    };
    for (const origin of [
      { kind: 'human' },
      { kind: 'peer', from: 'ptah-session:child' },
      { kind: 'task-notification' },
    ] as const) {
      await pump.sendMessage(TAB, origin.kind, undefined, undefined, {
        origin,
      });
    }
    expect(pump.queuedInputCount(TAB)).toBe(3);
    for (const remaining of [2, 1, 0]) {
      await h.iterator.next();
      expect(pump.queuedInputCount(TAB)).toBe(remaining);
      h.registry.markTurnEnded(TAB);
    }
    h.abortController.abort();
  });

  it.each([
    ['replacement', 'updated'],
    ['throw', 'queued'],
    ['undefined', 'queued'],
  ] as const)('renders once at yield with %s', async (mode, expected) => {
    const h = makeHarness();
    const renderAtDelivery = jest.fn(() => {
      if (mode === 'throw') throw new Error('renderer failed');
      return mode === 'replacement' ? 'updated' : undefined;
    });
    const options = {
      origin: { kind: 'peer', from: 'ptah-session:child' } as const,
      renderAtDelivery,
    };
    await h.pump.sendMessage(TAB, 'queued', undefined, undefined, options);
    expect(renderAtDelivery).not.toHaveBeenCalled();
    const yielded = await h.iterator.next();
    expect(renderAtDelivery).toHaveBeenCalledTimes(1);
    expect(textOf(yielded.value as SDKUserMessage)).toBe(expected);
    h.abortController.abort();
  });
});

describe('SessionStreamPump turn identity', () => {
  it('keeps an owed peer result guard when Q is yielded and echoed', async () => {
    const h = makeHarness();
    const rec = h.registry.find(TAB);
    if (!rec) throw new Error('Missing registration');
    await h.pump.sendMessage(TAB, 'peer', undefined, undefined, {
      origin: { kind: 'peer', from: 'sender' },
    });
    await h.iterator.next();
    rec.interruptAwaitingResultYieldSequence = rec.yieldSequence ?? 0;
    h.registry.markTurnEnded(TAB);
    await h.pump.sendMessage(TAB, 'Q', undefined, undefined, {
      clientMessageId: 'Q',
      origin: { kind: 'human' },
    });
    const q = await h.iterator.next();
    expect(rec.yieldSequence).toBe(2);
    expect(rec.interruptAwaitingResultYieldSequence).toBe(1);
    expect(
      takeAwaitingEcho(rec, q.value as SDKUserMessage)?.clientMessageId,
    ).toBe('Q');
    expect(rec.currentTurnClientMessageId).toBe('Q');
    h.abortController.abort();
  });

  it('expires an owed interrupt guard by the second yield', async () => {
    const h = makeHarness();
    const rec = h.registry.find(TAB);
    if (!rec) throw new Error('Missing registration');
    await h.pump.sendMessage(TAB, 'P');
    await h.iterator.next();
    rec.interruptAwaitingResultYieldSequence = rec.yieldSequence ?? 0;
    rec.interruptedTurnUserMessageUuid = rec.currentTurnUserMessageUuid;
    h.registry.markTurnEnded(TAB);
    await h.pump.sendMessage(TAB, 'Q');
    await h.iterator.next();
    expect(rec.interruptAwaitingResultYieldSequence).toBe(1);
    h.registry.markTurnEnded(TAB);
    await h.pump.sendMessage(TAB, 'R');
    await h.iterator.next();
    expect(rec.interruptAwaitingResultYieldSequence).toBeNull();
    expect(rec.interruptedTurnUserMessageUuid).toBeNull();
    h.abortController.abort();
  });

  it('keeps 66 held entries and promotes each exact factory message with its metadata', async () => {
    const h = makeHarness();
    const rec = h.registry.find(TAB);
    if (!rec) throw new Error('Missing registration');
    expect(rec.awaitingEcho).toBeNull();
    expect(rec.currentTurnClientMessageId).toBeNull();
    expect(rec.interruptRetirement).toBeNull();
    expect(rec.interruptAwaitingResultYieldSequence).toBeNull();
    await h.pump.sendMessage(TAB, 'initial');
    await h.iterator.next();
    expect(rec.currentTurnClientMessageId).toBeNull();
    for (let i = 0; i < 66; i++) {
      await h.pump.sendMessage(TAB, `held-${i}`, undefined, undefined, {
        clientMessageId: `client-${i}`,
        origin: { kind: 'human' },
      });
    }
    const held = [...rec.messageQueue];
    expect(held).toHaveLength(66);
    for (const [i, turn] of held.entries()) {
      expect(turn.clientMessageId).toBe(`client-${i}`);
      expect(turn.message.origin).toEqual({ kind: 'human' });
      expect(turn.message.uuid).toBeDefined();
      h.registry.markTurnEnded(TAB);
      expect((await h.iterator.next()).value).toBe(turn.message);
      expect(rec.awaitingEcho).toBe(turn);
      expect(rec.currentTurnClientMessageId).toBe(`client-${i}`);
    }
    expect(rec.messageQueue).toHaveLength(0);
    expect(h.logger.debug).toHaveBeenCalledWith(
      '[SessionLifecycle] Replacing unechoed turn',
      { unechoedTurnDropped: true },
    );
    h.abortController.abort();
    await h.iterator.next();
  });

  it('matches only the replacement of an unechoed turn and keeps its result identity', async () => {
    const h = makeHarness();
    const rec = h.registry.find(TAB);
    if (!rec) throw new Error('Missing registration');
    await h.pump.sendMessage(TAB, 'same', undefined, undefined, {
      clientMessageId: 'P',
    });
    await h.iterator.next();
    const old = rec.awaitingEcho;
    if (!old) throw new Error('Missing yielded turn');
    await h.pump.sendMessage(TAB, 'same', undefined, undefined, {
      clientMessageId: 'Q',
    });
    h.registry.markTurnEnded(TAB);
    await h.iterator.next();
    const next = rec.awaitingEcho;
    if (!next) throw new Error('Missing next turn');
    expect(takeAwaitingEcho(rec, old.message)).toBeNull();
    expect(takeAwaitingEcho(rec, next.message)).toBe(next);
    expect(rec.currentTurnClientMessageId).toBe('Q');
    expect(rec.displacedRetirements).toEqual(['P']);
    h.abortController.abort();
    await h.iterator.next();
  });

  it('starts a replacement record empty and rejects the old record echo', async () => {
    const h = makeHarness();
    await h.pump.sendMessage(TAB, 'old', undefined, undefined, {
      clientMessageId: 'old',
    });
    const old = (await h.iterator.next()).value;
    const replacement = h.registry.register(
      TAB,
      {} as AISessionConfig,
      new AbortController(),
    );
    expect(replacement.messageQueue).toEqual([]);
    expect(replacement.awaitingEcho).toBeNull();
    expect(replacement.currentTurnClientMessageId).toBeNull();
    expect(replacement.interruptRetirement).toBeNull();
    expect(replacement.interruptAwaitingResultYieldSequence).toBeNull();
    expect(takeAwaitingEcho(replacement, old)).toBeNull();
    h.abortController.abort();
    await h.iterator.next();
  });
});
