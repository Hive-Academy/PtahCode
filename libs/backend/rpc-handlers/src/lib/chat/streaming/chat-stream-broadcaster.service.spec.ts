/**
 * ChatStreamBroadcaster — in-flight streaming tracking specs.
 *
 * Surface under test: the `streamingSessionIds` Set lifecycle exposed via
 * `isStreaming(sessionId)`. Contract locked here:
 *   - sessionId is present WHILE the stream loop is running.
 *   - sessionId is removed after NORMAL completion.
 *   - sessionId is removed after an ERROR thrown by the stream.
 *   - sessionId is removed after a USER ABORT (abort-tagged error).
 *
 * Mocking posture: direct constructor injection, narrow jest.Mocked
 * surfaces, no `as any` casts. The streaming loop is driven by a
 * hand-rolled async iterable so the test can observe `isStreaming` mid-flight.
 */

import 'reflect-metadata';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

jest.mock('@ptah-extension/cli-agent-runtime', () => ({
  CLI_AGENT_RUNTIME_TOKENS: {
    SDK_PTAH_CLI_REGISTRY: Symbol.for('PtahCliRegistry'),
  },
}));

import type {
  Logger,
  SubagentRegistryService,
  SentryService,
} from '@ptah-extension/vscode-core';
import type {
  SdkAgentAdapter,
  SessionMetadataStore,
} from '@ptah-extension/agent-sdk';
import {
  ProviderTurnEndError,
  SessionTurnStateRegistry,
  toTurnStateEvent,
} from '@ptah-extension/agent-sdk';
import type { PtahCliRegistry } from '@ptah-extension/cli-agent-runtime';
import type { CodeExecutionMCP } from '@ptah-extension/vscode-lm-tools';
import {
  MESSAGE_TYPES,
  type IAgentAdapter,
  type SessionId,
  type FlatStreamEventUnion,
  type BatchMessagePayload,
  type TurnStateEvent,
  type ChatStartParams,
  type ProviderProfile,
} from '@ptah-extension/shared';
import { freezeTime } from '@ptah-extension/shared/testing';

import {
  ChatStreamBroadcaster,
  type TurnStateObservation,
  type WebviewManager,
} from './chat-stream-broadcaster.service';
import { ChatStreamDeliveryCoordinator } from './chat-stream-delivery-coordinator.service';
import {
  STREAM_BATCH_MAX_EVENTS,
  STREAM_BATCH_MAX_IN_FLIGHT,
} from './stream-batch-buffer';
import { ChatPtahCliService } from '../ptah-cli/chat-ptah-cli.service';
import type { ChatSdkContextService } from '../session/chat-sdk-context.service';

const SESSION_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' as SessionId;
const TAB_ID = 'tab-1';
const OTHER_TAB = 'tab-2';
/** The folder chat:start ran the Ptah CLI session in. */
const START_FOLDER = '/projects/b';

function createMockLogger(): jest.Mocked<
  Pick<Logger, 'info' | 'debug' | 'warn' | 'error'>
> {
  return {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
}

interface Harness {
  broadcaster: ChatStreamBroadcaster;
  webviewManager: jest.Mocked<WebviewManager>;
  sdkAdapter: jest.Mocked<
    Pick<
      IAgentAdapter,
      | 'isSessionActive'
      | 'endSession'
      | 'getSessionToken'
      | 'endSessionIfTokenMatches'
    >
  >;
  logger: jest.Mocked<Pick<Logger, 'info' | 'debug' | 'warn' | 'error'>>;
  sentryService: SentryService;
  ptahCli: jest.Mocked<
    Pick<
      ChatPtahCliService,
      | 'hasSession'
      | 'deleteSession'
      | 'getAgentId'
      | 'getSessionName'
      | 'getWorkspacePath'
      | 'setSdkSessionId'
    >
  >;
  sessionMetadataStore: jest.Mocked<Pick<SessionMetadataStore, 'createChild'>>;
  turnState: SessionTurnStateRegistry;
}

function makeHarness(
  ptahCliOverride?: ChatPtahCliService,
  handoffTurnFlush?: {
    onCallerTurnFlushed(notice: {
      readonly tabId: string;
      readonly sessionId: string;
    }): void;
  } | null,
): Harness {
  const logger = createMockLogger();
  const webviewManager: jest.Mocked<WebviewManager> = {
    sendMessage: jest.fn().mockResolvedValue(undefined),
    broadcastMessage: jest.fn().mockResolvedValue(undefined),
  };
  // Default posture: nothing registered under the id, so the finally block has
  // no record to tear down. Tests that exercise teardown opt in by making
  // `getSessionToken` return a token.
  const sdkAdapter = {
    isSessionActive: jest.fn().mockReturnValue(false),
    endSession: jest.fn().mockResolvedValue(undefined),
    getSessionToken: jest.fn().mockReturnValue(null),
    endSessionIfTokenMatches: jest.fn().mockResolvedValue(true),
  } as jest.Mocked<
    Pick<
      IAgentAdapter,
      | 'isSessionActive'
      | 'endSession'
      | 'getSessionToken'
      | 'endSessionIfTokenMatches'
    >
  >;
  const subagentRegistry = {
    update: jest.fn(),
  } as unknown as SubagentRegistryService;
  const sentryService = {
    captureException: jest.fn(),
  } as unknown as SentryService;
  const sessionMetadataStore = {
    createChild: jest.fn().mockResolvedValue(undefined),
  } as jest.Mocked<Pick<SessionMetadataStore, 'createChild'>>;
  const ptahCli = {
    hasSession: jest.fn().mockReturnValue(false),
    deleteSession: jest.fn(),
    getAgentId: jest.fn().mockReturnValue(undefined),
    getSessionName: jest.fn().mockReturnValue(undefined),
    getWorkspacePath: jest.fn().mockReturnValue(START_FOLDER),
    setSdkSessionId: jest.fn(),
  } as jest.Mocked<
    Pick<
      ChatPtahCliService,
      | 'hasSession'
      | 'deleteSession'
      | 'getAgentId'
      | 'getSessionName'
      | 'getWorkspacePath'
      | 'setSdkSessionId'
    >
  >;

  // The real registry: a pure in-memory reducer, so the turn-state tests
  // observe the same transitions production does.
  const turnState = new SessionTurnStateRegistry();

  const broadcaster = new ChatStreamBroadcaster(
    logger as unknown as Logger,
    webviewManager,
    sdkAdapter as unknown as IAgentAdapter,
    subagentRegistry,
    sentryService,
    sessionMetadataStore as unknown as SessionMetadataStore,
    ptahCliOverride ?? (ptahCli as unknown as ChatPtahCliService),
    turnState,
    null,
    handoffTurnFlush ?? null,
  );

  return {
    broadcaster,
    webviewManager,
    sdkAdapter,
    ptahCli,
    sessionMetadataStore,
    logger,
    sentryService,
    turnState,
  };
}

function makeEvent(eventType: string): FlatStreamEventUnion {
  return {
    eventType,
    sessionId: SESSION_ID,
    messageId: 'msg-1',
  } as unknown as FlatStreamEventUnion;
}

describe('ChatStreamBroadcaster.isStreaming', () => {
  it('uses the interactive conversation name for Ptah CLI child metadata', async () => {
    const h = makeHarness();
    h.ptahCli.hasSession.mockReturnValue(true);
    h.ptahCli.getAgentId.mockReturnValue('configured-agent-id');
    h.ptahCli.getSessionName.mockReturnValue('Review the billing flow');

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    expect(h.sessionMetadataStore.createChild).toHaveBeenCalledWith(
      SESSION_ID,
      START_FOLDER,
      'Review the billing flow',
    );
  });

  it('records the resolved SDK session even when the child metadata write fails (recheck C)', async () => {
    const h = makeHarness();
    h.ptahCli.hasSession.mockReturnValue(true);
    h.ptahCli.getAgentId.mockReturnValue('configured-agent-id');
    h.ptahCli.getSessionName.mockReturnValue('Review the billing flow');
    h.sessionMetadataStore.createChild.mockRejectedValueOnce(
      new Error('disk full'),
    );

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    expect(h.sessionMetadataStore.createChild).toHaveBeenCalled();
    expect(h.ptahCli.setSdkSessionId).toHaveBeenCalledWith(TAB_ID, SESSION_ID);
    expect(h.ptahCli.setSdkSessionId).toHaveBeenCalledWith(
      'configured-agent-id',
      SESSION_ID,
    );
  });

  it('does not save child metadata when the start folder is unknown', async () => {
    const h = makeHarness();
    h.ptahCli.hasSession.mockReturnValue(true);
    h.ptahCli.getSessionName.mockReturnValue('Review the billing flow');
    h.ptahCli.getWorkspacePath.mockReturnValue(undefined);

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    expect(h.sessionMetadataStore.createChild).not.toHaveBeenCalled();
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('folder unknown'),
      expect.objectContaining({ tabId: TAB_ID, sessionId: SESSION_ID }),
    );
  });

  it('keeps one fallback name when start and child creation cross local midnight', async () => {
    const clock = freezeTime(new Date(2026, 8, 15, 23, 59, 59, 500));
    try {
      const fallbackName = `Session ${new Date().toLocaleDateString()}`;
      const profile: ProviderProfile = {
        providerId: 'z-ai',
        authEnv: {},
        model: 'claude-sonnet-4-20250514',
        baseUrl: 'https://example.test',
        cliJsPath: '/tmp/cli.js',
      };
      const startedStream: AsyncIterable<unknown> = {
        [Symbol.asyncIterator]: () => ({
          next: () => Promise.resolve({ done: true, value: undefined }),
        }),
      };
      const startChatSession = jest.fn().mockResolvedValue(startedStream);
      const ptahCli = new ChatPtahCliService(
        createMockLogger() as unknown as Logger,
        {
          ensureRegisteredForSubagents: jest
            .fn()
            .mockResolvedValue({ registered: true }),
        } as unknown as CodeExecutionMCP,
        {
          getProfile: jest.fn().mockResolvedValue(profile),
          releaseProfile: jest.fn().mockResolvedValue(undefined),
          listAgents: jest.fn().mockResolvedValue([]),
        } as unknown as PtahCliRegistry,
        { startChatSession } as unknown as SdkAgentAdapter,
        {
          isMcpServerRunning: jest.fn().mockReturnValue(false),
          resolveEnhancedPromptsContent: jest.fn().mockResolvedValue(undefined),
        } as unknown as ChatSdkContextService,
      );
      const params = {
        prompt: 'hi',
        tabId: TAB_ID,
        workspacePath: START_FOLDER,
        ptahCliId: 'configured-agent-id',
      } as ChatStartParams;

      await ptahCli.handleStart(params);
      expect(startChatSession).toHaveBeenCalledWith(
        expect.objectContaining({
          name: undefined,
          sessionName: fallbackName,
        }),
      );

      clock.advanceBy(1_000);
      expect(`Session ${new Date().toLocaleDateString()}`).not.toBe(
        fallbackName,
      );

      const h = makeHarness(ptahCli);
      async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
        yield makeEvent('message_start');
      }
      await h.broadcaster.streamEventsToWebview(
        TAB_ID as SessionId,
        stream(),
        TAB_ID,
      );

      expect(h.sessionMetadataStore.createChild).toHaveBeenCalledWith(
        SESSION_ID,
        START_FOLDER,
        fallbackName,
      );
    } finally {
      clock.restore();
    }
  });

  it('does not invent or overwrite child metadata when the stored name is unavailable', async () => {
    const h = makeHarness();
    h.ptahCli.hasSession.mockReturnValue(true);
    h.ptahCli.getSessionName.mockReturnValue(undefined);

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    expect(h.sessionMetadataStore.createChild).not.toHaveBeenCalled();
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('name unavailable'),
      expect.objectContaining({ tabId: TAB_ID, sessionId: SESSION_ID }),
    );
  });

  it('marks the session streaming WHILE the loop runs and clears it after NORMAL completion', async () => {
    const h = makeHarness();
    let observedMidStream = false;

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      observedMidStream = h.broadcaster.isStreaming(SESSION_ID as string);
      yield makeEvent('message_complete');
    }

    expect(h.broadcaster.isStreaming(SESSION_ID as string)).toBe(false);
    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    expect(observedMidStream).toBe(true);
    expect(h.broadcaster.isStreaming(SESSION_ID as string)).toBe(false);
  });

  it('clears the session after the stream throws a generic ERROR', async () => {
    const h = makeHarness();

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
      throw new Error('stream exploded');
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    expect(h.broadcaster.isStreaming(SESSION_ID as string)).toBe(false);
  });

  it('clears the session after a USER ABORT (abort-tagged error)', async () => {
    const h = makeHarness();

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
      throw new Error('Request aborted by user');
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    expect(h.broadcaster.isStreaming(SESSION_ID as string)).toBe(false);
  });

  it('returns false for an unknown session', () => {
    const h = makeHarness();
    expect(h.broadcaster.isStreaming('never-streamed')).toBe(false);
  });
});

