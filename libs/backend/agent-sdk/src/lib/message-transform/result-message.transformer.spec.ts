/**
 * ResultMessageTransformer — the turn boundary ON the stream (TASK_2026_360).
 *
 * One `turn_state` per result, derived from the Stop / StopFailure snapshots
 * the hooks left on the registry. Uses the real registry: the reducer is
 * pure, and the table below is what the frontend applier depends on.
 */
import 'reflect-metadata';
import { isTurnStateEvent } from '@ptah-extension/shared';
import type { SdkBackgroundTaskSummary } from '@ptah-extension/shared';
import { ResultMessageTransformer } from './result-message.transformer';
import { SessionTurnStateRegistry } from '../helpers/session-turn-state.registry';
import type { TransformerHelpers } from './transformer-helpers';
import type { SDKResultMessage } from '../types/sdk-types/claude-sdk.types';
import type { SdkAdapterEvents } from '../helpers/sdk-adapter-events.service';

const SESSION = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const TASK: SdkBackgroundTaskSummary = {
  id: 'task-1',
  type: 'subagent',
  status: 'running',
  description: 'background work',
};
const CRON = {
  id: 'cron-1',
  schedule: '*/5 * * * *',
  recurring: true,
  prompt: 'wake',
};

function makeHelpers(registry: SessionTurnStateRegistry): TransformerHelpers {
  return {
    logger: {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    },
    subagentRegistry: {},
    modelResolver: {},
    sessionLifecycle: {},
    usageTracker: {},
    turnState: registry,
  } as unknown as TransformerHelpers;
}

const RESULT = { type: 'result', subtype: 'success' } as SDKResultMessage;

