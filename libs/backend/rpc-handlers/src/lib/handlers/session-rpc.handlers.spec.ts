import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
/**
 * SessionRpcHandlers — unit specs.
 *
 * Surface under test: seven RPC methods exposing the session metadata
 * store and the SDK session history reader to the webview
 * (`session:list`, `session:load`, `session:delete`, `session:rename`,
 * `session:validate`, `session:cli-sessions`, `session:stats-batch`).
 *
 * Behavioural contracts locked in here:
 *   - Registration: `register()` wires all seven methods into the mock
 *     RpcHandler.
 *   - Workspace authorization: `session:list` and `session:validate` both
 *     reject workspace paths that are not members of the active workspace
 *     folder set. This is a SECURITY control — the webview MUST NOT be
 *     able to enumerate sessions under arbitrary directories.
 *   - `session:list` pagination: respects `limit` / `offset`, computes
 *     `hasMore` from `offset + limit < total`, and projects metadata
 *     into the `ChatSessionSummary` response shape (including the
 *     conditional `tokenUsage` when totals are non-zero).
 *   - `session:load`: metadata-only validation path. Throws when session
 *     metadata is missing; returns the session id with empty arrays
 *     when present (actual messages flow through `chat:resume`, not
 *     through this handler).
 *   - `session:rename`: validates the trimmed name is 1..200 chars and
 *     that the session exists BEFORE mutating the store. Missing
 *     sessions return `{ success:false, error }` — never throw.
 *   - `session:delete`: returns `{ success:true }` when the metadata
 *     store accepts the delete. When the metadata lookup fails, the
 *     handler degrades to `{ success:false, error }` and captures the
 *     exception — it does not bubble.
 *   - `session:cli-sessions`: filters out ghost `ptah-cli` entries
 *     without a `ptahCliId` (legacy `recoverMissingCliSessions()`
 *     artifacts — see the handler header). Real entries with
 *     `ptahCliId` pass through; other cli types pass through as-is.
 *   - `session:stats-batch`: validates params (<=20 UUIDs, scope/range),
 *     delegates to `SessionStatsReaderService.readStats()` under an abort
 *     budget, and adds the optional `cliAgents` list from metadata. A
 *     source-level spec pins that the handler cannot reach history replay
 *     (TASK_2026_411 B4).
 *
 * Mocking posture: direct constructor injection, narrow
 * `jest.Mocked<Pick<T, ...>>` surfaces, no `as any` casts.
 *
 * Source-under-test:
 *   `libs/backend/rpc-handlers/src/lib/handlers/session-rpc.handlers.ts`
 */

import 'reflect-metadata';
import { runWithRpcSource } from '../remote-access/rpc-caller-context';
import { normalizeCodexWorkspaceKey } from '@ptah-extension/codex-runtime';

import * as fs from 'fs/promises';
import type { PathLike } from 'fs';
import * as os from 'os';
import * as path from 'path';

// `fs/promises` exports are non-configurable, so `jest.spyOn` cannot stub them.
// Only the two calls the handler makes when probing ~/.claude/projects are
// replaced; everything else keeps its real implementation. Defaults simulate a
// machine with no projects directory, which keeps the suite hermetic — without
// this, the disk-touching branches read the developer's real ~/.claude.
jest.mock('fs/promises', () => ({
  ...jest.requireActual('fs/promises'),
  access: jest.fn(),
  readdir: jest.fn(),
  copyFile: jest.fn(),
  stat: jest.fn(),
  unlink: jest.fn(),
  rmdir: jest.fn(),
  rename: jest.fn(),
}));

// The handler injects one runtime token. The runtime barrel is not loaded:
// nothing else in this handler's import chain needs it.
jest.mock('@ptah-extension/cli-agent-runtime', () => ({
  CLI_AGENT_RUNTIME_TOKENS: {
    PARENT_SESSION_PURGE: Symbol.for('ParentSessionPurge'),
  },
}));

const TEST_ROOT = mkdtempSync(join(tmpdir(), 'ptah-policy-fixture-'));
afterAll(() => rmSync(TEST_ROOT, { recursive: true, force: true }));
mkdirSync(join(TEST_ROOT, 'workspace'), { recursive: true });
mkdirSync(join(TEST_ROOT, 'other-project'), { recursive: true });
const mockAccess = fs.access as jest.MockedFunction<typeof fs.access>;
const mockReaddir = fs.readdir as jest.MockedFunction<typeof fs.readdir>;
const mockCopyFile = fs.copyFile as jest.MockedFunction<typeof fs.copyFile>;
const mockStat = fs.stat as jest.MockedFunction<typeof fs.stat>;
const mockUnlink = fs.unlink as jest.MockedFunction<typeof fs.unlink>;
const mockRmdir = fs.rmdir as jest.MockedFunction<typeof fs.rmdir>;
const mockRename = fs.rename as jest.MockedFunction<typeof fs.rename>;

beforeEach(() => {
  mockAccess.mockReset().mockRejectedValue(new Error('ENOENT'));
  mockReaddir.mockReset().mockRejectedValue(new Error('ENOENT'));
  mockCopyFile.mockReset().mockResolvedValue(undefined);
  mockStat.mockReset().mockRejectedValue(new Error('ENOENT'));
  mockUnlink.mockReset().mockResolvedValue(undefined);
  mockRmdir.mockReset().mockResolvedValue(undefined);
  mockRename.mockReset().mockResolvedValue(undefined);
});