describe('ChatStreamBroadcaster.streamEventsToWebview — session teardown', () => {
  // Regression: cleanup used to be gated on `streamExitedNormally`, so a stream
  // that threw MID-FLIGHT (provider drop, transport close) left the registry
  // record alive with no consumer attached. `isSessionActive` — which only
  // proves registry presence — then reported that corpse as active, so the next
  // `chat:continue` skipped auto-resume and queued the user's message against a
  // dead query: the turn hung forever with no events, no error, and no watchdog.
  //
  // These cases yield one event before failing, so `eventCount > 0` and the
  // `isCorruptedResume` branch (eventCount === 0) cannot be what ends the
  // session — the assertion is non-vacuously about the finally block.
  //
  // Teardown now goes through `endSessionIfTokenMatches`, not a presence check:
  // the loop tears down the record it STREAMED, identified by the token read at
  // loop start, so a newer record registered under the same id survives.
  it('ends the session after a mid-stream ERROR, not just a clean exit', async () => {
    const h = makeHarness();
    h.sdkAdapter.getSessionToken.mockReturnValue('T1');

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
      throw new Error('stream exploded');
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    expect(h.sdkAdapter.endSessionIfTokenMatches).toHaveBeenCalledTimes(1);
    expect(h.sdkAdapter.endSessionIfTokenMatches).toHaveBeenCalledWith(
      SESSION_ID,
      'T1',
      'provider-error',
    );
    expect(h.webviewManager.broadcastMessage).toHaveBeenCalledWith(
      MESSAGE_TYPES.CHAT_SESSION_ENDED,
      { tabId: TAB_ID, sessionId: SESSION_ID },
    );
  });

  it('ends the session after a USER ABORT', async () => {
    const h = makeHarness();
    h.sdkAdapter.getSessionToken.mockReturnValue('T1');

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
      throw new Error('Request aborted by user');
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);
    expect(h.webviewManager.broadcastMessage).toHaveBeenCalledWith(
      MESSAGE_TYPES.CHAT_SESSION_ENDED,
      { tabId: TAB_ID, sessionId: SESSION_ID },
    );

    expect(h.sdkAdapter.endSessionIfTokenMatches).toHaveBeenCalledWith(
      SESSION_ID,
      'T1',
      'internal-abort',
    );
  });

  it('classifies a watchdog timeout separately from a generic user abort', async () => {
    for (const [message, cause] of [
      [
        'No stream activity from the provider in time. Stopped for recovery; retry the turn.',
        'no-activity-timeout',
      ],
      ['Operation aborted', 'internal-abort'],
    ] as const) {
      const h = makeHarness();
      h.sdkAdapter.getSessionToken.mockReturnValue('T1');
      async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
        yield makeEvent('message_start');
        throw new Error(message);
      }
      await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);
      expect(h.sdkAdapter.endSessionIfTokenMatches).toHaveBeenCalledWith(
        SESSION_ID,
        'T1',
        cause,
      );
    }
  });

  it('broadcasts the real SDK id on fresh-session end', async () => {
    const h = makeHarness();
    h.sdkAdapter.getSessionToken.mockReturnValue('T1');
    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield { ...makeEvent('message_start'), sessionId: SESSION_ID };
    }
    await h.broadcaster.streamEventsToWebview(
      TAB_ID as SessionId,
      stream(),
      TAB_ID,
    );
    expect(h.webviewManager.broadcastMessage).toHaveBeenCalledWith(
      MESSAGE_TYPES.CHAT_SESSION_ENDED,
      { tabId: TAB_ID, sessionId: SESSION_ID },
    );
  });

  it('logs a failed session-end broadcast without rejecting the completed stream', async () => {
    const h = makeHarness();
    const failure = new Error('webview gone');
    h.sdkAdapter.getSessionToken.mockReturnValue('T1');
    h.webviewManager.broadcastMessage.mockImplementation((type) =>
      type === MESSAGE_TYPES.CHAT_SESSION_ENDED
        ? Promise.reject(failure)
        : Promise.resolve(),
    );
    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
    }
    await expect(
      h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID),
    ).resolves.toBeUndefined();
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Failed to broadcast session end'),
      failure,
    );
  });

  it('still ends the session after a clean stream exit', async () => {
    const h = makeHarness();
    h.sdkAdapter.getSessionToken.mockReturnValue('T1');

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_complete');
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    expect(h.sdkAdapter.endSessionIfTokenMatches).toHaveBeenCalledWith(
      SESSION_ID,
      'T1',
      'stream-exit',
    );
  });

  it('does not end a session that is no longer registered', async () => {
    const h = makeHarness();
    h.sdkAdapter.getSessionToken.mockReturnValue(null);

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
      throw new Error('stream exploded');
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    expect(h.sdkAdapter.endSessionIfTokenMatches).not.toHaveBeenCalled();
    expect(h.sdkAdapter.endSession).not.toHaveBeenCalled();
  });

  it('swallows an endSession failure so the fire-and-forget loop cannot reject', async () => {
    const h = makeHarness();
    h.sdkAdapter.getSessionToken.mockReturnValue('T1');
    h.sdkAdapter.endSessionIfTokenMatches.mockImplementation(() =>
      Promise.reject(new Error('teardown blew up')),
    );

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_complete');
    }

    await expect(
      h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID),
    ).resolves.toBeUndefined();
  });

  // The bug this whole primitive exists for. `chat:continue` resumes an idle
  // session and starts this loop; a follow-up `/slash` command then ends that
  // record and registers a NEW one under the SAME id, spending ~2s on harness
  // preflight before the fresh query starts. The old loop sees the end as a
  // thrown abort and lands in `finally` in that window. A presence check by id
  // says "active" — the new record IS — so the old loop used to abort the new
  // record's controller and the slash command died with "Operation aborted".
  it('does NOT end the session when a newer record owns the id before the stream throws (slash follow-up race)', async () => {
    const h = makeHarness();
    // Two reads, two records: `T1` is what this loop streamed, `T2` is the
    // replacement registered under the same id. A token is minted per
    // registration, so two registrations never share one.
    h.sdkAdapter.getSessionToken
      .mockReturnValueOnce('T1')
      .mockReturnValue('T2');
    h.sdkAdapter.endSessionIfTokenMatches.mockResolvedValue(false);

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
      throw new Error('Request aborted by user');
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    expect(h.sdkAdapter.endSessionIfTokenMatches).toHaveBeenCalledWith(
      SESSION_ID,
      'T1',
      'internal-abort',
    );
    expect(h.sdkAdapter.endSession).not.toHaveBeenCalled();
    expect(
      h.logger.info.mock.calls.some(([message]) =>
        String(message).includes('record was replaced before stream exit'),
      ),
    ).toBe(true);
  });
});

/**
 * Every payload of `type` the broadcaster delivered, with BATCH envelopes
 * expanded back into their members.
 *
 * Chunks are coalesced (TASK_2026_323 B7), so reading `broadcastMessage` calls
 * directly finds zero `chat:chunk` entries and every assertion over them passes
 * VACUOUSLY. Unwrapping here is what keeps these tests about the payloads the
 * frontend actually receives — the router expands batches the same way.
 */
function broadcastsFor(
  h: Harness,
  type: string,
): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const [sentType, payload] of (
    h.webviewManager.broadcastMessage as jest.Mock
  ).mock.calls) {
    if (sentType === MESSAGE_TYPES.BATCH) {
      for (const inner of (payload as BatchMessagePayload).events) {
        if (inner.type === type) {
          out.push(inner.payload as Record<string, unknown>);
        }
      }
      continue;
    }
    if (sentType === type) out.push(payload as Record<string, unknown>);
  }
  return out;
}