describe('ResultMessageTransformer', () => {
  let registry: SessionTurnStateRegistry;
  let helpers: TransformerHelpers;
  const transformer = new ResultMessageTransformer();

  beforeEach(() => {
    registry = new SessionTurnStateRegistry();
    helpers = makeHelpers(registry);
  });

  it('emits nothing when the session id is unknown (not routable)', () => {
    expect(transformer.transform(RESULT, helpers)).toEqual([]);
    expect(registry.get(SESSION)).toBeUndefined();
  });

  it('emits exactly one turn_state per result', () => {
    registry.markGenerating(SESSION);
    const events = transformer.transform(RESULT, helpers, SESSION as never);
    expect(events).toHaveLength(1);
    expect(isTurnStateEvent(events[0])).toBe(true);
    expect(events[0]).toMatchObject({
      sessionId: SESSION,
      messageId: `turn-state-${SESSION}`,
    });
  });

  it('settles completed from the result message without a Stop snapshot', () => {
    registry.markGenerating(SESSION);
    const [event] = transformer.transform(
      { ...RESULT, terminal_reason: 'completed' } satisfies SDKResultMessage,
      helpers,
      SESSION as never,
    );
    expect(registry.get(SESSION)).toMatchObject({
      phase: 'idle',
      terminalReason: 'completed',
    });
    expect(event).toMatchObject({ terminalReason: 'completed' });
  });

  it('uses the result reason over the Stop snapshot and carries its recap', () => {
    registry.recordStop(SESSION, {
      backgroundTasks: [],
      sessionCrons: [],
      terminalReason: 'aborted_streaming',
      lastAssistantMessage: 'Implemented the fix.',
    });
    const [event] = transformer.transform(
      { ...RESULT, terminal_reason: 'completed' } satisfies SDKResultMessage,
      helpers,
      SESSION as never,
    );
    expect(event).toMatchObject({
      terminalReason: 'completed',
      lastAssistantMessage: 'Implemented the fix.',
    });
  });

  it('settles an error result with its authoritative reason and failure recap', () => {
    registry.recordFailure(SESSION, {
      error: 'rate_limit',
      terminalReason: 'model_error',
      lastAssistantMessage: 'Partial response.',
    });
    const result: SDKResultMessage = {
      ...RESULT,
      subtype: 'error_during_execution',
      errors: ['Rate limited'],
      terminal_reason: 'api_error',
    };
    const [event] = transformer.transform(result, helpers, SESSION as never);
    expect(event).toMatchObject({
      phase: 'failed',
      terminalReason: 'api_error',
      lastAssistantMessage: 'Partial response.',
    });
  });

  it.each([
    ['idle', [], []],
    ['awaiting-background', [TASK], []],
    ['awaiting-background', [TASK], [CRON]],
    ['sleeping', [], [CRON]],
  ] as const)(
    'settles to %s from the Stop snapshot',
    (phase, backgroundTasks, sessionCrons) => {
      registry.markGenerating(SESSION);
      registry.recordStop(SESSION, {
        backgroundTasks,
        sessionCrons,
        terminalReason: 'completed',
      });
      const [event] = transformer.transform(RESULT, helpers, SESSION as never);
      expect(event).toMatchObject({
        eventType: 'turn_state',
        phase,
        backgroundTasks,
        sessionCrons,
        terminalReason: 'completed',
      });
    },
  );

  it('settles to failed when a StopFailure was recorded, whatever Stop said', () => {
    registry.markGenerating(SESSION);
    registry.recordStop(SESSION, {
      backgroundTasks: [TASK],
      sessionCrons: [CRON],
      terminalReason: 'completed',
    });
    registry.recordFailure(SESSION, {
      error: 'rate_limit',
      terminalReason: 'model_error',
    });
    const [event] = transformer.transform(RESULT, helpers, SESSION as never);
    expect(event).toMatchObject({
      phase: 'failed',
      error: 'rate_limit',
      terminalReason: 'model_error',
    });
  });

  it('settles to idle when no Stop hook fired for the turn', () => {
    registry.markGenerating(SESSION);
    const [event] = transformer.transform(RESULT, helpers, SESSION as never);
    expect(event).toMatchObject({
      phase: 'idle',
      terminalReason: null,
      lastAssistantMessage: null,
    });
    expect(registry.get(SESSION)?.terminalReason).toBeNull();
  });

  it('bumps the revision past the generating state', () => {
    const generating = registry.markGenerating(SESSION);
    const [event] = transformer.transform(RESULT, helpers, SESSION as never);
    expect((event as { revision: number }).revision).toBe(
      (generating?.revision ?? 0) + 1,
    );
  });
});

