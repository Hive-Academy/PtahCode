/**
 * SessionControl — record-identity teardown spec.
 *
 * Surface under test: `endSessionIfTokenMatches`, the compare-and-end primitive
 * that lets a stream loop tear down the record it STREAMED without touching a
 * newer record registered under the same id.
 *
 * Why it has to exist: ids are reused. `executeSlashCommandQuery` ends the live
 * record and immediately registers a NEW one under the SAME id, then spends
 * seconds on harness preflight before the fresh SDK query starts. The old
 * broadcast loop sees that end as a thrown abort and reaches its `finally` in
 * that window; a presence check by id ("is anything registered?") answers yes,
 * so the old loop used to abort the REPLACEMENT's AbortController and the
 * follow-up slash command failed with "Operation aborted".
 *
 * Uses the REAL `SessionRegistry` so record identity is observed through actual
 * registration, not a stubbed return value. Collaborators that only receive
 * teardown notifications are jest mocks.
 */

import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import type { SubagentRegistryService } from '@ptah-extension/vscode-core';
import type {
  AISessionConfig,
  ISdkPermissionHandler,
  SessionId,
} from '@ptah-extension/shared';

import { formatExplicitUserStopContext } from '@ptah-extension/shared';
import { SessionControl } from './session-control.service';
import {
  NoActivityWatchdog,
  ProviderTurnEndError,
} from '../no-activity-watchdog';
import { SdkAdapterEvents } from '../sdk-adapter-events.service';
import { SessionRegistry } from './session-registry.service';
import { UnattendedSessionPolicyRegistry } from '../../permission/unattended-session-policy.registry';
import { isLimitedChildPolicy } from '../../permission/sdk-permission-mode';
import { SdkQueryOptionsBuilder } from '../sdk-query-options-builder';
import type { IModelResolver } from '../../auth-env.port';
import type { SessionEndCallbackRegistry } from '../session-end-callback-registry';
import type { CompactionConfig } from '../compaction-config-provider';
import { A1_DEFAULT_WINDOW } from '../auto-compact-control';

const KEY = 'tab_shared_key';
const KEY_ID = KEY as SessionId;

function makeLogger(): Logger {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  } as unknown as Logger;
}

function makeConfig(): AISessionConfig {
  return {
    model: 'test-model',
    projectPath: '/tmp/test',
  } as AISessionConfig;
}

interface Harness {
  control: SessionControl;
  registry: SessionRegistry;
  cleanupPendingPermissions: jest.Mock;
  markAllInterrupted: jest.Mock;
  notifyAll: jest.Mock;
  logger: Logger;
  events: SdkAdapterEvents;
  /** The global permission level the handler reports (default `ask`). */
  getPermissionLevel: jest.Mock;
}

function makeHarness(
  getCompactionConfig: (() => CompactionConfig) | null = null,
  onTurnTerminal: ((sessionId: SessionId) => void) | null = null,
  revokeMcpSubject: ((tabId: string) => void) | null = null,
): Harness {
  const logger = makeLogger();
  const events = new SdkAdapterEvents(logger);
  const registry = new SessionRegistry(logger);

  const cleanupPendingPermissions = jest.fn();
  const getPermissionLevel = jest.fn(() => 'ask');
  const permissionHandler = {
    cleanupPendingPermissions,
    getPermissionLevel,
  } as unknown as ISdkPermissionHandler;

  const markAllInterrupted = jest.fn();
  const subagentRegistry = {
    beginSessionTeardown: jest.fn(),
    endSessionTeardown: jest.fn(),
    markAllInterrupted,
  } as unknown as SubagentRegistryService;

  const modelResolver = {
    resolve: (model: string) => model,
  } as unknown as IModelResolver;

  const notifyAll = jest.fn();
  const sessionEndRegistry = {
    notifyAll,
  } as unknown as SessionEndCallbackRegistry;

  const control = new SessionControl(
    logger,
    registry,
    permissionHandler,
    subagentRegistry,
    modelResolver,
    sessionEndRegistry,
    getCompactionConfig,
    onTurnTerminal,
    revokeMcpSubject,
    events,
  );

  return {
    control,
    registry,
    cleanupPendingPermissions,
    markAllInterrupted,
    notifyAll,
    logger,
    events,
    getPermissionLevel,
  };
}

/** Real builder bookkeeping over a store that models credential validity. */
function makeCredentialBuilder() {
  const live = new Set<string>();
  const credentials = {
    issue: jest.fn((_binding: unknown, subject: string) => {
      live.add(subject);
      return subject;
    }),
    revokeSubject: jest.fn((subject: string) => live.delete(subject)),
  };
  const ctor = SdkQueryOptionsBuilder as unknown as new (
    ...args: unknown[]
  ) => SdkQueryOptionsBuilder;
  const builder = Object.assign(new ctor({ info: jest.fn() }), {
    mcpCallerCredentials: credentials,
  }) as unknown as Pick<SdkQueryOptionsBuilder, 'revokeMcpSubject'> & {
    buildMcpServers(
      running: boolean,
      tabId: string,
      profile: undefined,
      cwd: string,
      signal: AbortSignal,
    ): unknown;
  };
  // The fake store returns the subject as the token value.
  const issueFor = (signal: AbortSignal): string => {
    builder.buildMcpServers(true, KEY, undefined, '/w', signal);
    const results = credentials.issue.mock.results;
    return results[results.length - 1].value as string;
  };
  return { live, builder, issueFor };
}