describe('ChatStreamBroadcaster zero-event failures', () => {
  // eslint-disable-next-line require-yield -- the stream fails before its first event
  async function* failingStream(
    message: string,
  ): AsyncGenerator<FlatStreamEventUnion> {
    throw new Error(message);
  }

  it.each([
    ['provider-no-response', SESSION_ID],
    ['provider-input-closed', 'tab-resume'],
  ] as const)(
    'preserves %s through one token-owned zero-event teardown',
    async (cause, tabId) => {
      const h = makeHarness();
      h.sdkAdapter.getSessionToken.mockReturnValue('typed-token');
      const failure = new ProviderTurnEndError(cause);
      const stream: AsyncIterable<FlatStreamEventUnion> = {
        [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(failure) }),
      };

      await h.broadcaster.streamEventsToWebview(SESSION_ID, stream, tabId);

      expect(h.sdkAdapter.endSession).not.toHaveBeenCalled();
      expect(h.sdkAdapter.endSessionIfTokenMatches).toHaveBeenCalledTimes(1);
      expect(h.sdkAdapter.endSessionIfTokenMatches).toHaveBeenCalledWith(
        SESSION_ID,
        'typed-token',
        cause,
      );
      expect(broadcastsFor(h, 'chat:error')).toEqual([
        expect.objectContaining({ error: failure.message }),
      ]);
      expect(broadcastsFor(h, MESSAGE_TYPES.CHAT_SESSION_ENDED)).toHaveLength(
        1,
      );
    },
  );

  it('redacts a partial preference echo before logging or broadcasting a failed start', async () => {
    const h = makeHarness();
    const echo = '01234567890123456789';
    await h.broadcaster.streamEventsToWebview(
      SESSION_ID,
      failingStream('Invalid ' + echo),
      SESSION_ID,
      undefined,
      'before ' + echo + ' after',
    );
    expect(broadcastsFor(h, 'chat:error')).toEqual([
      expect.objectContaining({
        error:
          'The session could not start: The provider rejected the session instructions.',
      }),
    ]);
    expect(
      JSON.stringify(
        [
          h.logger.error.mock.calls,
          h.logger.warn.mock.calls,
          jest.mocked(h.sentryService.captureException).mock.calls,
        ],
        (_key, item) => (item instanceof Error ? item.message : item),
      ),
    ).not.toContain(echo);
  });

  it('reports a failed start with the original error', async () => {
    const h = makeHarness();

    await h.broadcaster.streamEventsToWebview(
      SESSION_ID,
      failingStream('spawn ENOTDIR'),
      SESSION_ID,
    );

    expect(broadcastsFor(h, 'chat:error')).toEqual([
      {
        tabId: SESSION_ID,
        sessionId: SESSION_ID,
        error: 'The session could not start: spawn ENOTDIR',
      },
    ]);
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('failed to start (0 events)'),
    );
    expect(h.sdkAdapter.endSession).toHaveBeenCalledWith(
      SESSION_ID,
      'provider-error',
    );
  });

  it('keeps the resume message for a different session id', async () => {
    const h = makeHarness();

    await h.broadcaster.streamEventsToWebview(
      SESSION_ID,
      failingStream('resume failed'),
      TAB_ID,
    );

    expect(broadcastsFor(h, 'chat:error')).toEqual([
      {
        tabId: TAB_ID,
        sessionId: SESSION_ID,
        error:
          'Session could not be resumed. The conversation data may be corrupted. Please start a new session.',
      },
    ]);
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('failed during resume (0 events)'),
    );
  });

  it('does not emit CHAT_ERROR for a zero-event user abort', async () => {
    const h = makeHarness();

    await h.broadcaster.streamEventsToWebview(
      SESSION_ID,
      failingStream('Request aborted by user'),
      SESSION_ID,
    );

    expect(broadcastsFor(h, 'chat:error')).toEqual([]);
  });
});

/** Ordered list of the message types the transport saw, batches expanded. */
function deliveredTypes(h: Harness): string[] {
  const out: string[] = [];
  for (const [sentType, payload] of (
    h.webviewManager.broadcastMessage as jest.Mock
  ).mock.calls) {
    if (sentType === MESSAGE_TYPES.BATCH) {
      for (const inner of (payload as BatchMessagePayload).events) {
        out.push(inner.type);
      }
      continue;
    }
    out.push(sentType as string);
  }
  return out;
}

describe('ChatStreamBroadcaster.streamEventsToWebview — turn boundaries', () => {
  function messageEvent(
    eventType: 'message_start' | 'message_complete',
    parentToolUseId?: string,
  ): FlatStreamEventUnion {
    const base = {
      id: `${eventType}-${parentToolUseId ?? 'root'}`,
      timestamp: 1,
      sessionId: SESSION_ID,
      messageId: parentToolUseId ? 'subagent-message' : 'root-message',
      parentToolUseId,
    };
    return eventType === 'message_start'
      ? { ...base, eventType, role: 'assistant' }
      : { ...base, eventType };
  }

  it('keeps the parent completion closed when a subagent starts and completes later', async () => {
    const h = makeHarness();

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield messageEvent('message_start');
      yield messageEvent('message_complete');
      yield messageEvent('message_start', 'task-1');
      yield messageEvent('message_complete', 'task-1');
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    expect(broadcastsFor(h, MESSAGE_TYPES.CHAT_CHUNK)).toHaveLength(4);
    expect(broadcastsFor(h, MESSAGE_TYPES.CHAT_COMPLETE)).toHaveLength(1);
    expect(deliveredTypes(h)).toEqual([
      MESSAGE_TYPES.CHAT_CHUNK,
      MESSAGE_TYPES.CHAT_CHUNK,
      MESSAGE_TYPES.CHAT_COMPLETE,
      MESSAGE_TYPES.CHAT_CHUNK,
      MESSAGE_TYPES.CHAT_CHUNK,
    ]);
  });

  it('waits for the parent when a subagent completes first', async () => {
    const h = makeHarness();

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield messageEvent('message_start');
      yield messageEvent('message_start', 'task-1');
      yield messageEvent('message_complete', 'task-1');
      yield messageEvent('message_complete');
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    expect(broadcastsFor(h, MESSAGE_TYPES.CHAT_CHUNK)).toHaveLength(4);
    expect(broadcastsFor(h, MESSAGE_TYPES.CHAT_COMPLETE)).toHaveLength(1);
    expect(deliveredTypes(h)).toEqual([
      MESSAGE_TYPES.CHAT_CHUNK,
      MESSAGE_TYPES.CHAT_CHUNK,
      MESSAGE_TYPES.CHAT_CHUNK,
      MESSAGE_TYPES.CHAT_CHUNK,
      MESSAGE_TYPES.CHAT_COMPLETE,
    ]);
  });

  it('reopens the gate for each root message start', async () => {
    const h = makeHarness();

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield messageEvent('message_start');
      yield messageEvent('message_complete');
      yield messageEvent('message_start');
      yield messageEvent('message_complete');
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    expect(broadcastsFor(h, MESSAGE_TYPES.CHAT_COMPLETE)).toHaveLength(2);
  });

  it('keeps the end-of-stream completion when no root message completes', async () => {
    const h = makeHarness();

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield messageEvent('message_start', 'task-1');
      yield messageEvent('message_complete', 'task-1');
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    expect(broadcastsFor(h, MESSAGE_TYPES.CHAT_CHUNK)).toHaveLength(2);
    expect(broadcastsFor(h, MESSAGE_TYPES.CHAT_COMPLETE)).toHaveLength(1);
    expect(deliveredTypes(h).at(-1)).toBe(MESSAGE_TYPES.CHAT_COMPLETE);
  });
});

describe('ChatStreamBroadcaster.streamEventsToWebview — surfaceMode', () => {
  it('threads surfaceMode:true into CHAT_CHUNK and CHAT_COMPLETE payloads', async () => {
    const h = makeHarness();

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
      yield makeEvent('message_complete');
    }

    await h.broadcaster.streamEventsToWebview(
      SESSION_ID,
      stream(),
      TAB_ID,
      true,
    );

    const chunks = broadcastsFor(h, 'chat:chunk');
    const completes = broadcastsFor(h, 'chat:complete');
    // Non-vacuity guard: without it, coalescing the chunks away would make
    // every assertion below pass by iterating nothing.
    expect(chunks).toHaveLength(2);
    expect(completes).toHaveLength(1);
    for (const chunk of chunks) {
      expect(chunk['surfaceMode']).toBe(true);
    }
    for (const complete of completes) {
      expect(complete['surfaceMode']).toBe(true);
    }
  });

  it('omits surfaceMode when the flag is not passed', async () => {
    const h = makeHarness();

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_complete');
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    const chunks = broadcastsFor(h, 'chat:chunk');
    const completes = broadcastsFor(h, 'chat:complete');
    expect(chunks).toHaveLength(1);
    expect(completes).toHaveLength(1);
    for (const chunk of chunks) {
      expect(chunk).not.toHaveProperty('surfaceMode');
    }
    for (const complete of completes) {
      expect(complete).not.toHaveProperty('surfaceMode');
    }
  });

  it('threads surfaceMode:true into the CHAT_ERROR payload', async () => {
    const h = makeHarness();

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
      throw new Error('stream exploded');
    }

    await h.broadcaster.streamEventsToWebview(
      SESSION_ID,
      stream(),
      TAB_ID,
      true,
    );

    const errors = broadcastsFor(h, 'chat:error');
    expect(errors.length).toBeGreaterThan(0);
    for (const err of errors) {
      expect(err['surfaceMode']).toBe(true);
    }
  });
});