describe('ResultMessageTransformer turnFailed for an unhooked error result (TASK_2026_2378)', () => {
  const CWD = '/workspace/a';
  let registry: SessionTurnStateRegistry;
  let helpers: TransformerHelpers;
  let adapterEvents: {
    emitTurnFailed: jest.Mock;
    takeStopCause: jest.Mock;
  };
  let transformer: ResultMessageTransformer;

  beforeEach(() => {
    registry = new SessionTurnStateRegistry();
    helpers = {
      ...makeHelpers(registry),
      sessionLifecycle: {
        getSessionWorkspace: jest.fn((id: string) =>
          id === SESSION ? CWD : undefined,
        ),
      },
    } as unknown as TransformerHelpers;
    adapterEvents = {
      emitTurnFailed: jest.fn(),
      takeStopCause: jest.fn(() => undefined),
    };
    transformer = new ResultMessageTransformer(
      adapterEvents as unknown as SdkAdapterEvents,
    );
  });

  it('emits turnFailed once with terminalReason max_turns for error_max_turns, carrying the open turn id', () => {
    const generating = registry.markGenerating(SESSION);
    const turnId = registry.peekOpenTurn(SESSION);
    const result: SDKResultMessage = {
      ...RESULT,
      subtype: 'error_max_turns',
      errors: [],
    };
    transformer.transform(result, helpers, SESSION as never);
    expect(adapterEvents.emitTurnFailed).toHaveBeenCalledTimes(1);
    expect(adapterEvents.emitTurnFailed).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: SESSION,
        cwd: CWD,
        lastAssistantMessage: null,
        error: 'unknown',
        errorDetails: 'error_max_turns',
        terminalReason: 'max_turns',
        turnRevision: turnId,
        source: 'result',
      }),
    );
    // settleTurn (called right after) advanced the raw revision.
    expect(registry.get(SESSION)?.revision).toBeGreaterThan(
      generating?.revision ?? 0,
    );
    // ...and closed the turn (TASK_2026_2378 D11), so the next open
    // allocates a fresh, strictly greater id.
    expect(registry.openTurn(SESSION)).toBeGreaterThan(turnId ?? 0);
  });

  it('maps error_max_turns to max_turns even when the result also carries an incidental terminal_reason', () => {
    registry.markGenerating(SESSION);
    const result: SDKResultMessage = {
      ...RESULT,
      subtype: 'error_max_turns',
      errors: [],
      terminal_reason: 'api_error',
    } as SDKResultMessage;
    transformer.transform(result, helpers, SESSION as never);
    expect(adapterEvents.emitTurnFailed).toHaveBeenCalledWith(
      expect.objectContaining({ terminalReason: 'max_turns' }),
    );
  });

  it('emits turnFailed once for error_during_execution with the natural terminal reason', () => {
    registry.markGenerating(SESSION);
    const result: SDKResultMessage = {
      ...RESULT,
      subtype: 'error_during_execution',
      errors: ['boom', 'again'],
    };
    transformer.transform(result, helpers, SESSION as never);
    expect(adapterEvents.emitTurnFailed).toHaveBeenCalledTimes(1);
    expect(adapterEvents.emitTurnFailed).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: SESSION,
        errorDetails: 'boom; again',
        terminalReason: null,
      }),
    );
  });

  it('emits no turnFailed for a success result', () => {
    registry.markGenerating(SESSION);
    transformer.transform(RESULT, helpers, SESSION as never);
    expect(adapterEvents.emitTurnFailed).not.toHaveBeenCalled();
  });

  it('emits no turnFailed when a hook already left a snapshot for a subtype the hook could report', () => {
    registry.markGenerating(SESSION);
    registry.recordFailure(SESSION, {
      error: 'rate_limit',
      terminalReason: null,
    });
    const result: SDKResultMessage = {
      ...RESULT,
      subtype: 'error_during_execution',
      errors: [],
    };
    transformer.transform(result, helpers, SESSION as never);
    expect(adapterEvents.emitTurnFailed).not.toHaveBeenCalled();
  });

  it('still emits turnFailed for error_max_turns even when a hook already left a snapshot (TASK_2026_2378 review finding 2)', () => {
    registry.markGenerating(SESSION);
    // A StopFailure snapshot's `error` type structurally cannot represent
    // `error_max_turns`, so whatever it recorded is stale for this result.
    registry.recordFailure(SESSION, {
      error: 'rate_limit',
      terminalReason: null,
    });
    const result: SDKResultMessage = {
      ...RESULT,
      subtype: 'error_max_turns',
      errors: [],
    };
    transformer.transform(result, helpers, SESSION as never);
    expect(adapterEvents.emitTurnFailed).toHaveBeenCalledTimes(1);
    expect(adapterEvents.emitTurnFailed).toHaveBeenCalledWith(
      expect.objectContaining({ terminalReason: 'max_turns' }),
    );
  });

  it('skips the emit and warns when no workspace resolves', () => {
    const other = 'ffffffff-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const result: SDKResultMessage = {
      ...RESULT,
      subtype: 'error_max_turns',
      errors: [],
    };
    transformer.transform(result, helpers, other as never);
    expect(adapterEvents.emitTurnFailed).not.toHaveBeenCalled();
    expect(helpers.logger.warn).toHaveBeenCalled();
  });
});