describe('SessionControl provider end ownership', () => {
  it('cleans up by the old session id only when another session has the tab', async () => {
    const h = makeHarness();
    const record = h.registry.register(
      KEY,
      makeConfig(),
      new AbortController(),
    );
    h.registry.bindRealSessionId(KEY, 'old-session-id');
    record.tabHandedOver = true;
    await expect(
      h.control.endSessionIfTokenMatches(
        'old-session-id' as SessionId,
        record.token,
        'internal-abort',
      ),
    ).resolves.toBe(true);
    expect(h.cleanupPendingPermissions.mock.calls).toEqual([
      ['old-session-id', { keepPlanMode: true }],
    ]);
  });

  it('keeps the live query and MCP subject during config refresh until a root result', async () => {
    const revoke = jest.fn();
    const h = makeHarness(null, null, revoke);
    const record = h.registry.register(
      KEY,
      makeConfig(),
      new AbortController(),
    );
    const interrupt = jest.fn();
    record.query = { interrupt } as never;
    h.registry.markTurnStarted(record);

    await expect(
      h.control.endSessionIfTokenMatches(KEY_ID, record.token, 'config-reinit'),
    ).resolves.toBe(false);
    expect(interrupt).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
    expect(record.abortController.signal.aborted).toBe(false);
    expect(h.cleanupPendingPermissions).not.toHaveBeenCalled();

    h.registry.markTurnEnded(KEY);
    await expect(
      h.control.endSessionIfTokenMatches(KEY_ID, record.token, 'config-reinit'),
    ).resolves.toBe(true);
    expect(interrupt).not.toHaveBeenCalled();
    expect(record.abortController.signal.aborted).toBe(true);
    expect(revoke).toHaveBeenCalledWith(KEY);
  });

  it.each(['user-stop', 'unknown'] as const)(
    'only attributes a trusted explicit stop (%s)',
    async (cause) => {
      const { control, registry, notifyAll } = makeHarness();
      const sdkId = 'sdk-explicit';
      const record = registry.register(
        KEY,
        makeConfig(),
        new AbortController(),
        sdkId,
      );
      registry.markTurnStarted(record);

      await control.endSession(KEY_ID, cause);
      expect(notifyAll).toHaveBeenCalledWith(
        expect.objectContaining({ cause }),
      );

      const resumed = registry.register(
        'new-tab',
        makeConfig(),
        new AbortController(),
        sdkId,
      );
      expect(registry.takeStopContext(resumed)).toBe(
        cause === 'user-stop' ? formatExplicitUserStopContext() : undefined,
      );
      expect(registry.takeStopContext(resumed)).toBeUndefined();
    },
  );

  describe('an automatic continuation the CLI never answered', () => {
    function yieldContinuation(
      registry: ReturnType<typeof makeHarness>['registry'],
      redelivers = true,
    ) {
      const record = registry.register(
        KEY,
        makeConfig(),
        new AbortController(),
        'sdk-phantom',
      );
      record.redeliversContinuation = redelivers;
      const guard = registry.falseCancellation;
      guard.observe(record, {
        type: 'user',
        session_id: 'sdk-phantom',
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_x',
              is_error: true,
              content:
                "The user doesn't want to take this action right now. STOP.",
            },
          ],
        },
      } as never);
      const admission = guard.observe(record, {
        type: 'result',
        subtype: 'success',
        session_id: 'sdk-phantom',
      } as never);
      expect(admission?.admit()).toBe(true);
      admission?.yielded();
      return { record, text: admission?.text };
    }

    it('reports it with a stream-exit end so the host can redeliver it', async () => {
      const { control, registry, notifyAll } = makeHarness();
      const { text } = yieldContinuation(registry);
      await control.endSession(KEY_ID, 'stream-exit');
      expect(notifyAll).toHaveBeenCalledWith(
        expect.objectContaining({
          cause: 'stream-exit',
          permissionLevel: 'ask',
          pendingContinuation: {
            tabId: KEY,
            text,
            yieldedAt: expect.any(Number),
          },
        }),
      );
    });

    it('does not report it when the session ran at another level than the global one', async () => {
      const { control, registry, notifyAll, getPermissionLevel } =
        makeHarness();
      yieldContinuation(registry); // the record runs at `ask`
      getPermissionLevel.mockReturnValue('yolo');
      await control.endSession(KEY_ID, 'stream-exit');
      expect(notifyAll).toHaveBeenCalledWith(
        expect.not.objectContaining({
          pendingContinuation: expect.anything(),
        }),
      );
    });

    it.each([
      ['equals', 'plan', 'plan', true],
      ['differs from', 'plan', 'yolo', false],
    ] as const)(
      'for a query started at an explicit level that %s the global one, reports it: %s',
      async (_relation, level, global, reported) => {
        const { control, registry, notifyAll, getPermissionLevel } =
          makeHarness();
        const { record, text } = yieldContinuation(registry);
        record.permissionLevel = level;
        getPermissionLevel.mockReturnValue(global);
        await control.endSession(KEY_ID, 'stream-exit');
        expect(notifyAll).toHaveBeenCalledWith(
          reported
            ? expect.objectContaining({
                pendingContinuation: {
                  tabId: KEY,
                  text,
                  yieldedAt: expect.any(Number),
                },
              })
            : expect.not.objectContaining({
                pendingContinuation: expect.anything(),
              }),
        );
      },
    );

    it('does not report it for a gateway, child, handoff or named-account query', async () => {
      const { control, registry, notifyAll } = makeHarness();
      yieldContinuation(registry, false);
      await control.endSession(KEY_ID, 'stream-exit');
      expect(notifyAll).toHaveBeenCalledWith(
        expect.not.objectContaining({
          pendingContinuation: expect.anything(),
        }),
      );
    });

    it.each(['user-stop', 'tab-close', 'no-activity-timeout'] as const)(
      'does not report it for a %s end',
      async (cause) => {
        const { control, registry, notifyAll } = makeHarness();
        yieldContinuation(registry);
        await control.endSession(KEY_ID, cause);
        expect(notifyAll).toHaveBeenCalledWith(
          expect.not.objectContaining({
            pendingContinuation: expect.anything(),
          }),
        );
      },
    );
  });

  it('quiets the watchdog as soon as a bulk teardown begins', async () => {
    jest.useFakeTimers();
    try {
      const { control, registry, notifyAll } = makeHarness();
      const record = registry.register(
        KEY,
        makeConfig(),
        new AbortController(),
      );
      const onTimeout = jest.fn();
      const watchdog = new NoActivityWatchdog(180_000, onTimeout);
      record.activityHold = watchdog;
      registry.markTurnStarted(record);
      watchdog.start();
      jest.advanceTimersByTime(179_999);
      const disposing = control.disposeAllSessions('host-shutdown');
      jest.advanceTimersByTime(1);
      await disposing;
      expect(onTimeout).not.toHaveBeenCalled();
      expect(notifyAll).toHaveBeenCalledTimes(1);
      expect(notifyAll).toHaveBeenCalledWith(
        expect.objectContaining({ cause: 'host-shutdown' }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([true, false])(
    'publishes a single typed end and records whether retry was zero-event (%s)',
    async (zeroEvents) => {
      const { control, registry, notifyAll } = makeHarness();
      const controller = new AbortController();
      const sdkId = 'sdk-original';
      const rec = registry.register(KEY, makeConfig(), controller, sdkId);
      const watchdog = new NoActivityWatchdog(180_000, jest.fn());
      rec.activityHold = watchdog;
      if (!zeroEvents) {
        watchdog.observe({
          type: 'system',
          subtype: 'background_tasks_changed',
          session_id: sdkId,
          uuid: '00000000-0000-0000-0000-000000000001',
          tasks: [
            {
              task_id: 'monitor',
              task_type: 'monitor',
              description: 'Monitor',
              ambient: true,
            },
          ],
        });
      }
      const failure = new ProviderTurnEndError('provider-no-response');
      expect(registry.recordProviderTurnEnd(rec, failure)).toBe(true);
      controller.abort(failure);

      expect(
        await control.endSessionIfTokenMatches(
          KEY_ID,
          rec.token,
          'provider-error',
        ),
      ).toBe(true);
      expect(
        await control.endSessionIfTokenMatches(
          KEY_ID,
          rec.token,
          'provider-error',
        ),
      ).toBe(false);
      expect(notifyAll).toHaveBeenCalledTimes(1);
      expect(notifyAll).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: sdkId,
          cause: 'provider-no-response',
          startedAt: failure.startedAt,
          zeroOutwardEvents: zeroEvents,
        }),
      );

      const unrelated = registry.register(
        KEY,
        makeConfig(),
        new AbortController(),
        'sdk-different',
      );
      expect(registry.takeStopContext(unrelated)).toBeUndefined();
      const resumed = registry.register(
        'new-tab',
        makeConfig(),
        new AbortController(),
        sdkId,
      );
      expect(registry.takeStopContext(resumed)).toBe(failure.message);
      expect(registry.takeStopContext(resumed)).toBeUndefined();
    },
  );
});

describe('SessionControl end causes', () => {
  it('keeps user-stop for both consumers after session end and clears an earlier cause', async () => {
    const h = makeHarness();
    h.registry.register(KEY, makeConfig(), new AbortController());
    h.events.recordStopCause([KEY], 'parent-steer');

    await h.control.endSession(KEY_ID, 'user-stop');

    expect(h.events.peekStopCause(KEY)).toBe('user-stop');
    expect(h.events.takeStopCause(KEY)).toBe('user-stop');
    expect(h.events.peekStopCause(KEY)).toBeUndefined();
    expect(h.events.takeStopCause(KEY)).toBeUndefined();
  });

  it('keeps a parallel host stop for both consumers after parent session end', async () => {
    const h = makeHarness();
    const rec = h.registry.register(KEY, makeConfig(), new AbortController());
    rec.turnInFlight = true;
    rec.query = { interrupt: jest.fn().mockResolvedValue(undefined) } as never;

    await Promise.all([
      h.control.interruptCurrentTurn(KEY_ID, 'host-stop'),
      h.control.endSession(KEY_ID, 'parent-stop'),
    ]);

    expect(h.events.peekStopCause(KEY)).toBe('host-stop');
    expect(h.events.takeStopCause(KEY)).toBe('host-stop');
  });
  it('keeps a parallel host stop when the turn interrupt times out', async () => {
    jest.useFakeTimers();
    try {
      const h = makeHarness();
      const rec = h.registry.register(KEY, makeConfig(), new AbortController());
      rec.turnInFlight = true;
      rec.query = {
        interrupt: jest.fn(() => new Promise<void>(() => undefined)),
      } as never;
      const ending = Promise.all([
        h.control.interruptCurrentTurn(KEY_ID, 'host-stop'),
        h.control.endSession(KEY_ID, 'parent-stop'),
      ]);
      await jest.advanceTimersByTimeAsync(5000);
      await ending;
      expect(h.events.takeStopCause(KEY)).toBe('host-stop');
    } finally {
      jest.useRealTimers();
    }
  });
  it('does not clear a replacement record stop cause during old teardown', async () => {
    const h = makeHarness();
    const rec = h.registry.register(KEY, makeConfig(), new AbortController());
    let finishInterrupt: (() => void) | undefined;
    rec.query = {
      interrupt: jest.fn(
        () =>
          new Promise<void>((resolve) => {
            finishInterrupt = resolve;
          }),
      ),
    } as never;
    const ending = h.control.endSession(KEY_ID, 'unknown');
    await Promise.resolve();
    h.registry.register(KEY, makeConfig(), new AbortController());
    h.events.recordStopCause([KEY], 'runtime-cap');
    finishInterrupt?.();
    await ending;
    expect(h.events.takeStopCause(KEY)).toBe('runtime-cap');
  });
  it.each([
    [undefined, 'unknown'],
    ['user-stop', 'user-stop'],
  ] as const)('endSession(%s) notifies %s', async (cause, expected) => {
    const h = makeHarness();
    h.registry.register(KEY, makeConfig(), new AbortController());
    await h.control.endSession(KEY_ID, cause);
    expect(h.notifyAll).toHaveBeenCalledWith({
      sessionId: KEY,
      workspaceRoot: '/tmp/test',
      cause: expected,
      permissionLevel: 'ask',
    });
  });

  it('disposeAllSessions passes config-reinit to each session', async () => {
    const h = makeHarness();
    h.registry.register(KEY, makeConfig(), new AbortController());
    h.registry.register('other', makeConfig(), new AbortController());
    await h.control.disposeAllSessions('config-reinit');
    expect(h.notifyAll).toHaveBeenCalledTimes(2);
    expect(h.notifyAll).toHaveBeenCalledWith(
      expect.objectContaining({ cause: 'config-reinit' }),
    );
  });
});