describe('ChatStreamBroadcaster.streamEventsToWebview — chunk coalescing (B7)', () => {
  function makeIndexedEvent(i: number): FlatStreamEventUnion {
    return {
      eventType: 'text_delta',
      sessionId: SESSION_ID,
      messageId: `msg-${i}`,
    } as unknown as FlatStreamEventUnion;
  }

  it('costs ceil(200/64) sends for a 200-event burst, not 200', async () => {
    const h = makeHarness();

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      for (let i = 0; i < 200; i++) yield makeIndexedEvent(i);
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    // An async generator yields on the microtask queue, so all 200 events are
    // buffered before the 16 ms window can ever fire: every send here is a
    // size-cap flush plus the final drain on loop exit.
    const batches = (
      h.webviewManager.broadcastMessage as jest.Mock
    ).mock.calls.filter(([type]) => type === MESSAGE_TYPES.BATCH);
    expect(batches.length).toBeLessThanOrEqual(Math.ceil(200 / 64));
    expect(broadcastsFor(h, 'chat:chunk')).toHaveLength(200);
  });

  it('preserves event order through coalescing', async () => {
    const h = makeHarness();

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      for (let i = 0; i < 200; i++) yield makeIndexedEvent(i);
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    const ids = broadcastsFor(h, 'chat:chunk').map(
      (payload) => (payload['event'] as { messageId: string }).messageId,
    );
    expect(ids).toEqual(Array.from({ length: 200 }, (_, i) => `msg-${i}`));
  });

  it('flushes buffered chunks BEFORE chat:complete so a turn cannot close early', async () => {
    const h = makeHarness();

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeIndexedEvent(0);
      yield makeIndexedEvent(1);
      yield makeEvent('message_complete');
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    const types = deliveredTypes(h);
    const lastChunk = types.lastIndexOf('chat:chunk');
    const complete = types.indexOf('chat:complete');
    expect(complete).toBeGreaterThan(-1);
    expect(lastChunk).toBeLessThan(complete);
  });

  it('flushes buffered chunks BEFORE chat:error so partial output is not lost', async () => {
    const h = makeHarness();

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeIndexedEvent(0);
      yield makeIndexedEvent(1);
      throw new Error('stream exploded');
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    const types = deliveredTypes(h);
    // Both buffered chunks, then the forced-idle turn_state (TASK_2026_360),
    // all ahead of chat:error.
    expect(
      broadcastsFor(h, 'chat:chunk').map(
        (p) => (p['event'] as FlatStreamEventUnion).eventType,
      ),
    ).toEqual(['text_delta', 'text_delta', 'turn_state']);
    expect(types.lastIndexOf('chat:chunk')).toBeLessThan(
      types.indexOf('chat:error'),
    );
  });

  it('delivers a single chunk BARE, exactly as before batching', async () => {
    const h = makeHarness();

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeIndexedEvent(0);
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    const calls = (h.webviewManager.broadcastMessage as jest.Mock).mock.calls;
    expect(calls.some(([type]) => type === MESSAGE_TYPES.BATCH)).toBe(false);
    expect(calls.some(([type]) => type === 'chat:chunk')).toBe(true);
  });

  it('does not await transport below the cap, so ordinary bursts drain without stalling', async () => {
    const h = makeHarness();
    let resolveTransport: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      resolveTransport = resolve;
    });
    // Every send parks until released. If the loop awaited chunk delivery, it
    // could not reach the end of the stream at all.
    h.webviewManager.broadcastMessage.mockImplementation(() => gate);

    let drained = 0;
    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      for (let i = 0; i < 100; i++) {
        drained++;
        yield makeIndexedEvent(i);
      }
    }

    const running = h.broadcaster.streamEventsToWebview(
      SESSION_ID,
      stream(),
      TAB_ID,
    );
    // Let the microtask queue run to exhaustion with the transport still stuck.
    await Promise.resolve();
    await new Promise((resolve) => setImmediate(resolve));

    expect(drained).toBe(100);

    resolveTransport?.();
    await running;
  });

  it('pauses the SDK drain at the transport cap and resumes when sends settle', async () => {
    const h = makeHarness();
    let releaseTransport: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      releaseTransport = resolve;
    });
    h.webviewManager.broadcastMessage.mockImplementation(() => gate);

    const total = STREAM_BATCH_MAX_EVENTS * STREAM_BATCH_MAX_IN_FLIGHT + 1;
    let drained = 0;
    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      for (let i = 0; i < total; i++) {
        drained++;
        yield makeIndexedEvent(i);
      }
    }

    const running = h.broadcaster.streamEventsToWebview(
      SESSION_ID,
      stream(),
      TAB_ID,
    );
    await new Promise((resolve) => setImmediate(resolve));

    expect(drained).toBe(STREAM_BATCH_MAX_EVENTS * STREAM_BATCH_MAX_IN_FLIGHT);

    releaseTransport?.();
    await running;
    expect(drained).toBe(total);
  });

  it('calls transport in event order even when its second batch settles first', async () => {
    const h = makeHarness();
    const batchResolvers: Array<() => void> = [];
    const resolutionOrder: number[] = [];
    h.webviewManager.broadcastMessage.mockImplementation((type) => {
      if (type !== MESSAGE_TYPES.BATCH) return Promise.resolve();
      const index = batchResolvers.length;
      return new Promise<void>((resolve) => {
        batchResolvers.push(() => {
          resolutionOrder.push(index);
          resolve();
        });
      });
    });

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      for (let i = 0; i < STREAM_BATCH_MAX_EVENTS * 2; i++) {
        yield makeIndexedEvent(i);
      }
    }

    const running = h.broadcaster.streamEventsToWebview(
      SESSION_ID,
      stream(),
      TAB_ID,
    );
    await new Promise((resolve) => setImmediate(resolve));

    const batches = (
      h.webviewManager.broadcastMessage as jest.Mock
    ).mock.calls.filter(([type]) => type === MESSAGE_TYPES.BATCH);
    expect(batches).toHaveLength(2);
    expect(
      (batches[0][1] as BatchMessagePayload).events.map(
        ({ payload }) =>
          (payload as { event: FlatStreamEventUnion }).event.messageId,
      ),
    ).toEqual(
      Array.from({ length: STREAM_BATCH_MAX_EVENTS }, (_, i) => `msg-${i}`),
    );
    expect(
      (batches[1][1] as BatchMessagePayload).events.map(
        ({ payload }) =>
          (payload as { event: FlatStreamEventUnion }).event.messageId,
      ),
    ).toEqual(
      Array.from(
        { length: STREAM_BATCH_MAX_EVENTS },
        (_, i) => `msg-${i + STREAM_BATCH_MAX_EVENTS}`,
      ),
    );

    // The buffer owns call order only. A transport may acknowledge those calls
    // in another order without making later batches wait on earlier promises.
    batchResolvers[1]();
    await Promise.resolve();
    expect(resolutionOrder).toEqual([1]);
    batchResolvers[0]();
    await running;
    expect(resolutionOrder).toEqual([1, 0]);
  });
});

/** The `turn_state` chunk payloads the transport saw, in delivery order. */
function turnStateChunks(h: Harness): TurnStateEvent[] {
  return broadcastsFor(h, 'chat:chunk')
    .map((p) => p['event'] as FlatStreamEventUnion)
    .filter((e): e is TurnStateEvent => e.eventType === 'turn_state');
}