import type { Logger, SentryService } from '@ptah-extension/vscode-core';
import { RpcHandler, RpcUserError } from '@ptah-extension/vscode-core';
import {
  createMockRpcHandler,
  createMockSentryService,
  type MockRpcHandler,
  type MockSentryService,
} from '@ptah-extension/vscode-core/testing';
import {
  StateStorageValueTooLargeError,
  type IFileSystemProvider,
  type IPlatformInfo,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import {
  createMockFileSystemProvider,
  createMockWorkspaceProvider,
  type MockFileSystemProvider,
  type MockWorkspaceProvider,
} from '@ptah-extension/platform-core/testing';
import type {
  JsonlReaderService,
  SessionMetadata,
  SessionMetadataStore,
  SessionStatsReaderService,
  SessionStatsReadEntry,
  SdkAgentAdapter,
} from '@ptah-extension/agent-sdk';
import {
  AgentOutputCursorStaleError,
  SdkError,
} from '@ptah-extension/agent-sdk';
import type {
  CliSessionReference,
  ProviderAccountBinding,
  SessionTurnState,
} from '@ptah-extension/shared';
import { MESSAGE_TYPES, SessionId } from '@ptah-extension/shared';
import {
  createMockLogger,
  type MockLogger,
} from '@ptah-extension/shared/testing';

import type {
  SessionOrganizationService,
  StoredOrganization,
} from '@ptah-extension/session-organization';
import {
  TaskLinkResolver,
  type ITaskFolderVisibility,
  type TaskIndexService,
} from '@ptah-extension/task-specs';
import type {
  ParentSessionPurge,
  ParentSessionPurgeOutcome,
} from '@ptah-extension/cli-agent-runtime';

import { ChildTabCloseCoordinator } from './child-tab-close-coordinator';
import { SessionRpcHandlers } from './session-rpc.handlers';
import type { ChatSessionService } from '../chat/session/chat-session.service';
import type { SessionMcpStatusRecord } from '../chat/session/session-mcp-status.registry';

// ---------------------------------------------------------------------------
// Narrow mock surfaces — only what the handler actually touches.
// ---------------------------------------------------------------------------

type MockMetadataStore = jest.Mocked<
  Pick<
    SessionMetadataStore,
    | 'get'
    | 'getForWorkspace'
    | 'delete'
    | 'rename'
    | 'getCliSessionsForRestore'
    | 'getAgentOutputPage'
  >
>;

function createMockMetadataStore(): MockMetadataStore {
  return {
    get: jest.fn(),
    getCliSessionsForRestore: jest.fn().mockResolvedValue([]),
    getAgentOutputPage: jest
      .fn()
      .mockResolvedValue({ items: [], nextCursor: null, done: true }),
    getForWorkspace: jest.fn().mockResolvedValue([]),
    delete: jest.fn().mockResolvedValue(undefined),
    rename: jest.fn().mockResolvedValue(undefined),
  };
}

type MockStatsReader = jest.Mocked<
  Pick<SessionStatsReaderService, 'readStats'>
>;

function createMockStatsReader(): MockStatsReader {
  return {
    readStats: jest.fn(),
  } as unknown as MockStatsReader;
}

function statsEntry(
  overrides: Partial<SessionStatsReadEntry> & { sessionId: string },
): SessionStatsReadEntry {
  return {
    model: null,
    totalCost: null,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
    messageCount: 0,
    status: 'ok',
    coverage: 'complete',
    untimestampedCount: 0,
    pricingCoverage: 'none',
    ...overrides,
  };
}

type MockSdkAdapter = jest.Mocked<
  Pick<SdkAgentAdapter, 'forkSession' | 'rewindFiles' | 'isSessionActive'>
>;

function createMockSdkAdapter(): MockSdkAdapter {
  return {
    forkSession: jest.fn(),
    rewindFiles: jest.fn(),
    // Default: session is active. Tests exercising the auto-resume path
    // override this to `false` and inspect `chatSession.ensureSessionActiveForRewind`.
    isSessionActive: jest.fn().mockReturnValue(true),
  } as unknown as MockSdkAdapter;
}

type MockChatSession = {
  recordSessionStop: jest.MockedFunction<
    ChatSessionService['recordSessionStop']
  >;
  gateSessionAccount: jest.MockedFunction<
    ChatSessionService['gateSessionAccount']
  >;
  ensureSessionActiveForRewind: jest.Mock;
};

function createMockChatSession(): MockChatSession {
  return {
    recordSessionStop: jest.fn(),
    gateSessionAccount: jest
      .fn<Promise<void>, [SessionId]>()
      .mockResolvedValue(undefined),
    ensureSessionActiveForRewind: jest
      .fn()
      .mockResolvedValue({ alreadyActive: true }),
  };
}

type MockTurnState = {
  get: jest.Mock<SessionTurnState | undefined, [string]>;
};

function createMockTurnState(): MockTurnState {
  return {
    get: jest
      .fn<SessionTurnState | undefined, [string]>()
      .mockReturnValue(undefined),
  };
}

type MockMcpStatus = {
  get: jest.Mock<SessionMcpStatusRecord | null, [string]>;
};

function createMockMcpStatus(): MockMcpStatus {
  return {
    get: jest
      .fn<SessionMcpStatusRecord | null, [string]>()
      .mockReturnValue(null),
  };
}

function makeTurnState(
  overrides: Partial<SessionTurnState> = {},
): SessionTurnState {
  return {
    phase: 'idle',
    revision: 3,
    backgroundTasks: [],
    sessionCrons: [],
    terminalReason: 'completed',
    timestamp: 1_700_000_000_000,
    ...overrides,
  };
}

/** Factory for minimal metadata fixtures — only fields the handler reads. */
interface MetadataFixture {
  sessionId: string;
  name: string;
  workspaceId: string;
  createdAt: number;
  lastActiveAt: number;
  totalCost: number;
  totalTokens: { input: number; output: number };
  cliSessions?: CliSessionReference[];
  workingDirectory?: string;
  accountBinding?: ProviderAccountBinding;
  botId?: string;
  sessionKind?: 'ordinary' | 'bot';
}

function makeMetadata(
  overrides: Partial<MetadataFixture> = {},
): MetadataFixture {
  return {
    // Default UUID v4 — `SessionRpcHandlers.session:list` and
    // `session:load` now promote metadata ids through `SessionId.from(...)`,
    // which rejects anything that does not match the shared `UUID_REGEX`.
    sessionId: '11111111-2222-4333-8444-555555555555',
    name: 'My Session',
    workspaceId: `${TEST_ROOT}/workspace`,
    createdAt: 1_700_000_000_000,
    lastActiveAt: 1_700_000_500_000,
    totalCost: 0,
    totalTokens: { input: 0, output: 0 },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const WORKSPACE = `${TEST_ROOT}/workspace`;
/** Valid UUID-shaped session id passing the handler's `/^[0-9a-f-]{36}$/i` guard. */
const VALID_SESSION_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
/**
 * Stable UUID v4 generator for fixtures that need distinct ids across rows
 * (e.g. `session:list` pagination). The pattern uses the row index in the
 * last segment so assertions can reference `uuidForRow(0)` etc.
 */
function uuidForRow(i: number): string {
  const hex = i.toString(16).padStart(12, '0');
  return `aaaaaaaa-bbbb-4ccc-8ddd-${hex}`;
}
/** Valid userMessageId passing the handler's 1-100 chars + no path-separator guard. */
const VALID_USER_MESSAGE_ID = 'msg_01HXYZABCDEF';

interface Harness {
  handlers: SessionRpcHandlers;
  logger: MockLogger;
  rpcHandler: MockRpcHandler;
  metadataStore: MockMetadataStore;
  statsReader: MockStatsReader;
  workspace: MockWorkspaceProvider;
  fileSystem: MockFileSystemProvider;
  sentry: MockSentryService;
  sdkAdapter: MockSdkAdapter;
  chatSession: MockChatSession;
  turnState: MockTurnState;
  mcpStatus: MockMcpStatus;
  sessionTitle: { retitle: jest.Mock };
  turnChangeSets: { remove: jest.Mock<Promise<void>, [string]> };
  jsonlReader: MockJsonlReader;
  purge: MockPurge;
}

type MockPurge = {
  [
    K in Exclude<
      keyof ParentSessionPurge,
      'resumePendingPurges' | 'completeDelete'
    >
  ]: jest.Mock<Promise<void>, [string]>;
} & {
  completeDelete: jest.Mock<Promise<ParentSessionPurgeOutcome>, [string]>;
  resumePendingPurges: jest.Mock<Promise<void>, []>;
};

/** Parent-session purge (Component 10); every phase resolves by default. */
function createMockPurge(): MockPurge {
  const step = () =>
    jest.fn<Promise<void>, [string]>().mockResolvedValue(undefined);
  return {
    beginDelete: step(),
    markMetadataDeleted: step(),
    completeDelete: jest
      .fn<Promise<ParentSessionPurgeOutcome>, [string]>()
      .mockResolvedValue('purged'),
    abortDelete: step(),
    resumePendingPurges: jest
      .fn<Promise<void>, []>()
      .mockResolvedValue(undefined),
  };
}

type MockJsonlReader = jest.Mocked<
  Pick<JsonlReaderService, 'projectJsonlLines'>
>;

/** Feeds `lines` to the visitor, as `projectJsonlLines` does for a file. */
function createMockJsonlReader(lines: string[] = []): MockJsonlReader {
  return {
    projectJsonlLines: jest.fn<
      ReturnType<JsonlReaderService['projectJsonlLines']>,
      Parameters<JsonlReaderService['projectJsonlLines']>
    >(async (_filePath, visit) => {
      lines.forEach((line) => visit(line));
      return { lines: lines.length, yields: 0 };
    }),
  };
}

/** The `SessionOrganizationService` surface `session:list` reads. */
type FakeOrganization = Pick<
  SessionOrganizationService,
  'isAvailable' | 'queryWorkspace' | 'countChildren'
>;

/** The `TaskIndexService` surface `session:list` reads. */
type FakeTaskIndex = Pick<TaskIndexService, 'list'>;

function makeHarness(
  opts: {
    workspaceFolders?: string[];
    organization?: FakeOrganization;
    taskIndex?: FakeTaskIndex;
    agentProcessManager?: {
      restoreAgents: jest.Mock;
      awaitRecoveredOutput?: jest.Mock;
      findAgentInfo?: jest.Mock;
    };
    transcriptLines?: string[];
    webviewManager?: { broadcastMessage: jest.Mock };
    providerSessionRelease?: { release: jest.Mock };
    taskLinkResolver?: TaskLinkResolver;
    childTabCloser?: ChildTabCloseCoordinator;
  } = {},
): Harness {
  const logger = createMockLogger();
  const rpcHandler = createMockRpcHandler();
  const metadataStore = createMockMetadataStore();
  const statsReader = createMockStatsReader();
  const workspace = createMockWorkspaceProvider({
    folders: opts.workspaceFolders ?? [WORKSPACE],
  });
  const fileSystem = createMockFileSystemProvider();
  const platformInfo = {
    extensionPath: '/ptah-app',
    globalStoragePath: '/ptah-storage',
  } as IPlatformInfo;
  const sentry = createMockSentryService();
  const sdkAdapter = createMockSdkAdapter();
  const chatSession = createMockChatSession();
  const turnState = createMockTurnState();
  const mcpStatus = createMockMcpStatus();
  // The SDK-side half of a rename. `retitle` never rejects in production — it
  // logs and swallows — so the default mock resolves.
  const sessionTitle = { retitle: jest.fn().mockResolvedValue(true) };
  const turnChangeSets = {
    remove: jest.fn<Promise<void>, [string]>().mockResolvedValue(undefined),
  };
  const jsonlReader = createMockJsonlReader(opts.transcriptLines);
  const purge = createMockPurge();

  const handlers = new SessionRpcHandlers(
    logger as unknown as Logger,
    rpcHandler as unknown as RpcHandler,
    metadataStore as unknown as SessionMetadataStore,
    statsReader as unknown as SessionStatsReaderService,
    sentry as unknown as SentryService,
    workspace as unknown as IWorkspaceProvider,
    fileSystem as unknown as IFileSystemProvider,
    platformInfo,
    sdkAdapter as unknown as SdkAgentAdapter,
    chatSession as never,
    turnState as never,
    mcpStatus as never,
    sessionTitle as never,
    turnChangeSets as never,
    jsonlReader as never,
    purge,
    (opts.agentProcessManager ?? null) as never,
    (opts.organization ?? null) as SessionOrganizationService | null,
    (opts.taskIndex ?? null) as TaskIndexService | null,
    (opts.webviewManager ?? null) as never,
    null,
    null,
    (opts.providerSessionRelease ?? null) as never,
    opts.taskLinkResolver ?? null,
    opts.childTabCloser ?? null,
    undefined,
    undefined,
    { assertNotBotOwned: jest.fn().mockResolvedValue(undefined) },
  );

  return {
    handlers,
    logger,
    rpcHandler,
    metadataStore,
    statsReader,
    workspace,
    fileSystem,
    sentry,
    sdkAdapter,
    chatSession,
    turnState,
    mcpStatus,
    sessionTitle,
    turnChangeSets,
    jsonlReader,
    purge,
  };
}

async function call<TResult>(
  h: Harness,
  method: string,
  params: unknown = {},
): Promise<TResult> {
  const response = await h.rpcHandler.handleMessage({
    method,
    params: params as Record<string, unknown>,
    correlationId: `corr-${method}`,
  });
  if (!response.success) {
    throw new Error(`RPC ${method} failed: ${response.error}`);
  }
  return response.data as TResult;
}

function dispatchRemoteRewind(h: Harness, params: Record<string, unknown>) {
  const method = 'session:rewindFiles';
  const rewind = h.rpcHandler.__handlers().get(method);
  if (!rewind) throw new Error('Missing rewind handler');
  const rpc = new RpcHandler(
    h.logger as unknown as Logger,
    undefined,
    undefined,
  );
  rpc.registerMethod(method, rewind);
  return runWithRpcSource(
    { kind: 'remote', deviceId: 'device', clientId: 'client' },
    () =>
      rpc.handleMessage(
        { method, params, correlationId: 'remote-rewind' },
        { diagnostics: 'redacted' },
      ),
  );
}

async function callRaw(
  h: Harness,
  method: string,
  params: unknown = {},
): Promise<{
  success: boolean;
  data?: unknown;
  error?: string;
  errorCode?: string;
}> {
  return h.rpcHandler.handleMessage({
    method,
    params: params as Record<string, unknown>,
    correlationId: `corr-${method}`,
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('SessionRpcHandlers', () => {
  it('routes validated child tab results to the pending coordinator request', async () => {
    const broadcastMessage = jest.fn().mockResolvedValue(undefined);
    const childTabCloser = new ChildTabCloseCoordinator(
      { error: jest.fn() } as unknown as Logger,
      {
        broadcastMessage,
        getActiveWebviews: () => ['main'],
      },
    );
    const h = makeHarness({ childTabCloser });
    h.handlers.register();
    const pending = childTabCloser.closeTabs([{ tabId: 'a', sessionId: null }]);
    const { requestId } = broadcastMessage.mock.calls[0][1];
    const results = [{ tabId: 'a', outcome: 'closed' }];
    await expect(
      call<{ accepted: boolean }>(h, 'session:childTabsCloseResult', {
        requestId,
        results,
      }),
    ).resolves.toEqual({ accepted: true });
    await expect(pending).resolves.toEqual(results);
  });

  it('validates child tab results before checking for a pending request', async () => {
    const h = makeHarness();
    h.handlers.register();
    const method = 'session:childTabsCloseResult';
    const requestId = 'f6154596-2e31-4a32-96e3-287635c042e7';
    const closed = { tabId: 'a', outcome: 'closed' };
    const results = [
      closed,
      { tabId: 'b', outcome: 'not-open' },
      { tabId: 'c', outcome: 'skipped', reason: 'unsent-input' },
    ];
    await expect(
      call<{ accepted: boolean }>(h, method, { requestId, results }),
    ).resolves.toEqual({ accepted: false });
    for (const params of [
      { requestId: 'bad', results },
      { requestId, results, extra: true },
      { requestId, results: Array(51).fill(closed) },
      { requestId, results: [{ ...closed, outcome: 'unknown' }] },
      { requestId, results: [{ ...closed, reason: 'live-turn' }] },
      {
        requestId,
        results: [{ tabId: 'a', outcome: 'skipped', reason: 'unknown' }],
      },
    ]) {
      expect((await callRaw(h, method, params)).errorCode).toBe(
        'INVALID_PARAMS',
      );
    }
  });

  it('validates handoff close results and rejects an unknown request', async () => {
    const h = makeHarness();
    h.handlers.register();
    await expect(
      call<{ accepted: boolean }>(h, 'session:handoffCloseResult', {
        requestId: 'f6154596-2e31-4a32-96e3-287635c042e7',
        outcome: 'closed',
      }),
    ).resolves.toEqual({ accepted: false });
    const invalid = await callRaw(h, 'session:handoffCloseResult', {
      requestId: 'bad',
      outcome: 'closed',
    });
    expect(invalid.success).toBe(false);
    expect(invalid.errorCode).toBe('INVALID_PARAMS');
    const invalidCode = await callRaw(h, 'session:handoffCloseResult', {
      requestId: 'f6154596-2e31-4a32-96e3-287635c042e7',
      outcome: 'blocked',
      blockerCode: 'renderer-provided-text',
    });
    expect(invalidCode.errorCode).toBe('INVALID_PARAMS');
  });
  describe('anchor hint sanitization', () => {
    const sanitize = (value: unknown) => {
      const harness = makeHarness();
      return (
        harness.handlers as unknown as {
          sanitizeAnchorHint(hint: unknown):
            | {
                text: string;
                occurrence: number;
                occurrenceFromEnd?: number;
              }
            | undefined;
        }
      ).sanitizeAnchorHint(value);
    };

    it.each([0, 1])('keeps occurrenceFromEnd %s', (occurrenceFromEnd) => {
      expect(sanitize({ text: 'repeat', occurrenceFromEnd })).toEqual({
        text: 'repeat',
        occurrence: 0,
        occurrenceFromEnd,
      });
    });

    it.each([-1, 1.5, '2'])(
      'drops invalid occurrenceFromEnd %s',
      (occurrenceFromEnd) => {
        expect(sanitize({ text: 'repeat', occurrenceFromEnd })).toEqual({
          text: 'repeat',
          occurrence: 0,
        });
      },
    );

    it('preserves the legacy occurrence field', () => {
      expect(sanitize({ text: 'repeat', occurrence: 2 })).toEqual({
        text: 'repeat',
        occurrence: 2,
      });
    });
  });

  describe('register()', () => {
    it('registers all session RPC methods (incl. fork + rewind)', () => {
      const h = makeHarness();
      h.handlers.register();

      expect(h.rpcHandler.getRegisteredMethods().sort()).toEqual(
        [
          'session:cli-output-page',
          'session:cli-sessions',
          'session:delete',
          'session:forkSession',
          'session:childTabsCloseResult',
          'session:handoffCloseResult',
          'session:list',
          'session:load',
          'session:rename',
          'session:rewindFiles',
          'session:stats-batch',
          'session:status',
          'session:validate',
        ].sort(),
      );
    });
  });

  // -------------------------------------------------------------------------
  // session:list
  // -------------------------------------------------------------------------

  describe('session:list', () => {
    it('rejects workspace paths outside the active workspace (security guard)', async () => {
      const h = makeHarness({ workspaceFolders: [WORKSPACE] });
      h.handlers.register();

      const response = await callRaw(h, 'session:list', {
        workspacePath: '/not/authorized',
        limit: 10,
        offset: 0,
      });

      expect(response.success).toBe(false);
      expect(response.error).toMatch(/workspace-not-authorized/);
      expect(h.metadataStore.getForWorkspace).not.toHaveBeenCalled();
    });

    it('rejects a path that shares a prefix but is NOT a sub-path (separator boundary)', async () => {
      // /fake/workspacebaz must NOT match /fake/workspace
      const h = makeHarness({ workspaceFolders: [WORKSPACE] });
      h.handlers.register();

      const response = await callRaw(h, 'session:list', {
        workspacePath: `${WORKSPACE}baz`,
        limit: 10,
        offset: 0,
      });

      expect(response.success).toBe(false);
      expect(response.error).toMatch(/workspace-not-authorized/);
    });

    it('accepts a workspace path with a trailing slash (exact-folder with separator drift)', async () => {
      const h = makeHarness({ workspaceFolders: [WORKSPACE] });
      h.metadataStore.getForWorkspace.mockResolvedValue([]);
      h.handlers.register();

      const response = await callRaw(h, 'session:list', {
        workspacePath: `${WORKSPACE}/`,
        limit: 10,
        offset: 0,
      });

      expect(response.success).toBe(true);
    });

    it('accepts a sub-path of an open folder (webview sends stale child path)', async () => {
      const h = makeHarness({ workspaceFolders: [WORKSPACE] });
      h.metadataStore.getForWorkspace.mockResolvedValue([]);
      h.handlers.register();

      const response = await callRaw(h, 'session:list', {
        workspacePath: `${WORKSPACE}/subdir/nested`,
        limit: 10,
        offset: 0,
      });

      expect(response.success).toBe(true);
    });

    it('accepts a path with mixed separators (backslash drift from JSON serialization)', async () => {
      const h = makeHarness({ workspaceFolders: [WORKSPACE] });
      h.metadataStore.getForWorkspace.mockResolvedValue([]);
      h.handlers.register();

      // Replace forward slashes with backslashes to simulate Windows serialization drift
      // On POSIX a fully backslashed absolute path is a different relative
      // path under the host reading, so containment refuses it by design
      // (TASK_2026_2424, both readings must agree); drift that stays inside
      // under both readings is still admitted.
      const mixedPath =
        process.platform === 'win32'
          ? WORKSPACE.replace(/\//g, '\\')
          : `${WORKSPACE}/sub\\dir`;
      const response = await callRaw(h, 'session:list', {
        workspacePath: mixedPath,
        limit: 10,
        offset: 0,
      });

      expect(response.success).toBe(true);
    });

    it('paginates metadataStore.getForWorkspace() results and sets hasMore correctly', async () => {
      const h = makeHarness();
      const items = Array.from({ length: 5 }, (_, i) =>
        makeMetadata({
          sessionId: uuidForRow(i),
          name: `Session ${i}`,
          ...(i === 0 ? { providerId: 'openrouter' } : {}),
          lastActiveAt: 1_700_000_000_000 + i,
        }),
      );
      h.metadataStore.getForWorkspace.mockResolvedValue(items);
      h.handlers.register();

      const page1 = await call<{
        sessions: Array<{ id: string; name: string; providerId?: string }>;
        total: number;
        hasMore: boolean;
      }>(h, 'session:list', {
        workspacePath: WORKSPACE,
        limit: 2,
        offset: 0,
      });

      expect(page1.total).toBe(5);
      expect(page1.hasMore).toBe(true);
      expect(page1.sessions).toHaveLength(2);
      expect(page1.sessions[0].id).toBe(uuidForRow(0));
      expect(page1.sessions[0].providerId).toBe('openrouter');
      expect(page1.sessions[1].providerId).toBeUndefined();

      const lastPage = await call<{
        sessions: Array<{ id: string }>;
        total: number;
        hasMore: boolean;
      }>(h, 'session:list', {
        workspacePath: WORKSPACE,
        limit: 2,
        offset: 4,
      });

      expect(lastPage.total).toBe(5);
      expect(lastPage.hasMore).toBe(false);
      expect(lastPage.sessions).toHaveLength(1);
    });

    it('leaves bot sessions out of the list, the total and the pages', async () => {
      const h = makeHarness();
      h.metadataStore.getForWorkspace.mockResolvedValue([
        makeMetadata({ sessionId: uuidForRow(0), name: 'Ordinary 0' }),
        makeMetadata({
          sessionId: uuidForRow(1),
          name: 'Bot by kind',
          sessionKind: 'bot',
        }),
        makeMetadata({
          sessionId: uuidForRow(2),
          name: 'Bot by id',
          botId: 'bot-1',
        }),
        makeMetadata({
          sessionId: uuidForRow(3),
          name: 'Ordinary 3',
          sessionKind: 'ordinary',
        }),
        makeMetadata({ sessionId: uuidForRow(4), name: 'Ordinary 4' }),
      ]);
      h.handlers.register();

      const page1 = await call<{
        sessions: Array<{ id: string }>;
        total: number;
        hasMore: boolean;
      }>(h, 'session:list', { workspacePath: WORKSPACE, limit: 2, offset: 0 });
      const page2 = await call<{
        sessions: Array<{ id: string }>;
        total: number;
        hasMore: boolean;
      }>(h, 'session:list', { workspacePath: WORKSPACE, limit: 2, offset: 2 });

      expect(page1.total).toBe(3);
      expect(page1.hasMore).toBe(true);
      expect(page2.total).toBe(3);
      expect(page2.hasMore).toBe(false);
      expect(
        [...page1.sessions, ...page2.sessions].map((s) => s.id).sort(),
      ).toEqual([uuidForRow(0), uuidForRow(3), uuidForRow(4)].sort());
    });

    it('reports only the bound profile id as accountProfileId', async () => {
      const h = makeHarness();
      const binding: ProviderAccountBinding = {
        version: 1,
        provider: 'claude',
        profileId: 'profile-aaaa1111',
        runId: 'run-00000001',
        routeFingerprint: 'f'.repeat(64),
        routeRevision: 0,
        authEpoch: 0,
        identity: { kind: 'known', ownerKey: 'o'.repeat(32) },
      };
      h.metadataStore.getForWorkspace.mockResolvedValue([
        makeMetadata({ sessionId: uuidForRow(0), accountBinding: binding }),
        makeMetadata({ sessionId: uuidForRow(1) }),
      ]);
      h.handlers.register();

      const page = await call<{
        sessions: Array<{ id: string; accountProfileId?: string }>;
      }>(h, 'session:list', { workspacePath: WORKSPACE, limit: 10, offset: 0 });

      const bound = page.sessions.find((s) => s.id === uuidForRow(0));
      const ambient = page.sessions.find((s) => s.id === uuidForRow(1));
      expect(bound?.accountProfileId).toBe('profile-aaaa1111');
      expect(ambient).toBeDefined();
      expect(ambient).not.toHaveProperty('accountProfileId');
      const wire = JSON.stringify(page.sessions);
      expect(wire).not.toContain('run-00000001');
      expect(wire).not.toContain('f'.repeat(64));
      expect(wire).not.toContain('o'.repeat(32));
    });

    // TASK_2027_045: the list named no provider for a native row without a
    // root providerId, so the rows could not be told apart.
    it('reports the provider and runtime of each row, from the native binding when the row has no providerId', async () => {
      const h = makeHarness();
      const claudeId = uuidForRow(60);
      const codexId = uuidForRow(61);
      const agyId = uuidForRow(62);
      const legacyId = uuidForRow(63);
      h.metadataStore.getForWorkspace.mockResolvedValue([
        { ...makeMetadata({ sessionId: claudeId }), providerId: 'claude-cli' },
        {
          ...makeMetadata({ sessionId: codexId }),
          codexExecution: {
            version: 1,
            sessionId: SessionId.from(codexId),
            runtime: 'codex-app-server',
            providerId: 'openai-codex',
            workspaceId: WORKSPACE,
            codex: { normalizedHome: '/home/codex' },
          },
        },
        {
          ...makeMetadata({ sessionId: agyId }),
          providerSessionExecution: {
            version: 1,
            sessionId: SessionId.from(agyId),
            runtime: 'provider-session',
            providerId: 'antigravity-cli',
            workspaceId: WORKSPACE,
            providerSession: { profile: 'antigravity' },
          },
        },
        makeMetadata({ sessionId: legacyId }),
      ] as SessionMetadata[]);
      h.handlers.register();

      const page = await call<{
        sessions: Array<{ id: string; providerId?: string; runtime?: string }>;
      }>(h, 'session:list', { workspacePath: WORKSPACE });
      const rows = new Map(page.sessions.map((row) => [row.id, row]));

      expect(rows.get(claudeId)).toMatchObject({ providerId: 'claude-cli' });
      expect(rows.get(claudeId)).not.toHaveProperty('runtime');
      expect(rows.get(codexId)).toMatchObject({
        providerId: 'openai-codex',
        runtime: 'codex-app-server',
      });
      expect(rows.get(agyId)).toMatchObject({
        providerId: 'antigravity-cli',
        runtime: 'provider-session',
      });
      expect(rows.get(legacyId)).not.toHaveProperty('providerId');
      expect(rows.get(legacyId)).not.toHaveProperty('runtime');
    });

    it('uses default limit=10 / offset=0 when params omit them', async () => {
      const h = makeHarness();
      h.metadataStore.getForWorkspace.mockResolvedValue([
        makeMetadata({ sessionId: uuidForRow(1) }),
      ]);
      h.handlers.register();

      const result = await call<{
        sessions: Array<{ id: string }>;
        total: number;
      }>(h, 'session:list', { workspacePath: WORKSPACE });

      expect(result.total).toBe(1);
      expect(result.sessions).toHaveLength(1);
    });

    it('includes tokenUsage only when metadata has non-zero token totals', async () => {
      const h = makeHarness();
      const zeroId = uuidForRow(10);
      const nonZeroId = uuidForRow(11);
      h.metadataStore.getForWorkspace.mockResolvedValue([
        makeMetadata({
          sessionId: zeroId,
          totalTokens: { input: 0, output: 0 },
        }),
        makeMetadata({
          sessionId: nonZeroId,
          totalTokens: { input: 100, output: 50 },
        }),
      ]);
      h.handlers.register();

      const result = await call<{
        sessions: Array<{
          id: string;
          tokenUsage?: { input: number; output: number };
        }>;
      }>(h, 'session:list', { workspacePath: WORKSPACE });

      const zero = result.sessions.find((s) => s.id === zeroId);
      const nonzero = result.sessions.find((s) => s.id === nonZeroId);
      expect(zero?.tokenUsage).toBeUndefined();
      expect(nonzero?.tokenUsage).toEqual({ input: 100, output: 50 });
    });

    describe('hasTranscript (Claude CLI transcript retention)', () => {
      // The Claude CLI prunes ~/.claude/projects transcripts after
      // `cleanupPeriodDays` (default 30) while `SessionMetadataStore` is never
      // pruned, so metadata rows outlive their history and open empty. The
      // sidebar needs to label those rows instead of presenting them as
      // ordinary sessions.
      // `os.homedir` is non-configurable under Node, so the real home is used
      // and only `fs` is stubbed — nothing touches the disk either way.
      const PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects');
      /** `WORKSPACE` under the CLI's `[:\\/]` → `-` escaping. */
      const ESCAPED_WORKSPACE_DIR = WORKSPACE.replace(/[:\\/]/g, '-');

      /**
       * Stub the projects directory so `resolveSessionsDir` matches
       * `ESCAPED_WORKSPACE_DIR` exactly, and `listTranscriptIds` sees exactly
       * `presentIds` as surviving transcripts.
       */
      function stubProjectsDir(
        presentIds: string[],
        opts: { projectDirs?: string[] } = {},
      ): void {
        mockAccess.mockResolvedValue(undefined);
        mockReaddir.mockImplementation((async (target: unknown) =>
          String(target) === PROJECTS_DIR
            ? (opts.projectDirs ?? [ESCAPED_WORKSPACE_DIR])
            : presentIds.map(
                (id) => `${id}.jsonl`,
              )) as unknown as typeof fs.readdir);
      }

      it('marks rows whose transcript survived vs. rows the CLI pruned', async () => {
        const h = makeHarness();
        const liveId = uuidForRow(30);
        const prunedId = uuidForRow(31);
        const directId = uuidForRow(41);
        const directPrunedId = uuidForRow(42);
        h.metadataStore.getForWorkspace.mockResolvedValue([
          makeMetadata({ sessionId: liveId, name: 'recent' }),
          makeMetadata({ sessionId: prunedId, name: 'Tribunal: council' }),
          { ...makeMetadata({ sessionId: directId }), providerId: 'anthropic' },
          {
            ...makeMetadata({ sessionId: directPrunedId }),
            providerId: 'anthropic',
          },
        ]);
        stubProjectsDir([liveId, directId]);
        h.handlers.register();

        const result = await call<{
          sessions: Array<{ id: string; hasTranscript?: boolean }>;
        }>(h, 'session:list', { workspacePath: WORKSPACE });

        expect(
          result.sessions.find((s) => s.id === liveId)?.hasTranscript,
        ).toBe(true);
        expect(
          result.sessions.find((s) => s.id === prunedId)?.hasTranscript,
        ).toBe(false);
        expect(
          result.sessions.find((s) => s.id === directId)?.hasTranscript,
        ).toBe(true);
        expect(
          result.sessions.find((s) => s.id === directPrunedId)?.hasTranscript,
        ).toBe(false);
      });

      it.each([false, true])(
        'reports only positive evidence while Claude is generating (file present: %s)',
        async (present) => {
          const h = makeHarness();
          const row = { ...makeMetadata(), providerId: 'claude-cli' };
          h.metadataStore.getForWorkspace.mockResolvedValue([row]);
          h.turnState.get.mockReturnValue(
            makeTurnState({ phase: 'generating', terminalReason: null }),
          );
          stubProjectsDir(present ? [row.sessionId] : []);
          h.handlers.register();

          const result = await call<{
            sessions: Array<{ hasTranscript?: boolean }>;
          }>(h, 'session:list', { workspacePath: WORKSPACE });

          expect(result.sessions[0].hasTranscript).toBe(
            present ? true : undefined,
          );
        },
      );

      it.each([false, true])(
        'ignores Claude files for native runtimes (same ID present: %s)',
        async (collision) => {
          const h = makeHarness();
          const codexId = uuidForRow(35);
          const providerId = uuidForRow(36);
          const claudeId = uuidForRow(38);
          const nonClaude: SessionMetadata[] = [
            {
              ...makeMetadata({ sessionId: codexId }),
              codexExecution: {
                version: 1,
                sessionId: SessionId.from(codexId),
                runtime: 'codex-app-server',
                providerId: 'openai-codex',
                workspaceId: WORKSPACE,
                codex: { normalizedHome: '/home/codex' },
              },
            },
            {
              ...makeMetadata({ sessionId: providerId }),
              providerSessionExecution: {
                version: 1,
                sessionId: SessionId.from(providerId),
                runtime: 'provider-session',
                providerId: 'antigravity-cli',
                workspaceId: WORKSPACE,
                providerSession: { profile: 'antigravity' },
              },
            },
            {
              ...makeMetadata({ sessionId: uuidForRow(40) }),
              codexThread: {
                version: 1,
                contextId: 'native-context',
                processGeneration: 1,
                workspaceId: WORKSPACE,
                profileFingerprint: 'native-profile',
                state: 'inactive',
              },
            },
            {
              ...makeMetadata({ sessionId: uuidForRow(41) }),
              providerSessionThread: {
                nativeSessionId: 'native-session',
                processGeneration: 1,
              },
            },
          ];
          h.metadataStore.getForWorkspace.mockResolvedValue([
            ...nonClaude,
            makeMetadata({ sessionId: claudeId }),
          ]);
          const ids = nonClaude.map((row) => row.sessionId);
          stubProjectsDir(collision ? ids : []);
          h.handlers.register();

          const result = await call<{
            sessions: Array<{ id: string; hasTranscript?: boolean }>;
          }>(h, 'session:list', { workspacePath: WORKSPACE });

          const rows = new Map(result.sessions.map((row) => [row.id, row]));
          expect(rows.get(claudeId)?.hasTranscript).toBe(false);
          for (const id of ids) {
            expect(rows.has(id)).toBe(true);
            expect(rows.get(id)?.hasTranscript).toBeUndefined();
          }
        },
      );

      // Resume runs every row without a native binding on the Claude SDK,
      // whatever its provider id now means to a new session.
      it.each([
        ['a proxy-era Codex row', 'openai-codex'],
        ['a row whose custom provider was removed', 'removed-custom-provider'],
      ])(
        'reports the Claude transcript state of %s',
        async (_label, providerId) => {
          const h = makeHarness();
          const keptId = uuidForRow(37);
          const prunedId = uuidForRow(39);
          h.metadataStore.getForWorkspace.mockResolvedValue([
            { ...makeMetadata({ sessionId: keptId }), providerId },
            { ...makeMetadata({ sessionId: prunedId }), providerId },
          ]);
          stubProjectsDir([keptId]);
          h.handlers.register();

          const result = await call<{
            sessions: Array<{ id: string; hasTranscript?: boolean }>;
          }>(h, 'session:list', { workspacePath: WORKSPACE });

          expect(
            result.sessions.map(({ id, hasTranscript }) => [id, hasTranscript]),
          ).toEqual([
            [keptId, true],
            [prunedId, false],
          ]);
        },
      );

      it('skips Claude directory scans for a native-only page', async () => {
        const h = makeHarness();
        const row = makeMetadata();
        h.metadataStore.getForWorkspace.mockResolvedValue([
          {
            ...row,
            providerId: 'openai-codex',
            codexExecution: {
              version: 1,
              sessionId: SessionId.from(row.sessionId),
              runtime: 'codex-app-server',
              providerId: 'openai-codex',
              workspaceId: WORKSPACE,
              codex: { normalizedHome: '/home/codex' },
            },
          },
        ]);
        stubProjectsDir([]);
        h.handlers.register();

        await call(h, 'session:list', { workspacePath: WORKSPACE });

        expect(mockReaddir).not.toHaveBeenCalled();
      });

      it('indexes child transcripts from their recorded worktree while normal sessions stay in the workspace directory', async () => {
        const h = makeHarness({
          workspaceFolders: [WORKSPACE, '/child-root'],
        });
        const childId = uuidForRow(32);
        const normalId = uuidForRow(33);
        const worktreePath = '/child-root/child';
        const escapedWorktreeDir = worktreePath.replace(/[:\\/]/g, '-');
        const childSessionsDir = path.join(PROJECTS_DIR, escapedWorktreeDir);
        const workspaceSessionsDir = path.join(
          PROJECTS_DIR,
          ESCAPED_WORKSPACE_DIR,
        );
        h.metadataStore.getForWorkspace.mockResolvedValue([
          makeMetadata({
            sessionId: childId,
            workingDirectory: worktreePath,
          }),
          makeMetadata({ sessionId: normalId }),
        ]);
        await h.fileSystem.createDirectory(worktreePath);
        mockAccess.mockResolvedValue(undefined);
        mockReaddir.mockImplementation((async (target: unknown) => {
          const directory = String(target);
          if (directory === PROJECTS_DIR) {
            return [ESCAPED_WORKSPACE_DIR, escapedWorktreeDir];
          }
          if (directory === childSessionsDir) return [`${childId}.jsonl`];
          if (directory === workspaceSessionsDir) return [];
          return [];
        }) as unknown as typeof fs.readdir);
        h.handlers.register();

        const result = await call<{
          sessions: Array<{ id: string; hasTranscript?: boolean }>;
        }>(h, 'session:list', { workspacePath: WORKSPACE });

        expect(
          result.sessions.find((session) => session.id === childId)
            ?.hasTranscript,
        ).toBe(true);
        expect(
          result.sessions.find((session) => session.id === normalId)
            ?.hasTranscript,
        ).toBe(false);
        expect(mockReaddir).toHaveBeenCalledWith(childSessionsDir);
        expect(mockReaddir).toHaveBeenCalledWith(workspaceSessionsDir);
      });

      it('indexes a child transcript under its recorded worktree after the worktree was removed', async () => {
        // The JSONL stays in the escaped worktree directory when the folder
        // is gone, so the row is not "transcript expired".
        const h = makeHarness({
          workspaceFolders: [WORKSPACE, '/child-root'],
        });
        const childId = uuidForRow(34);
        const worktreePath = '/child-root/deleted-child';
        const escapedWorktreeDir = worktreePath.replace(/[:\\/]/g, '-');
        const childSessionsDir = path.join(PROJECTS_DIR, escapedWorktreeDir);
        h.metadataStore.getForWorkspace.mockResolvedValue([
          makeMetadata({
            sessionId: childId,
            workingDirectory: worktreePath,
          }),
        ]);
        mockAccess.mockResolvedValue(undefined);
        mockReaddir.mockImplementation((async (target: unknown) => {
          const directory = String(target);
          if (directory === PROJECTS_DIR) {
            return [ESCAPED_WORKSPACE_DIR, escapedWorktreeDir];
          }
          if (directory === childSessionsDir) return [`${childId}.jsonl`];
          return [];
        }) as unknown as typeof fs.readdir);
        h.handlers.register();

        const result = await call<{
          sessions: Array<{ id: string; hasTranscript?: boolean }>;
        }>(h, 'session:list', { workspacePath: WORKSPACE });

        expect(result.sessions[0].hasTranscript).toBe(true);
        expect(mockReaddir).toHaveBeenCalledWith(childSessionsDir);
      });

      it('falls back to the workspace transcript directory when a removed worktree is outside the open folders', async () => {
        const h = makeHarness({ workspaceFolders: [WORKSPACE] });
        const childId = uuidForRow(34);
        const worktreePath = '/child-root/deleted-child';
        const escapedWorktreeDir = worktreePath.replace(/[:\\/]/g, '-');
        const childSessionsDir = path.join(PROJECTS_DIR, escapedWorktreeDir);
        const workspaceSessionsDir = path.join(
          PROJECTS_DIR,
          ESCAPED_WORKSPACE_DIR,
        );
        h.metadataStore.getForWorkspace.mockResolvedValue([
          makeMetadata({
            sessionId: childId,
            workingDirectory: worktreePath,
          }),
        ]);
        mockAccess.mockResolvedValue(undefined);
        mockReaddir.mockImplementation((async (target: unknown) => {
          const directory = String(target);
          if (directory === PROJECTS_DIR) {
            return [ESCAPED_WORKSPACE_DIR, escapedWorktreeDir];
          }
          if (directory === childSessionsDir) return [`${childId}.jsonl`];
          if (directory === workspaceSessionsDir) return [];
          return [];
        }) as unknown as typeof fs.readdir);
        h.handlers.register();

        const result = await call<{
          sessions: Array<{ id: string; hasTranscript?: boolean }>;
        }>(h, 'session:list', { workspacePath: WORKSPACE });

        expect(result.sessions[0].hasTranscript).toBe(false);
        expect(mockReaddir).not.toHaveBeenCalledWith(childSessionsDir);
        expect(mockReaddir).toHaveBeenCalledWith(workspaceSessionsDir);
      });

      it('reads the sessions directory once regardless of row count', async () => {
        const h = makeHarness();
        const ids = Array.from({ length: 5 }, (_, i) => uuidForRow(40 + i));
        h.metadataStore.getForWorkspace.mockResolvedValue(
          ids.map((sessionId) => makeMetadata({ sessionId })),
        );
        stubProjectsDir(ids);
        h.handlers.register();

        await call(h, 'session:list', { workspacePath: WORKSPACE });

        // One readdir for the projects dir + one for the resolved session dir.
        expect(fs.readdir).toHaveBeenCalledTimes(2);
      });

      it('leaves hasTranscript undefined when the sessions directory is unresolvable', async () => {
        // A wrong verdict is worse than no verdict: without a directory we
        // cannot distinguish "pruned" from "never looked in the right place",
        // so the sidebar must render these as ordinary sessions.
        const h = makeHarness();
        const id = uuidForRow(50);
        h.metadataStore.getForWorkspace.mockResolvedValue([
          makeMetadata({ sessionId: id }),
        ]);
        stubProjectsDir([], { projectDirs: ['-some-other-project'] });
        h.handlers.register();

        const result = await call<{
          sessions: Array<{ id: string; hasTranscript?: boolean }>;
        }>(h, 'session:list', { workspacePath: WORKSPACE });

        expect(result.sessions[0].hasTranscript).toBeUndefined();
      });

      it('does not fall back to a loose basename match when indexing transcripts', async () => {
        // `findSessionFile` tolerates a partial-match guess because a wrong
        // directory just yields "not found". Indexing must not: matching an
        // unrelated project directory would report every live session as
        // pruned.
        const h = makeHarness();
        const id = uuidForRow(60);
        h.metadataStore.getForWorkspace.mockResolvedValue([
          makeMetadata({ sessionId: id }),
        ]);
        stubProjectsDir([], { projectDirs: ['-other-workspace-clone'] });
        h.handlers.register();

        const result = await call<{
          sessions: Array<{ id: string; hasTranscript?: boolean }>;
        }>(h, 'session:list', { workspacePath: WORKSPACE });

        expect(result.sessions[0].hasTranscript).toBeUndefined();
      });

      describe('messageCount (FU-13)', () => {
        const line = (record: Record<string, unknown>): string =>
          JSON.stringify(record);
        const userPrompt = (text: string) =>
          line({ type: 'user', message: { role: 'user', content: text } });
        const assistant = (text: string) =>
          line({
            type: 'assistant',
            message: {
              role: 'assistant',
              content: [{ type: 'text', text }],
            },
          });
        const fileStats = {
          isFile: () => true,
          size: 4_096,
          mtimeMs: 1_700_000_000_000,
        };

        /** Let the background warm (stat, stream, cache write) settle. */
        const settleWarm = async (): Promise<void> => {
          for (let i = 0; i < 5; i++) {
            await new Promise<void>((resolve) => setImmediate(resolve));
          }
        };
        type ListResult = {
          sessions: Array<{
            id: string;
            messageCount: number;
            hasTranscript?: boolean;
          }>;
        };
        const countOf = (result: ListResult, id: string) =>
          result.sessions.find((s) => s.id === id)?.messageCount;

        it('uses stored native count while Claude still uses the transcript counter', async () => {
          const nativeId = uuidForRow(86);
          const claudeId = uuidForRow(87);
          const h = makeHarness({
            transcriptLines: [userPrompt('hi'), assistant('hello')],
          });
          h.metadataStore.getForWorkspace.mockResolvedValue([
            {
              ...makeMetadata({ sessionId: nativeId }),
              codexMessageCount: 6,
              codexExecution: {
                version: 1,
                sessionId: SessionId.from(nativeId),
                runtime: 'codex-app-server',
                providerId: 'openai-codex',
                workspaceId: WORKSPACE,
                codex: { normalizedHome: '/home/codex' },
              },
            },
            makeMetadata({ sessionId: claudeId }),
          ]);
          stubProjectsDir([nativeId, claudeId]);
          mockStat.mockResolvedValue(fileStats as never);
          h.handlers.register();
          const cold = await call<ListResult>(h, 'session:list', {
            workspacePath: WORKSPACE,
          });
          expect(countOf(cold, nativeId)).toBe(6);
          await settleWarm();
          const warm = await call<ListResult>(h, 'session:list', {
            workspacePath: WORKSPACE,
          });
          expect(countOf(warm, nativeId)).toBe(6);
          expect(countOf(warm, claudeId)).toBe(2);
          expect(h.jsonlReader.projectJsonlLines).toHaveBeenCalledTimes(1);
          expect(h.jsonlReader.projectJsonlLines).toHaveBeenCalledWith(
            expect.stringContaining(`${claudeId}.jsonl`),
            expect.any(Function),
            expect.any(Object),
          );
        });

        it('lists a provider session without a transcript scan and with no stored count', async () => {
          const providerId = uuidForRow(88);
          const claudeId = uuidForRow(89);
          const h = makeHarness({
            transcriptLines: [userPrompt('hi'), assistant('hello')],
          });
          h.metadataStore.getForWorkspace.mockResolvedValue([
            {
              ...makeMetadata({ sessionId: providerId }),
              // Only a Codex row reads this field; it never counts here.
              codexMessageCount: 6,
              providerSessionExecution: {
                version: 1,
                sessionId: SessionId.from(providerId),
                runtime: 'provider-session',
                providerId: 'antigravity-cli',
                workspaceId: WORKSPACE,
                providerSession: { profile: 'antigravity' },
              },
            },
            makeMetadata({ sessionId: claudeId }),
          ]);
          stubProjectsDir([providerId, claudeId]);
          mockStat.mockResolvedValue(fileStats as never);
          h.handlers.register();
          await call<ListResult>(h, 'session:list', {
            workspacePath: WORKSPACE,
          });
          await settleWarm();
          const warm = await call<ListResult>(h, 'session:list', {
            workspacePath: WORKSPACE,
          });
          expect(countOf(warm, providerId)).toBe(0);
          expect(countOf(warm, claudeId)).toBe(2);
          expect(h.jsonlReader.projectJsonlLines).toHaveBeenCalledTimes(1);
          expect(h.jsonlReader.projectJsonlLines).not.toHaveBeenCalledWith(
            expect.stringContaining(`${providerId}.jsonl`),
            expect.any(Function),
            expect.any(Object),
          );
        });

        it.each(['openai-codex', 'removed-custom-provider'])(
          'counts the Claude transcript of an unbound %s row',
          async (providerId) => {
            const h = makeHarness({
              transcriptLines: [userPrompt('prompt'), assistant('reply')],
            });
            const id = uuidForRow(84);
            h.metadataStore.getForWorkspace.mockResolvedValue([
              { ...makeMetadata({ sessionId: id }), providerId },
            ]);
            stubProjectsDir([id]);
            mockStat.mockResolvedValue(fileStats as never);
            h.handlers.register();

            await call<ListResult>(h, 'session:list', {
              workspacePath: WORKSPACE,
            });
            await settleWarm();
            const warm = await call<ListResult>(h, 'session:list', {
              workspacePath: WORKSPACE,
            });

            expect(countOf(warm, id)).toBe(2);
          },
        );

        it('returns a cold page at once with 0 and never waits for the reader', async () => {
          const h = makeHarness();
          const id = uuidForRow(83);
          h.metadataStore.getForWorkspace.mockResolvedValue([
            makeMetadata({ sessionId: id }),
          ]);
          stubProjectsDir([id]);
          mockStat.mockResolvedValue(fileStats as never);
          // A transcript read that never finishes must not hold the list.
          h.jsonlReader.projectJsonlLines.mockImplementation(
            () => new Promise(() => undefined),
          );
          h.handlers.register();

          const result = await call<ListResult>(h, 'session:list', {
            workspacePath: WORKSPACE,
          });

          expect(countOf(result, id)).toBe(0);
          expect(result.sessions[0].hasTranscript).toBe(true);
          await settleWarm();
          expect(h.jsonlReader.projectJsonlLines).toHaveBeenCalledTimes(1);
        });

        it('shows the visible prompts and replies on the list after the warm', async () => {
          // What a loaded chat shows: each visible prompt is one message and
          // each run of assistant records between prompts is one reply.
          const h = makeHarness({
            transcriptLines: [
              userPrompt('before compaction'),
              assistant('dropped by the compaction boundary'),
              line({ type: 'system', subtype: 'compact_boundary' }),
              userPrompt('first prompt'),
              assistant('thinking'),
              line({
                type: 'user',
                message: {
                  role: 'user',
                  content: [{ type: 'tool_result', tool_use_id: 't1' }],
                },
              }),
              assistant('same reply after the tool result'),
              line({
                type: 'user',
                isMeta: true,
                message: { role: 'user', content: 'meta' },
              }),
              line({
                type: 'user',
                message: {
                  role: 'user',
                  content: '<command-name>/clear</command-name>',
                },
              }),
              '{not json',
              userPrompt('second prompt'),
              assistant('second reply'),
            ],
          });
          const liveId = uuidForRow(80);
          const prunedId = uuidForRow(81);
          h.metadataStore.getForWorkspace.mockResolvedValue([
            makeMetadata({ sessionId: liveId }),
            makeMetadata({ sessionId: prunedId }),
          ]);
          stubProjectsDir([liveId]);
          mockStat.mockResolvedValue(fileStats as never);
          h.handlers.register();

          const cold = await call<ListResult>(h, 'session:list', {
            workspacePath: WORKSPACE,
          });
          expect(countOf(cold, liveId)).toBe(0);
          await settleWarm();

          const warm = await call<ListResult>(h, 'session:list', {
            workspacePath: WORKSPACE,
          });
          expect(countOf(warm, liveId)).toBe(4);
          expect(countOf(warm, prunedId)).toBe(0);
          expect(h.jsonlReader.projectJsonlLines).toHaveBeenCalledTimes(1);
          expect(h.jsonlReader.projectJsonlLines).toHaveBeenCalledWith(
            path.join(PROJECTS_DIR, ESCAPED_WORKSPACE_DIR, `${liveId}.jsonl`),
            expect.any(Function),
            expect.objectContaining({
              byteLength: fileStats.size,
              signal: expect.any(AbortSignal),
            }),
          );

          // An unchanged file (same size and mtime) is not read again.
          await settleWarm();
          const again = await call<ListResult>(h, 'session:list', {
            workspacePath: WORKSPACE,
          });
          expect(countOf(again, liveId)).toBe(4);
          await settleWarm();
          expect(h.jsonlReader.projectJsonlLines).toHaveBeenCalledTimes(1);
        });

        it('pushes one session:metadataChanged per page warm that changed a count, none when unchanged', async () => {
          // The open list refreshes itself: the webview answers this push with
          // one loadSessions() that keeps its loaded pages.
          const webviewManager = {
            broadcastMessage: jest.fn().mockResolvedValue(undefined),
          };
          const h = makeHarness({
            webviewManager,
            transcriptLines: [userPrompt('hi'), assistant('hello')],
          });
          const firstId = uuidForRow(84);
          const secondId = uuidForRow(85);
          h.metadataStore.getForWorkspace.mockResolvedValue([
            makeMetadata({ sessionId: firstId }),
            makeMetadata({ sessionId: secondId }),
          ]);
          stubProjectsDir([firstId, secondId]);
          mockStat.mockResolvedValue(fileStats as never);
          h.handlers.register();

          await call<ListResult>(h, 'session:list', {
            workspacePath: WORKSPACE,
          });
          expect(webviewManager.broadcastMessage).not.toHaveBeenCalled();
          await settleWarm();

          // Two rows changed, one coalesced push.
          expect(webviewManager.broadcastMessage).toHaveBeenCalledTimes(1);
          expect(webviewManager.broadcastMessage).toHaveBeenCalledWith(
            MESSAGE_TYPES.SESSION_METADATA_CHANGED,
            {
              kind: 'updated',
              sessionId: expect.stringMatching(
                new RegExp(`^(${firstId}|${secondId})$`),
              ),
              workspaceId: WORKSPACE,
            },
          );

          // The refresh that push triggers finds nothing new: no second push.
          const refreshed = await call<ListResult>(h, 'session:list', {
            workspacePath: WORKSPACE,
          });
          expect(countOf(refreshed, firstId)).toBe(2);
          expect(countOf(refreshed, secondId)).toBe(2);
          await settleWarm();
          expect(webviewManager.broadcastMessage).toHaveBeenCalledTimes(1);
        });

        it('does not push when a warm leaves every count at 0', async () => {
          const webviewManager = {
            broadcastMessage: jest.fn().mockResolvedValue(undefined),
          };
          const h = makeHarness({ webviewManager, transcriptLines: [] });
          const id = uuidForRow(86);
          h.metadataStore.getForWorkspace.mockResolvedValue([
            makeMetadata({ sessionId: id }),
          ]);
          stubProjectsDir([id]);
          mockStat.mockResolvedValue(fileStats as never);
          h.handlers.register();

          await call<ListResult>(h, 'session:list', {
            workspacePath: WORKSPACE,
          });
          await settleWarm();

          expect(h.jsonlReader.projectJsonlLines).toHaveBeenCalledTimes(1);
          expect(webviewManager.broadcastMessage).not.toHaveBeenCalled();
        });

        it('keeps messageCount 0 when the transcript cannot be read', async () => {
          const h = makeHarness({ transcriptLines: [userPrompt('hello')] });
          const id = uuidForRow(82);
          h.metadataStore.getForWorkspace.mockResolvedValue([
            makeMetadata({ sessionId: id }),
          ]);
          stubProjectsDir([id]);
          mockStat.mockResolvedValue(fileStats as never);
          h.jsonlReader.projectJsonlLines.mockRejectedValue(
            new Error('EACCES'),
          );
          h.handlers.register();

          await call<ListResult>(h, 'session:list', {
            workspacePath: WORKSPACE,
          });
          await settleWarm();
          const response = await callRaw(h, 'session:list', {
            workspacePath: WORKSPACE,
          });

          expect(response.success).toBe(true);
          const { sessions } = response.data as ListResult;
          expect(sessions[0].messageCount).toBe(0);
          expect(sessions[0].hasTranscript).toBe(true);
          expect(h.logger.debug).toHaveBeenCalledWith(
            'RPC: session:list could not count transcript messages',
            { sessionId: id, error: 'EACCES' },
          );
        });
      });

      it('omits hasTranscript when the sessions directory read throws', async () => {
        const h = makeHarness();
        const id = uuidForRow(70);
        h.metadataStore.getForWorkspace.mockResolvedValue([
          makeMetadata({ sessionId: id }),
        ]);
        mockAccess.mockResolvedValue(undefined);
        mockReaddir.mockRejectedValue(new Error('EACCES'));
        h.handlers.register();

        const response = await callRaw(h, 'session:list', {
          workspacePath: WORKSPACE,
        });

        expect(response.success).toBe(true);
        const sessions = (
          response.data as { sessions: Array<{ hasTranscript?: boolean }> }
        ).sessions;
        expect(sessions[0].hasTranscript).toBeUndefined();
      });
    });

    it('swallows corrupt sessionId rows and returns the valid remainder', async () => {
      // Regression for the identity-audit §4 Priority 3 hardening: a single
      // bad row in the metadata store must not crash the whole list.
      const h = makeHarness();
      const okId = uuidForRow(20);
      h.metadataStore.getForWorkspace.mockResolvedValue([
        makeMetadata({ sessionId: 'tab_legacy_format', name: 'corrupt' }),
        makeMetadata({ sessionId: okId, name: 'good' }),
      ]);
      h.handlers.register();

      const result = await call<{
        sessions: Array<{ id: string; name: string }>;
        total: number;
        hasMore: boolean;
      }>(h, 'session:list', { workspacePath: WORKSPACE });

      // Total still reflects the raw store count (pagination invariants),
      // but the corrupt row is filtered out of the projected result.
      expect(result.total).toBe(2);
      expect(result.sessions).toHaveLength(1);
      expect(result.sessions[0].id).toBe(okId);
      // Reported once per id at warn level, not on every list call.
      await call(h, 'session:list', { workspacePath: WORKSPACE });
      const warns = (h.logger.warn as jest.Mock).mock.calls.filter(([msg]) =>
        String(msg).includes(
          'session:list skipping row with an invalid sessionId',
        ),
      );
      expect(warns).toEqual([
        [
          'RPC: session:list skipping row with an invalid sessionId',
          {
            sessionId: 'tab_legacy_format',
            reason: 'Invalid SessionId format: tab_legacy_format',
          },
        ],
      ]);
      expect(h.logger.error).not.toHaveBeenCalled();
    });

    it('wraps metadataStore errors with "Failed to list sessions:" and reports to Sentry', async () => {
      const h = makeHarness();
      h.metadataStore.getForWorkspace.mockRejectedValue(new Error('disk gone'));
      h.handlers.register();

      const response = await callRaw(h, 'session:list', {
        workspacePath: WORKSPACE,
      });

      expect(response.success).toBe(false);
      expect(response.error).toMatch(/Failed to list sessions/);
      expect(response.error).toMatch(/disk gone/);
      expect(h.sentry.captureException).toHaveBeenCalled();
    });

    // -----------------------------------------------------------------------
    // Organization query + enrichment (TASK_2026_580 A4.1)
    // -----------------------------------------------------------------------

    describe('organization (TASK_2026_580)', () => {
      const ARCHIVED = uuidForRow(100);
      const PINNED = uuidForRow(101);
      const LINKED = uuidForRow(102);

      function storedOrg(
        sessionId: string,
        overrides: Partial<StoredOrganization> = {},
      ): StoredOrganization {
        return {
          sessionId,
          priority: 'normal',
          status: 'active',
          pinned: false,
          worktreePath: null,
          branch: null,
          parentSessionId: null,
          forkOfSessionId: null,
          startedBy: 'user',
          origin: 'chat',
          updatedAt: 1,
          tasks: [],
          prLinks: [],
          todos: null,
          ...overrides,
        };
      }

      /** Newest first, as `getForWorkspace` returns them. */
      function seedRows(h: Harness): void {
        h.metadataStore.getForWorkspace.mockResolvedValue([
          makeMetadata({ sessionId: LINKED, lastActiveAt: 300 }),
          makeMetadata({ sessionId: ARCHIVED, lastActiveAt: 200 }),
          makeMetadata({ sessionId: PINNED, lastActiveAt: 100 }),
        ]);
      }

      function fakeOrganization(available = true): {
        organization: jest.Mocked<FakeOrganization>;
      } {
        const map = new Map<string, StoredOrganization>([
          [ARCHIVED, storedOrg(ARCHIVED, { status: 'archived' })],
          [PINNED, storedOrg(PINNED, { pinned: true, priority: 'urgent' })],
          [
            LINKED,
            storedOrg(LINKED, {
              tasks: [
                {
                  taskId: 'TASK_2026_001',
                  role: 'primary',
                  source: 'user',
                  createdAt: 1,
                  autoRule: null,
                  autoEvidence: null,
                },
                {
                  taskId: 'TASK_2026_GONE',
                  role: 'related',
                  source: 'agent',
                  createdAt: 2,
                  autoRule: null,
                  autoEvidence: null,
                },
              ],
            }),
          ],
        ]);
        return {
          organization: {
            isAvailable: jest.fn().mockReturnValue(available),
            queryWorkspace: jest.fn().mockReturnValue(map),
            countChildren: jest.fn().mockReturnValue(new Map([[LINKED, 2]])),
          },
        };
      }

      function fakeTaskIndex(): jest.Mocked<FakeTaskIndex> {
        return {
          list: jest.fn().mockResolvedValue({
            tasks: [{ id: 'TASK_2026_001' }],
            excluded: [],
            excludedCount: 0,
            specsDirExists: true,
          }),
        } as unknown as jest.Mocked<FakeTaskIndex>;
      }

      type ListResult = {
        sessions: Array<{
          id: string;
          organization?: {
            pinned: boolean;
            status: string;
            childCount: number;
            tasks: Array<{ taskId: string; missing: boolean }>;
          };
          livePhase?: string;
        }>;
        total: number;
        organizationAvailable?: boolean;
      };

      it('VS Code shape (no service): params ignored, flag false, rows unchanged', async () => {
        const h = makeHarness();
        seedRows(h);
        h.handlers.register();

        const result = await call<ListResult>(h, 'session:list', {
          workspacePath: WORKSPACE,
          sort: 'lastActive',
          status: ['archived'],
        });

        expect(result.organizationAvailable).toBe(false);
        expect(result.total).toBe(3);
        expect(result.sessions.map((s) => s.id)).toEqual([
          LINKED,
          ARCHIVED,
          PINNED,
        ]);
        expect(result.sessions.every((s) => s.organization === undefined)).toBe(
          true,
        );
      });

      it('filters Command Center roots before paging and isolates concurrent unfiltered lists', async () => {
        const { organization } = fakeOrganization();
        const h = makeHarness({ organization });
        const agentOnly = uuidForRow(103);
        const noOrg = uuidForRow(104);
        h.metadataStore.getForWorkspace.mockResolvedValue([
          makeMetadata({ sessionId: agentOnly, lastActiveAt: 500 }),
          makeMetadata({ sessionId: ARCHIVED, lastActiveAt: 400 }),
          makeMetadata({ sessionId: noOrg, lastActiveAt: 300 }),
          makeMetadata({ sessionId: LINKED, lastActiveAt: 200 }),
          makeMetadata({ sessionId: PINNED, lastActiveAt: 100 }),
        ]);
        organization.queryWorkspace.mockReturnValue(
          new Map([
            [
              agentOnly,
              storedOrg(agentOnly, {
                origin: 'command-center',
                startedBy: 'agent',
              }),
            ],
            [
              ARCHIVED,
              storedOrg(ARCHIVED, {
                origin: 'command-center',
                parentSessionId: PINNED,
              }),
            ],
            [LINKED, storedOrg(LINKED, { origin: 'command-center' })],
            [
              PINNED,
              storedOrg(PINNED, { origin: 'command-center', pinned: true }),
            ],
          ]),
        );
        h.handlers.register();

        const params = { workspacePath: WORKSPACE, limit: 1 };
        const origin = ['command-center'];
        const [filtered, unfiltered] = await Promise.all([
          call<ListResult>(h, 'session:list', { ...params, origin }),
          call<ListResult>(h, 'session:list', params),
        ]);
        expect(filtered).toMatchObject({
          organizationAvailable: true,
          total: 2,
          hasMore: true,
        });
        expect(filtered.sessions).toMatchObject([
          { id: PINNED, organization: { origin: 'command-center' } },
        ]);
        expect(unfiltered).toMatchObject({ total: 5, hasMore: true });
        expect(unfiltered.sessions.map((session) => session.id)).toEqual([
          agentOnly,
        ]);

        const secondPage = await call<ListResult>(h, 'session:list', {
          ...params,
          origin,
          offset: 1,
        });
        expect(secondPage).toMatchObject({ total: 2, hasMore: false });
        expect(secondPage.sessions.map((session) => session.id)).toEqual([
          LINKED,
        ]);

        const chat = await call<ListResult>(h, 'session:list', {
          ...params,
          origin: ['chat'],
        });
        expect(chat).toMatchObject({ total: 1, hasMore: false });
        expect(chat.sessions).toMatchObject([
          { id: noOrg, organization: { origin: 'chat' } },
        ]);
      });

      it('service present but store not open: flag false and no organization read', async () => {
        const { organization } = fakeOrganization(false);
        const h = makeHarness({ organization });
        seedRows(h);
        h.handlers.register();

        const result = await call<ListResult>(h, 'session:list', {
          workspacePath: WORKSPACE,
        });

        expect(result.organizationAvailable).toBe(false);
        expect(organization.queryWorkspace).not.toHaveBeenCalled();
      });

      it('Electron shape without query params: same rows, order and total, enriched', async () => {
        const { organization } = fakeOrganization();
        const h = makeHarness({ organization, taskIndex: fakeTaskIndex() });
        seedRows(h);
        h.handlers.register();

        const result = await call<ListResult>(h, 'session:list', {
          workspacePath: WORKSPACE,
        });

        expect(result.organizationAvailable).toBe(true);
        expect(result.total).toBe(3);
        expect(result.sessions.map((s) => s.id)).toEqual([
          LINKED,
          ARCHIVED,
          PINNED,
        ]);
        const linked = result.sessions[0].organization;
        expect(linked?.childCount).toBe(2);
        expect(result.sessions[1].organization?.status).toBe('archived');
        expect(result.sessions[2].organization?.pinned).toBe(true);
      });

      it('Electron shape in query mode: archived hidden, pinned first', async () => {
        const { organization } = fakeOrganization();
        const h = makeHarness({ organization, taskIndex: fakeTaskIndex() });
        seedRows(h);
        h.handlers.register();

        const result = await call<ListResult>(h, 'session:list', {
          workspacePath: WORKSPACE,
          sort: 'lastActive',
        });

        expect(result.total).toBe(2);
        expect(result.sessions.map((s) => s.id)).toEqual([PINNED, LINKED]);
      });

      it('flags a linked task missing from the task index (one index read)', async () => {
        const { organization } = fakeOrganization();
        const taskIndex = fakeTaskIndex();
        const h = makeHarness({ organization, taskIndex });
        seedRows(h);
        h.handlers.register();

        const result = await call<ListResult>(h, 'session:list', {
          workspacePath: WORKSPACE,
        });

        expect(taskIndex.list).toHaveBeenCalledTimes(1);
        expect(result.sessions[0].organization?.tasks).toEqual([
          expect.objectContaining({ taskId: 'TASK_2026_001', missing: false }),
          expect.objectContaining({ taskId: 'TASK_2026_GONE', missing: true }),
        ]);
        // Without a TaskLinkResolver, open-root fallback omits searchedWorktrees and resolution.
        for (const task of result.sessions[0].organization?.tasks ?? []) {
          expect(task).not.toHaveProperty('searchedWorktrees');
          expect(task).not.toHaveProperty('resolution');
        }
      });

      it('S1: a task that lives only in the session worktree is not missing and resolves there', async () => {
        const worktree = '/repos/ptah-worktrees/feat-s1';
        const { organization } = fakeOrganization();
        const stored = organization.queryWorkspace(WORKSPACE as never) as Map<
          string,
          StoredOrganization
        >;
        stored.set(LINKED, { ...stored.get(LINKED)!, worktreePath: worktree });
        const taskIndex = fakeTaskIndex();
        const describeWorktrees = jest.fn().mockResolvedValue({
          listed: true,
          worktrees: [
            {
              path: worktree,
              branch: 'feat/s1',
              isMain: false,
              folderNames: ['TASK_2026_GONE'],
            },
          ],
        });
        const visibility: ITaskFolderVisibility = {
          listBeyondWorkspace: jest.fn().mockResolvedValue([]),
          describeWorktrees,
        };
        const taskLinkResolver = new TaskLinkResolver(
          taskIndex as unknown as TaskIndexService,
          visibility,
          createMockLogger() as unknown as Logger,
        );
        const h = makeHarness({ organization, taskIndex, taskLinkResolver });
        seedRows(h);
        h.handlers.register();

        const result = await call<ListResult>(h, 'session:list', {
          workspacePath: WORKSPACE,
        });

        expect(taskIndex.list).toHaveBeenCalledTimes(1);
        expect(describeWorktrees).toHaveBeenCalledTimes(1);
        expect(result.sessions[0].organization?.tasks).toEqual([
          expect.objectContaining({
            taskId: 'TASK_2026_001',
            missing: false,
            resolution: expect.objectContaining({ resolvedFrom: 'main' }),
          }),
          expect.objectContaining({
            taskId: 'TASK_2026_GONE',
            missing: false,
            resolution: {
              resolvedFrom: 'worktree',
              root: worktree,
              branch: 'feat/s1',
              searchedWorktrees: 1,
            },
          }),
        ]);
      });

      it('maps confirmed miss searchedWorktrees and resolution otherWorktrees consistently on session:list', async () => {
        const worktreeA = '/repos/ptah-worktrees/feat-a';
        const worktreeB = '/repos/ptah-worktrees/feat-b';
        const { organization } = fakeOrganization();
        const stored = organization.queryWorkspace(WORKSPACE as never) as Map<
          string,
          StoredOrganization
        >;
        const existing = stored.get(LINKED);
        if (!existing)
          throw new Error('Expected seeded LINKED organization row');
        stored.set(LINKED, { ...existing, worktreePath: worktreeA });
        const taskIndex = fakeTaskIndex();
        const describeWorktrees = jest.fn().mockResolvedValue({
          listed: true,
          worktrees: [
            {
              path: worktreeA,
              branch: 'feat/a',
              isMain: false,
              folderNames: ['TASK_2026_001'],
            },
            {
              path: worktreeB,
              branch: 'feat/b',
              isMain: false,
              folderNames: ['TASK_2026_001'],
            },
          ],
        });
        const visibility: ITaskFolderVisibility = {
          listBeyondWorkspace: jest.fn().mockResolvedValue([]),
          describeWorktrees,
        };
        const taskLinkResolver = new TaskLinkResolver(
          taskIndex as unknown as TaskIndexService,
          visibility,
          createMockLogger() as unknown as Logger,
        );
        const h = makeHarness({ organization, taskIndex, taskLinkResolver });
        seedRows(h);
        h.handlers.register();

        const result = await call<ListResult>(h, 'session:list', {
          workspacePath: WORKSPACE,
        });

        const tasks = result.sessions[0].organization?.tasks ?? [];
        expect(tasks).toEqual([
          expect.objectContaining({
            taskId: 'TASK_2026_001',
            missing: false,
            resolution: {
              resolvedFrom: 'worktree',
              root: worktreeA,
              branch: 'feat/a',
              searchedWorktrees: 2,
              otherWorktreeCount: 1,
              otherWorktrees: ['feat/b'],
            },
          }),
          expect.objectContaining({
            taskId: 'TASK_2026_GONE',
            missing: true,
            searchedWorktrees: 2,
          }),
        ]);
        expect(tasks[0]).not.toHaveProperty('searchedWorktrees');
        expect(tasks[1]).not.toHaveProperty('resolution');
      });

      it('does not read the task index when no page row has links', async () => {
        const { organization } = fakeOrganization();
        const taskIndex = fakeTaskIndex();
        const h = makeHarness({ organization, taskIndex });
        seedRows(h);
        h.handlers.register();

        await call<ListResult>(h, 'session:list', {
          workspacePath: WORKSPACE,
          offset: 1,
          limit: 2,
        });

        expect(taskIndex.list).not.toHaveBeenCalled();
      });

      it('a failing task index marks nothing missing instead of failing the list', async () => {
        const { organization } = fakeOrganization();
        const taskIndex = fakeTaskIndex();
        taskIndex.list.mockRejectedValue(new Error('index gone'));
        const h = makeHarness({ organization, taskIndex });
        seedRows(h);
        h.handlers.register();

        const result = await call<ListResult>(h, 'session:list', {
          workspacePath: WORKSPACE,
        });

        expect(
          result.sessions[0].organization?.tasks.every((t) => !t.missing),
        ).toBe(true);
      });

      it('a throwing task link resolver leaves links unresolved instead of failing the list', async () => {
        const { organization } = fakeOrganization();
        const taskIndex = fakeTaskIndex();
        const resolve = jest
          .fn()
          .mockRejectedValue(new Error('resolver broke'));
        const taskLinkResolver = { resolve } as unknown as TaskLinkResolver;
        const h = makeHarness({ organization, taskIndex, taskLinkResolver });
        seedRows(h);
        h.handlers.register();

        const result = await call<ListResult>(h, 'session:list', {
          workspacePath: WORKSPACE,
        });

        expect(resolve).toHaveBeenCalledTimes(1);
        const tasks = result.sessions[0].organization?.tasks ?? [];
        expect(tasks.length).toBeGreaterThan(0);
        expect(tasks.every((t) => !t.missing && !('resolution' in t))).toBe(
          true,
        );
        expect(h.logger.warn).toHaveBeenCalledWith(
          'RPC: session:list could not resolve linked task folders',
          expect.objectContaining({ error: 'resolver broke' }),
        );
      });

      it('a failing organization read degrades to today’s list with the flag false', async () => {
        const { organization } = fakeOrganization();
        organization.queryWorkspace.mockImplementation(() => {
          throw new Error('SQLITE_CORRUPT');
        });
        const h = makeHarness({ organization });
        seedRows(h);
        h.handlers.register();

        const result = await call<ListResult>(h, 'session:list', {
          workspacePath: WORKSPACE,
          sort: 'lastActive',
        });

        expect(result.organizationAvailable).toBe(false);
        expect(result.total).toBe(3);
        expect(h.sentry.captureException).toHaveBeenCalled();
      });

      it('adds livePhase from the turn-state registry', async () => {
        const h = makeHarness();
        seedRows(h);
        h.turnState.get.mockImplementation((id: string) =>
          id === PINNED ? makeTurnState({ phase: 'generating' }) : undefined,
        );
        h.handlers.register();

        const result = await call<ListResult>(h, 'session:list', {
          workspacePath: WORKSPACE,
        });

        expect(result.sessions.find((s) => s.id === PINNED)?.livePhase).toBe(
          'generating',
        );
        expect(
          result.sessions.find((s) => s.id === LINKED)?.livePhase,
        ).toBeUndefined();
      });

      it.each([
        { status: ['paused'] },
        { sort: 'random' },
        { taskId: '../x' },
        { text: 42 },
      ])('rejects invalid query params %o with INVALID_PARAMS', async (bad) => {
        const h = makeHarness();
        h.handlers.register();

        const response = await callRaw(h, 'session:list', {
          workspacePath: WORKSPACE,
          ...bad,
        });

        expect(response.success).toBe(false);
        expect(response.errorCode).toBe('INVALID_PARAMS');
        expect(h.metadataStore.getForWorkspace).not.toHaveBeenCalled();
      });

      it('logs one [SessionOrganization] warn line when the call exceeds 200 ms', async () => {
        const h = makeHarness();
        seedRows(h);
        const now = jest.spyOn(Date, 'now');
        now.mockReturnValueOnce(1_000).mockReturnValue(1_250);
        h.handlers.register();

        try {
          await call<ListResult>(h, 'session:list', {
            workspacePath: WORKSPACE,
          });
        } finally {
          now.mockRestore();
        }

        const slow = (h.logger.warn as jest.Mock).mock.calls.filter(([msg]) =>
          String(msg).startsWith('[SessionOrganization] session:list took'),
        );
        expect(slow).toHaveLength(1);
      });
    });
  });

  // -------------------------------------------------------------------------
  // session:load
  // -------------------------------------------------------------------------

  describe('session:load', () => {
    it('returns sessionId with empty arrays when metadata exists (validation-only)', async () => {
      const h = makeHarness();
      const loadId = uuidForRow(30);
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({ sessionId: loadId }) as never,
      );
      h.handlers.register();

      const result = await call<{
        sessionId: SessionId;
        messages: unknown[];
        agentSessions: unknown[];
      }>(h, 'session:load', { sessionId: loadId });

      expect(result.sessionId).toBe(loadId);
      expect(result.messages).toEqual([]);
      expect(result.agentSessions).toEqual([]);
    });

    it('fails with "session-not-found" when metadata is absent', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(null);
      h.handlers.register();

      const response = await callRaw(h, 'session:load', {
        sessionId: VALID_SESSION_ID,
      });

      expect(response.success).toBe(false);
      expect(response.error).toMatch(/session-not-found/);
      expect(h.sentry.captureException).toHaveBeenCalled();
    });

    it('rejects load with non-UUID sessionId before touching metadata', async () => {
      const h = makeHarness();
      h.handlers.register();

      const response = await callRaw(h, 'session:load', {
        sessionId: 'tab_legacy_format',
      });

      expect(response.success).toBe(false);
      expect(response.error).toMatch(/invalid-session-id/);
      expect(h.metadataStore.get).not.toHaveBeenCalled();
    });

    it('rejects load when the session workspace is not in the active folders', async () => {
      const h = makeHarness({ workspaceFolders: [WORKSPACE] });
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: '/some/other/workspace',
        }) as never,
      );
      h.handlers.register();

      const response = await callRaw(h, 'session:load', {
        sessionId: VALID_SESSION_ID,
      });

      expect(response.success).toBe(false);
      expect(response.error).toMatch(/unauthorized-workspace/);
    });

    it('fails cleanly when metadata row carries a corrupted (non-UUID) sessionId', async () => {
      // Regression for the identity-audit §4 Priority 3 hardening: corrupt
      // metadata must throw a clean error at the RPC boundary instead of
      // leaking a non-UUID into the frontend's branded surfaces.
      // After SEC-001 fix, the inbound sessionId is validated first, so to
      // exercise the "corrupt metadata row" path we pass a valid UUID at the
      // boundary but stub a metadata row whose stored sessionId is non-UUID.
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: 'tab_legacy_format',
          workspaceId: WORKSPACE,
        }) as never,
      );
      h.handlers.register();

      const response = await callRaw(h, 'session:load', {
        sessionId: VALID_SESSION_ID,
      });

      expect(response.success).toBe(false);
      expect(response.error).toMatch(/Session metadata corrupted/);
      const errorMessages = (h.logger.error as jest.Mock).mock.calls.map(
        ([msg]) => msg as string,
      );
      expect(
        errorMessages.some((m) =>
          m.includes('session:load aborted - metadata row has corrupt'),
        ),
      ).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // session:rename
  // -------------------------------------------------------------------------

  describe('session:rename', () => {
    it('rejects an empty / whitespace-only name before touching the store', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      h.handlers.register();

      const result = await call<{ success: boolean; error?: string }>(
        h,
        'session:rename',
        { sessionId: VALID_SESSION_ID, name: '   ' },
      );

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/between 1 and 200/);
      expect(h.metadataStore.rename).not.toHaveBeenCalled();
    });

    it('rejects names longer than 200 characters', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      h.handlers.register();

      const result = await call<{ success: boolean; error?: string }>(
        h,
        'session:rename',
        { sessionId: VALID_SESSION_ID, name: 'a'.repeat(201) },
      );

      expect(result.success).toBe(false);
      expect(h.metadataStore.rename).not.toHaveBeenCalled();
    });

    it('rejects rename with non-UUID sessionId (invalid-session-id code)', async () => {
      const h = makeHarness();
      h.handlers.register();

      const result = await call<{ success: boolean; error?: string }>(
        h,
        'session:rename',
        { sessionId: 'not-a-uuid', name: 'New Name' },
      );

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/invalid-session-id/);
      expect(h.metadataStore.get).not.toHaveBeenCalled();
      expect(h.metadataStore.rename).not.toHaveBeenCalled();
    });

    it('rejects rename when the session workspace is not in the active folders', async () => {
      const h = makeHarness({ workspaceFolders: [WORKSPACE] });
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: '/some/other/workspace',
        }) as never,
      );
      h.handlers.register();

      const result = await call<{ success: boolean; error?: string }>(
        h,
        'session:rename',
        { sessionId: VALID_SESSION_ID, name: 'New Name' },
      );

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/unauthorized-workspace/);
      expect(h.metadataStore.rename).not.toHaveBeenCalled();
    });

    it('returns "session-not-found" when metadata lookup is null', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(null);
      h.handlers.register();

      const result = await call<{ success: boolean; error?: string }>(
        h,
        'session:rename',
        { sessionId: VALID_SESSION_ID, name: 'New Name' },
      );

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/session-not-found/);
      expect(h.metadataStore.rename).not.toHaveBeenCalled();
    });

    it('trims the name and delegates to metadataStore.rename on success', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      h.handlers.register();

      const result = await call<{ success: boolean }>(h, 'session:rename', {
        sessionId: VALID_SESSION_ID,
        name: '  Shiny New Name  ',
      });

      expect(result.success).toBe(true);
      expect(h.metadataStore.rename).toHaveBeenCalledWith(
        VALID_SESSION_ID,
        'Shiny New Name',
      );
    });

    it('follows the rename through to the SDK session title, with the trimmed name', async () => {
      // The title is the SDK-persisted name a human reads. The REGISTRY name
      // (`--name`) is fixed at spawn and deliberately does NOT follow.
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      h.handlers.register();

      await call<{ success: boolean }>(h, 'session:rename', {
        sessionId: VALID_SESSION_ID,
        name: '  Shiny New Name  ',
      });

      expect(h.sessionTitle.retitle).toHaveBeenCalledWith(
        VALID_SESSION_ID,
        'Shiny New Name',
      );
    });

    it('still succeeds when the SDK retitle fails — a title is a convenience', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      // `retitle` swallows its own failures; this pins that a regression there
      // still cannot fail the user's rename.
      h.sessionTitle.retitle.mockResolvedValue(false);
      h.handlers.register();

      const result = await call<{ success: boolean }>(h, 'session:rename', {
        sessionId: VALID_SESSION_ID,
        name: 'New Name',
      });

      expect(result.success).toBe(true);
      expect(h.metadataStore.rename).toHaveBeenCalled();
    });

    it('does not touch the session title when the rename is rejected', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      h.handlers.register();

      await call<{ success: boolean }>(h, 'session:rename', {
        sessionId: VALID_SESSION_ID,
        name: '   ',
      });

      expect(h.sessionTitle.retitle).not.toHaveBeenCalled();
    });

    it('returns structured failure (not throw) when the store throws', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      h.metadataStore.rename.mockRejectedValue(new Error('storage locked'));
      h.handlers.register();

      const result = await call<{ success: boolean; error?: string }>(
        h,
        'session:rename',
        { sessionId: VALID_SESSION_ID, name: 'New' },
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('storage locked');
      expect(h.sentry.captureException).toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // session:delete
  // -------------------------------------------------------------------------

  describe('session:delete', () => {
    it('returns success=true after deleting metadata when no transcript exists', async () => {
      const h = makeHarness();
      // Workspace-authorized metadata: delete proceeds; the file branch is
      // exercised via findSessionFile() which best-effort no-ops when the
      // ~/.claude/projects directory is absent in the test environment.
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      h.handlers.register();

      const result = await call<{ success: boolean }>(h, 'session:delete', {
        sessionId: VALID_SESSION_ID,
      });

      expect(result.success).toBe(true);
      expect(h.chatSession.recordSessionStop).toHaveBeenCalledWith(
        VALID_SESSION_ID,
      );
      expect(h.metadataStore.delete).toHaveBeenCalledWith(VALID_SESSION_ID);
    });

    it('removes the carry-over copy after the metadata; a failure never fails the delete', async () => {
      const folder = realpathSync(
        mkdtempSync(path.join(tmpdir(), 'ptah-delete-copy-')),
      );
      try {
        const directory = path.join(folder, '.ptah', 'carry-over');
        const copy = path.join(directory, `${VALID_SESSION_ID}.md`);
        const h = makeHarness();
        h.workspace.getWorkspaceFolders.mockReturnValue([folder]);
        // The folder is named by the metadata, which is gone after the delete.
        let row: unknown = makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: folder,
        });
        const stored = row;
        h.metadataStore.get.mockImplementation(async () => row as never);
        h.metadataStore.delete.mockImplementation(async () => {
          expect(existsSync(copy)).toBe(true);
          row = null;
        });
        h.handlers.register();

        mkdirSync(directory, { recursive: true });
        writeFileSync(copy, 'text');
        await expect(
          call(h, 'session:delete', { sessionId: VALID_SESSION_ID }),
        ).resolves.toMatchObject({ success: true });
        expect(existsSync(copy)).toBe(false);

        // A directory in the copy's place cannot be removed as a file.
        row = stored;
        mkdirSync(copy);
        await expect(
          call(h, 'session:delete', { sessionId: VALID_SESSION_ID }),
        ).resolves.toMatchObject({ success: true });
        expect(h.logger.warn).toHaveBeenCalledWith(
          'RPC: session:delete - carry-over copy not removed',
          expect.objectContaining({ sessionId: VALID_SESSION_ID }),
        );
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    });

    it('removes the carry-over copy of a worktree that is not open, but not through a link', async () => {
      const root = realpathSync(
        mkdtempSync(path.join(tmpdir(), 'ptah-delete-copy-')),
      );
      try {
        const worktree = path.join(root, 'worktree');
        const directory = path.join(worktree, '.ptah', 'carry-over');
        const name = `${VALID_SESSION_ID}.md`;
        mkdirSync(directory, { recursive: true });
        writeFileSync(path.join(directory, name), 'text');
        const h = makeHarness();
        h.metadataStore.get.mockResolvedValue(
          makeMetadata({
            sessionId: VALID_SESSION_ID,
            workspaceId: WORKSPACE,
            workingDirectory: worktree,
          }) as never,
        );
        h.handlers.register();
        const remove = () =>
          call(h, 'session:delete', { sessionId: VALID_SESSION_ID });
        await expect(remove()).resolves.toMatchObject({ success: true });
        expect(existsSync(path.join(directory, name))).toBe(false);

        const outside = path.join(root, 'outside');
        mkdirSync(outside);
        writeFileSync(path.join(outside, name), 'text');
        rmSync(directory, { recursive: true });
        symlinkSync(outside, directory, 'junction');
        await expect(remove()).resolves.toMatchObject({ success: true });
        expect(existsSync(path.join(outside, name))).toBe(true);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    it('stops a provider session before its metadata is deleted; Claude rows skip it', async () => {
      const order: string[] = [];
      const providerSessionRelease = {
        release: jest.fn(async () => {
          order.push('release');
        }),
      };
      const h = makeHarness({ providerSessionRelease });
      h.metadataStore.delete.mockImplementation(async () => {
        order.push('delete');
      });
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
          providerSessionExecution: {
            version: 1,
            runtime: 'provider-session',
            sessionId: VALID_SESSION_ID,
            providerId: 'antigravity-cli',
            workspaceId: WORKSPACE,
            providerSession: { profile: 'antigravity' },
          },
        } as never) as never,
      );
      h.handlers.register();

      const result = await call<{ success: boolean }>(h, 'session:delete', {
        sessionId: VALID_SESSION_ID,
      });
      expect(result.success).toBe(true);
      expect(providerSessionRelease.release).toHaveBeenCalledWith(
        VALID_SESSION_ID,
      );
      expect(order).toEqual(['release', 'delete']);

      providerSessionRelease.release.mockClear();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      await call(h, 'session:delete', { sessionId: VALID_SESSION_ID });
      expect(providerSessionRelease.release).not.toHaveBeenCalled();
    });

    it('still deletes a provider session whose release failed', async () => {
      const failure = new Error('agent close failed');
      const providerSessionRelease = {
        release: jest.fn(async () => {
          throw failure;
        }),
      };
      const h = makeHarness({ providerSessionRelease });
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
          providerSessionExecution: { runtime: 'provider-session' },
        } as never) as never,
      );
      h.handlers.register();
      const result = await call<{ success: boolean }>(h, 'session:delete', {
        sessionId: VALID_SESSION_ID,
      });
      expect(result.success).toBe(true);
      expect(h.metadataStore.delete).toHaveBeenCalledWith(VALID_SESSION_ID);
      expect(h.logger.error).toHaveBeenCalledWith(
        'RPC: session:delete - provider session not released',
        failure,
      );
    });

    it("removes the session's turn change sets alongside its metadata", async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      h.handlers.register();

      const result = await call<{ success: boolean }>(h, 'session:delete', {
        sessionId: VALID_SESSION_ID,
      });

      expect(result.success).toBe(true);
      expect(h.turnChangeSets.remove).toHaveBeenCalledWith(VALID_SESSION_ID);
    });

    it('deletes a child transcript from its recorded worktree directory after the worktree was removed', async () => {
      const worktreePath = '/child-root/deleted-child';
      const escapedWorktreeDir = worktreePath.replace(/[:\\/]/g, '-');
      const projectsDir = path.join(os.homedir(), '.claude', 'projects');
      const childSessionsDir = path.join(projectsDir, escapedWorktreeDir);
      const expectedFilePath = path.join(
        childSessionsDir,
        `${VALID_SESSION_ID}.jsonl`,
      );
      const h = makeHarness({
        workspaceFolders: [WORKSPACE],
      });
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
          workingDirectory: worktreePath,
        }) as never,
      );
      mockAccess.mockImplementation(async (target: PathLike) => {
        if (
          String(target) === projectsDir ||
          String(target) === expectedFilePath
        ) {
          return;
        }
        throw new Error('ENOENT');
      });
      mockReaddir.mockImplementation((async (target: unknown) =>
        String(target) === projectsDir
          ? [escapedWorktreeDir]
          : []) as unknown as typeof fs.readdir);
      h.handlers.register();

      const result = await call<{ success: boolean }>(h, 'session:delete', {
        sessionId: VALID_SESSION_ID,
      });

      expect(result.success).toBe(true);
      expect(mockRename).toHaveBeenCalledWith(
        expectedFilePath,
        `${expectedFilePath}.ptah-deleting`,
      );
      expect(mockUnlink).toHaveBeenCalledWith(
        `${expectedFilePath}.ptah-deleting`,
      );
    });

    it('still succeeds and warns when removing the turn change sets fails', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      h.turnChangeSets.remove.mockRejectedValue(new Error('disk full'));
      h.handlers.register();

      const result = await call<{ success: boolean }>(h, 'session:delete', {
        sessionId: VALID_SESSION_ID,
      });

      expect(result.success).toBe(true);
      expect(h.metadataStore.delete).toHaveBeenCalledWith(VALID_SESSION_ID);
      expect(h.logger.warn).toHaveBeenCalledWith(
        'RPC: session:delete - failed to remove turn change sets',
        expect.objectContaining({ sessionId: VALID_SESSION_ID }),
      );
    });

    it('rejects delete with non-UUID sessionId (invalid-session-id code) — SEC-001 guard', async () => {
      const h = makeHarness();
      h.handlers.register();

      const result = await call<{ success: boolean; error?: string }>(
        h,
        'session:delete',
        { sessionId: 'sess-del' },
      );

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/invalid-session-id/);
      expect(h.metadataStore.get).not.toHaveBeenCalled();
      expect(h.metadataStore.delete).not.toHaveBeenCalled();
    });

    it('rejects delete when the session workspace is not in the active folders — SEC-001 cross-workspace guard', async () => {
      const h = makeHarness({ workspaceFolders: [WORKSPACE] });
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: '/some/other/workspace',
        }) as never,
      );
      h.handlers.register();

      const result = await call<{ success: boolean; error?: string }>(
        h,
        'session:delete',
        { sessionId: VALID_SESSION_ID },
      );

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/unauthorized-workspace/);
      expect(h.metadataStore.delete).not.toHaveBeenCalled();
      expect(h.turnChangeSets.remove).not.toHaveBeenCalled();
    });

    it('rejects delete when metadata is missing — SEC-001 session-not-found guard', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(null);
      h.handlers.register();

      const result = await call<{ success: boolean; error?: string }>(
        h,
        'session:delete',
        { sessionId: VALID_SESSION_ID },
      );

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/session-not-found/);
      expect(h.metadataStore.delete).not.toHaveBeenCalled();
    });

    it('returns structured failure (not throw) when metadataStore.get explodes', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockRejectedValue(new Error('disk gone'));
      h.handlers.register();

      const result = await call<{ success: boolean; error?: string }>(
        h,
        'session:delete',
        { sessionId: VALID_SESSION_ID },
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('disk gone');
      expect(h.sentry.captureException).toHaveBeenCalled();
    });

    describe('messaging purge order (Component 10)', () => {
      /** A harness whose session is authorized and whose steps record their order. */
      function purgeHarness(): { h: Harness; order: string[]; file: string } {
        const h = makeHarness();
        const order: string[] = [];
        h.metadataStore.get.mockResolvedValue(
          makeMetadata({
            sessionId: VALID_SESSION_ID,
            workspaceId: WORKSPACE,
          }) as never,
        );
        const record = (name: string) => async () => {
          order.push(name);
        };
        h.purge.beginDelete.mockImplementation(record('beginDelete'));
        h.purge.markMetadataDeleted.mockImplementation(
          record('markMetadataDeleted'),
        );
        h.purge.completeDelete.mockImplementation(async () => {
          order.push('completeDelete');
          return 'purged';
        });
        h.purge.abortDelete.mockImplementation(record('abortDelete'));
        h.metadataStore.delete.mockImplementation(record('metadataDelete'));
        h.turnChangeSets.remove.mockImplementation(
          record('removeTurnChangeSets'),
        );
        // The projects dir exists and holds the session file, so the file step runs.
        const projectsDir = path.join(os.homedir(), '.claude', 'projects');
        const dirName = WORKSPACE.replace(/[:\\/]/g, '-');
        const file = path.join(
          projectsDir,
          dirName,
          `${VALID_SESSION_ID}.jsonl`,
        );
        mockAccess.mockImplementation(async (target: PathLike) => {
          if (String(target) === projectsDir || String(target) === file) return;
          throw new Error('ENOENT');
        });
        // The file step starts by listing the projects directory.
        mockReaddir.mockImplementation((async (target: unknown) => {
          if (String(target) !== projectsDir) return [];
          order.push('deleteFiles');
          return [dirName];
        }) as unknown as typeof fs.readdir);
        mockUnlink.mockResolvedValue(undefined);
        h.handlers.register();
        return { h, order, file };
      }

      afterEach(() => {
        mockAccess.mockReset();
        mockReaddir.mockReset();
        mockUnlink.mockReset();
        mockRename.mockReset().mockResolvedValue(undefined);
      });

      it('freezes, deletes files, then metadata, records it and purges before change sets', async () => {
        const { h, order } = purgeHarness();

        const result = await callRaw(h, 'session:delete', {
          sessionId: VALID_SESSION_ID,
        });

        expect(result).toMatchObject({
          success: true,
          data: { success: true },
        });
        expect(result.data).not.toHaveProperty('messagingCleanup');
        expect(order).toEqual([
          'beginDelete',
          'deleteFiles',
          'metadataDelete',
          'markMetadataDeleted',
          'completeDelete',
          'removeTurnChangeSets',
        ]);
        expect(h.purge.abortDelete).not.toHaveBeenCalled();
      });

      it('fails the RPC and keeps the metadata when the delete intent cannot be saved', async () => {
        const { h } = purgeHarness();
        h.purge.beginDelete.mockRejectedValue(new Error('disk full'));

        const result = await callRaw(h, 'session:delete', {
          sessionId: VALID_SESSION_ID,
        });

        expect(result).toMatchObject({
          success: false,
          errorCode: 'PERSISTENCE_UNAVAILABLE',
        });
        expect(h.metadataStore.delete).not.toHaveBeenCalled();
        expect(h.turnChangeSets.remove).not.toHaveBeenCalled();
        expect(mockUnlink).not.toHaveBeenCalled();
      });

      it('restores the staged transcript and aborts the purge when the metadata delete fails', async () => {
        const { h, order, file } = purgeHarness();
        h.metadataStore.delete.mockRejectedValue(new Error('locked'));

        const result = await call<{ success: boolean; error?: string }>(
          h,
          'session:delete',
          {
            sessionId: VALID_SESSION_ID,
          },
        );

        expect(result).toEqual({ success: false, error: 'locked' });
        expect(order).toEqual(['beginDelete', 'deleteFiles', 'abortDelete']);
        expect(mockRename.mock.calls).toEqual([
          [file, `${file}.ptah-deleting`],
          [`${file}.ptah-deleting`, file],
        ]);
        expect(mockUnlink).not.toHaveBeenCalled();
        expect(h.purge.completeDelete).not.toHaveBeenCalled();
        expect(h.turnChangeSets.remove).not.toHaveBeenCalled();
      });

      it('logs and still reports the metadata error when the transcript cannot be restored', async () => {
        const { h } = purgeHarness();
        h.metadataStore.delete.mockRejectedValue(new Error('locked'));
        mockRename
          .mockResolvedValueOnce(undefined)
          .mockRejectedValueOnce(
            Object.assign(new Error('EBUSY'), { code: 'EBUSY' }),
          );

        const result = await call<{ success: boolean; error?: string }>(
          h,
          'session:delete',
          {
            sessionId: VALID_SESSION_ID,
          },
        );

        expect(result).toEqual({ success: false, error: 'locked' });
        expect(h.purge.abortDelete).toHaveBeenCalledWith(VALID_SESSION_ID);
        expect(h.logger.error).toHaveBeenCalledWith(
          expect.stringContaining('staged transcripts not restored'),
          expect.any(Error),
        );
      });

      it('reports incomplete transcript cleanup when a staged file cannot be removed after the metadata is gone', async () => {
        const { h, file } = purgeHarness();
        mockUnlink.mockRejectedValueOnce(
          Object.assign(new Error('EBUSY'), { code: 'EBUSY' }),
        );

        const result = await call<{
          success: boolean;
          transcriptCleanup?: string;
        }>(h, 'session:delete', {
          sessionId: VALID_SESSION_ID,
        });

        expect(result).toEqual({
          success: true,
          transcriptCleanup: 'incomplete',
        });
        expect(h.metadataStore.delete).toHaveBeenCalledWith(VALID_SESSION_ID);
        expect(h.logger.error).toHaveBeenCalledWith(
          'RPC: session:delete - staged transcript files not removed',
          expect.objectContaining({
            message: expect.stringContaining(`${file}.ptah-deleting`),
          }),
        );
      });

      it('reports pending-retry when the purge does not complete, and still deletes', async () => {
        const { h, order } = purgeHarness();
        h.purge.completeDelete.mockRejectedValue(new Error('index unreadable'));

        const result = await call<{
          success: boolean;
          messagingCleanup?: string;
        }>(h, 'session:delete', {
          sessionId: VALID_SESSION_ID,
        });

        expect(result).toEqual({
          success: true,
          messagingCleanup: 'pending-retry',
        });
        expect(order).toEqual([
          'beginDelete',
          'deleteFiles',
          'metadataDelete',
          'markMetadataDeleted',
          'removeTurnChangeSets',
        ]);
        expect(h.logger.error).toHaveBeenCalledWith(
          'RPC: session:delete - messaging purge left for recovery',
          expect.any(Error),
        );
      });

      it('reports pending-retry when completeDelete resolves with an unfinished purge', async () => {
        const { h } = purgeHarness();
        h.purge.completeDelete.mockResolvedValue('pending-retry');

        const result = await call<{
          success: boolean;
          messagingCleanup?: string;
        }>(h, 'session:delete', {
          sessionId: VALID_SESSION_ID,
        });

        expect(result).toEqual({
          success: true,
          messagingCleanup: 'pending-retry',
        });
      });

      it('continues the delete when the metadata-deleted mark fails', async () => {
        const { h } = purgeHarness();
        h.purge.markMetadataDeleted.mockRejectedValue(new Error('flaky'));

        const result = await call<{ success: boolean }>(h, 'session:delete', {
          sessionId: VALID_SESSION_ID,
        });

        expect(result).toEqual({ success: true });
        expect(h.purge.completeDelete).toHaveBeenCalledWith(VALID_SESSION_ID);
      });

      it('fails visibly, keeps the metadata and unfreezes messaging when the file lookup fails', async () => {
        const { h, order } = purgeHarness();
        mockReaddir.mockRejectedValue(new Error('EPERM'));

        const result = await callRaw(h, 'session:delete', {
          sessionId: VALID_SESSION_ID,
        });

        expect(result).toMatchObject({
          success: false,
          errorCode: 'PERSISTENCE_UNAVAILABLE',
        });
        expect(order).toEqual(['beginDelete', 'abortDelete']);
        expect(h.metadataStore.delete).not.toHaveBeenCalled();
        expect(h.purge.completeDelete).not.toHaveBeenCalled();
        expect(h.turnChangeSets.remove).not.toHaveBeenCalled();
        expect(h.logger.error).toHaveBeenCalledWith(
          'RPC: session:delete - session files not staged',
          expect.any(Error),
        );
      });

      it('never reports success while the transcript remains, and a retry completes the delete', async () => {
        const { h, order } = purgeHarness();
        mockRename.mockRejectedValueOnce(
          Object.assign(new Error('EBUSY'), { code: 'EBUSY' }),
        );

        const first = await callRaw(h, 'session:delete', {
          sessionId: VALID_SESSION_ID,
        });

        expect(first).toMatchObject({
          success: false,
          errorCode: 'PERSISTENCE_UNAVAILABLE',
        });
        expect(h.metadataStore.delete).not.toHaveBeenCalled();
        expect(mockUnlink).not.toHaveBeenCalled();
        expect(h.purge.abortDelete).toHaveBeenCalledWith(VALID_SESSION_ID);

        order.length = 0;
        const second = await callRaw(h, 'session:delete', {
          sessionId: VALID_SESSION_ID,
        });

        expect(second).toMatchObject({
          success: true,
          data: { success: true },
        });
        expect(order).toEqual([
          'beginDelete',
          'deleteFiles',
          'metadataDelete',
          'markMetadataDeleted',
          'completeDelete',
          'removeTurnChangeSets',
        ]);
      });

      it('treats a transcript that is already gone as removed', async () => {
        const { h } = purgeHarness();
        mockRename.mockRejectedValueOnce(
          Object.assign(new Error('ENOENT'), { code: 'ENOENT' }),
        );

        const result = await call<{ success: boolean }>(h, 'session:delete', {
          sessionId: VALID_SESSION_ID,
        });

        expect(result).toEqual({ success: true });
        expect(h.metadataStore.delete).toHaveBeenCalledWith(VALID_SESSION_ID);
        expect(mockUnlink).not.toHaveBeenCalled();
      });
    });
  });

  // -------------------------------------------------------------------------
  // session:validate
  // -------------------------------------------------------------------------

  describe('session:validate', () => {
    it('finds a dotted Windows workspace transcript before a basename decoy', async () => {
      const workspace =
        'D:\\projects\\ptah-extension\\.claude-worktrees\\x\\.ptah\\live-test-ws';
      const encodedDir =
        'D--projects-ptah-extension--claude-worktrees-x--ptah-live-test-ws';
      const decoyDir = 'C--Temp-ptah-live-test-ws-claude';
      const projectsDir = path.join(os.homedir(), '.claude', 'projects');
      const expectedFilePath = path.join(
        projectsDir,
        encodedDir,
        `${VALID_SESSION_ID}.jsonl`,
      );
      const h = makeHarness({ workspaceFolders: [workspace] });
      mockReaddir.mockImplementation(
        async () => [decoyDir, encodedDir] as never,
      );
      mockAccess.mockImplementation(async (target: PathLike) => {
        if (
          String(target) === projectsDir ||
          String(target) === expectedFilePath
        )
          return;
        throw new Error('ENOENT');
      });
      h.handlers.register();

      expect(
        await call<{ exists: boolean; filePath?: string }>(
          h,
          'session:validate',
          {
            sessionId: VALID_SESSION_ID,
            workspacePath: workspace,
          },
        ),
      ).toEqual({ exists: true, filePath: expectedFilePath });
      expect(
        await call<{ exists: boolean }>(h, 'session:validate', {
          sessionId: 'missing-session-id',
          workspacePath: workspace,
        }),
      ).toEqual({ exists: false });
    });

    it('checks every basename candidate for a known session id', async () => {
      const workspace = '/projects/live-test-ws';
      const projectsDir = path.join(os.homedir(), '.claude', 'projects');
      const realDir = 'Z--archive-live-test-ws';
      const expectedFilePath = path.join(
        projectsDir,
        realDir,
        `${VALID_SESSION_ID}.jsonl`,
      );
      const h = makeHarness({ workspaceFolders: [workspace] });
      mockReaddir.mockImplementation(
        async () => ['A--decoy-live-test-ws', realDir] as never,
      );
      mockAccess.mockImplementation(async (target: PathLike) => {
        if (
          String(target) === projectsDir ||
          String(target) === expectedFilePath
        )
          return;
        throw new Error('ENOENT');
      });
      h.handlers.register();
      expect(
        await call<{ exists: boolean; filePath?: string }>(
          h,
          'session:validate',
          {
            sessionId: VALID_SESSION_ID,
            workspacePath: workspace,
          },
        ),
      ).toEqual({ exists: true, filePath: expectedFilePath });
    });

    it.each(['/ws', 'C:\\'])(
      'skips basename guesses for short or root workspace %s',
      async (workspace) => {
        const projectsDir = path.join(os.homedir(), '.claude', 'projects');
        const h = makeHarness({ workspaceFolders: [workspace] });
        mockReaddir.mockImplementation(
          async () => ['A--unrelated-ws', 'B--another-project'] as never,
        );
        mockAccess.mockImplementation(async (target: PathLike) => {
          if (String(target) === projectsDir) return;
          throw new Error('ENOENT');
        });
        h.handlers.register();
        expect(
          await call<{ exists: boolean }>(h, 'session:validate', {
            sessionId: VALID_SESSION_ID,
            workspacePath: workspace,
          }),
        ).toEqual({ exists: false });
        expect(mockAccess).toHaveBeenCalledWith(projectsDir);
        expect(mockAccess).not.toHaveBeenCalledWith(
          path.join(
            projectsDir,
            'A--unrelated-ws',
            `${VALID_SESSION_ID}.jsonl`,
          ),
        );
      },
    );

    it('sorts basename guesses and probes at most 20 candidate files', async () => {
      const workspace = '/projects/live-test-ws';
      const projectsDir = path.join(os.homedir(), '.claude', 'projects');
      const dirs = Array.from(
        { length: 25 },
        (_, i) => `A${String(i).padStart(2, '0')}-live-test-ws`,
      ).reverse();
      const h = makeHarness({ workspaceFolders: [workspace] });
      mockReaddir.mockImplementation(async () => dirs as never);
      mockAccess.mockImplementation(async (target: PathLike) => {
        if (String(target) === projectsDir) return;
        throw new Error('ENOENT');
      });
      h.handlers.register();
      expect(
        await call<{ exists: boolean }>(h, 'session:validate', {
          sessionId: VALID_SESSION_ID,
          workspacePath: workspace,
        }),
      ).toEqual({ exists: false });
      const probes = mockAccess.mock.calls
        .map(([target]) => String(target))
        .filter((target) => target.endsWith(`${VALID_SESSION_ID}.jsonl`));
      expect(probes).toHaveLength(20);
      expect(probes[1]).toBe(
        path.join(projectsDir, 'A00-live-test-ws', `${VALID_SESSION_ID}.jsonl`),
      );
      expect(probes).not.toContain(
        path.join(projectsDir, 'A19-live-test-ws', `${VALID_SESSION_ID}.jsonl`),
      );
    });

    it.each(['exact', 'older'] as const)(
      'recovers only the %s workspace directory, not basename guesses',
      async (variant) => {
        const workspace = '/projects/.ptah/live-test-ws';
        const projectsDir = path.join(os.homedir(), '.claude', 'projects');
        const exactKey = '-projects--ptah-live-test-ws';
        const olderKey = '-projects-.ptah-live-test-ws';
        const selectedKey = variant === 'exact' ? exactKey : olderKey;
        const decoyKey = 'A--decoy-live-test-ws';
        const decoyFile = path.join(
          projectsDir,
          decoyKey,
          `${VALID_SESSION_ID}.jsonl`,
        );
        const h = makeHarness({ workspaceFolders: [workspace] });
        h.metadataStore.get.mockResolvedValue(
          makeMetadata({
            sessionId: VALID_SESSION_ID,
            workspaceId: workspace,
            workingDirectory: workspace,
          }) as never,
        );
        mockReaddir.mockImplementation(
          async (target: unknown) =>
            (String(target) === projectsDir
              ? [decoyKey, selectedKey]
              : []) as never,
        );
        mockAccess.mockImplementation(async (target: PathLike) => {
          if (String(target) === projectsDir || String(target) === decoyFile)
            return;
          throw new Error('ENOENT');
        });
        h.handlers.register();
        expect(
          await call<{ exists: boolean; filePath?: string }>(
            h,
            'session:validate',
            {
              sessionId: VALID_SESSION_ID,
              workspacePath: workspace,
            },
          ),
        ).toEqual({ exists: true, filePath: decoyFile });
        expect(mockReaddir).toHaveBeenCalledWith(
          path.join(projectsDir, selectedKey),
        );
        expect(mockReaddir).not.toHaveBeenCalledWith(
          path.join(projectsDir, decoyKey),
        );
      },
    );

    it('recovers a staged transcript from a case-variant exact directory', async () => {
      const workspace = 'D:\\projects\\.ptah\\live-test-ws';
      const projectsDir = path.join(os.homedir(), '.claude', 'projects');
      const caseVariantKey = 'd--projects--ptah-live-test-ws';
      const sessionDir = path.join(projectsDir, caseVariantKey);
      const sessionFile = path.join(sessionDir, `${VALID_SESSION_ID}.jsonl`);
      const stagedFile = `${sessionFile}.ptah-deleting`;
      let restored = false;
      const h = makeHarness({ workspaceFolders: [workspace] });
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: workspace,
          workingDirectory: workspace,
        }) as never,
      );
      mockReaddir.mockImplementation(
        async (target: unknown) =>
          (String(target) === projectsDir ? [caseVariantKey] : []) as never,
      );
      mockAccess.mockImplementation(async (target: PathLike) => {
        if (
          String(target) === projectsDir ||
          String(target) === stagedFile ||
          (String(target) === sessionFile && restored)
        )
          return;
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      });
      mockCopyFile.mockImplementation(async (source, target) => {
        expect(String(source)).toBe(stagedFile);
        expect(String(target)).toBe(sessionFile);
        restored = true;
      });
      h.handlers.register();

      expect(
        await call<{ exists: boolean; filePath?: string }>(
          h,
          'session:validate',
          {
            sessionId: VALID_SESSION_ID,
            workspacePath: workspace,
          },
        ),
      ).toEqual({ exists: true, filePath: sessionFile });
      expect(mockCopyFile).toHaveBeenCalledWith(
        stagedFile,
        sessionFile,
        expect.any(Number),
      );
      expect(mockUnlink).toHaveBeenCalledWith(stagedFile);
    });

    function nativeMetadata(): SessionMetadata {
      return {
        ...makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }),
        codexExecution: {
          version: 1,
          sessionId: VALID_SESSION_ID as SessionId,
          runtime: 'codex-app-server',
          providerId: 'openai-codex',
          workspaceId: WORKSPACE,
          codex: { normalizedHome: '/home/codex' },
        },
        codexThread: {
          version: 1,
          contextId: 'native-context',
          processGeneration: 1,
          workspaceId: WORKSPACE,
          profileFingerprint: 'native-profile',
          state: 'inactive',
        },
      };
    }

    it('accepts a native Codex session without looking for a Claude JSONL', async () => {
      const h = makeHarness({ workspaceFolders: [WORKSPACE] });
      h.metadataStore.get.mockResolvedValue(nativeMetadata());
      h.handlers.register();
      const result = await call<{ exists: boolean; filePath?: string }>(
        h,
        'session:validate',
        { sessionId: VALID_SESSION_ID, workspacePath: WORKSPACE },
      );
      expect(result).toEqual({ exists: true });
      expect(mockAccess).not.toHaveBeenCalled();
      expect(mockReaddir).not.toHaveBeenCalled();
    });

    it.each(['missing', 'invalid'] as const)(
      'falls through without a valid native thread (%s)',
      async (thread) => {
        const h = makeHarness({ workspaceFolders: [WORKSPACE] });
        const metadata = nativeMetadata();
        h.metadataStore.get.mockResolvedValue({
          ...metadata,
          codexThread:
            thread === 'missing'
              ? undefined
              : {
                  version: 1,
                  contextId: '',
                  processGeneration: 0,
                  workspaceId: WORKSPACE,
                  profileFingerprint: 'native-profile',
                  state: 'inactive',
                },
        });
        h.handlers.register();
        const result = await call<{ exists: boolean }>(h, 'session:validate', {
          sessionId: VALID_SESSION_ID,
          workspacePath: WORKSPACE,
        });
        expect(result).toEqual({ exists: false });
        expect(mockAccess).toHaveBeenCalled();
      },
    );

    const providerSessionExecution: NonNullable<
      SessionMetadata['providerSessionExecution']
    > = {
      version: 1,
      sessionId: VALID_SESSION_ID as SessionId,
      runtime: 'provider-session',
      providerId: 'antigravity-cli',
      workspaceId: WORKSPACE,
      providerSession: { profile: 'antigravity' },
    };

    function providerSessionMetadata(): SessionMetadata {
      return {
        ...makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }),
        providerSessionExecution,
        providerSessionThread: {
          nativeSessionId: 'agy-native-session',
          processGeneration: 1,
        },
      };
    }

    it('accepts a provider session with a stored native id without looking for a Claude JSONL', async () => {
      const h = makeHarness({ workspaceFolders: [WORKSPACE] });
      h.metadataStore.get.mockResolvedValue(providerSessionMetadata());
      h.handlers.register();
      const result = await call<{ exists: boolean; filePath?: string }>(
        h,
        'session:validate',
        { sessionId: VALID_SESSION_ID, workspacePath: WORKSPACE },
      );
      expect(result).toEqual({ exists: true });
      expect(mockAccess).not.toHaveBeenCalled();
      expect(mockReaddir).not.toHaveBeenCalled();
    });

    it.each([
      'missing thread',
      'empty native id',
      'foreign session binding',
      'malformed binding',
    ] as const)(
      'falls through to the JSONL lookup for a provider session with a %s',
      async (variant) => {
        const h = makeHarness({ workspaceFolders: [WORKSPACE] });
        const metadata = providerSessionMetadata();
        h.metadataStore.get.mockResolvedValue({
          ...metadata,
          ...(variant === 'missing thread'
            ? { providerSessionThread: undefined }
            : variant === 'empty native id'
              ? {
                  providerSessionThread: {
                    nativeSessionId: '',
                    processGeneration: 1,
                  },
                }
              : variant === 'foreign session binding'
                ? {
                    providerSessionExecution: {
                      ...providerSessionExecution,
                      sessionId: uuidForRow(5) as SessionId,
                    },
                  }
                : {
                    providerSessionExecution: {
                      ...providerSessionExecution,
                      providerSession: { profile: 'not-a-profile' },
                    } as unknown as SessionMetadata['providerSessionExecution'],
                  }),
        });
        h.handlers.register();
        const result = await call<{ exists: boolean }>(h, 'session:validate', {
          sessionId: VALID_SESSION_ID,
          workspacePath: WORKSPACE,
        });
        expect(result).toEqual({ exists: false });
        expect(mockAccess).toHaveBeenCalled();
      },
    );

    it('keeps the Claude JSONL lookup when native execution is absent', async () => {
      const h = makeHarness({ workspaceFolders: [WORKSPACE] });
      h.metadataStore.get.mockResolvedValue({
        ...nativeMetadata(),
        codexExecution: undefined,
      });
      h.handlers.register();
      const result = await call<{ exists: boolean; filePath?: string }>(
        h,
        'session:validate',
        { sessionId: VALID_SESSION_ID, workspacePath: WORKSPACE },
      );
      expect(result).toEqual({ exists: false });
      expect(mockAccess).toHaveBeenCalled();
    });

    it('rejects unauthorized workspace paths with exists=false (no throw)', async () => {
      const h = makeHarness({ workspaceFolders: [WORKSPACE] });
      h.handlers.register();

      const result = await call<{ exists: boolean }>(h, 'session:validate', {
        sessionId: 'sess-1',
        workspacePath: '/not/authorized',
      });

      expect(result.exists).toBe(false);
    });

    it('returns exists=false when the session file is not present on disk', async () => {
      // We cannot easily stub fs here, but the happy path without a real
      // ~/.claude/projects directory returns exists=false via the internal
      // findSessionFile() best-effort branch.
      const h = makeHarness({ workspaceFolders: [WORKSPACE] });
      h.handlers.register();

      const result = await call<{ exists: boolean }>(h, 'session:validate', {
        sessionId: 'sess-definitely-not-on-disk',
        workspacePath: WORKSPACE,
      });

      expect(result.exists).toBe(false);
    });

    it('finds a child session transcript in its recorded worktree directory', async () => {
      const worktreePath = '/child-root/.ptah/child';
      const h = makeHarness({
        workspaceFolders: [WORKSPACE, '/child-root'],
      });
      const escapedWorktreeDir = '-child-root--ptah-child';
      const projectsDir = path.join(os.homedir(), '.claude', 'projects');
      const expectedFilePath = path.join(
        projectsDir,
        escapedWorktreeDir,
        `${VALID_SESSION_ID}.jsonl`,
      );
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workingDirectory: worktreePath,
        }) as never,
      );
      await h.fileSystem.createDirectory(worktreePath);
      mockAccess.mockImplementation(async (target: PathLike) => {
        if (
          String(target) === projectsDir ||
          String(target) === expectedFilePath
        ) {
          return;
        }
        throw new Error('ENOENT');
      });
      mockReaddir.mockImplementation((async (target: unknown) =>
        String(target) === projectsDir
          ? [escapedWorktreeDir]
          : []) as unknown as typeof fs.readdir);
      h.handlers.register();

      const result = await call<{ exists: boolean; filePath?: string }>(
        h,
        'session:validate',
        { sessionId: VALID_SESSION_ID, workspacePath: WORKSPACE },
      );

      expect(result).toEqual({ exists: true, filePath: expectedFilePath });
      expect(mockAccess).not.toHaveBeenCalledWith(
        path.join(
          projectsDir,
          WORKSPACE.replace(/[:\\/]/g, '-'),
          `${VALID_SESSION_ID}.jsonl`,
        ),
      );
    });

    it('rejects a child transcript when its recorded worktree no longer exists', async () => {
      const worktreePath = '/child-root/deleted-child';
      const h = makeHarness({
        workspaceFolders: [WORKSPACE, '/child-root'],
      });
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workingDirectory: worktreePath,
        }) as never,
      );
      h.handlers.register();

      const result = await call<{ exists: boolean }>(h, 'session:validate', {
        sessionId: VALID_SESSION_ID,
        workspacePath: WORKSPACE,
      });

      expect(result).toEqual({ exists: false });
      expect(h.fileSystem.exists).toHaveBeenCalledWith(worktreePath);
    });
  });

  // -------------------------------------------------------------------------
  // session:cli-sessions
  // -------------------------------------------------------------------------

  describe('session:cli-sessions', () => {
    it('returns [] (and reports Sentry) when metadata is missing — session-not-found path', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(null);
      h.handlers.register();

      const result = await call<{ cliSessions: CliSessionReference[] }>(
        h,
        'session:cli-sessions',
        { sessionId: VALID_SESSION_ID },
      );

      // SEC-005: authorizeSessionAccess throws session-not-found which is
      // caught by the handler and degraded to {cliSessions: []}.
      expect(result.cliSessions).toEqual([]);
      expect(h.sentry.captureException).toHaveBeenCalled();
    });

    it('rejects cli-sessions with non-UUID sessionId — SEC-005 guard', async () => {
      const h = makeHarness();
      h.handlers.register();

      const result = await call<{ cliSessions: CliSessionReference[] }>(
        h,
        'session:cli-sessions',
        { sessionId: 'sess-missing' },
      );

      // Invalid id is treated as a soft failure (handler never bubbles).
      expect(result.cliSessions).toEqual([]);
      expect(h.metadataStore.get).not.toHaveBeenCalled();
    });

    it('rejects cli-sessions when the session workspace is not in the active folders — SEC-005', async () => {
      const h = makeHarness({ workspaceFolders: [WORKSPACE] });
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: '/some/other/workspace',
        }) as never,
      );
      h.handlers.register();

      const result = await call<{ cliSessions: CliSessionReference[] }>(
        h,
        'session:cli-sessions',
        { sessionId: VALID_SESSION_ID },
      );

      expect(result.cliSessions).toEqual([]);
    });

    it('returns [] when metadata has no cliSessions', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      h.handlers.register();

      const result = await call<{ cliSessions: CliSessionReference[] }>(
        h,
        'session:cli-sessions',
        { sessionId: VALID_SESSION_ID },
      );

      expect(result.cliSessions).toEqual([]);
    });

    it('returns ptah-cli entries without a ptahCliId (parity with chat:resume)', async () => {
      const h = makeHarness();
      const realCli: CliSessionReference = {
        cli: 'ptah-cli',
        ptahCliId: 'real-cli-id',
      } as CliSessionReference;
      const mcpSpawned = {
        cli: 'ptah-cli',
        // No ptahCliId — how MCP-spawned agents (tribunal panelists) persist.
      } as CliSessionReference;
      const codex = { cli: 'codex' } as CliSessionReference;

      // `get` still backs the authorization check; the refs themselves come
      // through `getCliSessionsForRestore`, which returns them lean; output is
      // paged separately through `session:cli-output-page` (TASK_2026_411).
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
          cliSessions: [realCli, mcpSpawned, codex],
        }) as never,
      );
      h.metadataStore.getCliSessionsForRestore.mockResolvedValue([
        realCli,
        mcpSpawned,
        codex,
      ]);
      h.handlers.register();

      const result = await call<{ cliSessions: CliSessionReference[] }>(
        h,
        'session:cli-sessions',
        { sessionId: VALID_SESSION_ID },
      );

      expect(h.metadataStore.getCliSessionsForRestore).toHaveBeenCalledWith(
        VALID_SESSION_ID,
      );
      expect(result.cliSessions).toEqual([realCli, mcpSpawned, codex]);
    });

    describe("agent records go under the session's own folder (PTAH-37)", () => {
      const OTHER_PROJECT = `${TEST_ROOT}/other-project`;
      const refs = [{ cli: 'codex', agentId: 'agent-1' }] as never[];

      function restoreHarness(): {
        h: Harness;
        restoreAgents: jest.Mock;
      } {
        const restoreAgents = jest.fn().mockReturnValue(1);
        // WORKSPACE is the active folder; the session belongs to OTHER_PROJECT.
        const h = makeHarness({
          workspaceFolders: [WORKSPACE, OTHER_PROJECT],
          agentProcessManager: { restoreAgents },
        });
        h.workspace.getWorkspaceRoot.mockReturnValue(WORKSPACE);
        h.metadataStore.get.mockResolvedValue(
          makeMetadata({
            sessionId: VALID_SESSION_ID,
            workspaceId: OTHER_PROJECT,
          }) as never,
        );
        h.metadataStore.getCliSessionsForRestore.mockResolvedValue(refs);
        h.handlers.register();
        return { h, restoreAgents };
      }

      it('files restored agents under the session project, not the active one', async () => {
        const { h, restoreAgents } = restoreHarness();
        h.fileSystem.exists.mockResolvedValue(true);

        const result = await call<{ cliSessions: CliSessionReference[] }>(
          h,
          'session:cli-sessions',
          { sessionId: VALID_SESSION_ID },
        );

        expect(result.cliSessions).toEqual(refs);
        expect(restoreAgents).toHaveBeenCalledWith(
          refs,
          OTHER_PROJECT,
          VALID_SESSION_ID,
        );
      });

      it('keeps the cards but skips the registry when the folder is gone', async () => {
        const { h, restoreAgents } = restoreHarness();
        h.metadataStore.get.mockResolvedValue(
          makeMetadata({
            sessionId: VALID_SESSION_ID,
            workspaceId: OTHER_PROJECT,
            workingDirectory: join(OTHER_PROJECT, 'removed-child'),
          }) as never,
        );

        const result = await call<{ cliSessions: CliSessionReference[] }>(
          h,
          'session:cli-sessions',
          { sessionId: VALID_SESSION_ID },
        );

        expect(result.cliSessions).toEqual(refs);
        expect(restoreAgents).not.toHaveBeenCalled();
      });

      it('returns the cards only after the recovered output write settled', async () => {
        let land = (): void => undefined;
        let markWaiting = (): void => undefined;
        const waiting = new Promise<void>((resolve) => {
          markWaiting = resolve;
        });
        const awaitRecoveredOutput = jest.fn(
          () =>
            new Promise<void>((resolve) => {
              land = resolve;
              markWaiting();
            }),
        );
        const restoreAgents = jest.fn().mockReturnValue(1);
        const h = makeHarness({
          workspaceFolders: [WORKSPACE, OTHER_PROJECT],
          agentProcessManager: {
            restoreAgents,
            awaitRecoveredOutput,
            findAgentInfo: jest.fn().mockReturnValue(undefined),
          },
        });
        h.workspace.getWorkspaceRoot.mockReturnValue(WORKSPACE);
        h.metadataStore.get.mockResolvedValue(
          makeMetadata({
            sessionId: VALID_SESSION_ID,
            workspaceId: OTHER_PROJECT,
          }) as never,
        );
        h.metadataStore.getCliSessionsForRestore.mockResolvedValue(refs);
        h.fileSystem.exists.mockResolvedValue(true);
        h.handlers.register();

        let answered = false;
        const pending = call<{ cliSessions: CliSessionReference[] }>(
          h,
          'session:cli-sessions',
          { sessionId: VALID_SESSION_ID },
        ).then((result) => {
          answered = true;
          return result;
        });
        // The handler is now parked on the recovered-output wait.
        await waiting;
        expect(awaitRecoveredOutput).toHaveBeenCalledWith(['agent-1']);
        expect(answered).toBe(false);
        land();
        const result = await pending;
        expect(result.cliSessions).toEqual(refs);
      });
    });

    it('returns [] and captures to Sentry when the store throws (never bubbles)', async () => {
      const h = makeHarness();
      h.metadataStore.getCliSessionsForRestore.mockRejectedValue(
        new Error('store boom'),
      );
      h.handlers.register();

      const result = await call<{ cliSessions: CliSessionReference[] }>(
        h,
        'session:cli-sessions',
        { sessionId: VALID_SESSION_ID },
      );

      expect(result.cliSessions).toEqual([]);
      expect(h.sentry.captureException).toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // session:cli-output-page
  // -------------------------------------------------------------------------

  describe('session:cli-output-page', () => {
    const AGENT_ID = 'agent-output-1';
    const authorizedMetadata = makeMetadata({
      sessionId: VALID_SESSION_ID,
      workspaceId: WORKSPACE,
      cliSessions: [{ agentId: AGENT_ID, cli: 'codex' } as CliSessionReference],
    });

    it('authorizes the session and forwards cursor and maxBytes exactly', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(authorizedMetadata as never);
      h.metadataStore.getAgentOutputPage.mockResolvedValue({
        items: [],
        nextCursor: 'next-2',
        done: false,
      });
      h.handlers.register();

      const result = await call<{
        items: readonly unknown[];
        nextCursor: string | null;
        done: boolean;
      }>(h, 'session:cli-output-page', {
        sessionId: VALID_SESSION_ID,
        agentId: AGENT_ID,
        cursor: 'cursor-1',
        maxBytes: 32 * 1024,
      });

      expect(h.metadataStore.getAgentOutputPage).toHaveBeenCalledWith(
        AGENT_ID,
        'cursor-1',
        32 * 1024,
        VALID_SESSION_ID,
      );
      expect(result).toEqual({ items: [], nextCursor: 'next-2', done: false });
    });

    it('rejects a session outside the active workspace before reading output', async () => {
      const h = makeHarness({ workspaceFolders: [WORKSPACE] });
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: '/not/authorized',
          cliSessions: authorizedMetadata.cliSessions,
        }) as never,
      );
      h.handlers.register();

      const response = await callRaw(h, 'session:cli-output-page', {
        sessionId: VALID_SESSION_ID,
        agentId: AGENT_ID,
        maxBytes: 4096,
      });

      expect(response.success).toBe(false);
      expect(h.metadataStore.getAgentOutputPage).not.toHaveBeenCalled();
    });

    it('rejects output not referenced by the authorized session', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(authorizedMetadata as never);
      h.handlers.register();

      const response = await callRaw(h, 'session:cli-output-page', {
        sessionId: VALID_SESSION_ID,
        agentId: 'agent-not-in-session',
        maxBytes: 4096,
      });

      expect(response.success).toBe(false);
      expect(response.errorCode).toBe('INVALID_PARAMS');
      expect(h.metadataStore.getAgentOutputPage).not.toHaveBeenCalled();
    });

    it('maps a stale output cursor to OUTPUT_CURSOR_STALE without the thrown message', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(authorizedMetadata as never);
      const thrown = new AgentOutputCursorStaleError(AGENT_ID);
      thrown.message = 'internal-cursor-detail s3.9 secret-content';
      h.metadataStore.getAgentOutputPage.mockRejectedValue(thrown);
      h.handlers.register();

      const response = await callRaw(h, 'session:cli-output-page', {
        sessionId: VALID_SESSION_ID,
        agentId: AGENT_ID,
        cursor: 's3.9',
        maxBytes: 4096,
      });

      expect(response.success).toBe(false);
      expect(response.errorCode).toBe('OUTPUT_CURSOR_STALE');
      expect(response.error).toBe('Agent output changed');
      expect(JSON.stringify(response)).not.toContain(thrown.message);
    });

    it('maps an oversized stored value to a fixed user error without the thrown message', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(authorizedMetadata as never);
      const thrown = new StateStorageValueTooLargeError(
        'ptah.agentOutput.agent-output-1',
        9_999_999,
      );
      thrown.message = 'ptah.agentOutput.agent-output-1 secret-content';
      h.metadataStore.getAgentOutputPage.mockRejectedValue(thrown);
      h.handlers.register();

      const response = await callRaw(h, 'session:cli-output-page', {
        sessionId: VALID_SESSION_ID,
        agentId: AGENT_ID,
        maxBytes: 4096,
      });

      expect(response.success).toBe(false);
      expect(response.errorCode).toBe('PERSISTENCE_UNAVAILABLE');
      expect(response.error).toBe('Agent output is too large to load');
      expect(JSON.stringify(response)).not.toContain(thrown.message);
      expect(JSON.stringify(response)).not.toContain('ptah.agentOutput');
    });

    it('maps an oversized session metadata read to the same fixed user error', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockRejectedValue(
        new StateStorageValueTooLargeError('ptah.sessionMetadata', 9_999_999),
      );
      h.handlers.register();

      const response = await callRaw(h, 'session:cli-output-page', {
        sessionId: VALID_SESSION_ID,
        agentId: AGENT_ID,
        maxBytes: 4096,
      });

      expect(response.success).toBe(false);
      expect(response.errorCode).toBe('PERSISTENCE_UNAVAILABLE');
      expect(h.metadataStore.getAgentOutputPage).not.toHaveBeenCalled();
    });

    it('keeps the existing behaviour for any other output page failure', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(authorizedMetadata as never);
      h.metadataStore.getAgentOutputPage.mockRejectedValue(
        new Error('store boom'),
      );
      h.handlers.register();

      const response = await callRaw(h, 'session:cli-output-page', {
        sessionId: VALID_SESSION_ID,
        agentId: AGENT_ID,
        maxBytes: 4096,
      });

      expect(response.success).toBe(false);
      expect(response.errorCode).toBeUndefined();
      expect(response.error).toBe('store boom');
    });

    it('keeps the actual serialized RpcHandler success envelope bounded', async () => {
      const h = makeHarness();
      const content = '界'.repeat(80_000);
      h.metadataStore.get.mockResolvedValue(authorizedMetadata as never);
      h.metadataStore.getAgentOutputPage.mockResolvedValue({
        items: [{ tag: 'segment', value: { type: 'text', content } }],
        nextCursor: '1',
        done: false,
      });
      h.handlers.register();

      const correlationId = '0'.repeat(64);
      const response = await h.rpcHandler.handleMessage({
        method: 'session:cli-output-page',
        params: {
          sessionId: VALID_SESSION_ID,
          agentId: AGENT_ID,
          maxBytes: 256 * 1024,
        },
        correlationId,
      });

      expect(response.success).toBe(true);
      expect(
        Buffer.byteLength(JSON.stringify(response), 'utf8'),
      ).toBeLessThanOrEqual(256 * 1024);
    });
  });

  // -------------------------------------------------------------------------
  // session:stats-batch
  // -------------------------------------------------------------------------

  describe('session:stats-batch', () => {
    type StatsPage = {
      sessionStats: Array<SessionStatsReadEntry & { cliAgents?: string[] }>;
      scope?: string;
      since?: number;
      until?: number;
    };

    it('serves the reader entries in order and adds deduped cliAgents to non-error rows', async () => {
      const h = makeHarness();
      const ok = uuidForRow(1);
      const empty = uuidForRow(2);
      const failed = uuidForRow(3);
      h.statsReader.readStats.mockResolvedValue([
        statsEntry({
          sessionId: ok,
          totalCost: 1.23,
          messageCount: 7,
          pricingCoverage: 'full',
        }),
        statsEntry({ sessionId: empty, status: 'empty' }),
        statsEntry({ sessionId: failed, status: 'error', coverage: 'partial' }),
      ]);
      h.metadataStore.get.mockImplementation(async (id: string) =>
        id === ok
          ? (makeMetadata({
              sessionId: ok,
              cliSessions: [
                { cli: 'copilot' } as CliSessionReference,
                { cli: 'codex' } as CliSessionReference,
                { cli: 'codex' } as CliSessionReference,
              ],
            }) as never)
          : null,
      );
      h.handlers.register();

      const result = await call<StatsPage>(h, 'session:stats-batch', {
        sessionIds: [ok, empty, failed],
        workspacePath: WORKSPACE,
      });

      expect(result.scope).toBe('current-context');
      expect(result.sessionStats.map((s) => s.status)).toEqual([
        'ok',
        'empty',
        'error',
      ]);
      expect(result.sessionStats[0].totalCost).toBe(1.23);
      expect(result.sessionStats[0].pricingCoverage).toBe('full');
      expect(result.sessionStats[0].cliAgents?.sort()).toEqual([
        'codex',
        'copilot',
      ]);
      expect(result.sessionStats[1].cliAgents).toEqual([]);
      expect(result.sessionStats[2].cliAgents).toBeUndefined();
    });

    it('defaults to current-context and passes an abort signal', async () => {
      const h = makeHarness();
      h.statsReader.readStats.mockResolvedValue([]);
      h.handlers.register();

      await call(h, 'session:stats-batch', {
        sessionIds: [VALID_SESSION_ID],
        workspacePath: WORKSPACE,
      });

      expect(h.statsReader.readStats).toHaveBeenCalledWith({
        sessionIds: [VALID_SESSION_ID],
        workspacePath: WORKSPACE,
        scope: { kind: 'current-context' },
        signal: expect.any(AbortSignal),
      });
    });

    it('forwards a range scope and echoes it on the page', async () => {
      const h = makeHarness();
      h.statsReader.readStats.mockResolvedValue([]);
      h.handlers.register();

      const result = await call<StatsPage>(h, 'session:stats-batch', {
        sessionIds: [VALID_SESSION_ID],
        workspacePath: WORKSPACE,
        scope: 'range',
        since: 1_000,
        until: 2_000,
      });

      expect(h.statsReader.readStats).toHaveBeenCalledWith(
        expect.objectContaining({
          scope: { kind: 'range', since: 1_000, until: 2_000 },
        }),
      );
      expect(result).toEqual({
        sessionStats: [
          expect.objectContaining({
            sessionId: VALID_SESSION_ID,
            status: 'error',
            coverage: 'partial',
            scope: 'range',
          }),
        ],
        scope: 'range',
        since: 1_000,
        until: 2_000,
      });
    });

    it.each([
      [
        'more than 20 ids',
        { sessionIds: Array.from({ length: 21 }, (_, i) => uuidForRow(i)) },
      ],
      ['a non-UUID id', { sessionIds: ['sess-ok'] }],
      [
        'a range without until',
        { sessionIds: [VALID_SESSION_ID], scope: 'range', since: 1 },
      ],
      [
        'since after until',
        { sessionIds: [VALID_SESSION_ID], scope: 'range', since: 5, until: 4 },
      ],
      [
        'a range bound on current-context',
        { sessionIds: [VALID_SESSION_ID], since: 1 },
      ],
      ['an unknown key', { sessionIds: [VALID_SESSION_ID], untill: 4 }],
    ])(
      'rejects %s as INVALID_PARAMS before reading',
      async (_label, params) => {
        const h = makeHarness();
        h.handlers.register();

        const response = await callRaw(h, 'session:stats-batch', {
          workspacePath: WORKSPACE,
          ...params,
        });

        expect(response.success).toBe(false);
        expect(response.errorCode).toBe('INVALID_PARAMS');
        expect(h.statsReader.readStats).not.toHaveBeenCalled();
      },
    );

    it('accepts exactly 20 ids', async () => {
      const h = makeHarness();
      h.statsReader.readStats.mockResolvedValue([]);
      h.handlers.register();

      const response = await callRaw(h, 'session:stats-batch', {
        sessionIds: Array.from({ length: 20 }, (_, i) => uuidForRow(i)),
        workspacePath: WORKSPACE,
      });

      expect(response.success).toBe(true);
    });

    it('keeps a row when its metadata read fails', async () => {
      const h = makeHarness();
      h.statsReader.readStats.mockResolvedValue([
        statsEntry({ sessionId: VALID_SESSION_ID }),
      ]);
      h.metadataStore.get.mockRejectedValue(new Error('store unavailable'));
      h.handlers.register();

      const result = await call<StatsPage>(h, 'session:stats-batch', {
        sessionIds: [VALID_SESSION_ID],
        workspacePath: WORKSPACE,
      });

      expect(result.sessionStats[0].status).toBe('ok');
      expect(result.sessionStats[0].cliAgents).toEqual([]);
    });

    // b4 code-logic review, failure mode 3: the transport returns a plain
    // Error's message verbatim, so an unexpected reader rejection must be
    // replaced by a fixed message before it leaves the handler.
    it('returns a fixed message when the reader rejects unexpectedly, keeping the detail internal', async () => {
      const h = makeHarness();
      const internal = new Error(
        'EACCES: permission denied, open /home/someone/.claude/projects/x.jsonl',
      );
      h.statsReader.readStats.mockRejectedValue(internal);
      h.handlers.register();

      const response = await callRaw(h, 'session:stats-batch', {
        sessionIds: [VALID_SESSION_ID],
        workspacePath: WORKSPACE,
      });

      expect(response.success).toBe(false);
      expect(response.error).toBe('Failed to read session stats');
      expect(response.error).not.toContain('EACCES');
      expect(response.errorCode).toBeUndefined();
      expect(h.logger.error).toHaveBeenCalledWith(
        expect.stringContaining('session:stats-batch failed'),
        internal,
      );
      expect(h.sentry.captureException).toHaveBeenCalledWith(internal, {
        errorSource: 'SessionRpcHandlers.registerSessionStatsBatch',
      });
    });

    it('keeps the code and message of an RpcUserError the reader rejects with', async () => {
      const h = makeHarness();
      h.statsReader.readStats.mockRejectedValue(
        new RpcUserError(
          'Invalid session:stats-batch params (sessionIds)',
          'INVALID_PARAMS',
        ),
      );
      h.handlers.register();

      const response = await callRaw(h, 'session:stats-batch', {
        sessionIds: [VALID_SESSION_ID],
        workspacePath: WORKSPACE,
      });

      expect(response.success).toBe(false);
      expect(response.errorCode).toBe('INVALID_PARAMS');
      expect(response.error).toBe(
        'Invalid session:stats-batch params (sessionIds)',
      );
      expect(h.sentry.captureException).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // session:stats-batch source contract (TASK_2026_411 B4)
  //
  // The stats page used to replay whole transcripts through the history
  // reader. Mock-level tests cannot prove the handler no longer CAN, so this
  // reads the handler source itself.
  // -------------------------------------------------------------------------

  describe('session:stats-batch source contract', () => {
    const source: string = jest
      .requireActual<typeof import('fs')>('fs')
      .readFileSync(path.join(__dirname, 'session-rpc.handlers.ts'), 'utf8');

    it('names neither the history reader nor its replay method anywhere in the handler', () => {
      expect(source).not.toContain('readSessionHistory');
      expect(source).not.toContain('SessionHistoryReaderService');
      expect(source).not.toContain('SDK_SESSION_HISTORY_READER');
    });

    it('serves stats-batch through the stats reader', () => {
      const start = source.indexOf('private registerSessionStatsBatch(');
      const end = source.indexOf('private async cliAgentsFor(');
      expect(start).toBeGreaterThan(-1);
      expect(end).toBeGreaterThan(start);
      expect(source.slice(start, end)).toContain('this.statsReader.readStats(');
    });
  });

  // -------------------------------------------------------------------------
  // session:forkSession
  // -------------------------------------------------------------------------

  describe('session:forkSession', () => {
    function piHarness(withBranches = true) {
      const branches = {
        fork: jest
          .fn()
          .mockReturnValue({ nativeId: 'new-native', discard: jest.fn() }),
        rewind: jest
          .fn()
          .mockReturnValue({ canRewind: true, filesChanged: [] }),
        remove: jest.fn(),
      };
      const providerSessionRelease = {
        release: jest.fn(),
        ...(withBranches ? { branches } : {}),
      };
      const h = makeHarness({ providerSessionRelease });
      const update = jest.fn();
      Object.assign(h.metadataStore, {
        updateProviderSessionExecution: update,
      });
      const sessionId = VALID_SESSION_ID;
      const userMessageId = 'turn:user:entry/message';
      const execution = {
        version: 1,
        sessionId,
        runtime: 'provider-session',
        providerId: 'ptah-pi',
        workspaceId: normalizeCodexWorkspaceKey(WORKSPACE, process.platform),
        providerSession: { profile: 'pi' },
      };
      h.metadataStore.get.mockResolvedValue({
        ...makeMetadata({ sessionId }),
        providerId: 'ptah-pi',
        providerSessionExecution: execution,
        providerSessionThread: {
          nativeSessionId: 'native',
          processGeneration: 1,
        },
      } as never);
      h.handlers.register();
      return { h, branches, sessionId, userMessageId, update, execution };
    }

    it('keeps Pi metadata on journal removal failure and allows a retry', async () => {
      const { h, branches, sessionId } = piHarness();
      branches.remove.mockImplementationOnce(() => {
        throw new Error('journal busy');
      });
      expect(await call(h, 'session:delete', { sessionId })).toMatchObject({
        success: false,
      });
      expect(h.metadataStore.delete).not.toHaveBeenCalled();
      expect(await call(h, 'session:delete', { sessionId })).toMatchObject({
        success: true,
      });
      expect(branches.remove.mock.calls.map((c) => c[1])).toEqual([
        true,
        true,
        undefined,
      ]);
      expect(h.metadataStore.delete).toHaveBeenCalledWith(sessionId);
    });

    it('keeps the Pi journal when the metadata delete fails', async () => {
      const { h, branches, sessionId } = piHarness();
      h.metadataStore.delete.mockRejectedValueOnce(new Error('store busy'));
      expect(await call(h, 'session:delete', { sessionId })).toMatchObject({
        success: false,
      });
      expect(branches.remove.mock.calls.map((c) => c[1])).toEqual([true]);
    });

    it('removes the journal when the store fails after the row is gone', async () => {
      const { h, branches, sessionId } = piHarness();
      h.metadataStore.delete.mockImplementationOnce(async () => {
        h.metadataStore.get.mockResolvedValue(null as never);
        throw new Error('blob cleanup failed');
      });
      expect(await call(h, 'session:delete', { sessionId })).toMatchObject({
        success: true,
      });
      expect(branches.remove.mock.calls.map((c) => c[1])).toEqual([
        true,
        undefined,
      ]);
    });

    it('reports a journal that stays after the metadata delete', async () => {
      const { h, branches, sessionId } = piHarness();
      branches.remove.mockImplementation((_source, checkOnly) => {
        if (!checkOnly) throw new Error('journal busy');
      });
      expect(await call(h, 'session:delete', { sessionId })).toMatchObject({
        success: true,
        transcriptCleanup: 'incomplete',
      });
      expect(h.metadataStore.delete).toHaveBeenCalledWith(sessionId);
    });

    it('keeps Pi metadata if the host has no branch support', async () => {
      const { h, sessionId } = piHarness(false);
      expect(await call(h, 'session:delete', { sessionId })).toMatchObject({
        success: false,
      });
      expect(h.metadataStore.delete).not.toHaveBeenCalled();
    });

    it.each([
      ['busy', 'PROVIDER_SESSION_BUSY'],
      ['message-not-found', 'MESSAGE_ID_NOT_FOUND'],
      ['corrupt', 'HISTORY_MALFORMED'],
    ])('reports Pi %s as a user error', async (reason, errorCode) => {
      const { h, branches, sessionId } = piHarness();
      branches.fork.mockImplementationOnce(() => {
        throw Object.assign(new Error(), { name: 'PiHistoryError', reason });
      });
      const result = await callRaw(h, 'session:forkSession', { sessionId });
      expect(result.errorCode).toBe(errorCode);
      expect(h.sentry.captureException).not.toHaveBeenCalled();
    });

    it('reports changed Pi files without sending the conflict to Sentry', async () => {
      const { h, branches, sessionId, userMessageId } = piHarness();
      branches.rewind.mockReturnValueOnce({
        conflict: true,
        canRewind: false,
        error: 'Changed file a.ts',
      });
      const result = await callRaw(h, 'session:rewindFiles', {
        sessionId,
        userMessageId,
      });
      expect(result.errorCode).toBe('PROVIDER_SESSION_RUNTIME_FAILED');
      expect(result.error).toContain('a.ts');
      expect(h.sentry.captureException).not.toHaveBeenCalled();
    });

    it('hides the file name of a Pi conflict from a paired device', async () => {
      const { h, branches, sessionId, userMessageId } = piHarness();
      branches.rewind.mockReturnValueOnce({
        conflict: true,
        canRewind: false,
        error: 'Changed file .env',
      });
      const result = await dispatchRemoteRewind(h, {
        sessionId,
        userMessageId,
      });
      expect(result.errorCode).toBe('PROVIDER_SESSION_RUNTIME_FAILED');
      expect(result.error).toBe('Files changed since the agent edited them.');
    });

    it('routes both Pi actions to the saved thread and persists a new attach mapping', async () => {
      const { h, branches, sessionId, userMessageId, update, execution } =
        piHarness();
      await call(h, 'session:rewindFiles', {
        sessionId,
        userMessageId,
        dryRun: true,
      });
      expect(branches.rewind).toHaveBeenCalledWith(
        { session: sessionId, workspacePath: WORKSPACE, nativeId: 'native' },
        { messageId: userMessageId },
        true,
      );
      const result = await call<{ newSessionId: string }>(
        h,
        'session:forkSession',
        {
          sessionId,
          upToMessageId: userMessageId,
          kind: 'rewind',
        },
      );
      const [id, identity, mapping, title] = update.mock.calls[0];
      expect(result).toEqual({ newSessionId: id });
      expect(id).not.toBe(sessionId);
      expect(identity()).toEqual({
        ...execution,
        sessionId: id,
        workspaceId: WORKSPACE,
      });
      expect(mapping().nativeSessionId).toBe('new-native');
      expect(title).toBe('My Session (rewind)');
      const discard = jest.fn();
      branches.fork.mockReturnValueOnce({
        nativeId: 'discard-native',
        discard,
      });
      update.mockRejectedValueOnce(new Error('Storage unavailable'));
      const failed = await callRaw(h, 'session:forkSession', { sessionId });
      expect(failed.success).toBe(false);
      expect(discard).toHaveBeenCalledTimes(1);
      expect(h.sdkAdapter.forkSession).not.toHaveBeenCalled();
      expect(h.sdkAdapter.rewindFiles).not.toHaveBeenCalled();
    });
    it.each(['release-held', 'identity-unproved', 'invalid-bound'])(
      'preserves the source and returns a typed %s refusal before forking',
      async (code) => {
        const h = makeHarness();
        const source = makeMetadata({ sessionId: VALID_SESSION_ID });
        const original = { ...source };
        h.metadataStore.get.mockResolvedValue(source as never);
        const refusal = {
          code,
          summary: 'The session account could not be verified.',
        };
        h.chatSession.gateSessionAccount.mockRejectedValue(refusal);
        h.handlers.register();

        const result = await call(h, 'session:forkSession', {
          sessionId: VALID_SESSION_ID,
        });

        expect(result).toEqual({
          success: false,
          error: refusal.summary,
          accountRefusal: refusal,
        });
        expect(h.chatSession.gateSessionAccount).toHaveBeenCalledWith(
          VALID_SESSION_ID,
        );
        expect(h.sdkAdapter.forkSession).not.toHaveBeenCalled();
        expect(
          h.chatSession.ensureSessionActiveForRewind,
        ).not.toHaveBeenCalled();
        expect(h.metadataStore.delete).not.toHaveBeenCalled();
        expect(h.metadataStore.rename).not.toHaveBeenCalled();
        expect(source).toEqual(original);
        expect(h.logger.error).not.toHaveBeenCalled();
        expect(h.sentry.captureException).not.toHaveBeenCalled();
      },
    );

    it('uses the safe account summary without exposing the rejected error', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({ sessionId: VALID_SESSION_ID }) as never,
      );
      h.chatSession.gateSessionAccount.mockRejectedValue(
        Object.assign(
          new Error('Credential failure at /private/accounts/source'),
          { code: 'release-held' },
        ),
      );
      h.handlers.register();

      const result = await call(h, 'session:forkSession', {
        sessionId: VALID_SESSION_ID,
      });

      const summary =
        'The session account could not be verified. The conversation was preserved.';
      expect(result).toEqual({
        success: false,
        error: summary,
        accountRefusal: { code: 'release-held', summary },
      });
      expect(h.sdkAdapter.forkSession).not.toHaveBeenCalled();
      expect(h.logger.error).not.toHaveBeenCalled();
      expect(h.sentry.captureException).not.toHaveBeenCalled();
    });

    it('keeps ambient fork arguments and the newSessionId result unchanged', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      h.sdkAdapter.forkSession.mockResolvedValue({
        sessionId: 'forked-uuid',
      } as never);
      h.handlers.register();

      const result = await call<{ newSessionId: string }>(
        h,
        'session:forkSession',
        {
          sessionId: VALID_SESSION_ID,
          upToMessageId: VALID_USER_MESSAGE_ID,
          title: 'Branch A',
        },
      );

      expect(h.sdkAdapter.forkSession).toHaveBeenCalledWith(
        VALID_SESSION_ID,
        VALID_USER_MESSAGE_ID,
        'Branch A',
        undefined,
        undefined,
      );
      expect(result.newSessionId).toBe('forked-uuid');
      expect(h.chatSession.gateSessionAccount).toHaveBeenCalledTimes(1);
      expect(h.chatSession.gateSessionAccount).toHaveBeenCalledWith(
        VALID_SESSION_ID,
      );
      expect(
        h.chatSession.gateSessionAccount.mock.invocationCallOrder[0],
      ).toBeLessThan(h.sdkAdapter.forkSession.mock.invocationCallOrder[0]);
      expect(h.metadataStore.get).toHaveBeenCalledTimes(1);
      expect(h.chatSession.ensureSessionActiveForRewind).not.toHaveBeenCalled();
    });

    it('forwards undefined upToMessageId / title (optional params)', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      h.sdkAdapter.forkSession.mockResolvedValue({
        sessionId: 'forked-uuid',
      } as never);
      h.handlers.register();

      await call(h, 'session:forkSession', { sessionId: VALID_SESSION_ID });

      expect(h.sdkAdapter.forkSession).toHaveBeenCalledWith(
        VALID_SESSION_ID,
        undefined,
        undefined,
        undefined,
        undefined,
      );
    });

    it('captures + wraps adapter errors with "Failed to fork session:"', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      h.sdkAdapter.forkSession.mockRejectedValue(new Error('sdk boom'));
      h.handlers.register();

      const response = await callRaw(h, 'session:forkSession', {
        sessionId: VALID_SESSION_ID,
      });

      expect(response.success).toBe(false);
      expect(response.error).toMatch(/Failed to fork session/);
      expect(response.error).toMatch(/sdk boom/);
      expect(h.sentry.captureException).toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({
          errorSource: 'SessionRpcHandlers.registerForkSession',
        }),
      );
    });

    it('rejects fork with non-UUID sessionId (invalid-session-id code)', async () => {
      const h = makeHarness();
      h.handlers.register();

      const response = await callRaw(h, 'session:forkSession', {
        sessionId: 'not-a-uuid',
      });

      expect(response.success).toBe(false);
      expect(response.error).toMatch(/invalid-session-id/);
      expect(h.sdkAdapter.forkSession).not.toHaveBeenCalled();
    });

    it('rejects fork when the session workspace is not in the active folders', async () => {
      const h = makeHarness({ workspaceFolders: [WORKSPACE] });
      // Metadata exists but points at a workspace not currently open.
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: '/some/other/workspace',
        }) as never,
      );
      h.handlers.register();

      const response = await callRaw(h, 'session:forkSession', {
        sessionId: VALID_SESSION_ID,
      });

      expect(response.success).toBe(false);
      expect(response.error).toMatch(/unauthorized-workspace/);
      expect(h.sdkAdapter.forkSession).not.toHaveBeenCalled();
    });

    it('sanitizes fork title — strips Windows-illegal chars before calling adapter', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      h.sdkAdapter.forkSession.mockResolvedValue({
        sessionId: 'forked-uuid',
      } as never);
      h.handlers.register();

      await call(h, 'session:forkSession', {
        sessionId: VALID_SESSION_ID,
        title: 'bad/name:with*illegal?"chars<>|\\',
      });

      // All [\\/:*?"<>|] removed → "badnamewithillegalchars"
      expect(h.sdkAdapter.forkSession).toHaveBeenCalledWith(
        VALID_SESSION_ID,
        undefined,
        'badnamewithillegalchars',
        undefined,
        undefined,
      );
    });

    it('forwards kind: "rewind" as 4th positional arg to adapter', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      h.sdkAdapter.forkSession.mockResolvedValue({
        sessionId: 'forked-uuid',
      } as never);
      h.handlers.register();

      await call(h, 'session:forkSession', {
        sessionId: VALID_SESSION_ID,
        upToMessageId: VALID_USER_MESSAGE_ID,
        kind: 'rewind',
      });

      expect(h.sdkAdapter.forkSession).toHaveBeenCalledWith(
        VALID_SESSION_ID,
        VALID_USER_MESSAGE_ID,
        undefined,
        'rewind',
        undefined,
      );
    });

    // -----------------------------------------------------------------------
    // MESSAGE_ID_NOT_FOUND RpcUserError (Fix: NODE-NESTJS-3A/39)
    // -----------------------------------------------------------------------

    it('returns MESSAGE_ID_NOT_FOUND errorCode (no Sentry) when SdkError says upToMessageId not found in history', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      // Simulate what resolveNativeMessageId throws when the Ptah ID is absent
      // from the JSONL transcript.
      h.sdkAdapter.forkSession.mockRejectedValue(
        new SdkError(
          `upToMessageId 'msg_1778055502540_cegogbr' not found in session history for session '${VALID_SESSION_ID}'.`,
        ),
      );
      h.handlers.register();

      const response = await callRaw(h, 'session:forkSession', {
        sessionId: VALID_SESSION_ID,
        upToMessageId: 'msg_1778055502540_cegogbr',
      });

      expect(response.success).toBe(false);
      expect(response.errorCode).toBe('MESSAGE_ID_NOT_FOUND');
      // Sentry must NOT be called — this is a user-recoverable condition
      // (the fork checkpoint no longer exists, e.g. after history compaction).
      expect(h.sentry.captureException).not.toHaveBeenCalled();
    });

    it('still reports to Sentry and wraps with "Failed to fork session:" for non-history-lookup SdkErrors', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      // A different SdkError — workspace not found, or SDK module missing.
      h.sdkAdapter.forkSession.mockRejectedValue(
        new SdkError(
          `Cannot fork session ${VALID_SESSION_ID}: source metadata has no workspaceId`,
        ),
      );
      h.handlers.register();

      const response = await callRaw(h, 'session:forkSession', {
        sessionId: VALID_SESSION_ID,
      });

      expect(response.success).toBe(false);
      expect(response.error).toMatch(/Failed to fork session/);
      // No MESSAGE_ID_NOT_FOUND errorCode — this is an infrastructure error.
      expect(response.errorCode).toBeUndefined();
      expect(h.sentry.captureException).toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({
          errorSource: 'SessionRpcHandlers.registerForkSession',
        }),
      );
    });
  });

  // -------------------------------------------------------------------------
  // session:rewindFiles
  // -------------------------------------------------------------------------

  describe('session:rewindFiles', () => {
    describe('remote target validation', () => {
      let root: string;
      const source = {
        kind: 'remote',
        deviceId: 'device',
        clientId: 'client',
      } as const;
      beforeEach(() => {
        root = realpathSync(mkdtempSync(join(tmpdir(), 'rewind-policy-')));
      });
      afterEach(() => rmSync(root, { recursive: true, force: true }));
      function setup() {
        const h = makeHarness();
        h.workspace.getWorkspaceFolders.mockReturnValue([root]);
        h.metadataStore.get.mockResolvedValue(
          makeMetadata({
            sessionId: VALID_SESSION_ID,
            workspaceId: root,
          }) as never,
        );
        h.sdkAdapter.isSessionActive.mockReturnValue(true);
        h.handlers.register();
        return h;
      }
      const invoke = (h: Harness, dryRun = false) =>
        runWithRpcSource(source, () =>
          call(h, 'session:rewindFiles', {
            sessionId: VALID_SESSION_ID,
            userMessageId: VALID_USER_MESSAGE_ID,
            dryRun,
          }),
        );
      it('returns the single checked dry-run list and fixed provider notices', async () => {
        const h = setup();
        h.sdkAdapter.rewindFiles.mockResolvedValue({
          canRewind: true,
          filesChanged: [join(root, 'a.ts')],
          error: 'Protected .env cannot be restored',
        });
        expect(await invoke(h, true)).toMatchObject({
          canRewind: true,
          filesChanged: [join(root, 'a.ts')],
        });
        expect(h.sdkAdapter.rewindFiles).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(await invoke(h, true))).not.toContain('.env');
      });
      it('executes a normal SDK rewind after matching previews', async () => {
        const h = setup();
        h.sdkAdapter.rewindFiles.mockResolvedValue({
          canRewind: true,
          filesChanged: [join(root, 'a.ts')],
        });
        expect(await invoke(h)).toMatchObject({ canRewind: true });
        expect(
          h.sdkAdapter.rewindFiles.mock.calls.map((args) => args[2]),
        ).toEqual([true, true, false]);
      });
      it.each([['.env'], ['a.ts', '.env']])(
        'refuses restricted preview targets %j',
        async (...names) => {
          const h = setup();
          h.sdkAdapter.rewindFiles.mockResolvedValue({
            canRewind: true,
            filesChanged: names.map((name) => join(root, name)),
          });
          expect(await invoke(h)).toMatchObject({ canRewind: false });
          expect(h.sdkAdapter.rewindFiles).toHaveBeenCalledTimes(1);
        },
      );
      it('refuses targets changed between the two previews', async () => {
        const h = setup();
        h.sdkAdapter.rewindFiles
          .mockResolvedValueOnce({
            canRewind: true,
            filesChanged: [join(root, 'a.ts')],
          })
          .mockResolvedValueOnce({
            canRewind: true,
            filesChanged: [join(root, 'b.ts')],
          });
        expect(await invoke(h)).toMatchObject({ canRewind: false });
        expect(h.sdkAdapter.rewindFiles).toHaveBeenCalledTimes(2);
      });
      it('reports an unexpected execution set without exposing it', async () => {
        const h = setup();
        h.sdkAdapter.rewindFiles
          .mockResolvedValueOnce({
            canRewind: true,
            filesChanged: [join(root, 'a.ts')],
          })
          .mockResolvedValueOnce({
            canRewind: true,
            filesChanged: [join(root, 'a.ts')],
          })
          .mockResolvedValueOnce({
            canRewind: true,
            filesChanged: [join(root, '.env')],
          });
        const result = await invoke(h);
        expect(result).toMatchObject({ canRewind: false });
        expect(JSON.stringify(result)).not.toContain('.env');
      });
      it('keeps the not-active prefix that stops the page, without the detail', async () => {
        const h = setup();
        h.sdkAdapter.rewindFiles.mockRejectedValue(
          new Error('session-not-active: cannot read .env'),
        );
        const result = await dispatchRemoteRewind(h, {
          sessionId: VALID_SESSION_ID,
          userMessageId: VALID_USER_MESSAGE_ID,
          dryRun: false,
        });
        expect(result).toMatchObject({
          success: false,
          error:
            'session-not-active: This rewind is not possible. Check the host for details.',
        });
      });
      it.each(['notice', 'exception'])(
        'hides protected names from a failed provider %s',
        async (kind) => {
          const h = setup();
          if (kind === 'notice')
            h.sdkAdapter.rewindFiles.mockResolvedValue({
              canRewind: false,
              filesChanged: [],
              error: 'Cannot restore .env',
            });
          else
            h.sdkAdapter.rewindFiles.mockRejectedValue(
              new Error('Cannot restore .env'),
            );
          const result = await invoke(h);
          expect(result).toMatchObject({ canRewind: false });
          expect(JSON.stringify(result)).not.toContain('.env');
        },
      );
    });

    it.each([true, false])(
      'returns a typed account refusal before checking or rewinding an active=%s session',
      async (active) => {
        const h = makeHarness();
        const source = makeMetadata({ sessionId: VALID_SESSION_ID });
        const original = { ...source };
        h.metadataStore.get.mockResolvedValue(source as never);
        h.sdkAdapter.isSessionActive.mockReturnValue(active);
        const refusal = {
          code: 'release-held',
          summary: 'Named account admission is release held.',
        };
        h.chatSession.gateSessionAccount.mockRejectedValue(refusal);
        h.handlers.register();

        const result = await call(h, 'session:rewindFiles', {
          sessionId: VALID_SESSION_ID,
          userMessageId: VALID_USER_MESSAGE_ID,
        });

        expect(result).toEqual({
          success: false,
          error: refusal.summary,
          accountRefusal: refusal,
        });
        expect(h.chatSession.gateSessionAccount).toHaveBeenCalledWith(
          VALID_SESSION_ID,
        );
        expect(h.sdkAdapter.isSessionActive).not.toHaveBeenCalled();
        expect(
          h.chatSession.ensureSessionActiveForRewind,
        ).not.toHaveBeenCalled();
        expect(h.sdkAdapter.rewindFiles).not.toHaveBeenCalled();
        expect(h.turnChangeSets.remove).not.toHaveBeenCalled();
        expect(h.metadataStore.delete).not.toHaveBeenCalled();
        expect(source).toEqual(original);
        expect(h.logger.error).not.toHaveBeenCalled();
        expect(h.sentry.captureException).not.toHaveBeenCalled();
      },
    );

    it('preserves a typed refusal returned by the inactive resume gate', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({ sessionId: VALID_SESSION_ID }) as never,
      );
      h.sdkAdapter.isSessionActive.mockReturnValue(false);
      const refusal = {
        code: 'identity-unproved',
        summary: 'The session account could not be verified.',
      };
      h.chatSession.ensureSessionActiveForRewind.mockResolvedValue({
        resumed: false,
        error: refusal.summary,
        accountRefusal: refusal,
      });
      h.handlers.register();

      const result = await call(h, 'session:rewindFiles', {
        sessionId: VALID_SESSION_ID,
        userMessageId: VALID_USER_MESSAGE_ID,
      });

      expect(result).toEqual({
        success: false,
        error: refusal.summary,
        accountRefusal: refusal,
      });
      expect(h.sdkAdapter.rewindFiles).not.toHaveBeenCalled();
      expect(h.logger.error).not.toHaveBeenCalled();
      expect(h.sentry.captureException).not.toHaveBeenCalled();
    });

    it('keeps ambient active rewind arguments and the SDK result unchanged', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      h.sdkAdapter.rewindFiles.mockResolvedValue({
        canRewind: true,
        filesChanged: ['/a.ts', '/b.ts'],
        insertions: 10,
        deletions: 4,
      } as never);
      h.handlers.register();

      const result = await call<{
        canRewind: boolean;
        filesChanged?: string[];
        insertions?: number;
        deletions?: number;
      }>(h, 'session:rewindFiles', {
        sessionId: VALID_SESSION_ID,
        userMessageId: VALID_USER_MESSAGE_ID,
        dryRun: true,
      });

      expect(h.sdkAdapter.rewindFiles).toHaveBeenCalledWith(
        VALID_SESSION_ID,
        VALID_USER_MESSAGE_ID,
        true,
        undefined,
      );
      expect(result.canRewind).toBe(true);
      expect(result.filesChanged).toEqual(['/a.ts', '/b.ts']);
      expect(result.insertions).toBe(10);
      expect(result.deletions).toBe(4);
      expect(h.chatSession.gateSessionAccount).toHaveBeenCalledTimes(1);
      expect(h.chatSession.gateSessionAccount).toHaveBeenCalledWith(
        VALID_SESSION_ID,
      );
      expect(
        h.chatSession.gateSessionAccount.mock.invocationCallOrder[0],
      ).toBeLessThan(h.sdkAdapter.isSessionActive.mock.invocationCallOrder[0]);
      expect(h.metadataStore.get).toHaveBeenCalledTimes(1);
      expect(h.chatSession.ensureSessionActiveForRewind).not.toHaveBeenCalled();
    });

    it('returns canRewind=false + error verbatim when checkpointing is disabled', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      h.sdkAdapter.rewindFiles.mockResolvedValue({
        canRewind: false,
        error: 'File checkpointing is disabled for this session',
      } as never);
      h.handlers.register();

      const result = await call<{ canRewind: boolean; error?: string }>(
        h,
        'session:rewindFiles',
        { sessionId: VALID_SESSION_ID, userMessageId: VALID_USER_MESSAGE_ID },
      );

      expect(result.canRewind).toBe(false);
      expect(result.error).toMatch(/checkpointing is disabled/);
    });

    it('translates the SDK\'s "not active" constraint into a stable session-not-active code (no Sentry — EH-011)', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      h.sdkAdapter.rewindFiles.mockRejectedValue(
        new Error(
          'Cannot rewind files: session dead-id is not active or has no live Query handle.',
        ),
      );
      h.handlers.register();

      const response = await callRaw(h, 'session:rewindFiles', {
        sessionId: VALID_SESSION_ID,
        userMessageId: VALID_USER_MESSAGE_ID,
      });

      expect(response.success).toBe(false);
      expect(response.error).toMatch(/^session-not-active:/);
      // EH-011: routine auto-resume failures must NOT page Sentry.
      expect(h.sentry.captureException).not.toHaveBeenCalled();
    });

    it('wraps generic adapter errors with "Failed to rewind files:"', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      h.sdkAdapter.rewindFiles.mockRejectedValue(new Error('disk full'));
      h.handlers.register();

      const response = await callRaw(h, 'session:rewindFiles', {
        sessionId: VALID_SESSION_ID,
        userMessageId: VALID_USER_MESSAGE_ID,
      });

      expect(response.success).toBe(false);
      expect(response.error).toMatch(/Failed to rewind files/);
      expect(response.error).toMatch(/disk full/);
    });

    it('rejects rewind when userMessageId contains a forward-slash path separator', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      h.handlers.register();

      const response = await callRaw(h, 'session:rewindFiles', {
        sessionId: VALID_SESSION_ID,
        userMessageId: 'msg/with/slashes',
      });

      expect(response.success).toBe(false);
      expect(response.error).toMatch(/invalid-user-message-id/);
      expect(h.sdkAdapter.rewindFiles).not.toHaveBeenCalled();
    });

    it('keeps ambient inactive rewind auto-resume and SDK arguments unchanged', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      // Inactive at start → auto-resume is invoked.
      h.sdkAdapter.isSessionActive.mockReturnValue(false);
      h.chatSession.ensureSessionActiveForRewind.mockResolvedValue({
        resumed: true,
      });
      h.sdkAdapter.rewindFiles.mockResolvedValue({
        canRewind: true,
        filesChanged: [],
        insertions: 0,
        deletions: 0,
      } as never);
      h.handlers.register();

      const result = await call<{ canRewind: boolean }>(
        h,
        'session:rewindFiles',
        {
          sessionId: VALID_SESSION_ID,
          userMessageId: VALID_USER_MESSAGE_ID,
          dryRun: true,
        },
      );

      expect(h.chatSession.ensureSessionActiveForRewind).toHaveBeenCalledWith(
        VALID_SESSION_ID,
        VALID_SESSION_ID,
        WORKSPACE,
        undefined,
      );
      expect(h.sdkAdapter.rewindFiles).toHaveBeenCalled();
      expect(result.canRewind).toBe(true);
      expect(h.chatSession.gateSessionAccount).toHaveBeenCalledTimes(1);
      expect(h.chatSession.gateSessionAccount).toHaveBeenCalledWith(
        VALID_SESSION_ID,
      );
      expect(
        h.chatSession.gateSessionAccount.mock.invocationCallOrder[0],
      ).toBeLessThan(
        h.chatSession.ensureSessionActiveForRewind.mock.invocationCallOrder[0],
      );
      expect(h.metadataStore.get).toHaveBeenCalledTimes(2);
    });

    it('surfaces a session-not-active error when auto-resume fails (no recursion)', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      h.sdkAdapter.isSessionActive.mockReturnValue(false);
      h.chatSession.ensureSessionActiveForRewind.mockResolvedValue({
        resumed: false,
        error: 'SDK process failed to start',
      });
      h.handlers.register();

      const response = await callRaw(h, 'session:rewindFiles', {
        sessionId: VALID_SESSION_ID,
        userMessageId: VALID_USER_MESSAGE_ID,
      });

      expect(response.success).toBe(false);
      expect(response.error).toMatch(/^session-not-active:/);
      // Single attempt — handler does NOT retry auto-resume.
      expect(h.chatSession.ensureSessionActiveForRewind).toHaveBeenCalledTimes(
        1,
      );
      // SDK rewindFiles is never reached when auto-resume fails.
      expect(h.sdkAdapter.rewindFiles).not.toHaveBeenCalled();
    });

    it('preserves a driver-lock refusal from inactive rewind admission', async () => {
      const h = makeHarness();
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      h.sdkAdapter.isSessionActive.mockReturnValue(false);
      h.chatSession.ensureSessionActiveForRewind.mockRejectedValue(
        new RpcUserError(
          'Session is being driven by worker A.',
          'SESSION_DRIVEN_ELSEWHERE',
        ),
      );
      h.handlers.register();

      const response = await callRaw(h, 'session:rewindFiles', {
        sessionId: VALID_SESSION_ID,
        userMessageId: VALID_USER_MESSAGE_ID,
      });

      expect(response.success).toBe(false);
      expect(response.error).toContain('worker A');
      expect(h.sdkAdapter.rewindFiles).not.toHaveBeenCalled();
    });

    it('rejects with unauthorized-path-rewrite error when rewindFiles result contains paths outside the active workspace', async () => {
      // Arrange: workspace is WORKSPACE (/fake/workspace).
      // SDK returns one in-workspace path and one path that escapes to /outside/.
      const h = makeHarness({ workspaceFolders: [WORKSPACE] });
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      const insidePath = `${WORKSPACE}/inside.ts`;
      const outsidePath = '/outside/workspace/secret.env';
      h.sdkAdapter.rewindFiles.mockResolvedValue({
        canRewind: true,
        filesChanged: [insidePath, outsidePath],
        insertions: 2,
        deletions: 1,
      } as never);
      h.handlers.register();

      // Act: call with dryRun === false so the path-containment guard fires.
      const response = await callRaw(h, 'session:rewindFiles', {
        sessionId: VALID_SESSION_ID,
        userMessageId: VALID_USER_MESSAGE_ID,
        dryRun: false,
      });

      // Assert: handler rejects with the stable error prefix.
      expect(response.success).toBe(false);
      expect(response.error).toMatch(/unauthorized-path-rewrite/);

      // Assert: logger.warn is called with the escaping-path details.
      expect(h.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('unauthorized-path-rewrite'),
        expect.objectContaining({
          samplePaths: expect.arrayContaining([outsidePath]),
        }),
      );

      // Assert: only the inner path-containment Sentry capture fires.
      // EH-003: outer catch must NOT double-capture expected-error throws.
      expect(h.sentry.captureException).toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({
          errorSource: 'SessionRpcHandlers.registerRewindFiles.pathContainment',
        }),
      );
      expect(h.sentry.captureException).not.toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({
          errorSource: 'SessionRpcHandlers.registerRewindFiles',
        }),
      );
      // Exactly one Sentry event per user action.
      expect(h.sentry.captureException).toHaveBeenCalledTimes(1);
    });

    it('TS-01: runs path-containment guard when dryRun is undefined (commit semantics)', async () => {
      // Regression for TS-01. SessionRewindParams.dryRun is optional and the
      // prior guard `dryRun === false` silently skipped the unauthorized-
      // path-rewrite check when dryRun was omitted (e.g., webview default).
      const h = makeHarness({ workspaceFolders: [WORKSPACE] });
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      h.sdkAdapter.rewindFiles.mockResolvedValue({
        canRewind: true,
        filesChanged: ['/outside/workspace/secret.env'],
        insertions: 1,
        deletions: 0,
      } as never);
      h.handlers.register();

      // dryRun omitted: per SDK semantics this is a commit, NOT a dry-run.
      const response = await callRaw(h, 'session:rewindFiles', {
        sessionId: VALID_SESSION_ID,
        userMessageId: VALID_USER_MESSAGE_ID,
      });

      expect(response.success).toBe(false);
      expect(response.error).toMatch(/unauthorized-path-rewrite/);
    });

    it('TS-01 + SEC-002: rejects non-absolute paths from SDK as escaping (commit semantics)', async () => {
      // SEC-002 + TS-01 combined regression: relative paths must not be
      // resolved against process.cwd() and pass containment by accident.
      const h = makeHarness({ workspaceFolders: [WORKSPACE] });
      h.metadataStore.get.mockResolvedValue(
        makeMetadata({
          sessionId: VALID_SESSION_ID,
          workspaceId: WORKSPACE,
        }) as never,
      );
      h.sdkAdapter.rewindFiles.mockResolvedValue({
        canRewind: true,
        filesChanged: ['relative/path/that/should/be/rejected.ts'],
        insertions: 1,
        deletions: 0,
      } as never);
      h.handlers.register();

      const response = await callRaw(h, 'session:rewindFiles', {
        sessionId: VALID_SESSION_ID,
        userMessageId: VALID_USER_MESSAGE_ID,
        dryRun: false,
      });

      expect(response.success).toBe(false);
      expect(response.error).toMatch(/unauthorized-path-rewrite/);
    });
  });

  // -------------------------------------------------------------------------
  // session:status
  // -------------------------------------------------------------------------

  describe('session:status', () => {
    it('reports active + streaming with the turnState when the registry says generating', async () => {
      const h = makeHarness();
      h.sdkAdapter.isSessionActive.mockReturnValue(true);
      const state = makeTurnState({
        phase: 'generating',
        terminalReason: null,
      });
      h.turnState.get.mockReturnValue(state);
      h.handlers.register();

      const result = await call<{
        isActive: boolean;
        isStreaming: boolean;
        turnState?: SessionTurnState;
      }>(h, 'session:status', { sessionId: VALID_SESSION_ID });

      expect(result).toEqual({
        isActive: true,
        isStreaming: true,
        turnState: state,
      });
      expect(h.sdkAdapter.isSessionActive).toHaveBeenCalled();
      expect(h.turnState.get).toHaveBeenCalledWith(VALID_SESSION_ID);
    });

    it.each(['idle', 'awaiting-background', 'sleeping', 'failed'] as const)(
      'reports active + not streaming with the turnState for phase %s',
      async (phase) => {
        const h = makeHarness();
        h.sdkAdapter.isSessionActive.mockReturnValue(true);
        const state = makeTurnState({ phase });
        h.turnState.get.mockReturnValue(state);
        h.handlers.register();

        const result = await call<{
          isActive: boolean;
          isStreaming: boolean;
          turnState?: SessionTurnState;
        }>(h, 'session:status', { sessionId: VALID_SESSION_ID });

        expect(result).toEqual({
          isActive: true,
          isStreaming: false,
          turnState: state,
        });
      },
    );

    it('omits turnState when the registry does not know the session', async () => {
      const h = makeHarness();
      h.sdkAdapter.isSessionActive.mockReturnValue(true);
      h.turnState.get.mockReturnValue(undefined);
      h.handlers.register();

      const result = await call<Record<string, unknown>>(h, 'session:status', {
        sessionId: VALID_SESSION_ID,
      });

      expect(result).toEqual({ isActive: true, isStreaming: false });
      expect('turnState' in result).toBe(false);
    });

    // TASK_2026_375 B4.3 — a cold-loaded webview missed the
    // `session:mcpStatus` push, so this read is how a restored tab recovers
    // the chip.
    it('returns the recorded MCP servers and notices', async () => {
      const h = makeHarness();
      const record: SessionMcpStatusRecord = {
        servers: [{ name: 'smithery', status: 'needs-auth' }],
        notices: [
          {
            code: 'claude-ai-connectors-disabled',
            message: 'claude.ai connectors are disabled …',
          },
        ],
        updatedAt: 1,
      };
      h.sdkAdapter.isSessionActive.mockReturnValue(true);
      h.turnState.get.mockReturnValue(undefined);
      h.mcpStatus.get.mockReturnValue(record);
      h.handlers.register();

      const result = await call<Record<string, unknown>>(h, 'session:status', {
        sessionId: VALID_SESSION_ID,
      });

      expect(result).toEqual({
        isActive: true,
        isStreaming: false,
        mcpServers: record.servers,
        notices: record.notices,
      });
      expect(h.mcpStatus.get).toHaveBeenCalledWith(VALID_SESSION_ID);
    });

    it('OMITS both MCP fields when nothing was recorded — absent is not empty', async () => {
      const h = makeHarness();
      h.sdkAdapter.isSessionActive.mockReturnValue(true);
      h.turnState.get.mockReturnValue(undefined);
      h.mcpStatus.get.mockReturnValue(null);
      h.handlers.register();

      const result = await call<Record<string, unknown>>(h, 'session:status', {
        sessionId: VALID_SESSION_ID,
      });

      expect('mcpServers' in result).toBe(false);
      expect('notices' in result).toBe(false);
    });

    it('returns an EMPTY server list verbatim — that is a real answer', async () => {
      const h = makeHarness();
      h.sdkAdapter.isSessionActive.mockReturnValue(true);
      h.turnState.get.mockReturnValue(undefined);
      h.mcpStatus.get.mockReturnValue({
        servers: [],
        notices: [],
        updatedAt: 1,
      });
      h.handlers.register();

      const result = await call<Record<string, unknown>>(h, 'session:status', {
        sessionId: VALID_SESSION_ID,
      });

      expect(result).toMatchObject({ mcpServers: [], notices: [] });
    });

    it('reports inactive when the session is not in the lifecycle registry', async () => {
      const h = makeHarness();
      h.sdkAdapter.isSessionActive.mockReturnValue(false);
      h.turnState.get.mockReturnValue(undefined);
      h.handlers.register();

      const result = await call<{ isActive: boolean; isStreaming: boolean }>(
        h,
        'session:status',
        { sessionId: VALID_SESSION_ID },
      );

      expect(result).toEqual({ isActive: false, isStreaming: false });
    });

    it('rejects a missing sessionId at the Zod boundary (degrades to false/false)', async () => {
      const h = makeHarness();
      h.handlers.register();

      const result = await call<{ isActive: boolean; isStreaming: boolean }>(
        h,
        'session:status',
        {},
      );

      expect(result).toEqual({ isActive: false, isStreaming: false });
      expect(h.sdkAdapter.isSessionActive).not.toHaveBeenCalled();
      expect(h.sentry.captureException).toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // session:stats-batch workspace authorization (SEC-005)
  // -------------------------------------------------------------------------

  describe('session:stats-batch workspace authorization', () => {
    it('rejects stats-batch when workspacePath is outside the active workspace folders', async () => {
      const h = makeHarness({ workspaceFolders: [WORKSPACE] });
      h.handlers.register();

      const response = await callRaw(h, 'session:stats-batch', {
        sessionIds: [VALID_SESSION_ID],
        workspacePath: '/not/authorized',
      });

      expect(response.success).toBe(false);
      expect(response.error).toMatch(/workspace-not-authorized/);
      expect(h.statsReader.readStats).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // session:list while the backend is still warming (TASK_2026_331 B1.T5)
  //
  // The session import moved behind the window, so the renderer's first
  // `session:list` — issued during `ChatLifecycleService.bootstrap()` — now
  // routinely lands BEFORE the import has finished. That is safe only because
  // of two facts about this handler, and both are pinned here so a later batch
  // cannot quietly change them:
  //
  //   1. It is NOT SQLite-backed. It reads `SessionMetadataStore`, which is
  //      backed by `PLATFORM_TOKENS.WORKSPACE_STATE_STORAGE`. So it must NOT
  //      grow a SQLite readiness guard: an empty store is a legitimate,
  //      successful answer.
  //   2. It does not swallow failures into an empty list. A throw is re-thrown
  //      as `Failed to list sessions: <message>`. Any future deferral that
  //      relies on "a silent empty result" would be relying on behaviour this
  //      handler has never had.
  //
  // The user-visible effect of the deferral is therefore a SHORT list that
  // GROWS, never an error.
  // -------------------------------------------------------------------------

  describe('session:list during the deferred session import', () => {
    it('returns an empty, successful result for an empty store — it does not throw', async () => {
      const h = makeHarness();
      h.metadataStore.getForWorkspace.mockResolvedValue([]);
      h.handlers.register();

      const response = await callRaw(h, 'session:list', {
        workspacePath: WORKSPACE,
      });

      expect(response.success).toBe(true);
      // `organizationAvailable` is always set (TASK_2026_580); false here
      // because this harness registers no organization service.
      expect(response.data).toEqual({
        sessions: [],
        total: 0,
        hasMore: false,
        organizationAvailable: false,
      });
    });

    it('grows as the import writes rows, with no contract change in between', async () => {
      const h = makeHarness();
      h.handlers.register();

      h.metadataStore.getForWorkspace.mockResolvedValue([]);
      const first = await call<{ sessions: unknown[]; total: number }>(
        h,
        'session:list',
        { workspacePath: WORKSPACE },
      );
      expect(first.total).toBe(0);

      h.metadataStore.getForWorkspace.mockResolvedValue([
        makeMetadata({ sessionId: uuidForRow(0) }),
        makeMetadata({ sessionId: uuidForRow(1) }),
      ] as never);
      const second = await call<{ sessions: unknown[]; total: number }>(
        h,
        'session:list',
        { workspacePath: WORKSPACE },
      );

      expect(second.total).toBe(2);
      expect(second.sessions).toHaveLength(2);
    });

    it('still surfaces a store failure as `Failed to list sessions:`', async () => {
      const h = makeHarness();
      h.metadataStore.getForWorkspace.mockRejectedValue(
        new Error('storage unavailable'),
      );
      h.handlers.register();

      const response = await callRaw(h, 'session:list', {
        workspacePath: WORKSPACE,
      });

      expect(response.success).toBe(false);
      expect(response.error).toContain(
        'Failed to list sessions: storage unavailable',
      );
      expect(h.sentry.captureException).toHaveBeenCalled();
    });
  });
});