describe('SessionControl MCP credential teardown', () => {
  it('still interrupts and aborts in order when diagnostic recording throws', async () => {
    const h = makeHarness();
    const controller = new AbortController();
    const rec = h.registry.register(KEY, makeConfig(), controller);
    const calls: string[] = [];
    jest.spyOn(h.registry, 'recordAbort').mockImplementation(() => {
      calls.push('diagnostic');
      throw new Error('Recorder failed');
    });
    rec.query = {
      interrupt: jest.fn().mockImplementation(async () => {
        calls.push('interrupt');
        throw new Error('Interrupt failed');
      }),
    } as unknown as typeof rec.query;
    controller.signal.addEventListener('abort', () => calls.push('abort'));

    await expect(h.control.interruptCurrentTurn(KEY_ID)).resolves.toBe(false);
    expect(calls).toEqual(['diagnostic', 'interrupt', 'diagnostic', 'abort']);
    expect(h.logger.debug).toHaveBeenCalledWith(
      '[SessionLifecycle] Failed to record host interrupt or abort',
    );
  });

  it('revokes the routing tab on endSession', async () => {
    const revoke = jest.fn();
    const h = makeHarness(null, null, revoke);
    h.registry.register(KEY, makeConfig(), new AbortController());
    await h.control.endSession(KEY_ID);
    expect(revoke).toHaveBeenCalledWith(KEY);
  });

  it('revokes the routing tab when interrupt failure retires the record', async () => {
    const revoke = jest.fn();
    const h = makeHarness(null, null, revoke);
    const rec = h.registry.register(KEY, makeConfig(), new AbortController());
    rec.query = {
      interrupt: jest.fn().mockRejectedValue(new Error('interrupt failed')),
    } as unknown as typeof rec.query;
    await expect(h.control.interruptCurrentTurn(KEY_ID)).resolves.toBe(false);
    expect(revoke).toHaveBeenCalledWith(KEY);
    expect(h.registry.find(KEY)).toBeUndefined();
    const operations = h.registry.falseCancellation.recentAborts(rec);
    expect(operations.map(({ origin }) => origin)).toEqual([
      'control.interrupt-current-turn',
      'control.retire-interrupted-record',
    ]);
    expect(operations[1]).toMatchObject({
      operationId: operations[0]?.operationId,
      turnId: operations[0]?.turnId,
      stopCause: 'internal-abort',
    });
  });

  it('revokes every snapshotted tab on disposeAllSessions', async () => {
    const revoke = jest.fn();
    const h = makeHarness(null, null, revoke);
    h.registry.register(KEY, makeConfig(), new AbortController());
    await h.control.disposeAllSessions();
    expect(revoke).toHaveBeenCalledWith(KEY);
  });

  it('revokes again after disposeAllSessions aborts, so a token issued during the wait dies', async () => {
    const abort = new AbortController();
    const abortedAtRevoke: boolean[] = [];
    const h = makeHarness(null, null, () =>
      abortedAtRevoke.push(abort.signal.aborted),
    );
    h.registry.register(KEY, makeConfig(), abort);
    await h.control.disposeAllSessions();
    expect(abortedAtRevoke).toEqual([false, true]);
  });

  it('does not revoke a tab that a newer session took during disposeAllSessions', async () => {
    const revoke = jest.fn();
    const h = makeHarness(null, null, revoke);
    const oldRec = h.registry.register(
      KEY,
      makeConfig(),
      new AbortController(),
    );
    let releaseInterrupt: () => void = () => undefined;
    oldRec.query = {
      interrupt: jest.fn(
        () =>
          new Promise<void>((resolve) => {
            releaseInterrupt = resolve;
          }),
      ),
    } as unknown as typeof oldRec.query;
    const disposing = h.control.disposeAllSessions();
    h.registry.register(KEY, makeConfig(), new AbortController());
    releaseInterrupt();
    await disposing;
    expect(revoke).toHaveBeenCalledTimes(1);
  });

  it('keeps the replacement credential when an old endSession finishes late', async () => {
    const { live, builder, issueFor } = makeCredentialBuilder();
    const h = makeHarness(null, null, (tabId) =>
      builder.revokeMcpSubject(tabId),
    );
    const oldAbort = new AbortController();
    const oldRec = h.registry.register(KEY, makeConfig(), oldAbort);
    const oldToken = issueFor(oldAbort.signal);
    let releaseInterrupt: () => void = () => undefined;
    oldRec.query = {
      interrupt: jest.fn(
        () =>
          new Promise<void>((resolve) => {
            releaseInterrupt = resolve;
          }),
      ),
    } as unknown as typeof oldRec.query;

    const ending = h.control.endSession(KEY_ID);
    const newAbort = new AbortController();
    h.registry.register(KEY, makeConfig(), newAbort);
    const newToken = issueFor(newAbort.signal);
    releaseInterrupt();
    await ending;

    expect(live.has(oldToken)).toBe(false);
    expect(live.has(newToken)).toBe(true);
  });

  it('kills the credential of an evicted record and keeps the replacement credential', () => {
    const { live, builder, issueFor } = makeCredentialBuilder();
    const h = makeHarness(null, null, (tabId) =>
      builder.revokeMcpSubject(tabId),
    );
    const TTL = 1_000;
    h.registry.setClockForTesting(() => 0);
    const oldAbort = new AbortController();
    h.registry.register(KEY, makeConfig(), oldAbort);
    // Initialization issued a token, but the query has not started yet.
    const oldToken = issueFor(oldAbort.signal);

    expect(h.registry.evictStale(TTL, TTL)).toBe(1);
    expect(live.has(oldToken)).toBe(false);
    // Initialization that resumes after the eviction issues no new token.
    expect(() => issueFor(oldAbort.signal)).toThrow(
      'Session ended before its Ptah MCP credential was issued.',
    );

    const newAbort = new AbortController();
    h.registry.register(KEY, makeConfig(), newAbort);
    const newToken = issueFor(newAbort.signal);
    expect(live.has(newToken)).toBe(true);
    expect(live.size).toBe(1);
  });
});

describe('SessionControl unavailable settings', () => {
  it.each([false, true])(
    'reports typed unavailability (registered=%s)',
    async (registered) => {
      const h = makeHarness();
      if (registered)
        h.registry.register(KEY, makeConfig(), new AbortController());
      for (const apply of [
        () => h.control.setSessionModel(KEY_ID, 'model'),
        () => h.control.setSessionPermissionLevel(KEY_ID, 'ask'),
        () => h.control.setSessionEffort(KEY_ID, 'high'),
      ]) {
        await expect(apply()).rejects.toMatchObject({
          name: 'SessionUnavailableError',
          code: 'session-unavailable',
        });
      }
    },
  );
});