describe('ChatStreamBroadcaster.streamEventsToWebview - turn state (TASK_2026_360)', () => {
  it('preserves a reported failed terminal after its notice without a second error', async () => {
    const h = makeHarness();
    const failure = new Error('Codex chat turn: runtime-failed');
    Object.defineProperty(failure, 'webviewReported', { value: true });
    h.turnState.recordFailure(SESSION_ID, {
      error: 'unknown',
      terminalReason: null,
    });
    const failed = h.turnState.settleTurn(SESSION_ID);

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
      yield makeEvent('message_start');
      yield makeEvent('text_delta');
      yield {
        ...toTurnStateEvent(SESSION_ID, failed),
        consumedClientMessageId: 'client-1',
      };
      throw failure;
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    const states = turnStateChunks(h);
    expect(states).toEqual([
      expect.objectContaining({
        sessionId: SESSION_ID,
        phase: 'failed',
        consumedClientMessageId: 'client-1',
      }),
    ]);
    const chunks = broadcastsFor(h, 'chat:chunk');
    expect(chunks).toHaveLength(4);
    expect(
      chunks.map((chunk) => (chunk['event'] as FlatStreamEventUnion).eventType),
    ).toEqual(['message_start', 'message_start', 'text_delta', 'turn_state']);
    expect(chunks[3]).toMatchObject({ tabId: TAB_ID, sessionId: SESSION_ID });
    expect(broadcastsFor(h, 'chat:error')).toHaveLength(0);
    expect(broadcastsFor(h, 'chat:complete')).toHaveLength(0);
    expect(h.sdkAdapter.endSession).not.toHaveBeenCalled();
  });

  it('flushes and forces idle for a webview-reported failure without another error card', async () => {
    const h = makeHarness();
    h.turnState.markGenerating(SESSION_ID);
    const failure = new Error('Codex chat turn: runtime-failed');
    Object.defineProperty(failure, 'webviewReported', { value: true });

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
      yield makeEvent('text_delta');
      throw failure;
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    expect(turnStateChunks(h).at(-1)).toMatchObject({
      phase: 'idle',
      terminalReason: null,
    });
    expect(broadcastsFor(h, 'chat:chunk')).toHaveLength(3);
    expect(broadcastsFor(h, 'chat:error')).toHaveLength(0);
    expect(h.logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Error streaming flat events'),
      failure,
    );
    expect(h.sentryService.captureException).toHaveBeenCalledWith(failure, {
      errorSource: 'ChatRpcHandlers.streamExecutionNodesToWebview',
    });
  });
  it('pushes an idle turn_state AFTER the chunks and BEFORE chat:error when the stream throws', async () => {
    const h = makeHarness();
    h.turnState.markGenerating(SESSION_ID);

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
      yield makeEvent('text_delta');
      throw new Error('stream exploded');
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    const chunks = broadcastsFor(h, 'chat:chunk');
    expect(chunks).toHaveLength(3);
    const last = chunks[2]['event'] as TurnStateEvent;
    expect(last.eventType).toBe('turn_state');
    expect(last).toMatchObject({
      phase: 'idle',
      terminalReason: null,
      sessionId: SESSION_ID,
    });
    expect(chunks[2]['tabId']).toBe(TAB_ID);
    expect(chunks[2]['sessionId']).toBe(SESSION_ID);

    const types = deliveredTypes(h);
    expect(types.lastIndexOf('chat:chunk')).toBeLessThan(
      types.indexOf('chat:error'),
    );
  });

  it('tags the forced idle with aborted_streaming on a USER ABORT and sends no chat:error', async () => {
    const h = makeHarness();
    h.turnState.markGenerating(SESSION_ID);

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
      throw new Error('Request aborted by user');
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    const states = turnStateChunks(h);
    expect(states).toHaveLength(1);
    expect(states[0]).toMatchObject({
      phase: 'idle',
      terminalReason: 'aborted_streaming',
    });
    expect(broadcastsFor(h, 'chat:error')).toHaveLength(0);
  });

  it('forces idle in finally when the loop exits normally mid-turn', async () => {
    const h = makeHarness();
    h.turnState.markGenerating(SESSION_ID);

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    const states = turnStateChunks(h);
    expect(states).toHaveLength(1);
    expect(states[0].phase).toBe('idle');
    const types = deliveredTypes(h);
    expect(types.lastIndexOf('chat:chunk')).toBeGreaterThan(
      types.indexOf('chat:complete'),
    );
  });

  it('adds no turn_state of its own when the turn already settled, and passes the stream one through in order', async () => {
    const h = makeHarness();
    h.turnState.markGenerating(SESSION_ID);
    const settled = h.turnState.settleTurn(SESSION_ID);

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
      yield makeEvent('message_complete');
      yield {
        ...makeEvent('turn_state'),
        ...settled,
      } as unknown as FlatStreamEventUnion;
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    const events = broadcastsFor(h, 'chat:chunk').map(
      (p) => (p['event'] as FlatStreamEventUnion).eventType,
    );
    expect(events).toEqual(['message_start', 'message_complete', 'turn_state']);
  });

  it('clears the registry entry when the loop exits', async () => {
    const h = makeHarness();
    h.turnState.markGenerating(SESSION_ID);
    h.turnState.settleTurn(SESSION_ID);

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    expect(h.turnState.get(SESSION_ID)).toBeUndefined();
  });

  it('keeps the registry entry when a newer record owns the id (slash follow-up race)', async () => {
    const h = makeHarness();
    // `T1` is the record this loop streamed; `T2` is the replacement that now
    // owns the id and is about to publish turn state of its own.
    h.sdkAdapter.getSessionToken
      .mockReturnValueOnce('T1')
      .mockReturnValue('T2');
    h.sdkAdapter.endSessionIfTokenMatches.mockResolvedValue(false);
    h.turnState.markGenerating(SESSION_ID);
    h.turnState.settleTurn(SESSION_ID);

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    expect(h.turnState.get(SESSION_ID)?.phase).toBe('idle');
  });

  // TASK_2026_374. `endSessionIfTokenMatches` returns false for TWO different
  // situations and the guard read both as "replaced": a newer record owns the
  // id (above), or NOTHING is registered — which is exactly what a user abort
  // produces, since `chat:abort` already ended the record. Both
  // `turnState.clear` calls were skipped, so the `TurnRecord` survived for the
  // life of the process, one per abort, and `session:status` kept answering
  // with a `turnState` for a session that had ended.
  it('clears the registry entry after a user abort, where nothing is registered under the id any more', async () => {
    const h = makeHarness();
    // The record existed at loop start and is gone by the time the finally
    // block runs — `chat:abort` tore it down.
    h.sdkAdapter.getSessionToken
      .mockReturnValueOnce('T1')
      .mockReturnValue(null);
    h.sdkAdapter.endSessionIfTokenMatches.mockResolvedValue(false);
    h.turnState.markGenerating(SESSION_ID);

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
      throw new Error('Request aborted by user');
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    // Non-vacuity: the abort path itself commits a `forceIdle` state, so a
    // record definitely existed when the guard was evaluated.
    expect(turnStateChunks(h).at(-1)?.phase).toBe('idle');
    expect(h.turnState.get(SESSION_ID)).toBeUndefined();
  });

  // The floor is what makes the clear above safe. Dropping the record must not
  // restart the counter under an id the tab is still holding a revision for
  // (TASK_2026_371 D1 / review F1) — the coupling that made 374 unfixable on
  // its own.
  it('leaves the aborted session above the revision its last turn ended on', async () => {
    const h = makeHarness();
    h.sdkAdapter.getSessionToken
      .mockReturnValueOnce('T1')
      .mockReturnValue(null);
    h.sdkAdapter.endSessionIfTokenMatches.mockResolvedValue(false);
    h.turnState.markGenerating(SESSION_ID);

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
      throw new Error('Request aborted by user');
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    const lastRevision = turnStateChunks(h).at(-1)?.revision ?? 0;
    expect(h.turnState.markGenerating(SESSION_ID)?.revision).toBeGreaterThan(
      lastRevision,
    );
  });

  // TASK_2026_371 D1. The clean loop exit above CLEARS the registry record,
  // and `chat:continue` → `autoResumeIfInactive` starts the next query under
  // the SAME session id. The webview compares revisions per session and only
  // tolerates a restarted counter when the session id CHANGED, so a second
  // loop that began at 1 had both its `generating` and its terminal `idle`
  // dropped before any side effect: the tab kept its spinner and Stop button
  // while the backend was idle.
  it('starts the next loop for the same session above the revision the previous one ended on', async () => {
    const h = makeHarness();

    h.turnState.markGenerating(SESSION_ID);
    async function* firstLoop(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
    }
    await h.broadcaster.streamEventsToWebview(SESSION_ID, firstLoop(), TAB_ID);

    const firstStates = turnStateChunks(h);
    expect(firstStates).toHaveLength(1);
    const lastOfFirstLoop = firstStates[0].revision;
    // Non-vacuity: the record really is gone, so the next query re-creates it.
    expect(h.turnState.get(SESSION_ID)).toBeUndefined();

    (h.webviewManager.broadcastMessage as jest.Mock).mockClear();

    // The resumed query: same session id, fresh SDK query.
    const resumed = h.turnState.markGenerating(SESSION_ID);
    expect(resumed?.revision).toBeGreaterThan(lastOfFirstLoop);

    async function* secondLoop(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
    }
    await h.broadcaster.streamEventsToWebview(SESSION_ID, secondLoop(), TAB_ID);

    const secondStates = turnStateChunks(h);
    expect(secondStates).toHaveLength(1);
    expect(secondStates[0].revision).toBeGreaterThan(resumed?.revision ?? 0);
  });

  it('keys the turn state under the event session id, not the tabId it was started with', async () => {
    const h = makeHarness();
    const tabId = 'tab-as-session' as SessionId;
    h.turnState.markGenerating(SESSION_ID);

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start'); // carries SESSION_ID
      throw new Error('stream exploded');
    }

    await h.broadcaster.streamEventsToWebview(tabId, stream(), TAB_ID);

    const states = turnStateChunks(h);
    expect(states).toHaveLength(1);
    expect(states[0].sessionId).toBe(SESSION_ID);
    expect(states[0].phase).toBe('idle');
  });
});

describe('ChatStreamBroadcaster handoff flush hook (TASK_2026_876)', () => {
  it('calls the hook only after flush resolves, and after chat:complete', async () => {
    const order: string[] = [];
    const hook = {
      onCallerTurnFlushed: jest.fn(() => {
        order.push('hook');
      }),
    };
    const h = makeHarness(undefined, hook);
    let opened = false;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = () => {
        opened = true;
        resolve();
      };
    });
    h.webviewManager.broadcastMessage.mockImplementation((type: string) => {
      order.push(`broadcast:${type}`);
      return opened ? Promise.resolve() : gate;
    });

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('text_delta');
      yield makeEvent('message_complete');
    }

    const running = h.broadcaster.streamEventsToWebview(
      SESSION_ID,
      stream(),
      TAB_ID,
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(hook.onCallerTurnFlushed).not.toHaveBeenCalled();
    release();
    await running;
    expect(hook.onCallerTurnFlushed).toHaveBeenCalledTimes(1);
    expect(hook.onCallerTurnFlushed).toHaveBeenCalledWith({
      tabId: TAB_ID,
      sessionId: SESSION_ID,
    });
    const complete = order.indexOf('broadcast:chat:complete');
    const hooked = order.indexOf('hook');
    expect(complete).toBeGreaterThan(-1);
    expect(hooked).toBeGreaterThan(complete);
  });

  it('calls the hook after the error flush, not before it', async () => {
    const hook = { onCallerTurnFlushed: jest.fn() };
    const h = makeHarness(undefined, hook);
    let opened = false;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = () => {
        opened = true;
        resolve();
      };
    });
    h.webviewManager.broadcastMessage.mockImplementation(() =>
      opened ? Promise.resolve() : gate,
    );

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('text_delta');
      throw new Error('stream exploded');
    }

    const running = h.broadcaster.streamEventsToWebview(
      SESSION_ID,
      stream(),
      TAB_ID,
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(hook.onCallerTurnFlushed).not.toHaveBeenCalled();
    release();
    await running;
    expect(hook.onCallerTurnFlushed).toHaveBeenCalledTimes(1);
  });

  it('is not wired to session:turnEnded', () => {
    const candidates = [
      join(process.cwd(), 'src/lib/handlers/session-lifecycle-notifier.ts'),
      join(
        process.cwd(),
        'libs/backend/rpc-handlers/src/lib/handlers/session-lifecycle-notifier.ts',
      ),
    ];
    const found = candidates.find((candidate) => existsSync(candidate));
    if (!found) {
      throw new Error(
        `session-lifecycle-notifier.ts not in ${candidates.join(', ')}`,
      );
    }
    const source = readFileSync(found, 'utf8');
    expect(source).not.toContain('onCallerTurnFlushed');
    expect(source).not.toContain('HANDOFF_TURN_FLUSH');
    expect(source).toContain('handleTurnEnded');
  });
});

describe('ChatStreamBroadcaster.noteTabClosed (#1577)', () => {
  const SESSION_B = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff' as SessionId;

  it("leaves a different session's active run alone when only the tab id matches", async () => {
    const h = makeHarness();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
      await gate;
    }

    const running = h.broadcaster.streamEventsToWebview(
      SESSION_ID,
      stream(),
      TAB_ID,
    );
    await new Promise((resolve) => setImmediate(resolve));

    // A stale chat:tab-closed naming a different session than the one
    // actually streaming on this tab must not stop that stream.
    h.broadcaster.noteTabClosed(TAB_ID, SESSION_B);

    release?.();
    await running;

    expect(h.broadcaster.getStreamEnd(SESSION_ID)?.stopped).toBe(false);
  });

  it('stops the active run when both the tab id and the session match', async () => {
    const h = makeHarness();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
      await gate;
    }

    const running = h.broadcaster.streamEventsToWebview(
      SESSION_ID,
      stream(),
      TAB_ID,
    );
    await new Promise((resolve) => setImmediate(resolve));

    h.broadcaster.noteTabClosed(TAB_ID, SESSION_ID);

    release?.();
    await running;

    expect(h.broadcaster.getStreamEnd(SESSION_ID)?.stopped).toBe(true);
  });

  it('marks the matching end record stopped directly, with no active run left', async () => {
    const h = makeHarness();
    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
    }
    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);
    // The loop has exited, so only the end record remains: `stopped` can come
    // from the end mutation alone, not from the active-run path.
    expect(h.broadcaster.getStreamEnd(SESSION_ID)).toMatchObject({
      tabId: TAB_ID,
      stopped: false,
    });

    h.broadcaster.noteTabClosed(TAB_ID, SESSION_ID);

    expect(h.broadcaster.getStreamEnd(SESSION_ID)?.stopped).toBe(true);
  });

  it('leaves the end record alone when the same session is reported closed on another tab', async () => {
    const h = makeHarness();
    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
    }
    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    // The end record is keyed by session; a close naming a different tab for
    // that session must not stop it.
    h.broadcaster.noteTabClosed(OTHER_TAB, SESSION_ID);

    expect(h.broadcaster.getStreamEnd(SESSION_ID)?.stopped).toBe(false);
  });

  it('leaves a live run alone when the same session streams on a different tab', async () => {
    const h = makeHarness();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
      await gate;
    }

    const running = h.broadcaster.streamEventsToWebview(
      SESSION_ID,
      stream(),
      TAB_ID,
    );
    await new Promise((resolve) => setImmediate(resolve));

    // The session is live on TAB_ID; the close names OTHER_TAB.
    h.broadcaster.noteTabClosed(OTHER_TAB, SESSION_ID);

    release?.();
    await running;

    expect(h.broadcaster.getStreamEnd(SESSION_ID)?.stopped).toBe(false);
  });

  it("does not touch a different session's stream-end record once the tab has been reused", async () => {
    const h = makeHarness();
    // `makeEvent` hardcodes SESSION_ID in the payload, which would rekey
    // session B's run to SESSION_ID mid-stream (line ~292); each event here
    // must report its OWN call's session id instead.
    function makeEventFor(
      id: SessionId,
      eventType: string,
    ): FlatStreamEventUnion {
      return {
        eventType,
        sessionId: id,
        messageId: 'msg-1',
      } as unknown as FlatStreamEventUnion;
    }
    async function* streamA(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEventFor(SESSION_ID, 'message_start');
    }
    await h.broadcaster.streamEventsToWebview(SESSION_ID, streamA(), TAB_ID);

    async function* streamB(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEventFor(SESSION_B, 'message_start');
    }
    await h.broadcaster.streamEventsToWebview(SESSION_B, streamB(), TAB_ID);

    // A late chat:tab-closed for the OLD session A arrives after the tab was
    // reused by session B. Starting B's stream already cleared A's own end
    // record (the broadcaster's existing per-tab cleanup), so A's key is
    // gone; B's end record now carries the same tabId A's did. A plain
    // tabId match (the pre-#1577 `noteUserStop` behaviour) would wrongly
    // stop B's record; the paired lookup must leave it alone.
    h.broadcaster.noteTabClosed(TAB_ID, SESSION_ID);

    expect(h.broadcaster.getStreamEnd(SESSION_ID)).toBeUndefined();
    expect(h.broadcaster.getStreamEnd(SESSION_B)?.stopped).toBe(false);
  });
});

describe('ChatStreamBroadcaster.detachTab', () => {
  /** An idle stream of `SESSION_ID`, started under the tab id, that the test ends. */
  async function openStream(h: Harness) {
    let end!: (error?: Error) => void;
    const ended = new Promise<Error | undefined>((settle) => {
      end = settle;
    });
    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
      const error = await ended;
      if (error) throw error;
    }
    const running = h.broadcaster.streamEventsToWebview(
      TAB_ID as SessionId,
      stream(),
      TAB_ID,
    );
    // Until the first event left the batch: an idle stream has none pending.
    while (h.webviewManager.broadcastMessage.mock.calls.length === 0)
      await new Promise((settle) => setTimeout(settle, 5));
    return { running, end };
  }

  it.each([
    ['an abort', new Error('Operation aborted')],
    ['an error', new Error('process died')],
    ['a clean exit', undefined],
  ])(
    'sends the tab nothing after %s, and names only the old session',
    async (_label, error) => {
      const h = makeHarness();
      h.sdkAdapter.getSessionToken.mockReturnValueOnce('old-token');
      h.turnState.markGenerating(SESSION_ID);
      const { running, end } = await openStream(h);

      h.broadcaster.detachTab(TAB_ID, SESSION_ID);
      h.webviewManager.broadcastMessage.mockClear();
      end(error);
      await running;

      expect(h.webviewManager.broadcastMessage.mock.calls).toEqual([
        ['chat:sessionEnded', { sessionId: SESSION_ID }],
      ]);
    },
  );

  it('covers a turn stream that starts while detached, and not one after the end', async () => {
    const h = makeHarness();
    async function* turn(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
    }
    const detached = h.broadcaster.detachTab(TAB_ID, SESSION_ID);
    await h.broadcaster.streamEventsToWebview(SESSION_ID, turn(), TAB_ID);
    expect(broadcastsFor(h, 'chat:complete')).toHaveLength(0);

    detached.ended();
    await h.broadcaster.streamEventsToWebview(SESSION_ID, turn(), TAB_ID);
    expect(broadcastsFor(h, 'chat:complete')).toHaveLength(1);
  });

  it.each([
    ['an error', new Error('process died')],
    ['a clean exit', undefined],
  ])(
    'sends the tab no tile cleanup and no idle state of an Antigravity turn after %s',
    async (_label, error) => {
      const h = makeHarness();
      h.sdkAdapter.getSessionToken.mockReturnValueOnce('old-token');
      const tasks = [
        {
          taskId: 'cmd-1',
          taskType: 'shell',
          description: 'npm test',
          status: 'running' as const,
        },
      ];
      const state = h.turnState.markGenerating(SESSION_ID, {
        generatingTasks: tasks,
      });
      if (!state) throw new Error('expected a generating transition');
      let end!: () => void;
      const ended = new Promise<void>((settle) => {
        end = settle;
      });
      let reachedWait!: () => void;
      const waiting = new Promise<void>((settle) => {
        reachedWait = settle;
      });
      async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
        yield makeEvent('message_start');
        yield toTurnStateEvent(SESSION_ID, state as NonNullable<typeof state>);
        reachedWait();
        await ended;
        if (error) throw error;
      }
      const observed = jest.fn();
      const running = h.broadcaster.streamEventsToWebview(
        TAB_ID as SessionId,
        stream(),
        TAB_ID,
      );
      await waiting;
      while (h.webviewManager.broadcastMessage.mock.calls.length === 0)
        await new Promise((settle) => setTimeout(settle, 5));

      h.broadcaster.detachTab(TAB_ID, SESSION_ID);
      h.broadcaster.onTurnState(observed);
      h.webviewManager.broadcastMessage.mockClear();
      end();
      await running;

      expect(h.webviewManager.broadcastMessage.mock.calls).toEqual([
        ['chat:sessionEnded', { sessionId: SESSION_ID }],
      ]);
      expect(observed).not.toHaveBeenCalled();
    },
  );

  it('leaves another session of the tab attached', async () => {
    const h = makeHarness();
    const { running, end } = await openStream(h);
    h.broadcaster.detachTab(TAB_ID, 'another-session');
    end(new Error('process died'));
    await running;
    expect(broadcastsFor(h, 'chat:error')).toHaveLength(1);
  });
});