describe('SessionControl.interruptCurrentTurn', () => {
  it('holds the watchdog while waiting for an explicit user interrupt', async () => {
    jest.useFakeTimers();
    try {
      const { control, registry } = makeHarness();
      const rec = registry.register(KEY, makeConfig(), new AbortController());
      const onTimeout = jest.fn();
      const watchdog = new NoActivityWatchdog(180_000, onTimeout);
      rec.activityHold = watchdog;
      let finishInterrupt: (() => void) | undefined;
      rec.query = {
        interrupt: () =>
          new Promise<void>((resolve) => {
            finishInterrupt = resolve;
          }),
      } as typeof rec.query;
      registry.markTurnStarted(rec);
      watchdog.start();
      jest.advanceTimersByTime(179_999);

      const interrupt = control.interruptCurrentTurn(KEY_ID, 'user-stop');
      jest.advanceTimersByTime(2);
      expect(onTimeout).not.toHaveBeenCalled();
      finishInterrupt?.();
      await expect(interrupt).resolves.toBe(true);
      expect(registry.takeStopContext(rec)).toBe(
        formatExplicitUserStopContext(),
      );

      registry.markTurnStarted(rec);
      // The quiet window and its one grace window (TASK_2026_2574).
      jest.advanceTimersByTime(2 * 180_000);
      expect(onTimeout).toHaveBeenCalledWith(
        'provider-no-response',
        expect.any(Number),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('case 19: captures P before waking Q and keeps queued metadata', async () => {
    let observed:
      | {
          retirement: string | null;
          current: string | null;
          awaiting: number | null;
        }
      | undefined;
    const h = makeHarness(null, () => {
      const record = h.registry.find(KEY);
      observed = record
        ? {
            retirement: record.interruptRetirement,
            current: record.currentTurnClientMessageId,
            awaiting: record.interruptAwaitingResultYieldSequence,
          }
        : undefined;
    });
    const rec = h.registry.register(KEY, makeConfig(), new AbortController());
    rec.currentTurnClientMessageId = 'P';
    rec.turnInFlight = true;
    const held = {
      message: { uuid: 'q', origin: { kind: 'human' } },
      clientMessageId: 'Q',
    } as never;
    rec.messageQueue.push(held);
    rec.query = {
      interrupt: jest.fn().mockResolvedValue(undefined),
    } as unknown as typeof rec.query;
    await expect(h.control.interruptCurrentTurn(KEY_ID)).resolves.toBe(true);
    expect(observed).toEqual({ retirement: 'P', current: null, awaiting: 0 });
    expect(rec.messageQueue).toEqual([held]);
  });
  it('notifies the terminal hook after a successful interrupt', async () => {
    const terminal = jest.fn();
    const h = makeHarness(null, terminal);
    const rec = h.registry.register(KEY, makeConfig(), new AbortController());
    rec.currentTurnClientMessageId = 'P';
    rec.turnInFlight = true;
    rec.query = {
      interrupt: jest.fn().mockResolvedValue(undefined),
    } as unknown as typeof rec.query;

    await expect(h.control.interruptCurrentTurn(KEY_ID)).resolves.toBe(true);

    expect(terminal).toHaveBeenCalledWith(KEY_ID, false);
  });

  it('leaves the next prompt untouched when the result lands during interrupt await', async () => {
    const terminal = jest.fn();
    const h = makeHarness(null, terminal);
    const rec = h.registry.register(KEY, makeConfig(), new AbortController());
    rec.currentTurnClientMessageId = 'P';
    rec.turnInFlight = true;
    let resolveInterrupt: (() => void) | undefined;
    rec.query = {
      interrupt: () =>
        new Promise<void>((resolve) => {
          resolveInterrupt = resolve;
        }),
    } as unknown as typeof rec.query;
    const interruption = h.control.interruptCurrentTurn(KEY_ID);
    rec.resultCount = 1;
    rec.currentTurnClientMessageId = null;
    rec.turnInFlight = false;
    resolveInterrupt?.();
    await expect(interruption).resolves.toBe(true);
    expect(rec.interruptAwaitingResultYieldSequence).toBeNull();
    expect(rec.interruptRetirement).toBeNull();
    expect(terminal).not.toHaveBeenCalled();
  });

  it('does not arm retirement on an idle record', async () => {
    const terminal = jest.fn();
    const h = makeHarness(null, terminal);
    const rec = h.registry.register(KEY, makeConfig(), new AbortController());
    rec.query = {
      interrupt: jest.fn().mockResolvedValue(undefined),
    } as unknown as typeof rec.query;
    await expect(h.control.interruptCurrentTurn(KEY_ID)).resolves.toBe(true);
    expect(rec.interruptAwaitingResultYieldSequence).toBeNull();
    expect(rec.interruptRetirement).toBeNull();
    expect(terminal).not.toHaveBeenCalled();
  });

  it('arms the late-result guard for an in-flight turn without a client id', async () => {
    const terminal = jest.fn();
    const h = makeHarness(null, terminal);
    const rec = h.registry.register(KEY, makeConfig(), new AbortController());
    rec.query = {
      interrupt: jest.fn().mockResolvedValue(undefined),
    } as unknown as typeof rec.query;
    rec.turnInFlight = true;
    rec.currentTurnClientMessageId = null;
    await expect(h.control.interruptCurrentTurn(KEY_ID)).resolves.toBe(true);
    expect(rec.interruptAwaitingResultYieldSequence).toBe(0);
    expect(rec.interruptRetirement).toBeNull();
    expect(terminal).toHaveBeenCalledTimes(1);
  });
});

describe('SessionControl.interruptForQueuedFollowUp — send-now stop cause', () => {
  function inFlight(h: Harness, interrupt: () => Promise<void>) {
    const rec = h.registry.register(KEY, makeConfig(), new AbortController());
    rec.turnInFlight = true;
    rec.query = { interrupt: jest.fn(interrupt) } as never;
    return rec;
  }

  it('logs and records send-now before calling interrupt()', async () => {
    const h = makeHarness();
    const record = jest.spyOn(h.events, 'recordStopCause');
    const rec = inFlight(h, () => Promise.resolve());

    await expect(h.control.interruptForQueuedFollowUp(KEY_ID)).resolves.toBe(
      true,
    );

    const interrupt = rec.query?.interrupt as unknown as jest.Mock;
    expect(h.registry.falseCancellation.recentAborts(rec)).toEqual([
      {
        sessionId: KEY,
        tabId: KEY,
        turnId: expect.any(String),
        turnSequence: 0,
        toolUseIds: [],
        origin: 'control.interrupt-for-queued-follow-up',
        stopCause: 'send-now',
        operationId: expect.any(String),
      },
    ]);
    expect(record).toHaveBeenCalledWith([KEY], 'send-now');
    expect(record.mock.invocationCallOrder[0]).toBeLessThan(
      interrupt.mock.invocationCallOrder[0],
    );
    expect(h.logger.info).toHaveBeenCalledWith(
      `[SessionLifecycle] Interrupting current turn to send a queued follow-up (send-now) for session: ${KEY}`,
    );
    expect(h.events.peekStopCause(KEY)).toBe('send-now');
    expect(h.events.takeStopCause(KEY)).toBe('send-now');
  });

  it('records the cause under the real session id too', async () => {
    const h = makeHarness();
    const rec = inFlight(h, () => Promise.resolve());
    rec.realSessionId = 'real-uuid';

    await h.control.interruptForQueuedFollowUp(KEY_ID);

    expect(h.events.takeStopCause('real-uuid')).toBe('send-now');
  });

  it('clears the cause and warns when interrupt() times out', async () => {
    jest.useFakeTimers();
    try {
      const h = makeHarness();
      inFlight(h, () => new Promise<void>(() => undefined));
      const pending = h.control.interruptForQueuedFollowUp(KEY_ID);
      await jest.advanceTimersByTimeAsync(3000);
      await expect(pending).resolves.toBe(false);
      expect(h.events.peekStopCause(KEY)).toBeUndefined();
      expect(h.events.takeStopCause(KEY)).toBeUndefined();
      expect(h.logger.warn).toHaveBeenCalledWith(
        `[SessionLifecycle] Follow-up interrupt (send-now) timed out (3s) for session: ${KEY}`,
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('clears the cause when interrupt() throws', async () => {
    const h = makeHarness();
    inFlight(h, () => Promise.reject(new Error('interrupt failed')));

    await expect(h.control.interruptForQueuedFollowUp(KEY_ID)).resolves.toBe(
      false,
    );

    expect(h.events.peekStopCause(KEY)).toBeUndefined();
    expect(h.events.takeStopCause(KEY)).toBeUndefined();
  });

  it('does not clear a replacement record stop cause after a failed interrupt', async () => {
    const h = makeHarness();
    let fail: ((error: Error) => void) | undefined;
    inFlight(
      h,
      () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        }),
    );
    const pending = h.control.interruptForQueuedFollowUp(KEY_ID);
    h.registry.register(KEY, makeConfig(), new AbortController());
    h.events.recordStopCause([KEY], 'runtime-cap');
    fail?.(new Error('interrupt failed'));

    await expect(pending).resolves.toBe(false);

    expect(h.events.takeStopCause(KEY)).toBe('runtime-cap');
  });

  it('keeps a newer cause on the same record after a failed interrupt', async () => {
    const h = makeHarness();
    let fail: ((error: Error) => void) | undefined;
    inFlight(
      h,
      () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        }),
    );
    const pending = h.control.interruptForQueuedFollowUp(KEY_ID);
    // A cause-bearing interrupt of the same record while send-now waits.
    h.events.recordStopCause([KEY], 'runtime-cap');
    fail?.(new Error('interrupt failed'));

    await expect(pending).resolves.toBe(false);

    expect(h.events.takeStopCause(KEY)).toBe('runtime-cap');
  });

  it('records nothing when no turn is in flight', async () => {
    const h = makeHarness();
    const rec = h.registry.register(KEY, makeConfig(), new AbortController());
    rec.query = { interrupt: jest.fn().mockResolvedValue(undefined) } as never;

    await expect(h.control.interruptForQueuedFollowUp(KEY_ID)).resolves.toBe(
      false,
    );

    expect(h.events.takeStopCause(KEY)).toBeUndefined();
  });
});

describe('SessionControl.endSessionIfTokenMatches', () => {
  it('refuses a stale token and leaves the REPLACEMENT record intact', async () => {
    const h = makeHarness();

    // T1 is the record a broadcast loop streamed.
    const t1 = h.registry.register(KEY, makeConfig(), new AbortController());
    const t1Token = t1.token;
    await h.control.endSession(KEY_ID);

    // The slash-command re-query registers T2 under the SAME id.
    const t2 = h.registry.register(KEY, makeConfig(), new AbortController());
    expect(t2.token).not.toBe(t1Token);

    const ended = await h.control.endSessionIfTokenMatches(KEY_ID, t1Token);

    expect(ended).toBe(false);
    expect(t2.abortController.signal.aborted).toBe(false);
    expect(h.registry.find(KEY)).toBe(t2);
  });

  it('performs no teardown side effects when the token is stale', async () => {
    const h = makeHarness();

    const t1 = h.registry.register(KEY, makeConfig(), new AbortController());
    const t1Token = t1.token;
    await h.control.endSession(KEY_ID);
    h.registry.register(KEY, makeConfig(), new AbortController());

    h.cleanupPendingPermissions.mockClear();
    h.markAllInterrupted.mockClear();
    h.notifyAll.mockClear();

    await h.control.endSessionIfTokenMatches(KEY_ID, t1Token);

    expect(h.cleanupPendingPermissions).not.toHaveBeenCalled();
    expect(h.markAllInterrupted).not.toHaveBeenCalled();
    expect(h.notifyAll).not.toHaveBeenCalled();
  });

  it('ends the session when the token still identifies the registered record', async () => {
    const h = makeHarness();

    const t1 = h.registry.register(KEY, makeConfig(), new AbortController());
    await h.control.endSession(KEY_ID);
    const t2 = h.registry.register(KEY, makeConfig(), new AbortController());

    const ended = await h.control.endSessionIfTokenMatches(KEY_ID, t2.token);

    expect(ended).toBe(true);
    expect(t2.abortController.signal.aborted).toBe(true);
    expect(h.registry.find(KEY)).toBeUndefined();
    // Non-vacuity: the first record's token is genuinely different, so the
    // refusal above was not a mismatch of two equal strings.
    expect(t1.token).not.toBe(t2.token);
  });

  it('runs the same teardown as endSession (permissions → subagents → notify)', async () => {
    const h = makeHarness();

    const rec = h.registry.register(KEY, makeConfig(), new AbortController());

    const ended = await h.control.endSessionIfTokenMatches(KEY_ID, rec.token);

    expect(ended).toBe(true);
    expect(h.cleanupPendingPermissions).toHaveBeenCalledWith(KEY);
    expect(h.markAllInterrupted).toHaveBeenCalledWith(KEY);
    expect(h.notifyAll).toHaveBeenCalledWith({
      sessionId: KEY,
      workspaceRoot: '/tmp/test',
      cause: 'unknown',
      permissionLevel: 'ask',
    });
  });

  it('returns false when nothing is registered under the id', async () => {
    const h = makeHarness();

    const ended = await h.control.endSessionIfTokenMatches(
      KEY_ID,
      'token-for-a-record-that-never-existed',
    );

    expect(ended).toBe(false);
    expect(h.cleanupPendingPermissions).not.toHaveBeenCalled();
  });
});

/**
 * `endSession` on an id nothing is registered under — the state
 * `executeSlashCommandQuery` now sees when `chat:continue` routes a slash
 * command WITHOUT resuming first (TASK_2026_350).
 *
 * This is the half of that fix which lives here: the reason it is safe to hand
 * `executeSlashCommandQuery` an inactive session is that its opening
 * `endSession` finds no record and returns before ever reaching the interrupt
 * race. The pre-fix path resumed first, so the record DID exist, and the
 * teardown spent the full 5 s on `Interrupt timed out (5s)` (log.log:2335).
 *
 * Fake timers, never advanced, are the assertion: a call that awaited the 5 s
 * race would not settle. No wall-clock budget is measured — that would test the
 * host, not the code.
 */
describe('SessionControl.endSession — unregistered id (TASK_2026_350)', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('resolves "already-ended" without waiting on any timer, runs no teardown, and does not warn', async () => {
    const h = makeHarness();

    const outcome = await h.control.endSession(KEY_ID);
    expect(outcome).toBe('already-ended');

    expect(h.cleanupPendingPermissions).not.toHaveBeenCalled();
    expect(h.markAllInterrupted).not.toHaveBeenCalled();
    expect(h.notifyAll).not.toHaveBeenCalled();
    expect(h.logger.warn).not.toHaveBeenCalled();
    expect(h.logger.info).toHaveBeenCalledWith(
      '[SessionLifecycle] Session already ended, nothing to interrupt',
    );
    expect(jest.getTimerCount()).toBe(0);
  });

  it('non-vacuity — a REGISTERED record whose interrupt never settles does arm the 5s timer', async () => {
    const h = makeHarness();

    const rec = h.registry.register(KEY, makeConfig(), new AbortController());
    // A query whose interrupt() never settles: the only thing that can release
    // `endRecord` is the 5s leg of the Promise.race.
    rec.query = {
      interrupt: () => new Promise<void>(() => undefined),
    } as unknown as typeof rec.query;

    let settled = false;
    const pending = h.control.endSession(KEY_ID).then(() => {
      settled = true;
    });

    // Flush microtasks: without the timer, nothing can complete the race.
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(jest.getTimerCount()).toBe(1);

    jest.advanceTimersByTime(5000);
    await pending;

    expect(settled).toBe(true);
    expect(h.markAllInterrupted).toHaveBeenCalledWith(KEY);
  });
});

/**
 * The teardown must deregister the record even when it fails (judge round 2).
 *
 * `cleanupPendingPermissions`, `beginSessionTeardown` and `markAllInterrupted`
 * are synchronous calls into collaborators, and they used to sit OUTSIDE any
 * `try`. A throw from one of them rejected `endRecord` with the record still in
 * the registry — so the caller saw a failed teardown AND the id stayed live.
 * `executeSlashCommandQuery` always runs its own `endSession` next, which would
 * then find that live `rec` and pay a second full interrupt race: the exact
 * stall TASK_2026_350 exists to remove, reachable through the error path.
 *
 * Both halves are asserted together on purpose. "Registry empty" alone would
 * pass if the method swallowed the error, and swallowing is NOT wanted — the
 * caller must still learn the teardown failed.
 */
describe('SessionControl.endSession — teardown failure still deregisters', () => {
  it('a throwing cleanupPendingPermissions leaves the registry empty AND rejects', async () => {
    const h = makeHarness();
    const rec = h.registry.register(KEY, makeConfig(), new AbortController());
    h.cleanupPendingPermissions.mockImplementation(() => {
      throw new Error('permission handler exploded');
    });

    await expect(h.control.endSession(KEY_ID)).rejects.toThrow(
      'permission handler exploded',
    );

    expect(h.registry.find(KEY)).toBeUndefined();
    expect(rec.abortController.signal.aborted).toBe(true);
    // A failed teardown must not announce a clean session end.
    expect(h.notifyAll).not.toHaveBeenCalled();
  });

  it('a throwing markAllInterrupted — the deepest of the three — also deregisters and rejects', async () => {
    const h = makeHarness();
    const rec = h.registry.register(KEY, makeConfig(), new AbortController());
    h.markAllInterrupted.mockImplementation(() => {
      throw new Error('subagent registry exploded');
    });

    await expect(h.control.endSession(KEY_ID)).rejects.toThrow(
      'subagent registry exploded',
    );

    expect(h.registry.find(KEY)).toBeUndefined();
    expect(rec.abortController.signal.aborted).toBe(true);
  });

  it('deregisters exactly once on the happy path (the finally must not double-remove)', async () => {
    const h = makeHarness();
    const rec = h.registry.register(KEY, makeConfig(), new AbortController());
    const remove = jest.spyOn(h.registry, 'remove');

    const outcome = await h.control.endSession(KEY_ID);
    expect(outcome).toBe('ended');

    // `registry.remove` deletes by `rec.tabId` with no identity check, so a
    // second call is only harmless while no NEW record holds that key. Calling
    // it once is what makes that irrelevant.
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith(rec);
    expect(h.notifyAll).toHaveBeenCalledTimes(1);
  });
});

describe('SessionControl.applyAutoCompactConfig — live compaction.threshold change (TASK_2026_597 A1)', () => {
  type FlagSettingsQuery = NonNullable<
    ReturnType<SessionRegistry['register']>['query']
  >;

  function attachQuery(
    h: Harness,
    tabId: string,
    baseUrl: string | undefined,
    applyFlagSettings: jest.Mock,
  ): void {
    const rec = h.registry.register(
      tabId,
      makeConfig(),
      new AbortController(),
      undefined,
      {
        usageCostSource: 'unreported',
        authEnv: baseUrl ? { ANTHROPIC_BASE_URL: baseUrl } : {},
      },
    );
    rec.query = { applyFlagSettings } as unknown as FlagSettingsQuery;
  }

  it('applies the new window to every live session through the flag layer', async () => {
    const h = makeHarness();
    const first = jest.fn().mockResolvedValue(undefined);
    const second = jest.fn().mockResolvedValue(undefined);
    attachQuery(h, 'tab_a', undefined, first);
    attachQuery(h, 'tab_b', 'http://127.0.0.1:8123', second);

    await h.control.applyAutoCompactConfig({
      enabled: true,
      contextTokenThreshold: 300_000,
      envWindow: null,
      toolOutputBudgetTokens: 2500,
      subagentHandoffTokens: 150_000,
      rotationSuggestTokens: 300_000,
      subagentStopWeightedTokens: 3_000_000,
    });

    expect(first).toHaveBeenCalledWith({ autoCompactWindow: 300_000 });
    expect(second).toHaveBeenCalledWith({ autoCompactWindow: 300_000 });
  });

  it('an unset threshold uses the first-party Claude default', async () => {
    const h = makeHarness();
    const apply = jest.fn().mockResolvedValue(undefined);
    attachQuery(h, 'tab_a', undefined, apply);

    await h.control.applyAutoCompactConfig({
      enabled: true,
      contextTokenThreshold: null,
      envWindow: null,
      toolOutputBudgetTokens: 2500,
      subagentHandoffTokens: 150_000,
      rotationSuggestTokens: 300_000,
      subagentStopWeightedTokens: 3_000_000,
    });

    expect(apply).toHaveBeenCalledWith({ autoCompactWindow: null });
  });

  it('sends nothing while auto compaction is disabled', async () => {
    const h = makeHarness();
    const apply = jest.fn().mockResolvedValue(undefined);
    attachQuery(h, 'tab_a', undefined, apply);

    await h.control.applyAutoCompactConfig({
      enabled: false,
      contextTokenThreshold: 300_000,
      envWindow: null,
      toolOutputBudgetTokens: 2500,
      subagentHandoffTokens: 150_000,
      rotationSuggestTokens: 300_000,
      subagentStopWeightedTokens: 3_000_000,
    });

    expect(apply).not.toHaveBeenCalled();
  });

  it('skips a registered session whose query has not started', async () => {
    const h = makeHarness();
    h.registry.register('tab_pending', makeConfig(), new AbortController());
    const apply = jest.fn().mockResolvedValue(undefined);
    attachQuery(h, 'tab_live', undefined, apply);

    await h.control.applyAutoCompactConfig({
      enabled: true,
      contextTokenThreshold: 200_000,
      envWindow: null,
      toolOutputBudgetTokens: 2500,
      subagentHandoffTokens: 150_000,
      rotationSuggestTokens: 300_000,
      subagentStopWeightedTokens: 3_000_000,
    });

    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('one session failing is logged and does not stop the others', async () => {
    const h = makeHarness();
    const failing = jest.fn().mockRejectedValue(new Error('control closed'));
    const healthy = jest.fn().mockResolvedValue(undefined);
    attachQuery(h, 'tab_fail', undefined, failing);
    attachQuery(h, 'tab_ok', undefined, healthy);

    await expect(
      h.control.applyAutoCompactConfig({
        enabled: true,
        contextTokenThreshold: 200_000,
        envWindow: null,
        toolOutputBudgetTokens: 2500,
        subagentHandoffTokens: 150_000,
        rotationSuggestTokens: 300_000,
        subagentStopWeightedTokens: 3_000_000,
      }),
    ).resolves.toBeUndefined();

    expect(healthy).toHaveBeenCalledWith({ autoCompactWindow: 200_000 });
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'Failed to apply auto-compact window for tab_fail',
      ),
      expect.any(Error),
    );
  });

  it('a session that never answers is abandoned after the timeout', async () => {
    jest.useFakeTimers();
    try {
      const h = makeHarness();
      const hung = jest
        .fn()
        .mockReturnValue(new Promise<void>(() => undefined));
      attachQuery(h, 'tab_hung', undefined, hung);

      const done = h.control.applyAutoCompactConfig({
        enabled: true,
        contextTokenThreshold: 200_000,
        envWindow: null,
        toolOutputBudgetTokens: 2500,
        subagentHandoffTokens: 150_000,
        rotationSuggestTokens: 300_000,
        subagentStopWeightedTokens: 3_000_000,
      });
      await jest.advanceTimersByTimeAsync(5000);
      await done;

      expect(h.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          'Failed to apply auto-compact window for tab_hung',
        ),
        expect.objectContaining({
          message: expect.stringContaining('timed out'),
        }),
      );
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('SessionControl.applySessionAutoCompactWindow — E2-gated tighten (TASK_2026_597 N7)', () => {
  type MirrorQuery = NonNullable<
    ReturnType<SessionRegistry['register']>['query']
  >;

  const TAB = 'tab_budget';
  const TAB_ID = TAB as SessionId;
  const TARGET = 200_000;

  function configOf(over: Partial<CompactionConfig> = {}): CompactionConfig {
    return {
      enabled: true,
      contextTokenThreshold: null,
      envWindow: null,
      toolOutputBudgetTokens: 2500,
      subagentHandoffTokens: 150_000,
      rotationSuggestTokens: 300_000,
      subagentStopWeightedTokens: 3_000_000,
      ...over,
    };
  }

  /**
   * A query whose read-back follows the flag layer when `honours` is true:
   * the threshold becomes the last window sent (minus a buffer), as the
   * runtime would compute it. When false it never moves (E2 failure).
   */
  function attachQuery(
    h: Harness,
    opts: {
      startThreshold?: number;
      honours?: boolean;
      withReadBack?: boolean;
      baseUrl?: string;
    } = {},
  ): {
    rec: ReturnType<SessionRegistry['register']>;
    applyFlagSettings: jest.Mock;
    getContextUsage: jest.Mock;
  } {
    const rec = h.registry.register(
      TAB,
      makeConfig(),
      new AbortController(),
      undefined,
      {
        usageCostSource: 'unreported',
        authEnv: opts.baseUrl ? { ANTHROPIC_BASE_URL: opts.baseUrl } : {},
      },
    );
    let threshold = opts.startThreshold ?? 967_000;
    const applyFlagSettings = jest.fn(
      async (s: { autoCompactWindow?: number | null }) => {
        if (opts.honours !== false && typeof s.autoCompactWindow === 'number') {
          threshold = s.autoCompactWindow - 13_000;
        }
      },
    );
    const getContextUsage = jest.fn(async () => ({
      autoCompactThreshold: threshold,
      isAutoCompactEnabled: true,
    }));
    rec.query = (opts.withReadBack === false
      ? { applyFlagSettings }
      : { applyFlagSettings, getContextUsage }) as unknown as MirrorQuery;
    return { rec, applyFlagSettings, getContextUsage };
  }

  it('applies the window, reads it back and reports it applied', async () => {
    const h = makeHarness(() => configOf());
    const q = attachQuery(h);

    const result = await h.control.applySessionAutoCompactWindow(
      TAB_ID,
      TARGET,
    );

    expect(result).toEqual({ target: TARGET, applied: true });
    expect(q.applyFlagSettings).toHaveBeenCalledWith({
      autoCompactWindow: TARGET,
    });
    expect(q.getContextUsage).toHaveBeenCalledTimes(2);
    expect(q.rec.autoCompactOverride).toBe(TARGET);
  });

  it('keeps the override when a compaction.threshold change re-applies the config', async () => {
    const h = makeHarness(() => configOf());
    const q = attachQuery(h);
    await h.control.applySessionAutoCompactWindow(TAB_ID, TARGET);
    q.applyFlagSettings.mockClear();

    await h.control.applyAutoCompactConfig(
      configOf({ contextTokenThreshold: 600_000 }),
    );

    expect(q.applyFlagSettings).toHaveBeenCalledWith({
      autoCompactWindow: TARGET,
    });
    expect(q.applyFlagSettings).not.toHaveBeenCalledWith({
      autoCompactWindow: 600_000,
    });
  });

  it('a read-back miss restores the configured window (never null), drops the override and reports not-honoured with the model class', async () => {
    const h = makeHarness(() => configOf({ contextTokenThreshold: 600_000 }));
    const q = attachQuery(h, {
      honours: false,
      baseUrl: 'http://127.0.0.1:8123',
    });

    const result = await h.control.applySessionAutoCompactWindow(
      TAB_ID,
      TARGET,
    );

    expect(result).toEqual({
      target: TARGET,
      applied: false,
      reason: 'not-honoured',
    });
    // Regression (PR 3 review S-4): the user's compaction.threshold is what
    // goes back.
    expect(q.applyFlagSettings.mock.calls.map((c) => c[0])).toEqual([
      { autoCompactWindow: TARGET },
      { autoCompactWindow: 600_000 },
    ]);
    expect(q.rec.autoCompactOverride).toBeNull();
    const warn = h.logger.warn as jest.Mock;
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('NOT honoured'),
      expect.objectContaining({ modelClass: 'proxied', target: TARGET }),
    );
  });

  it('a read-back miss clears the window back to the first-party Claude runtime default', async () => {
    const h = makeHarness(() => configOf());
    const q = attachQuery(h, { honours: false });

    await h.control.applySessionAutoCompactWindow(TAB_ID, TARGET);

    expect(q.applyFlagSettings.mock.calls.map((c) => c[0])).toEqual([
      { autoCompactWindow: TARGET },
      { autoCompactWindow: null },
    ]);
    expect(q.rec.autoCompactOverride).toBeNull();
  });

  it('a second read-back failure after the target was sent puts the configured window back and clears the override (M-2)', async () => {
    const h = makeHarness(() => configOf({ contextTokenThreshold: 600_000 }));
    const q = attachQuery(h);
    q.getContextUsage
      .mockResolvedValueOnce({
        autoCompactThreshold: 967_000,
        isAutoCompactEnabled: true,
      })
      .mockRejectedValueOnce(new Error('control closed'));

    const result = await h.control.applySessionAutoCompactWindow(
      TAB_ID,
      TARGET,
    );

    expect(result).toEqual({
      target: TARGET,
      applied: false,
      reason: 'failed',
    });
    expect(q.applyFlagSettings.mock.calls.map((c) => c[0])).toEqual([
      { autoCompactWindow: TARGET },
      { autoCompactWindow: 600_000 },
    ]);
    expect(q.rec.autoCompactOverride).toBeNull();
  });

  it('when the put-back fails too, the target stays recorded because the runtime holds it (M-2)', async () => {
    const h = makeHarness(() => configOf({ contextTokenThreshold: 600_000 }));
    const q = attachQuery(h);
    q.getContextUsage
      .mockResolvedValueOnce({
        autoCompactThreshold: 967_000,
        isAutoCompactEnabled: true,
      })
      .mockRejectedValueOnce(new Error('control closed'));
    q.applyFlagSettings
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('control closed'));

    const result = await h.control.applySessionAutoCompactWindow(
      TAB_ID,
      TARGET,
    );

    expect(result).toEqual({
      target: TARGET,
      applied: false,
      reason: 'failed',
    });
    expect(q.rec.autoCompactOverride).toBe(TARGET);
  });

  it('a not-honoured put-back that fails keeps the target recorded and is not retried', async () => {
    const h = makeHarness(() => configOf({ contextTokenThreshold: 600_000 }));
    const q = attachQuery(h, { honours: false });
    q.applyFlagSettings
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('control closed'));

    const result = await h.control.applySessionAutoCompactWindow(
      TAB_ID,
      TARGET,
    );

    expect(result).toEqual({
      target: TARGET,
      applied: false,
      reason: 'failed',
    });
    expect(q.applyFlagSettings).toHaveBeenCalledTimes(2);
    expect(q.rec.autoCompactOverride).toBe(TARGET);
  });

  it('skips with env-override when CLAUDE_CODE_AUTO_COMPACT_WINDOW pins the window', async () => {
    const h = makeHarness(() => configOf({ envWindow: 400_000 }));
    const q = attachQuery(h);

    const result = await h.control.applySessionAutoCompactWindow(
      TAB_ID,
      TARGET,
    );

    expect(result).toEqual({
      target: TARGET,
      applied: false,
      reason: 'env-override',
    });
    expect(q.applyFlagSettings).not.toHaveBeenCalled();
    expect(q.getContextUsage).not.toHaveBeenCalled();
    expect(q.rec.autoCompactOverride).toBeUndefined();
  });

  it('skips with already-lower when the read-back threshold is already at or below the target', async () => {
    const h = makeHarness(() => configOf());
    const q = attachQuery(h, { startThreshold: TARGET });

    const result = await h.control.applySessionAutoCompactWindow(
      TAB_ID,
      TARGET,
    );

    expect(result).toEqual({
      target: TARGET,
      applied: false,
      reason: 'already-lower',
    });
    expect(q.applyFlagSettings).not.toHaveBeenCalled();
    expect(q.rec.autoCompactOverride).toBeUndefined();
  });

  it('a timeout gives failed and the session keeps the window it had', async () => {
    jest.useFakeTimers();
    try {
      const h = makeHarness(() => configOf());
      const q = attachQuery(h);
      q.applyFlagSettings.mockReturnValue(new Promise<void>(() => undefined));

      const done = h.control.applySessionAutoCompactWindow(TAB_ID, TARGET);
      await jest.advanceTimersByTimeAsync(5000);
      const result = await done;

      expect(result).toEqual({
        target: TARGET,
        applied: false,
        reason: 'failed',
      });
      expect(q.rec.autoCompactOverride).toBeNull();
      expect(h.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          'Failed to apply a session auto-compact window',
        ),
        expect.objectContaining({
          message: expect.stringContaining('timed out'),
        }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('a query without getContextUsage gives failed and sends nothing', async () => {
    const h = makeHarness(() => configOf());
    const q = attachQuery(h, { withReadBack: false });

    const result = await h.control.applySessionAutoCompactWindow(
      TAB_ID,
      TARGET,
    );

    expect(result).toEqual({
      target: TARGET,
      applied: false,
      reason: 'failed',
    });
    expect(q.applyFlagSettings).not.toHaveBeenCalled();
  });

  it('an unknown session gives failed', async () => {
    const h = makeHarness(() => configOf());

    await expect(
      h.control.applySessionAutoCompactWindow(
        'tab_missing' as SessionId,
        TARGET,
      ),
    ).resolves.toEqual({ target: TARGET, applied: false, reason: 'failed' });
  });

  it('uses the shipped first-party Claude default', () => {
    expect(A1_DEFAULT_WINDOW).toEqual({ claude: null, proxied: null });
  });
});

describe('SessionControl.disposeSessionsForWorkspace — one workspace only', () => {
  function register(
    h: Harness,
    tabId: string,
    projectPath: string | undefined,
  ): { abort: AbortController } {
    const abort = new AbortController();
    h.registry.register(
      tabId,
      { model: 'test-model', projectPath } as AISessionConfig,
      abort,
    );
    return { abort };
  }

  it('ends the sessions of the given workspace and leaves every other workspace running', async () => {
    const h = makeHarness();
    const a1 = register(h, 'tab_a1', '/ws/project-a');
    const a2 = register(h, 'tab_a2', '/ws/project-a/');
    const b = register(h, 'tab_b', '/ws/project-b');
    const none = register(h, 'tab_none', undefined);

    expect(h.control.getSessionIdsForWorkspace('/ws/project-a').sort()).toEqual(
      ['tab_a1', 'tab_a2'],
    );

    await h.control.disposeSessionsForWorkspace('/ws/project-a');

    expect(a1.abort.signal.aborted).toBe(true);
    expect(a2.abort.signal.aborted).toBe(true);
    expect(h.registry.find('tab_a1')).toBeUndefined();
    expect(h.registry.find('tab_a2')).toBeUndefined();

    // Another workspace, and a session with no workspace, are untouched.
    expect(b.abort.signal.aborted).toBe(false);
    expect(none.abort.signal.aborted).toBe(false);
    expect(h.registry.find('tab_b')).toBeDefined();
    expect(h.registry.find('tab_none')).toBeDefined();
    expect(h.cleanupPendingPermissions).not.toHaveBeenCalledWith('tab_b');

    // Each ended session announces its own workspace end, and only those.
    expect(h.notifyAll).toHaveBeenCalledTimes(2);
    for (const [event] of h.notifyAll.mock.calls) {
      expect(event.workspaceRoot).toMatch(/project-a/);
    }
  });

  it('matches the workspace through path normalization (separators, trailing slash, drive-letter case)', async () => {
    const h = makeHarness();
    const win = process.platform === 'win32';
    // The stored and the requested spelling of the SAME workspace differ.
    const stored = win ? 'D:\\repo\\app' : '/repo//app';
    const requested = win ? 'd:/repo/app/' : '/repo/app/';
    const s = register(h, 'tab_norm', stored);

    expect(h.control.getSessionIdsForWorkspace(requested)).toEqual([
      'tab_norm',
    ]);

    await h.control.disposeSessionsForWorkspace(requested);
    expect(s.abort.signal.aborted).toBe(true);
  });

  it('is a no-op for an empty path or a workspace with no sessions', async () => {
    const h = makeHarness();
    const b = register(h, 'tab_b', '/ws/project-b');

    await h.control.disposeSessionsForWorkspace('');
    await h.control.disposeSessionsForWorkspace('/ws/project-z');

    expect(b.abort.signal.aborted).toBe(false);
    expect(h.registry.find('tab_b')).toBeDefined();
    expect(h.notifyAll).not.toHaveBeenCalled();
  });

  it('groups a worktree child session with the workspace whose auth it uses', async () => {
    const h = makeHarness();
    const parent = register(h, 'tab_parent', '/ws/b');
    const childAbort = new AbortController();
    h.registry.register(
      'tab_child',
      {
        model: 'test-model',
        workspaceId: '/ws/b',
        projectPath: '/ws/b/.claude-worktrees/child',
      } as AISessionConfig,
      childAbort,
    );

    expect(h.control.getLiveWorkspaceRoots()).toEqual(['/ws/b']);
    expect(
      h.control.getSessionIdsForWorkspace('/ws/b/.claude-worktrees/child'),
    ).toEqual([]);

    await h.control.disposeSessionsForWorkspace('/ws/b');

    expect(parent.abort.signal.aborted).toBe(true);
    expect(childAbort.signal.aborted).toBe(true);
  });
});

describe('SessionControl.disposeAllSessions — a session started mid-dispose survives', () => {
  it('ends the snapshotted sessions and keeps one registered while interrupts were awaited', async () => {
    const h = makeHarness();
    const oldAbort = new AbortController();
    const oldRec = h.registry.register('tab_old', makeConfig(), oldAbort);
    h.registry.bindRealSessionId('tab_old', 'real-old');

    // The interrupt is still pending when `chat:start` registers a new tab —
    // the 2026-10-13 race where an MCP OAuth refresh re-initialized the
    // adapter and the new session was then "not found".
    let releaseInterrupt: () => void = () => undefined;
    oldRec.query = {
      interrupt: jest.fn(
        () =>
          new Promise<void>((resolve) => {
            releaseInterrupt = resolve;
          }),
      ),
    } as unknown as typeof oldRec.query;

    const disposing = h.control.disposeAllSessions();
    const newAbort = new AbortController();
    h.registry.register('tab_new', makeConfig(), newAbort);
    releaseInterrupt();
    await disposing;

    expect(oldAbort.signal.aborted).toBe(true);
    expect(h.registry.find('tab_old')).toBeUndefined();
    expect(h.registry.find('real-old')).toBeUndefined();

    expect(newAbort.signal.aborted).toBe(false);
    expect(h.registry.find('tab_new')).toBeDefined();
  });
});

describe('SessionControl.setSessionModel', () => {
  it('changes the model of the live query once and ignores the same model', async () => {
    const h = makeHarness();
    const rec = h.registry.register(KEY, makeConfig(), new AbortController());
    const setModel = jest.fn().mockResolvedValue(undefined);
    rec.query = { setModel } as unknown as typeof rec.query;
    rec.currentModel = 'model-a';

    await h.control.setSessionModel(KEY_ID, 'model-b');
    expect(setModel).toHaveBeenCalledTimes(1);
    expect(setModel).toHaveBeenCalledWith('model-b');
    expect(rec.currentModel).toBe('model-b');

    // Every chat turn applies the model of its tab: the repeat is a no-op.
    await h.control.setSessionModel(KEY_ID, 'model-b');
    expect(setModel).toHaveBeenCalledTimes(1);
  });
});

describe('SessionControl.setSessionEffort', () => {
  it('applies a changed effort once and ignores the same effort', async () => {
    const h = makeHarness();
    const rec = h.registry.register(KEY, makeConfig(), new AbortController());
    const applyFlagSettings = jest.fn().mockResolvedValue(undefined);
    rec.query = { applyFlagSettings } as unknown as typeof rec.query;
    rec.currentEffort = 'low';

    await h.control.setSessionEffort(KEY_ID, 'high');
    expect(applyFlagSettings).toHaveBeenCalledTimes(1);
    expect(applyFlagSettings).toHaveBeenCalledWith({ effortLevel: 'high' });
    expect(rec.currentEffort).toBe('high');

    await h.control.setSessionEffort(KEY_ID, 'high');
    expect(applyFlagSettings).toHaveBeenCalledTimes(1);
  });

  it('does not lower a session that started with max to xhigh', async () => {
    const h = makeHarness();
    const rec = h.registry.register(
      KEY,
      { ...makeConfig(), effort: 'max' } as AISessionConfig,
      new AbortController(),
    );
    const applyFlagSettings = jest.fn().mockResolvedValue(undefined);
    rec.query = { applyFlagSettings } as unknown as typeof rec.query;

    await h.control.setSessionEffort(KEY_ID, 'max');

    expect(applyFlagSettings).not.toHaveBeenCalled();
  });

  it('keeps the old effort when the SDK call fails', async () => {
    const h = makeHarness();
    const rec = h.registry.register(KEY, makeConfig(), new AbortController());
    const applyFlagSettings = jest.fn().mockRejectedValue(new Error('down'));
    rec.query = { applyFlagSettings } as unknown as typeof rec.query;
    rec.currentEffort = 'low';

    await expect(h.control.setSessionEffort(KEY_ID, 'high')).rejects.toThrow(
      'down',
    );
    expect(rec.currentEffort).toBe('low');
  });
});

describe('SessionControl.setSessionPermissionLevel and a limited child', () => {
  function build(limitedTab: boolean) {
    const h = makeHarness();
    const policies = new UnattendedSessionPolicyRegistry();
    if (limitedTab) {
      policies.register(KEY, {
        bashAllowlist: [],
        writableRoot: '/tmp/test',
        denyWindowMs: 0,
        ownerLabel: 'parent',
        parentRoutingId: 'parent-tab',
        childLabel: 'child',
      });
    }
    const control = new SessionControl(
      h.logger,
      h.registry,
      {
        cleanupPendingPermissions: jest.fn(),
        getPermissionLevel: jest.fn(() => 'ask'),
      } as unknown as ISdkPermissionHandler,
      {
        beginSessionTeardown: jest.fn(),
        endSessionTeardown: jest.fn(),
        markAllInterrupted: jest.fn(),
      } as unknown as SubagentRegistryService,
      { resolve: (m: string) => m } as unknown as IModelResolver,
      { notifyAll: jest.fn() } as unknown as SessionEndCallbackRegistry,
      null,
      null,
      null,
      h.events,
      (tabId, sessionId) =>
        isLimitedChildPolicy(policies.get(tabId)) ||
        isLimitedChildPolicy(policies.get(sessionId)),
    );
    const rec = h.registry.register(KEY, makeConfig(), new AbortController());
    const setPermissionMode = jest.fn().mockResolvedValue(undefined);
    rec.query = { setPermissionMode } as never;
    return { control, rec, setPermissionMode };
  }

  it('keeps a limited child out of acceptEdits and records auto-edit', async () => {
    const { control, rec, setPermissionMode } = build(true);
    await control.setSessionPermissionLevel(KEY_ID, 'auto-edit');
    expect(setPermissionMode).toHaveBeenCalledWith('default');
    expect(rec.permissionLevel).toBe('auto-edit');
  });

  it('keeps a limited child out of acceptEdits for the SDK alias too', async () => {
    const { control, rec, setPermissionMode } = build(true);
    await control.setSessionPermissionLevel(KEY_ID, 'acceptEdits');
    expect(setPermissionMode).toHaveBeenCalledWith('default');
    expect(rec.permissionLevel).toBe('auto-edit');
  });

  it('leaves plan of a limited child as plan', async () => {
    const { control, setPermissionMode } = build(true);
    await control.setSessionPermissionLevel(KEY_ID, 'plan');
    expect(setPermissionMode).toHaveBeenCalledWith('plan');
  });

  it('gives an ordinary session acceptEdits at auto-edit', async () => {
    const { control, rec, setPermissionMode } = build(false);
    await control.setSessionPermissionLevel(KEY_ID, 'auto-edit');
    expect(setPermissionMode).toHaveBeenCalledWith('acceptEdits');
    expect(rec.permissionLevel).toBe('auto-edit');
  });

  it.each([
    ['a failed raise puts the old limit back', 'ask', 'yolo', 'ask'],
    ['a failed lower keeps the previous level', 'yolo', 'plan', 'yolo'],
  ] as const)('%s', async (_name, before, target, after) => {
    const { control, rec, setPermissionMode } = build(true);
    rec.permissionLevel = before;
    setPermissionMode.mockRejectedValueOnce(new Error('sdk offline'));
    await expect(
      control.setSessionPermissionLevel(KEY_ID, target),
    ).rejects.toThrow('sdk offline');
    expect(rec.permissionLevel).toBe(after);
  });

  it('does not undo a newer change when an older raise fails', async () => {
    const { control, rec, setPermissionMode } = build(true);
    rec.permissionLevel = 'auto-edit';
    let fail: (error: Error) => void = () => undefined;
    setPermissionMode.mockImplementationOnce(
      () => new Promise<void>((_resolve, reject) => (fail = reject)),
    );
    const raise = control.setSessionPermissionLevel(KEY_ID, 'yolo');
    await control.setSessionPermissionLevel(KEY_ID, 'plan');
    fail(new Error('sdk offline'));
    await expect(raise).rejects.toThrow('sdk offline');
    expect(rec.permissionLevel).toBe('plan');
  });
});