describe('ChatStreamBroadcaster.onTurnState (P2-D28)', () => {
  /** The same harness, but routed through a real delivery coordinator. */
  function makeCoordinatedHarness(): {
    h: Harness;
    coordinator: ChatStreamDeliveryCoordinator;
  } {
    const base = makeHarness();
    const coordinator = new ChatStreamDeliveryCoordinator(
      base.logger as unknown as Logger,
      base.webviewManager,
    );
    const broadcaster = new ChatStreamBroadcaster(
      base.logger as unknown as Logger,
      base.webviewManager,
      base.sdkAdapter as unknown as IAgentAdapter,
      { update: jest.fn() } as unknown as SubagentRegistryService,
      base.sentryService,
      base.sessionMetadataStore as unknown as SessionMetadataStore,
      base.ptahCli as unknown as ChatPtahCliService,
      base.turnState,
      coordinator,
      null,
    );
    return { h: { ...base, broadcaster }, coordinator };
  }

  function generating(h: Harness): TurnStateEvent {
    const state = h.turnState.markGenerating(SESSION_ID);
    if (!state) throw new Error('expected a generating transition');
    return toTurnStateEvent(SESSION_ID, state);
  }

  it('sees non-terminal, retirement-only and terminal turn states of a hidden tab', async () => {
    const { h, coordinator } = makeCoordinatedHarness();
    await coordinator.updateViewport({
      protocolVersion: 2,
      visibleTabIds: ['tab-visible'],
    });
    const seen: TurnStateObservation[] = [];
    h.broadcaster.onTurnState((observation) => seen.push(observation));

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      const started = generating(h);
      yield started;
      yield {
        ...started,
        retirementOnly: true,
        consumedClientMessageId: 'client-queued',
      };
      // A complete delta: the coordinator measures hidden-tail bytes.
      yield {
        id: 'delta-1',
        eventType: 'text_delta',
        sessionId: SESSION_ID,
        messageId: 'msg-1',
        timestamp: 1,
        delta: 'hello',
        blockIndex: 0,
      };
      yield {
        ...toTurnStateEvent(SESSION_ID, h.turnState.settleTurn(SESSION_ID)),
        consumedClientMessageId: 'client-1',
      };
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    expect(seen).toEqual([
      {
        tabId: TAB_ID,
        sessionId: SESSION_ID,
        event: expect.objectContaining({ phase: 'generating' }),
      },
      {
        tabId: TAB_ID,
        sessionId: SESSION_ID,
        event: expect.objectContaining({
          retirementOnly: true,
          consumedClientMessageId: 'client-queued',
        }),
      },
      {
        tabId: TAB_ID,
        sessionId: SESSION_ID,
        event: expect.objectContaining({
          phase: 'idle',
          consumedClientMessageId: 'client-1',
        }),
      },
    ]);
    // Downstream, visibility routing dropped the first two for the hidden
    // tab and forwarded only the terminal phase as a status-only chunk.
    expect(turnStateChunks(h)).toEqual([
      expect.objectContaining({
        phase: 'idle',
        consumedClientMessageId: 'client-1',
      }),
    ]);
    expect(broadcastsFor(h, 'chat:chunk')).toEqual([
      expect.objectContaining({ tabId: TAB_ID, statusOnly: true }),
    ]);
  });

  it('sees the synthetic idle a stream that ends mid-turn forces', async () => {
    const h = makeHarness();
    h.turnState.markGenerating(SESSION_ID);
    const listener = jest.fn();
    h.broadcaster.onTurnState(listener);

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('text_delta');
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith({
      tabId: TAB_ID,
      sessionId: SESSION_ID,
      event: expect.objectContaining({
        eventType: 'turn_state',
        phase: 'idle',
      }),
    });
  });

  it('logs a throwing listener and keeps the stream and other listeners running', async () => {
    const h = makeHarness();
    const failure = new Error('listener exploded');
    h.broadcaster.onTurnState(() => {
      throw failure;
    });
    const healthy = jest.fn();
    h.broadcaster.onTurnState(healthy);

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield generating(h);
      yield makeEvent('text_delta');
      yield toTurnStateEvent(SESSION_ID, h.turnState.settleTurn(SESSION_ID));
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    expect(h.logger.error).toHaveBeenCalledTimes(2);
    expect(h.logger.error).toHaveBeenCalledWith(
      '[RPC] Turn state listener failed',
      failure,
    );
    expect(healthy).toHaveBeenCalledTimes(2);
    expect(turnStateChunks(h).map((e) => e.phase)).toEqual([
      'generating',
      'idle',
    ]);
    expect(broadcastsFor(h, 'chat:chunk')).toHaveLength(3);
    expect(broadcastsFor(h, 'chat:complete')).toHaveLength(1);
    expect(broadcastsFor(h, 'chat:error')).toHaveLength(0);
  });

  it('wraps a non-Error throw before logging it', async () => {
    const h = makeHarness();
    h.broadcaster.onTurnState(() => {
      throw 'plain string';
    });

    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      yield generating(h);
      yield toTurnStateEvent(SESSION_ID, h.turnState.settleTurn(SESSION_ID));
    }

    await h.broadcaster.streamEventsToWebview(SESSION_ID, stream(), TAB_ID);

    expect(h.logger.error).toHaveBeenCalledWith(
      '[RPC] Turn state listener failed',
      expect.objectContaining({ message: 'plain string' }),
    );
  });

  it('removes only the disposed registration, idempotently, and ignores other events', async () => {
    const h = makeHarness();
    const listener = jest.fn();
    const disposeFirst = h.broadcaster.onTurnState(listener);
    const disposeSecond = h.broadcaster.onTurnState(listener);
    disposeFirst();
    disposeFirst();

    async function* firstTurn(): AsyncGenerator<FlatStreamEventUnion> {
      yield makeEvent('message_start');
      yield generating(h);
      yield makeEvent('text_delta');
    }
    await h.broadcaster.streamEventsToWebview(SESSION_ID, firstTurn(), TAB_ID);

    // One from the yielded generating state, one from the forced idle at the
    // end; the disposed registration contributed nothing.
    expect(listener.mock.calls.map(([o]) => o.event.phase)).toEqual([
      'generating',
      'idle',
    ]);

    disposeSecond();
    listener.mockClear();
    async function* secondTurn(): AsyncGenerator<FlatStreamEventUnion> {
      yield generating(h);
    }
    await h.broadcaster.streamEventsToWebview(SESSION_ID, secondTurn(), TAB_ID);

    expect(listener).not.toHaveBeenCalled();
    expect(turnStateChunks(h).length).toBeGreaterThan(0);
  });
});

describe('ChatStreamBroadcaster — Antigravity tile cleanup & turn fencing (B4b)', () => {
  function requireState<T>(value: T | null): T {
    if (!value) throw new Error('Expected non-null SessionTurnState');
    return value;
  }

  it('publishes and flushes empty background_tasks_snapshot on stream error and early detach', async () => {
    const h = makeHarness();
    const admitted = requireState(
      h.turnState.markGenerating(SESSION_ID, { generatingTasks: [] }),
    );

    async function* errorStream(): AsyncGenerator<FlatStreamEventUnion> {
      yield toTurnStateEvent(SESSION_ID, admitted);
      yield {
        id: 'evt-snap-1',
        eventType: 'background_tasks_snapshot',
        timestamp: Date.now(),
        sessionId: SESSION_ID,
        source: 'stream',
        messageId: `bg-tasks-${SESSION_ID}`,
        tasks: [
          {
            taskId: 'sh-1',
            taskType: 'local_bash',
            description: 'Sleep',
            command: 'sleep 30',
            status: 'running',
          },
        ],
      };
      const updated = requireState(
        h.turnState.updateGeneratingActivity(SESSION_ID, {
          backgroundWorking: true,
          generatingTasks: [
            {
              taskId: 'sh-1',
              taskType: 'local_bash',
              description: 'Sleep',
              command: 'sleep 30',
              status: 'running',
            },
          ],
        }),
      );
      yield toTurnStateEvent(SESSION_ID, updated);
      throw new Error('transport exploded');
    }

    await h.broadcaster.streamEventsToWebview(
      SESSION_ID,
      errorStream(),
      TAB_ID,
    );

    const snapshots = broadcastsFor(h, 'chat:chunk')
      .map((p) => p['event'] as FlatStreamEventUnion)
      .filter((e) => e.eventType === 'background_tasks_snapshot');
    expect(snapshots).toHaveLength(2);
    expect(snapshots[1]).toMatchObject({
      eventType: 'background_tasks_snapshot',
      sessionId: SESSION_ID,
      tasks: [],
    });
    expect(broadcastsFor(h, 'chat:error')).toHaveLength(1);

    // Also on early clean exit without terminal (detach)
    (h.webviewManager.broadcastMessage as jest.Mock).mockClear();
    const admitted2 = requireState(
      h.turnState.markGenerating(SESSION_ID, { generatingTasks: [] }),
    );
    async function* detachStream(): AsyncGenerator<FlatStreamEventUnion> {
      yield toTurnStateEvent(SESSION_ID, admitted2);
      yield {
        id: 'evt-snap-2',
        eventType: 'background_tasks_snapshot',
        timestamp: Date.now(),
        sessionId: SESSION_ID,
        source: 'stream',
        messageId: `bg-tasks-${SESSION_ID}`,
        tasks: [
          {
            taskId: 'sh-2',
            taskType: 'local_bash',
            description: 'Watch',
            status: 'running',
          },
        ],
      };
    }

    await h.broadcaster.streamEventsToWebview(
      SESSION_ID,
      detachStream(),
      TAB_ID,
    );
    const detachSnapshots = broadcastsFor(h, 'chat:chunk')
      .map((p) => p['event'] as FlatStreamEventUnion)
      .filter((e) => e.eventType === 'background_tasks_snapshot');
    expect(detachSnapshots.at(-1)).toMatchObject({
      eventType: 'background_tasks_snapshot',
      tasks: [],
    });
  });

  it('does not clear Claude SDK background_tasks_snapshot on stream error', async () => {
    const h = makeHarness();
    const admitted = requireState(h.turnState.markGenerating(SESSION_ID));

    async function* claudeStream(): AsyncGenerator<FlatStreamEventUnion> {
      yield toTurnStateEvent(SESSION_ID, admitted);
      yield {
        id: 'evt-claude-1',
        eventType: 'background_tasks_snapshot',
        timestamp: Date.now(),
        sessionId: SESSION_ID,
        source: 'stream',
        messageId: `background-tasks-${SESSION_ID}`,
        tasks: [
          {
            taskId: 'bash-1',
            taskType: 'local_bash',
            description: 'Server',
            status: 'running',
          },
        ],
      };
      throw new Error('claude error');
    }

    await h.broadcaster.streamEventsToWebview(
      SESSION_ID,
      claudeStream(),
      TAB_ID,
    );
    const snapshots = broadcastsFor(h, 'chat:chunk')
      .map((p) => p['event'] as FlatStreamEventUnion)
      .filter((e) => e.eventType === 'background_tasks_snapshot');
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({ tasks: [{ taskId: 'bash-1' }] });
  });

  it('settles another provider that fails before its generating state is published', async () => {
    const h = makeHarness();
    // eslint-disable-next-line require-yield
    async function* claudeStream(): AsyncGenerator<FlatStreamEventUnion> {
      h.turnState.markGenerating(SESSION_ID);
      throw new Error('claude error');
    }

    await h.broadcaster.streamEventsToWebview(
      SESSION_ID,
      claudeStream(),
      TAB_ID,
    );

    const states = broadcastsFor(h, 'chat:chunk')
      .map((p) => p['event'] as FlatStreamEventUnion)
      .filter((e) => e.eventType === 'turn_state');
    expect(states.at(-1)).toMatchObject({ phase: 'idle' });
  });

  it('fences by turn so an old stream exiting late cannot clear tiles of the next turn', async () => {
    const h = makeHarness();
    let releaseFirstEnd!: () => void;
    const firstTurn = requireState(
      h.turnState.markGenerating(SESSION_ID, { generatingTasks: [] }),
    );

    async function* oldStream(): AsyncGenerator<FlatStreamEventUnion> {
      yield toTurnStateEvent(SESSION_ID, firstTurn);
      yield {
        id: 'evt-old-snap',
        eventType: 'background_tasks_snapshot',
        timestamp: Date.now(),
        sessionId: SESSION_ID,
        source: 'stream',
        messageId: `bg-tasks-${SESSION_ID}`,
        tasks: [
          {
            taskId: 'old-1',
            taskType: 'local_bash',
            description: 'Old',
            status: 'running',
          },
        ],
      };
      await new Promise<void>((resolve) => {
        releaseFirstEnd = resolve;
      });
      throw new Error('old stream died late');
    }

    const oldLoop = h.broadcaster.streamEventsToWebview(
      SESSION_ID,
      oldStream(),
      TAB_ID,
    );
    await new Promise<void>((resolve) => setImmediate(resolve));

    // Successor turn starts on the same session before oldStream exits
    h.turnState.forceIdle(SESSION_ID);
    const secondTurn = requireState(
      h.turnState.markGenerating(SESSION_ID, { generatingTasks: [] }),
    );
    let releaseSecondEnd!: () => void;
    async function* newStream(): AsyncGenerator<FlatStreamEventUnion> {
      yield toTurnStateEvent(SESSION_ID, secondTurn);
      yield {
        id: 'evt-new-snap',
        eventType: 'background_tasks_snapshot',
        timestamp: Date.now(),
        sessionId: SESSION_ID,
        source: 'stream',
        messageId: `bg-tasks-${SESSION_ID}`,
        tasks: [
          {
            taskId: 'new-1',
            taskType: 'local_bash',
            description: 'New',
            status: 'running',
          },
        ],
      };
      await new Promise<void>((resolve) => {
        releaseSecondEnd = resolve;
      });
      yield toTurnStateEvent(
        SESSION_ID,
        h.turnState.settleTurn(SESSION_ID, 'completed'),
      );
    }

    const newLoop = h.broadcaster.streamEventsToWebview(
      SESSION_ID,
      newStream(),
      TAB_ID,
    );
    await new Promise<void>((resolve) => setImmediate(resolve));

    // Old stream finishes late: must NOT publish an empty snapshot that clears new-1!
    releaseFirstEnd();
    await oldLoop;

    releaseSecondEnd();
    await newLoop;

    const snapshotsAfterBoth = broadcastsFor(h, 'chat:chunk')
      .map((p) => p['event'] as FlatStreamEventUnion)
      .filter(
        (
          e,
        ): e is Extract<
          FlatStreamEventUnion,
          { eventType: 'background_tasks_snapshot' }
        > => e.eventType === 'background_tasks_snapshot',
      );
    expect(snapshotsAfterBoth.map((s) => s.tasks.map((t) => t.taskId))).toEqual(
      [['old-1'], ['new-1']],
    );
    expect(h.turnState.get(SESSION_ID)).toBeUndefined();
  });

  // A provider session keeps one token for all its turns and never ends at
  // stream exit, so the token check sees no replacement.
  it.each([
    ['before the old loop exits', false],
    ['during the teardown of the old loop', true],
  ])(
    'keeps the state of the next turn on the same token when it starts %s',
    async (_label, duringTeardown) => {
      const h = makeHarness();
      h.sdkAdapter.getSessionToken.mockReturnValue('T1');
      h.sdkAdapter.endSessionIfTokenMatches.mockResolvedValue(false);
      const firstTurn = requireState(
        h.turnState.markGenerating(SESSION_ID, { generatingTasks: [] }),
      );
      let releaseFirst!: () => void;
      const firstEnd = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      async function* oldStream(): AsyncGenerator<FlatStreamEventUnion> {
        yield toTurnStateEvent(SESSION_ID, firstTurn);
        yield toTurnStateEvent(
          SESSION_ID,
          h.turnState.settleTurn(SESSION_ID, 'completed'),
        );
        await firstEnd;
      }
      let releaseSecond!: () => void;
      const secondEnd = new Promise<void>((resolve) => {
        releaseSecond = resolve;
      });
      async function* newStream(): AsyncGenerator<FlatStreamEventUnion> {
        yield toTurnStateEvent(
          SESSION_ID,
          requireState(
            h.turnState.markGenerating(SESSION_ID, { generatingTasks: [] }),
          ),
        );
        await secondEnd;
        yield toTurnStateEvent(
          SESSION_ID,
          h.turnState.settleTurn(SESSION_ID, 'completed'),
        );
      }
      let newLoop: Promise<void> | undefined;
      const startNext = async (): Promise<void> => {
        newLoop = h.broadcaster.streamEventsToWebview(
          SESSION_ID,
          newStream(),
          TAB_ID,
        );
        await new Promise<void>((resolve) => setImmediate(resolve));
      };

      const oldLoop = h.broadcaster.streamEventsToWebview(
        SESSION_ID,
        oldStream(),
        TAB_ID,
      );
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (duringTeardown) {
        h.sdkAdapter.endSessionIfTokenMatches.mockImplementationOnce(
          async () => {
            await startNext();
            return false;
          },
        );
      } else {
        await startNext();
      }
      releaseFirst();
      await oldLoop;

      expect(h.turnState.get(SESSION_ID)?.phase).toBe('generating');

      releaseSecond();
      await newLoop;
      expect(h.turnState.get(SESSION_ID)).toBeUndefined();
    },
  );

  // A turn that fails before its first event knows no provider yet, so the
  // Antigravity checks do not hold it back.
  it.each([
    ['before the old turn fails', false],
    ['during the teardown of the old turn', true],
  ])(
    'keeps the state of the next turn when it starts %s and the old turn sent no event',
    async (_label, duringTeardown) => {
      const h = makeHarness();
      h.sdkAdapter.getSessionToken.mockReturnValue('T1');
      h.sdkAdapter.endSessionIfTokenMatches.mockResolvedValue(false);
      let failFirst!: () => void;
      const firstFails = new Promise<void>((resolve) => {
        failFirst = resolve;
      });
      // eslint-disable-next-line require-yield
      async function* oldStream(): AsyncGenerator<FlatStreamEventUnion> {
        await firstFails;
        throw new Error('prompt failed');
      }
      let releaseSecond!: () => void;
      const secondEnd = new Promise<void>((resolve) => {
        releaseSecond = resolve;
      });
      async function* newStream(): AsyncGenerator<FlatStreamEventUnion> {
        yield toTurnStateEvent(
          SESSION_ID,
          requireState(
            h.turnState.markGenerating(SESSION_ID, { generatingTasks: [] }),
          ),
        );
        await secondEnd;
        yield toTurnStateEvent(
          SESSION_ID,
          h.turnState.settleTurn(SESSION_ID, 'completed'),
        );
      }
      let newLoop: Promise<void> | undefined;
      const startNext = async (): Promise<void> => {
        newLoop = h.broadcaster.streamEventsToWebview(
          SESSION_ID,
          newStream(),
          TAB_ID,
        );
        await new Promise<void>((resolve) => setImmediate(resolve));
      };

      const oldLoop = h.broadcaster.streamEventsToWebview(
        SESSION_ID,
        oldStream(),
        TAB_ID,
      );
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (duringTeardown) {
        h.sdkAdapter.endSessionIfTokenMatches.mockImplementationOnce(
          async () => {
            await startNext();
            return false;
          },
        );
      } else {
        await startNext();
      }
      failFirst();
      await oldLoop;

      expect(h.turnState.get(SESSION_ID)?.phase).toBe('generating');

      releaseSecond();
      await newLoop;
      expect(h.turnState.get(SESSION_ID)).toBeUndefined();
    },
  );

  it('Major 1: skips attaching a stream whose createdSessionToken does not match getSessionToken and never ends replacement on exit', async () => {
    const h = makeHarness();
    let activeToken: string | null = 'tok-replacement';
    h.sdkAdapter.getSessionToken.mockImplementation(() => activeToken);
    h.sdkAdapter.endSessionIfTokenMatches.mockImplementation(
      async (_id, token) => {
        if (token !== activeToken) return false;
        activeToken = null;
        return true;
      },
    );

    let releaseReplacement!: () => void;
    const replacementGate = new Promise<void>((resolve) => {
      releaseReplacement = resolve;
    });
    async function* replacementStream(): AsyncGenerator<FlatStreamEventUnion> {
      yield toTurnStateEvent(
        SESSION_ID,
        requireState(
          h.turnState.markGenerating(SESSION_ID, { generatingTasks: [] }),
        ),
      );
      await replacementGate;
    }

    const replacementLoop = h.broadcaster.streamEventsToWebview(
      SESSION_ID,
      Object.assign(replacementStream(), {
        createdSessionToken: 'tok-replacement',
      }),
      TAB_ID,
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.broadcaster.isStreaming(SESSION_ID)).toBe(true);

    let releaseStale!: () => void;
    const staleGate = new Promise<void>((resolve) => {
      releaseStale = resolve;
    });
    async function* staleStream(): AsyncGenerator<FlatStreamEventUnion> {
      await staleGate;
      yield toTurnStateEvent(
        SESSION_ID,
        h.turnState.settleTurn(SESSION_ID, 'completed'),
      );
    }

    const staleLoop = h.broadcaster.streamEventsToWebview(
      SESSION_ID,
      Object.assign(staleStream(), { createdSessionToken: 'tok-stale' }),
      TAB_ID,
    );
    releaseStale();
    await staleLoop;

    // Replacement remains active and untouched; endSessionIfTokenMatches was never called for tok-replacement.
    expect(activeToken).toBe('tok-replacement');
    expect(h.broadcaster.isStreaming(SESSION_ID)).toBe(true);
    expect(h.sdkAdapter.endSessionIfTokenMatches).not.toHaveBeenCalled();

    releaseReplacement();
    await replacementLoop;
    expect(activeToken).toBeNull();
    expect(h.sdkAdapter.endSessionIfTokenMatches).toHaveBeenCalledWith(
      SESSION_ID,
      'tok-replacement',
      'stream-exit',
    );
  });

  it('Minor 1: ordinary stream without createdSessionToken performs one getSessionToken lookup and keeps unchanged attachment', async () => {
    const h = makeHarness();
    h.sdkAdapter.getSessionToken.mockReturnValue('tok-ordinary');

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    async function* ordinaryStream(): AsyncGenerator<FlatStreamEventUnion> {
      yield toTurnStateEvent(
        SESSION_ID,
        requireState(
          h.turnState.markGenerating(SESSION_ID, { generatingTasks: [] }),
        ),
      );
      await gate;
    }

    const loop = h.broadcaster.streamEventsToWebview(
      SESSION_ID,
      ordinaryStream(),
      TAB_ID,
    );
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(h.broadcaster.isStreaming(SESSION_ID)).toBe(true);
    expect(h.sdkAdapter.getSessionToken).toHaveBeenCalledTimes(1);
    expect(h.sdkAdapter.endSessionIfTokenMatches).not.toHaveBeenCalled();

    release();
    await loop;
    expect(h.sdkAdapter.endSessionIfTokenMatches).toHaveBeenCalledWith(
      SESSION_ID,
      'tok-ordinary',
      'stream-exit',
    );
  });
});
