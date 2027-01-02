import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import type {
  IFileSystemProvider,
  IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import type { SqliteConnectionService } from '@ptah-extension/persistence-sqlite';
import type {
  CaptureOwnerResolution,
  IMemoryOwnerResolver,
  ITranscriptReader,
  TranscriptReadOptions,
} from '@ptah-extension/memory-contracts';
import {
  MemoryOwnershipError,
  createAdmittedBotAccess,
} from '@ptah-extension/memory-contracts';
import type {
  JsonlReaderService,
  PostToolUseCallback,
  PostToolUseCallbackRegistry,
  PostToolUsePayload,
  SessionActivityCallback,
  SessionActivityPayload,
  SessionActivityRegistry,
  SessionEndCallback,
  SessionEndCallbackRegistry,
  UserPromptSubmitCallback,
  UserPromptSubmitCallbackRegistry,
  UserPromptSubmitPayload,
  StopCallbackRegistry,
  StopPayload,
  ToolFailureCallbackRegistry,
  ToolFailurePayload,
  SessionEndHookCallbackRegistry,
  SessionEndHookPayload,
  SessionStartCallbackRegistry,
  SessionStartPayload,
  SessionIdResolvedCallbackRegistry,
  SessionIdResolvedPayload,
} from '@ptah-extension/agent-sdk';
import { CuratorRateLimitService } from '@ptah-extension/agent-sdk';
import {
  BACKLOG_RECOVERY_BATCH,
  BACKLOG_RECOVERY_MIN_RETRY_DELAY_MS,
  BACKLOG_RECOVERY_TRANSIENT_MAX_AGE_MS,
  MAX_FAILED_PASS_RETRIES,
  MemoryTriggerService,
} from './memory-trigger.service';
import type { MemoryCuratorService } from '../memory-curator.service';
import { curatorRunMessage } from '../curator-llm/curator-activity-log';
import type {
  ObservationQueueInsert,
  ObservationQueueRow,
  ObservationQueueStore,
} from '../observation-queue.store';
import { OBSERVATION_DRAIN_BYTE_BUDGET } from '../observation-queue.store';
import { captureQueueScope } from '../memory-owner-resolver';
import type { SessionBackgroundUsePort } from '../ports/session-background-use.port';
import { BootScanRunner } from './boot-scan-runner';
import type {
  BootScanItemOutcome,
  BootScanRunnerOptions,
} from './boot-scan-runner';

/**
 * Pin the fake clock to a top-of-hour instant. CuratorRateLimitService buckets
 * by the wall-clock-aligned hour (`Math.floor(now / HOUR_MS) * HOUR_MS`), so a
 * bare `jest.useFakeTimers()` — which seeds from real time — makes any
 * `advanceTimersByTime(...)` straddle an hour boundary whenever CI happens to
 * run within a few seconds of the top of an hour, silently resetting the bucket
 * and double-firing curate. Seeding at :00:00 gives a full hour of headroom.
 */
const FAKE_CLOCK_EPOCH = Date.UTC(2026, 0, 1, 0, 0, 0);

function makeLogger(): Logger {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  } as unknown as Logger;
}

interface ActivityHarness {
  fire: (cb: SessionActivityCallback) => void;
  registry: SessionActivityRegistry;
}

function makeActivityRegistry(): ActivityHarness {
  let active: SessionActivityCallback | null = null;
  return {
    fire: (cb) => {
      active = cb;
    },
    registry: {
      register: jest.fn((cb: SessionActivityCallback) => {
        active = cb;
        return () => {
          active = null;
        };
      }),
      notifyAll: jest.fn((payload) => {
        active?.(payload);
      }),
    } as unknown as SessionActivityRegistry,
  };
}

interface SessionEndHarness {
  endRegistry: SessionEndCallbackRegistry;
  endActive: { current: SessionEndCallback | null };
}

function makeSessionEndRegistry(): SessionEndHarness {
  const endActive: { current: SessionEndCallback | null } = { current: null };
  return {
    endActive,
    endRegistry: {
      register: jest.fn((cb: SessionEndCallback) => {
        endActive.current = cb;
        return () => {
          endActive.current = null;
        };
      }),
    } as unknown as SessionEndCallbackRegistry,
  };
}

interface UserPromptSubmitHarness {
  registry: UserPromptSubmitCallbackRegistry;
  fire: (payload: UserPromptSubmitPayload) => void;
}

function makeUserPromptSubmitRegistry(): UserPromptSubmitHarness {
  const subscribers = new Set<UserPromptSubmitCallback>();
  return {
    fire: (payload) => {
      for (const cb of subscribers) cb(payload);
    },
    registry: {
      register: jest.fn((cb: UserPromptSubmitCallback) => {
        subscribers.add(cb);
        return () => {
          subscribers.delete(cb);
        };
      }),
      notifyAll: jest.fn((payload: UserPromptSubmitPayload) => {
        for (const cb of subscribers) cb(payload);
      }),
      get size() {
        return subscribers.size;
      },
    } as unknown as UserPromptSubmitCallbackRegistry,
  };
}

interface PostToolUseHarness {
  registry: PostToolUseCallbackRegistry;
  fire: (payload: PostToolUsePayload) => void;
}

function makePostToolUseRegistry(): PostToolUseHarness {
  const subscribers = new Set<PostToolUseCallback>();
  return {
    fire: (payload) => {
      for (const cb of subscribers) cb(payload);
    },
    registry: {
      register: jest.fn((cb: PostToolUseCallback) => {
        subscribers.add(cb);
        return () => {
          subscribers.delete(cb);
        };
      }),
      notifyAll: jest.fn((payload: PostToolUsePayload) => {
        for (const cb of subscribers) cb(payload);
      }),
      get size() {
        return subscribers.size;
      },
    } as unknown as PostToolUseCallbackRegistry,
  };
}

interface SetRegistryHarness<TPayload, TRegistry> {
  registry: TRegistry;
  fire: (payload: TPayload) => void;
}

function makeSetRegistry<TPayload>(): SetRegistryHarness<
  TPayload,
  { register: unknown; notifyAll: unknown; size: number }
> {
  const subscribers = new Set<(payload: TPayload) => void>();
  return {
    fire: (payload) => {
      for (const cb of subscribers) cb(payload);
    },
    registry: {
      register: jest.fn((cb: (payload: TPayload) => void) => {
        subscribers.add(cb);
        return () => {
          subscribers.delete(cb);
        };
      }),
      notifyAll: jest.fn((payload: TPayload) => {
        for (const cb of subscribers) cb(payload);
      }),
      get size() {
        return subscribers.size;
      },
    } as unknown as { register: unknown; notifyAll: unknown; size: number },
  };
}

function makeWorkspace(
  overrides: Partial<Record<string, unknown>> = {},
): IWorkspaceProvider {
  const cfg: Record<string, unknown> = {
    'memory.triggers.idleMs': 600000,
    'memory.triggers.turnThreshold': 20,
    'memory.triggers.bootScan': false,
    'memory.triggers.userPromptSubmit.enabled': true,
    'memory.triggers.userPromptSubmit.cueList': [
      'remember (this|that)',
      'save to memory',
    ],
    'memory.triggers.userPromptSubmit.minPromptLength': 20,
    'memory.triggers.postToolUse.enabled': true,
    'memory.triggers.maxCuratesPerHour': 12,
    'memory.triggers.maxObservationsPerCurate': 500,
    ...overrides,
  };
  return {
    getWorkspaceRoot: jest.fn(() => '/ws'),
    getWorkspaceFolders: jest.fn(() => ['/ws']),
    getConfiguration: jest.fn(
      (_section: string, key: string, def: unknown) => cfg[key] ?? def,
    ),
    setConfiguration: jest.fn().mockResolvedValue(undefined),
    onDidChangeConfiguration: jest.fn(),
    onDidChangeWorkspaceFolders: jest.fn(),
  } as unknown as IWorkspaceProvider;
}

function makeCurator(): MemoryCuratorService {
  return {
    curate: jest.fn().mockResolvedValue({
      outcome: 'ran',
      extracted: 0,
      merged: 0,
      created: 0,
      skipped: 0,
    }),
    networkDeferralMs: jest.fn(() => 0),
    pushEvent: jest.fn(),
    recentEvents: jest.fn(() => []),
    lastRunInfo: jest.fn(() => ({ at: null, stats: null })),
    forgetSession: jest.fn(),
    rekeySession: jest.fn(),
    setCaptureHoldCheck: jest.fn(),
    raisePriority: jest.fn(),
  } as unknown as MemoryCuratorService;
}

function makeFs(): IFileSystemProvider {
  return {} as unknown as IFileSystemProvider;
}

/**
 * A minimal `boot_scan_state` stand-in: a real key-value round trip keyed on
 * `(pipeline, workspace_fingerprint)`, enough for `resolveBacklogCutoff`'s
 * SELECT / INSERT-ON-CONFLICT-DO-NOTHING / SELECT sequence. Nothing else in
 * this spec file issues real SQL through `this.sqlite` — `BootScanRunner`'s
 * own watermark SQL never runs because `BootScanRunner.prototype.run` is
 * always mocked wholesale in every test below.
 */
function makeSqlite(): SqliteConnectionService {
  const table = new Map<string, number>();
  return {
    db: {
      prepare: jest.fn((sql: string) => {
        if (sql.trim().toUpperCase().startsWith('SELECT')) {
          return {
            get: jest.fn((pipeline: string, fingerprint: string) => {
              const key = `${pipeline}::${fingerprint}`;
              return table.has(key)
                ? { last_scanned_session_mtime: table.get(key) }
                : undefined;
            }),
          };
        }
        return {
          run: jest.fn(
            (pipeline: string, fingerprint: string, mtime: number) => {
              const key = `${pipeline}::${fingerprint}`;
              if (!table.has(key)) table.set(key, mtime);
              return { changes: 1, lastInsertRowid: 1 };
            },
          ),
        };
      }),
    },
  } as unknown as SqliteConnectionService;
}

function makeJsonl(): JsonlReaderService {
  return {
    findSessionsDirectory: jest.fn().mockResolvedValue(null),
  } as unknown as JsonlReaderService;
}

interface FakeQueueStore {
  store: ObservationQueueStore;
  inserts: ObservationQueueInsert[];
  rowsBySession: Map<string, ObservationQueueRow[]>;
  markProcessed: jest.Mock;
  nextId: { value: number };
}

function makeObservationQueue(): FakeQueueStore {
  const inserts: ObservationQueueInsert[] = [];
  const rowsBySession = new Map<string, ObservationQueueRow[]>();
  const nextId = { value: 1 };
  const markProcessed = jest.fn((ids: readonly number[]) => {
    for (const [, rows] of rowsBySession) {
      for (const r of rows) {
        if (ids.includes(r.id)) {
          (r as unknown as { processedAt: number }).processedAt = Date.now();
        }
      }
    }
  });
  const store = {
    flush: jest.fn(),
    enqueue: jest.fn((insert: ObservationQueueInsert) => {
      inserts.push(insert);
      const row: ObservationQueueRow = {
        id: nextId.value++,
        sessionId: insert.sessionId,
        workspaceRoot: insert.workspaceRoot,
        kind: insert.kind,
        toolName: insert.toolName ?? null,
        toolInputJson: insert.toolInputJson ?? null,
        toolResponseText: insert.toolResponseText ?? null,
        assistantMessage: insert.assistantMessage ?? null,
        userPrompt: insert.userPrompt ?? null,
        filePath: insert.filePath ?? null,
        promptNumber: insert.promptNumber ?? null,
        capturedAt: Date.now(),
        processedAt: null,
      };
      const arr = rowsBySession.get(insert.sessionId) ?? [];
      arr.push(row);
      rowsBySession.set(insert.sessionId, arr);
    }),
    drainForSession: jest.fn((sessionId: string, limit = 500) => {
      const arr = rowsBySession.get(sessionId) ?? [];
      return arr.filter((r) => r.processedAt === null).slice(0, limit);
    }),
    markProcessed,
    countUnprocessed: jest.fn(() => 0),
    listDeferredSessions: jest.fn(
      (limit: number, minOldestCapturedAt: number) => {
        const out: {
          sessionId: string;
          workspaceRoot: string | null;
          unprocessedCount: number;
          oldestCapturedAt: number;
        }[] = [];
        for (const [sessionId, rows] of rowsBySession) {
          const pending = rows.filter((r) => r.processedAt === null);
          if (pending.length === 0) continue;
          // Mirrors deferredSessionsSql's HAVING: excluded whole if the
          // rows do not all share one non-null root (two or more distinct
          // non-null roots, or a mix of null and non-null).
          const nonNullRoots = pending.filter(
            (r) => r.workspaceRoot !== null,
          ).length;
          const distinctNonNullRoots = new Set(
            pending
              .map((r) => r.workspaceRoot)
              .filter((root): root is string => root !== null),
          ).size;
          const mixedNullAndNonNull =
            nonNullRoots > 0 && nonNullRoots < pending.length;
          if (distinctNonNullRoots > 1 || mixedNullAndNonNull) continue;
          const oldest = pending.reduce((min, r) =>
            r.capturedAt < min.capturedAt ? r : min,
          );
          if (oldest.capturedAt < minOldestCapturedAt) continue;
          out.push({
            sessionId,
            workspaceRoot: oldest.workspaceRoot,
            unprocessedCount: pending.length,
            oldestCapturedAt: oldest.capturedAt,
          });
        }
        out.sort((a, b) => a.oldestCapturedAt - b.oldestCapturedAt);
        return out.slice(0, limit);
      },
    ),
    backfillSessionId: jest.fn((fromId: string, toId: string) => {
      const rows = rowsBySession.get(fromId);
      if (!rows) return 0;
      rowsBySession.delete(fromId);
      const target = rowsBySession.get(toId) ?? [];
      for (const r of rows) {
        (r as unknown as { sessionId: string }).sessionId = toId;
        target.push(r);
      }
      rowsBySession.set(toId, target);
      return rows.length;
    }),
    hasBotProvenance: jest.fn(() => false),
    refuseDestinationOfBot: jest.fn(() => false),
  } as unknown as ObservationQueueStore;
  return { store, inserts, rowsBySession, markProcessed, nextId };
}

function makeTranscriptReader(text = ''): ITranscriptReader {
  return {
    read: jest.fn().mockResolvedValue(text),
  } as unknown as ITranscriptReader;
}

function buildService(opts?: {
  workspace?: IWorkspaceProvider;
  curator?: MemoryCuratorService;
  rateLimiter?: CuratorRateLimitService;
  transcriptText?: string;
  observationQueue?: FakeQueueStore;
  logger?: Logger;
  sqlite?: SqliteConnectionService;
  /** Omitted: a fake resolving every session as ordinary. `null`: unbound. */
  ownerResolver?: IMemoryOwnerResolver | null;
  backgroundUse?: SessionBackgroundUsePort;
}): {
  service: MemoryTriggerService;
  activity: ActivityHarness;
  sessionEnd: SessionEndHarness;
  userPromptSubmit: UserPromptSubmitHarness;
  postToolUse: PostToolUseHarness;
  stop: SetRegistryHarness<StopPayload, StopCallbackRegistry>;
  toolFailure: SetRegistryHarness<
    ToolFailurePayload,
    ToolFailureCallbackRegistry
  >;
  sessionEndHook: SetRegistryHarness<
    SessionEndHookPayload,
    SessionEndHookCallbackRegistry
  >;
  sessionStart: SetRegistryHarness<
    SessionStartPayload,
    SessionStartCallbackRegistry
  >;
  sessionIdResolved: SetRegistryHarness<
    SessionIdResolvedPayload,
    SessionIdResolvedCallbackRegistry
  >;
  curator: MemoryCuratorService;
  workspace: IWorkspaceProvider;
  rateLimiter: CuratorRateLimitService;
  queue: FakeQueueStore;
  transcriptReader: ITranscriptReader;
  logger: Logger;
  sqlite: SqliteConnectionService;
} {
  const activity = makeActivityRegistry();
  const sessionEnd = makeSessionEndRegistry();
  const userPromptSubmit = makeUserPromptSubmitRegistry();
  const postToolUse = makePostToolUseRegistry();
  const stop = makeSetRegistry<StopPayload>();
  const toolFailure = makeSetRegistry<ToolFailurePayload>();
  const sessionEndHook = makeSetRegistry<SessionEndHookPayload>();
  const sessionStart = makeSetRegistry<SessionStartPayload>();
  const sessionIdResolved = makeSetRegistry<SessionIdResolvedPayload>();
  const curator = opts?.curator ?? makeCurator();
  const workspace = opts?.workspace ?? makeWorkspace();
  const rateLimiter =
    opts?.rateLimiter ?? new CuratorRateLimitService(makeLogger());
  const queue = opts?.observationQueue ?? makeObservationQueue();
  const transcriptReader = makeTranscriptReader(opts?.transcriptText ?? '');
  const logger = opts?.logger ?? makeLogger();
  const sqlite = opts?.sqlite ?? makeSqlite();
  const ownerResolver: IMemoryOwnerResolver | null =
    opts && 'ownerResolver' in opts
      ? (opts.ownerResolver ?? null)
      : {
          resolveForSession: jest.fn((): CaptureOwnerResolution => ({
            kind: 'none',
          })),
        };
  const service = new MemoryTriggerService(
    logger,
    curator,
    activity.registry,
    sessionEnd.endRegistry,
    workspace,
    makeFs(),
    sqlite,
    makeJsonl(),
    userPromptSubmit.registry,
    postToolUse.registry,
    stop.registry as unknown as StopCallbackRegistry,
    toolFailure.registry as unknown as ToolFailureCallbackRegistry,
    sessionEndHook.registry as unknown as SessionEndHookCallbackRegistry,
    rateLimiter,
    queue.store,
    sessionStart.registry as unknown as SessionStartCallbackRegistry,
    transcriptReader,
    sessionIdResolved.registry as unknown as SessionIdResolvedCallbackRegistry,
    ownerResolver,
    opts?.backgroundUse,
  );
  return {
    service,
    activity,
    sessionEnd,
    userPromptSubmit,
    postToolUse,
    stop: stop as unknown as SetRegistryHarness<
      StopPayload,
      StopCallbackRegistry
    >,
    toolFailure: toolFailure as unknown as SetRegistryHarness<
      ToolFailurePayload,
      ToolFailureCallbackRegistry
    >,
    sessionEndHook: sessionEndHook as unknown as SetRegistryHarness<
      SessionEndHookPayload,
      SessionEndHookCallbackRegistry
    >,
    sessionStart: sessionStart as unknown as SetRegistryHarness<
      SessionStartPayload,
      SessionStartCallbackRegistry
    >,
    sessionIdResolved: sessionIdResolved as unknown as SetRegistryHarness<
      SessionIdResolvedPayload,
      SessionIdResolvedCallbackRegistry
    >,
    curator,
    workspace,
    rateLimiter,
    queue,
    transcriptReader,
    logger,
    sqlite,
  };
}

function stopPayload(overrides?: Partial<StopPayload>): StopPayload {
  return {
    sessionId: 's1',
    workspaceRoot: '/ws',
    lastAssistantMessage: 'Did some work this turn.',
    effortLevel: null,
    hasBackgroundWork: false,
    timestamp: 1000,
    ...overrides,
  };
}

function userPromptPayload(
  overrides?: Partial<UserPromptSubmitPayload>,
): UserPromptSubmitPayload {
  return {
    prompt: 'please remember this important fact about the codebase',
    sessionId: 's1',
    workspaceRoot: '/ws',
    timestamp: 1000,
    ...overrides,
  };
}

function postToolUsePayload(
  overrides?: Partial<PostToolUsePayload>,
): PostToolUsePayload {
  return {
    toolUseId: 'toolu-test',
    toolName: 'Bash',
    toolInput: { command: 'git commit -m "feat: hello"' },
    toolOutput: '',
    exitCode: 0,
    success: true,
    sessionId: 's1',
    workspaceRoot: '/ws',
    timestamp: 2000,
    ...overrides,
  };
}

describe('MemoryTriggerService', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: FAKE_CLOCK_EPOCH });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('start() is idempotent', () => {
    const { service, activity } = buildService();
    service.start();
    service.start();
    expect(activity.registry.register).toHaveBeenCalledTimes(1);
  });

  it('idle timer fires curate after idleMs (with buffered episode)', async () => {
    const { service, activity, stop, curator } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 100,
        'memory.triggers.turnThreshold': 0,
      }),
    });
    service.start();
    stop.fire(stopPayload());
    activity.registry.notifyAll({
      sessionId: 's1',
      workspaceRoot: '/ws',
      role: 'user',
      timestamp: Date.now(),
    });
    jest.advanceTimersByTime(150);
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 's1',
        workspaceRoot: '/ws',
        transcript: expect.stringContaining('Did some work this turn.'),
      }),
    );
    expect(curator.pushEvent).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'idle-trigger', sessionId: 's1' }),
    );
  });

  it('idle with empty episode buffer does not curate', async () => {
    const { service, activity, curator } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 100,
        'memory.triggers.turnThreshold': 0,
      }),
    });
    service.start();
    activity.registry.notifyAll({
      sessionId: 's1',
      workspaceRoot: '/ws',
      role: 'user',
      timestamp: Date.now(),
    });
    jest.advanceTimersByTime(150);
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).not.toHaveBeenCalled();
  });

  it('idle timer resets on new activity', async () => {
    const { service, activity, stop, curator } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 200,
        'memory.triggers.turnThreshold': 0,
      }),
    });
    service.start();
    stop.fire(stopPayload());
    activity.registry.notifyAll({
      sessionId: 's1',
      workspaceRoot: '/ws',
      role: 'user',
      timestamp: 1,
    });
    jest.advanceTimersByTime(100);
    activity.registry.notifyAll({
      sessionId: 's1',
      workspaceRoot: '/ws',
      role: 'assistant',
      timestamp: 2,
    });
    jest.advanceTimersByTime(100);
    expect(curator.curate).not.toHaveBeenCalled();
    jest.advanceTimersByTime(120);
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledTimes(1);
  });

  /**
   * TASK_2026_295 — `sessions` holds ONE idle timer per session id, so two
   * sessions both reporting `''` used to share a single slot: the second
   * `onActivity` cleared the first's timer and only one of the two was ever
   * curated. An empty id is not a session, so no timer is armed for it at all.
   */
  it('arms no idle timer for activity with an empty sessionId', async () => {
    const { service, activity, stop, curator } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 100,
        'memory.triggers.turnThreshold': 0,
      }),
    });
    service.start();
    stop.fire(stopPayload());
    activity.registry.notifyAll({
      sessionId: '',
      workspaceRoot: '/ws/A',
      role: 'user',
      timestamp: 1,
    });
    activity.registry.notifyAll({
      sessionId: '',
      workspaceRoot: '/ws/B',
      role: 'user',
      timestamp: 2,
    });
    jest.advanceTimersByTime(150);
    for (let i = 0; i < 8; i++) await Promise.resolve();
    // Before the fix exactly ONE curate fired here — for /ws/B, the session
    // that happened to arrive second. /ws/A was lost with no error.
    expect(curator.curate).not.toHaveBeenCalled();
  });

  /**
   * TASK_2026_296 (R12) — DELIBERATE BEHAVIOUR CHANGE, pinned so it is not
   * silent. Every blank guard in this service used to be `!x || x.length === 0`,
   * which does NOT trim: a session reporting `'   '` was a *valid* id, armed a
   * timer under a whitespace key and was curated. The guards now route through
   * the shared `blankToUndefined`, whose policy is trim-and-treat-whitespace-
   * only-as-absent, so a whitespace-only id is refused exactly like `''` — and
   * two sessions reporting `'   '` can no longer collide on one timer slot the
   * way two reporting `''` did.
   */
  it('arms no idle timer for a whitespace-only sessionId (trim policy)', async () => {
    const { service, activity, stop, curator } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 100,
        'memory.triggers.turnThreshold': 0,
      }),
    });
    service.start();
    stop.fire(stopPayload());
    activity.registry.notifyAll({
      sessionId: '   ',
      workspaceRoot: '/ws/A',
      role: 'user',
      timestamp: 1,
    });
    activity.registry.notifyAll({
      sessionId: '\t\n',
      workspaceRoot: '/ws/B',
      role: 'user',
      timestamp: 2,
    });
    jest.advanceTimersByTime(150);
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).not.toHaveBeenCalled();
  });

  /**
   * Paired isolation for the trim policy above: narrowing the accepted set must
   * not narrow it onto real ids. A non-blank session id still arms the timer and
   * still curates.
   */
  it('still arms the idle timer for a real sessionId after the trim tightening', async () => {
    const { service, activity, stop, curator } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 100,
        'memory.triggers.turnThreshold': 0,
      }),
    });
    service.start();
    stop.fire(stopPayload());
    activity.registry.notifyAll({
      sessionId: 's1',
      workspaceRoot: '/ws',
      role: 'user',
      timestamp: 1,
    });
    jest.advanceTimersByTime(150);
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 's1', workspaceRoot: '/ws' }),
    );
  });

  it('turn-complete fires at exactly N Stop hooks', async () => {
    const { service, stop, curator } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 0,
        'memory.triggers.turnThreshold': 3,
      }),
    });
    service.start();
    stop.fire(stopPayload({ timestamp: 1 }));
    stop.fire(stopPayload({ timestamp: 2 }));
    expect(curator.curate).not.toHaveBeenCalled();
    stop.fire(stopPayload({ timestamp: 3 }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledTimes(1);
    expect(curator.pushEvent).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'turn-complete-trigger' }),
    );
  });

  it('logs a rejected asynchronous turn-complete dispatch', async () => {
    const logger = makeLogger();
    const { service, stop } = buildService({
      logger,
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 0,
        'memory.triggers.turnThreshold': 1,
      }),
    });
    jest
      .spyOn(
        service as unknown as {
          tryEpisodeCurate: () => Promise<void> | null;
        },
        'tryEpisodeCurate',
      )
      .mockReturnValue(Promise.reject(new Error('provider unavailable')));

    service.start();
    stop.fire(stopPayload());
    await Promise.resolve();
    await Promise.resolve();

    expect(logger.error).toHaveBeenCalledWith(
      '[memory-curator] asynchronous curate trigger failed',
      expect.objectContaining({
        sessionId: 's1',
        source: 'turn-complete',
        error: 'provider unavailable',
      }),
    );
  });

  it('turn counter resets after firing', async () => {
    const { service, stop, curator } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 0,
        'memory.triggers.turnThreshold': 2,
      }),
    });
    service.start();
    stop.fire(stopPayload({ timestamp: 0 }));
    stop.fire(stopPayload({ timestamp: 1 }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    jest.advanceTimersByTime(5001);
    stop.fire(stopPayload({ timestamp: 2 }));
    stop.fire(stopPayload({ timestamp: 3 }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledTimes(2);
  });

  it('Stop with in-flight background work does not fire turn-complete', async () => {
    const { service, stop, curator } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 0,
        'memory.triggers.turnThreshold': 1,
      }),
    });
    service.start();
    stop.fire(stopPayload({ hasBackgroundWork: true }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).not.toHaveBeenCalled();
  });

  it('stop() clears all timers', () => {
    const { service, activity } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 100,
        'memory.triggers.turnThreshold': 0,
      }),
    });
    service.start();
    activity.registry.notifyAll({
      sessionId: 's1',
      workspaceRoot: '/ws',
      role: 'user',
      timestamp: 1,
    });
    service.stop();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('session-end clears pending idle timer', () => {
    const { service, activity, sessionEnd, curator } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 100,
        'memory.triggers.turnThreshold': 0,
      }),
    });
    service.start();
    activity.registry.notifyAll({
      sessionId: 's1',
      workspaceRoot: '/ws',
      role: 'user',
      timestamp: 1,
    });
    expect(jest.getTimerCount()).toBe(1);
    sessionEnd.endActive.current?.({
      sessionId: 's1',
      workspaceRoot: '/ws',
      cause: 'user-stop',
    });
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(200);
    expect(curator.curate).not.toHaveBeenCalled();
  });

  it('settings race: re-reads idleMs on every event', async () => {
    const cfg: Record<string, unknown> = {
      'memory.triggers.idleMs': 100,
      'memory.triggers.turnThreshold': 0,
      'memory.triggers.bootScan': false,
    };
    const workspace = {
      getWorkspaceRoot: jest.fn(() => '/ws'),
      getWorkspaceFolders: jest.fn(() => ['/ws']),
      getConfiguration: jest.fn(
        (_section: string, key: string, def: unknown) => cfg[key] ?? def,
      ),
      setConfiguration: jest.fn().mockResolvedValue(undefined),
      onDidChangeConfiguration: jest.fn(),
      onDidChangeWorkspaceFolders: jest.fn(),
    } as unknown as IWorkspaceProvider;

    const { service, activity, stop, curator } = buildService({ workspace });
    service.start();
    stop.fire(stopPayload());
    activity.registry.notifyAll({
      sessionId: 's1',
      workspaceRoot: '/ws',
      role: 'user',
      timestamp: 1,
    });
    cfg['memory.triggers.idleMs'] = 500;
    activity.registry.notifyAll({
      sessionId: 's1',
      workspaceRoot: '/ws',
      role: 'user',
      timestamp: 2,
    });
    jest.advanceTimersByTime(150);
    expect(curator.curate).not.toHaveBeenCalled();
    jest.advanceTimersByTime(400);
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledTimes(1);
  });

  it('events recorded for idle-trigger and turn-complete-trigger fires', async () => {
    const { service, activity, stop, curator } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 100,
        'memory.triggers.turnThreshold': 2,
      }),
    });
    service.start();
    stop.fire(stopPayload({ timestamp: 1 }));
    activity.registry.notifyAll({
      sessionId: 's1',
      workspaceRoot: '/ws',
      role: 'user',
      timestamp: 1,
    });
    jest.advanceTimersByTime(150);
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.pushEvent).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'idle-trigger' }),
    );
    jest.advanceTimersByTime(5001);
    stop.fire(stopPayload({ timestamp: 2 }));
    stop.fire(stopPayload({ timestamp: 3 }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.pushEvent).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'turn-complete-trigger' }),
    );
  });

  it('coalesces overlapping triggers within 5s into a single curate', async () => {
    const { service, stop, sessionEndHook, curator } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 0,
        'memory.triggers.turnThreshold': 1,
      }),
    });
    service.start();
    stop.fire(stopPayload({ timestamp: 1 }));
    sessionEndHook.fire({
      sessionId: 's1',
      workspaceRoot: '/ws',
      reason: 'clear',
      timestamp: 2,
    });
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledTimes(1);
  });

  it('coalesce window allows a new curate after the 5s cooldown elapses', async () => {
    const { service, stop, curator } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 0,
        'memory.triggers.turnThreshold': 1,
      }),
    });
    service.start();
    stop.fire(stopPayload({ timestamp: 1 }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledTimes(1);
    stop.fire(stopPayload({ timestamp: 2 }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(5001);
    stop.fire(stopPayload({ timestamp: 3 }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledTimes(2);
  });
});

describe('MemoryTriggerService — memory master pause and resume', () => {
  it('pauses a real buffered episode and re-arms its idle boundary once on resume', async () => {
    jest.useFakeTimers();
    const enabled = { value: true };
    let configurationListener:
      | ((event: { affectsConfiguration: (key: string) => boolean }) => void)
      | undefined;
    const workspace = makeWorkspace({ 'memory.triggers.idleMs': 1 });
    (workspace.getConfiguration as jest.Mock).mockImplementation(
      (_section: string, key: string, fallback: unknown) =>
        key === 'memory.enabled'
          ? enabled.value
          : key === 'memory.triggers.idleMs'
            ? 1
            : key === 'memory.triggers.maxCuratesPerHour'
              ? 1
              : fallback,
    );
    (workspace.onDidChangeConfiguration as jest.Mock).mockImplementation(
      (listener) => {
        configurationListener = listener;
        return { dispose: () => undefined };
      },
    );
    const { service, activity, stop, curator } = buildService({ workspace });
    service.start();
    // A completed assistant turn populates the episode. Without the pause
    // gate, this idle timer reaches `curate`, making the negative assertion
    // non-vacuous.
    stop.fire(
      stopPayload({
        sessionId: 'paused-idle',
        workspaceRoot: '/ws',
        lastAssistantMessage: 'The important buffered episode content.',
      }),
    );
    activity.registry.notifyAll({
      sessionId: 'paused-idle',
      workspaceRoot: '/ws',
      timestamp: Date.now(),
      role: 'assistant',
    });
    enabled.value = false;
    configurationListener?.({
      affectsConfiguration: (key) => key === 'ptah.memory.enabled',
    });
    await jest.advanceTimersByTimeAsync(10);

    expect(curator.curate).not.toHaveBeenCalled();
    enabled.value = true;
    configurationListener?.({
      affectsConfiguration: (key) => key === 'ptah.memory.enabled',
    });
    await jest.advanceTimersByTimeAsync(1);
    for (let i = 0; i < 8; i++) await Promise.resolve();

    expect(curator.curate).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(10);
    expect(curator.curate).toHaveBeenCalledTimes(1);
    service.stop();
    jest.useRealTimers();
  });

  it('does not curate when an external edit pauses the live idle fire', async () => {
    jest.useFakeTimers();
    const enabled = { value: true };
    const workspace = makeWorkspace({ 'memory.triggers.idleMs': 1 });
    (workspace.getConfiguration as jest.Mock).mockImplementation(
      (_section: string, key: string, fallback: unknown) =>
        key === 'memory.enabled'
          ? enabled.value
          : key === 'memory.triggers.idleMs'
            ? 1
            : fallback,
    );
    const { service, activity, stop, curator } = buildService({ workspace });
    service.start();
    stop.fire(
      stopPayload({
        sessionId: 'external-idle',
        lastAssistantMessage: 'Buffered before the external settings edit.',
      }),
    );
    activity.registry.notifyAll({
      sessionId: 'external-idle',
      workspaceRoot: '/ws',
      timestamp: Date.now(),
      role: 'assistant',
    });

    // No configuration event is delivered for the external settings edit.
    enabled.value = false;
    await jest.advanceTimersByTimeAsync(1);
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).not.toHaveBeenCalled();

    enabled.value = true;
    activity.registry.notifyAll({
      sessionId: 'resume-external-idle',
      workspaceRoot: '/ws',
      timestamp: Date.now(),
      role: 'assistant',
    });
    await jest.advanceTimersByTimeAsync(1);
    for (let i = 0; i < 8; i++) await Promise.resolve();

    expect(curator.curate).toHaveBeenCalledTimes(1);
    service.stop();
    jest.useRealTimers();
  });

  it('re-arms quiet episodes only on resume and only when idle retry admission is open', () => {
    const enabled = { value: true };
    let configurationListener:
      | ((event: { affectsConfiguration: (key: string) => boolean }) => void)
      | undefined;
    const workspace = makeWorkspace({ 'memory.triggers.idleMs': 1 });
    (workspace.getConfiguration as jest.Mock).mockImplementation(
      (_section: string, key: string, fallback: unknown) =>
        key === 'memory.enabled'
          ? enabled.value
          : key === 'memory.triggers.idleMs'
            ? 1
            : key === 'memory.triggers.maxCuratesPerHour'
              ? 1
              : fallback,
    );
    (workspace.onDidChangeConfiguration as jest.Mock).mockImplementation(
      (listener) => {
        configurationListener = listener;
        return { dispose: () => undefined };
      },
    );
    const { service, activity, stop, curator, rateLimiter } = buildService({
      workspace,
    });
    service.start();
    stop.fire(
      stopPayload({
        sessionId: 'quiet-backoff',
        lastAssistantMessage: 'Keep this quiet episode buffered.',
      }),
    );
    activity.registry.notifyAll({
      sessionId: 'quiet-backoff',
      workspaceRoot: '/ws',
      timestamp: Date.now(),
      role: 'assistant',
    });
    enabled.value = false;
    configurationListener?.({
      affectsConfiguration: (key) => key === 'ptah.memory.enabled',
    });
    (curator.networkDeferralMs as jest.Mock).mockReturnValue(1_000);
    enabled.value = true;
    configurationListener?.({
      affectsConfiguration: (key) => key === 'ptah.memory.enabled',
    });

    const sessions = (
      service as unknown as {
        sessions: Map<string, { idleTimer: unknown }>;
      }
    ).sessions;
    expect(sessions.get('quiet-backoff')?.idleTimer).toBeNull();

    (curator.networkDeferralMs as jest.Mock).mockReturnValue(0);
    activity.registry.notifyAll({
      sessionId: 'another-session',
      workspaceRoot: '/ws',
      timestamp: Date.now(),
      role: 'assistant',
    });
    expect(sessions.get('quiet-backoff')?.idleTimer).toBeNull();

    enabled.value = false;
    configurationListener?.({
      affectsConfiguration: (key) => key === 'ptah.memory.enabled',
    });
    rateLimiter.tryAcquire('memory.curate', 1);
    enabled.value = true;
    configurationListener?.({
      affectsConfiguration: (key) => key === 'ptah.memory.enabled',
    });
    expect(sessions.get('quiet-backoff')?.idleTimer).toBeNull();
    service.stop();
  });

  it('boots paused and re-arms its owed boot scan exactly once on resume activity', () => {
    const enabled = { value: false };
    const workspace = makeWorkspace({
      'memory.triggers.bootScan': true,
      'memory.triggers.bootScanDelayMs': 60_000,
    });
    (workspace.getConfiguration as jest.Mock).mockImplementation(
      (_section: string, key: string, fallback: unknown) =>
        key === 'memory.enabled' ? enabled.value : fallback,
    );
    const { service, activity } = buildService({ workspace });
    service.start();
    const state = service as unknown as {
      bootScanArmed: boolean;
      bootScanOwed: boolean;
    };
    expect(state.bootScanOwed).toBe(true);
    expect(state.bootScanArmed).toBe(false);

    enabled.value = true;
    activity.registry.notifyAll({
      sessionId: 'resume-session',
      workspaceRoot: '/ws',
      timestamp: Date.now(),
      role: 'assistant',
    });
    const scheduler = (service as unknown as { bootScanScheduler: unknown })
      .bootScanScheduler;
    activity.registry.notifyAll({
      sessionId: 'resume-session-2',
      workspaceRoot: '/ws',
      timestamp: Date.now(),
      role: 'assistant',
    });

    expect(state.bootScanArmed).toBe(true);
    expect(state.bootScanOwed).toBe(false);
    expect(
      (service as unknown as { bootScanScheduler: unknown }).bootScanScheduler,
    ).toBe(scheduler);
    service.stop();
  });
});

describe('MemoryTriggerService — user-cue trigger', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: FAKE_CLOCK_EPOCH });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('cue match in prompt of length >= minPromptLength fires curate and pushes user-cue-trigger event', async () => {
    const { service, userPromptSubmit, curator } = buildService();
    service.start();
    userPromptSubmit.fire(
      userPromptPayload({
        prompt: 'please remember this important fact about the project layout',
      }),
    );
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 's1',
        workspaceRoot: '/ws',
        transcript: expect.stringContaining(
          'please remember this important fact about the project layout',
        ),
      }),
    );
    expect(curator.pushEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'user-cue-trigger',
        sessionId: 's1',
        stats: expect.objectContaining({ cue: expect.any(String) }),
      }),
    );
  });

  it('prompt shorter than minPromptLength is skipped even with cue match', async () => {
    const { service, userPromptSubmit, curator } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.userPromptSubmit.minPromptLength': 100,
      }),
    });
    service.start();
    userPromptSubmit.fire(userPromptPayload({ prompt: 'remember this' }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).not.toHaveBeenCalled();
    expect(curator.pushEvent).not.toHaveBeenCalled();
  });

  it('rate-limit exhausted pushes rate-limited event and skips curate', async () => {
    const rateLimiter = new CuratorRateLimitService(makeLogger());
    const { service, userPromptSubmit, curator } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.maxCuratesPerHour': 2,
      }),
      rateLimiter,
    });
    service.start();
    userPromptSubmit.fire(userPromptPayload());
    userPromptSubmit.fire(userPromptPayload());
    userPromptSubmit.fire(userPromptPayload());
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledTimes(2);
    expect(curator.pushEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'rate-limited',
        stats: expect.objectContaining({
          source: 'user-cue',
          limit: 2,
        }),
      }),
    );
  });

  it('empty sessionId in payload short-circuits before rate-limit acquire', async () => {
    const rateLimiter = new CuratorRateLimitService(makeLogger());
    const acquireSpy = jest.spyOn(rateLimiter, 'tryAcquire');
    const { service, userPromptSubmit, curator } = buildService({
      rateLimiter,
    });
    service.start();
    userPromptSubmit.fire(userPromptPayload({ sessionId: '' }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).not.toHaveBeenCalled();
    expect(curator.pushEvent).not.toHaveBeenCalled();
    expect(acquireSpy).not.toHaveBeenCalled();
  });

  it('userPromptSubmit enabled=false short-circuits handler', async () => {
    const { service, userPromptSubmit, curator } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.userPromptSubmit.enabled': false,
      }),
    });
    service.start();
    userPromptSubmit.fire(userPromptPayload());
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).not.toHaveBeenCalled();
    expect(curator.pushEvent).not.toHaveBeenCalled();
  });

  it('settings race: flipping cueList while running uses new compiled cues on next event', async () => {
    const cfg: Record<string, unknown> = {
      'memory.triggers.idleMs': 0,
      'memory.triggers.turnThreshold': 0,
      'memory.triggers.userPromptSubmit.enabled': true,
      'memory.triggers.userPromptSubmit.cueList': ['no-match'],
      'memory.triggers.userPromptSubmit.minPromptLength': 5,
      'memory.triggers.postToolUse.enabled': true,
      'memory.triggers.maxCuratesPerHour': 100,
    };
    const workspace = {
      getWorkspaceRoot: jest.fn(() => '/ws'),
      getWorkspaceFolders: jest.fn(() => ['/ws']),
      getConfiguration: jest.fn(
        (_section: string, key: string, def: unknown) => cfg[key] ?? def,
      ),
      setConfiguration: jest.fn().mockResolvedValue(undefined),
      onDidChangeConfiguration: jest.fn(),
      onDidChangeWorkspaceFolders: jest.fn(),
    } as unknown as IWorkspaceProvider;

    const { service, userPromptSubmit, curator } = buildService({ workspace });
    service.start();
    userPromptSubmit.fire(
      userPromptPayload({ prompt: 'remember this critical detail please' }),
    );
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).not.toHaveBeenCalled();

    cfg['memory.triggers.userPromptSubmit.cueList'] = ['remember'];
    userPromptSubmit.fire(
      userPromptPayload({ prompt: 'remember this critical detail please' }),
    );
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledTimes(1);
  });
});

describe('MemoryTriggerService — commit-detect trigger', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: FAKE_CLOCK_EPOCH });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('Bash git commit with exitCode 0 + success fires curate + commit-detect event', async () => {
    const { service, postToolUse, curator } = buildService();
    service.start();
    postToolUse.fire(postToolUsePayload());
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 's1',
        workspaceRoot: '/ws',
        transcript: expect.stringContaining('commits=1'),
        salienceBoost: 0.1,
      }),
    );
    expect(curator.pushEvent).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'commit-detect', sessionId: 's1' }),
    );
  });

  it('Bash git commit with non-zero exit does not fire', async () => {
    const { service, postToolUse, curator } = buildService();
    service.start();
    postToolUse.fire(postToolUsePayload({ exitCode: 1, success: false }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).not.toHaveBeenCalled();
  });

  it('non-Bash tool is ignored entirely', async () => {
    const { service, postToolUse, curator } = buildService();
    service.start();
    postToolUse.fire(
      postToolUsePayload({ toolName: 'Edit', toolInput: { command: 'x' } }),
    );
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).not.toHaveBeenCalled();
    expect(curator.pushEvent).not.toHaveBeenCalled();
  });

  it('rate-limited path pushes rate-limited and skips curate', async () => {
    const rateLimiter = new CuratorRateLimitService(makeLogger());
    const { service, postToolUse, curator } = buildService({
      workspace: makeWorkspace({ 'memory.triggers.maxCuratesPerHour': 1 }),
      rateLimiter,
    });
    service.start();
    postToolUse.fire(postToolUsePayload());
    for (let i = 0; i < 8; i++) await Promise.resolve();
    jest.advanceTimersByTime(5001);
    postToolUse.fire(postToolUsePayload());
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledTimes(1);
    expect(curator.pushEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'rate-limited',
        stats: expect.objectContaining({ source: 'commit-detect', limit: 1 }),
      }),
    );
  });

  it('maxCuratesPerHour=0 short-circuits to allow-all (no rate-limit)', async () => {
    const rateLimiter = new CuratorRateLimitService(makeLogger());
    const { service, postToolUse, curator } = buildService({
      workspace: makeWorkspace({ 'memory.triggers.maxCuratesPerHour': 0 }),
      rateLimiter,
    });
    service.start();
    for (let i = 0; i < 50; i++) {
      postToolUse.fire(postToolUsePayload({ timestamp: i }));
      for (let j = 0; j < 8; j++) await Promise.resolve();
      jest.advanceTimersByTime(5001);
    }
    for (let i = 0; i < 400; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledTimes(50);
    expect(curator.pushEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'rate-limited' }),
    );
  });

  it('postToolUse enabled=false short-circuits handler', async () => {
    const { service, postToolUse, curator } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.postToolUse.enabled': false,
      }),
    });
    service.start();
    postToolUse.fire(postToolUsePayload());
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).not.toHaveBeenCalled();
  });

  it('Bash non-commit command (e.g. git status) is ignored', async () => {
    const { service, postToolUse, curator } = buildService();
    service.start();
    postToolUse.fire(
      postToolUsePayload({ toolInput: { command: 'git status' } }),
    );
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).not.toHaveBeenCalled();
  });

  it('hyphenated git commit forms (e.g. git commit-hook) are ignored', async () => {
    const { service, postToolUse, curator } = buildService();
    service.start();
    postToolUse.fire(
      postToolUsePayload({
        toolInput: { command: 'git commit-hook --install' },
      }),
    );
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).not.toHaveBeenCalled();
    expect(curator.pushEvent).not.toHaveBeenCalled();
  });

  it('empty sessionId in payload short-circuits before rate-limit acquire', async () => {
    const rateLimiter = new CuratorRateLimitService(makeLogger());
    const acquireSpy = jest.spyOn(rateLimiter, 'tryAcquire');
    const { service, postToolUse, curator } = buildService({ rateLimiter });
    service.start();
    postToolUse.fire(postToolUsePayload({ sessionId: '' }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).not.toHaveBeenCalled();
    expect(curator.pushEvent).not.toHaveBeenCalled();
    expect(acquireSpy).not.toHaveBeenCalled();
  });
});

describe('MemoryTriggerService — lifecycle and rate-limit windows', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: FAKE_CLOCK_EPOCH });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('start attaches user-prompt-submit and post-tool-use disposers; stop detaches', () => {
    const { service, userPromptSubmit, postToolUse } = buildService();
    expect(userPromptSubmit.registry.size).toBe(0);
    expect(postToolUse.registry.size).toBe(0);
    service.start();
    expect(userPromptSubmit.registry.size).toBe(1);
    expect(postToolUse.registry.size).toBe(1);
    service.stop();
    expect(userPromptSubmit.registry.size).toBe(0);
    expect(postToolUse.registry.size).toBe(0);
  });

  it('rate-limit hour rollover allows fires again after window resets', async () => {
    const rateLimiter = new CuratorRateLimitService(makeLogger());
    const { service, postToolUse, curator } = buildService({
      workspace: makeWorkspace({ 'memory.triggers.maxCuratesPerHour': 1 }),
      rateLimiter,
    });
    service.start();
    const t0 = Date.UTC(2026, 4, 21, 10, 0, 0);
    jest.setSystemTime(new Date(t0));
    postToolUse.fire(postToolUsePayload({ timestamp: t0 }));
    postToolUse.fire(postToolUsePayload({ timestamp: t0 + 100 }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledTimes(1);
    jest.setSystemTime(new Date(t0 + 3_600_001));
    postToolUse.fire(postToolUsePayload({ timestamp: t0 + 3_600_001 }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledTimes(2);
  });
});

describe('MemoryTriggerService — episode / failure / session-end', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: FAKE_CLOCK_EPOCH });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('tool failure is buffered and pushes a tool-failure event without curating', async () => {
    const { service, toolFailure, curator } = buildService();
    service.start();
    toolFailure.fire({
      toolName: 'Bash',
      toolInput: { command: 'npm test' },
      error: 'tests failed',
      isInterrupt: false,
      sessionId: 's1',
      workspaceRoot: '/ws',
      timestamp: 10,
    });
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).not.toHaveBeenCalled();
    expect(curator.pushEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'tool-failure',
        stats: expect.objectContaining({ tool: 'Bash' }),
      }),
    );
  });

  it('tool-failure event carries a single-line truncated error snippet', async () => {
    const { service, toolFailure, curator } = buildService();
    service.start();
    const rawError = `TypeError: x is undefined\n    at foo (bar.ts:1)\n${'y'.repeat(300)}`;
    toolFailure.fire({
      toolName: 'Bash',
      toolInput: { command: 'npm test' },
      error: rawError,
      isInterrupt: false,
      sessionId: 's1',
      workspaceRoot: '/ws',
      timestamp: 10,
    });
    for (let i = 0; i < 8; i++) await Promise.resolve();

    const call = (curator.pushEvent as jest.Mock).mock.calls.find(
      ([e]: [{ kind: string }]) => e.kind === 'tool-failure',
    );
    expect(call).toBeDefined();
    const snippet = call[0].stats.error as string;
    expect(snippet).toContain('TypeError: x is undefined');
    expect(snippet).not.toContain('\n');
    expect(snippet.length).toBeLessThanOrEqual(141);
    expect(snippet.endsWith('…')).toBe(true);
  });

  it('tool-failure event never carries a secret from the tool failure text', async () => {
    const { service, toolFailure, curator } = buildService();
    service.start();
    const sentinel = 'sk-ant-SENTINEL0123456789abcdef';
    const rawError = `401 from https://bot:SENTINELpw@api.example.com Authorization: Bearer ${sentinel}`;
    toolFailure.fire({
      toolName: 'WebFetch',
      toolInput: { url: 'https://api.example.com' },
      error: rawError,
      isInterrupt: false,
      sessionId: 's1',
      workspaceRoot: '/ws',
      timestamp: 10,
    });
    for (let i = 0; i < 8; i++) await Promise.resolve();

    const pushed = (curator.pushEvent as jest.Mock).mock.calls.filter(
      ([e]: [{ kind: string }]) => e.kind === 'tool-failure',
    );
    expect(pushed).toHaveLength(1);
    const wire = JSON.stringify(pushed[0][0]);
    expect(wire).not.toContain('SENTINEL');
    expect(pushed[0][0].stats.error).toContain('401 from https://');
    expect(pushed[0][0].stats.error).toContain('[REDACTED]');
  });

  it('recovery-only episode (turnCount === 0) does NOT fire episode-trigger', async () => {
    const { service, toolFailure, postToolUse, curator } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 0,
        'memory.triggers.turnThreshold': 0,
      }),
    });
    service.start();
    toolFailure.fire({
      toolName: 'Bash',
      toolInput: { command: 'npm test' },
      error: 'TypeError: x is undefined',
      isInterrupt: false,
      sessionId: 's1',
      workspaceRoot: '/ws',
      timestamp: 10,
    });
    postToolUse.fire(
      postToolUsePayload({
        toolInput: { command: 'npm test' },
        exitCode: 0,
        success: true,
      }),
    );
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.pushEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'episode-trigger' }),
    );
  });

  it('real episode (turnCount > 0 && critical) fires episode-trigger with salience boost', async () => {
    const { service, stop, toolFailure, postToolUse, curator } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 0,
        'memory.triggers.turnThreshold': 0,
      }),
    });
    service.start();
    stop.fire(stopPayload());
    toolFailure.fire({
      toolName: 'Bash',
      toolInput: { command: 'npm test' },
      error: 'TypeError: x is undefined',
      isInterrupt: false,
      sessionId: 's1',
      workspaceRoot: '/ws',
      timestamp: 10,
    });
    postToolUse.fire(
      postToolUsePayload({
        toolInput: { command: 'npm test' },
        exitCode: 0,
        success: true,
      }),
    );
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.pushEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'episode-trigger',
        stats: expect.objectContaining({ critical: true }),
      }),
    );
    expect(curator.curate).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 's1',
        transcript: expect.stringContaining('recovered=1'),
        salienceBoost: 0.2,
      }),
    );
  });

  it('interrupt failures are not buffered', async () => {
    const { service, toolFailure, curator } = buildService();
    service.start();
    toolFailure.fire({
      toolName: 'Bash',
      toolInput: {},
      error: 'aborted',
      isInterrupt: true,
      sessionId: 's1',
      workspaceRoot: '/ws',
      timestamp: 10,
    });
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.pushEvent).not.toHaveBeenCalled();
  });

  it('SessionEnd hook flushes the buffered episode', async () => {
    const { service, stop, sessionEndHook, curator } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 0,
        'memory.triggers.turnThreshold': 0,
      }),
    });
    service.start();
    stop.fire(stopPayload());
    sessionEndHook.fire({
      sessionId: 's1',
      workspaceRoot: '/ws',
      reason: 'clear',
      timestamp: 20,
    });
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.pushEvent).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'session-end-trigger' }),
    );
    expect(curator.curate).toHaveBeenCalledTimes(1);
  });

  it('in-process session-end registry flushes the buffered episode when the SDK hook cannot deliver', async () => {
    const { service, stop, sessionEnd, curator } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 0,
        'memory.triggers.turnThreshold': 0,
      }),
    });
    service.start();
    stop.fire(stopPayload());
    sessionEnd.endActive.current?.({
      sessionId: 's1',
      workspaceRoot: '/ws',
      cause: 'user-stop',
    });
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.pushEvent).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'session-end-trigger' }),
    );
    expect(curator.curate).toHaveBeenCalledTimes(1);
  });

  it('clears failed-pass state after a rekeyed session-end pass settles', async () => {
    let settle: ((value: Record<string, unknown>) => void) | undefined;
    const curator = {
      ...makeCurator(),
      curate: jest.fn(
        () =>
          new Promise<Record<string, unknown>>((resolve) => {
            settle = resolve;
          }),
      ),
    } as unknown as MemoryCuratorService;
    const { service, stop, sessionEndHook } = buildService({
      curator,
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 0,
        'memory.triggers.turnThreshold': 0,
      }),
    });
    service.start();
    stop.fire(stopPayload());
    sessionEndHook.fire({
      sessionId: 's1',
      workspaceRoot: '/ws',
      reason: 'clear',
      timestamp: 20,
    });
    for (let i = 0; i < 8; i++) await Promise.resolve();
    const internals = service as unknown as {
      failedPasses: Map<string, number>;
    };
    internals.failedPasses.set('s1', 1);
    service.rekeySession('s1', 's2');
    settle?.({
      outcome: 'failed',
      extracted: 0,
      merged: 0,
      created: 0,
      skipped: 0,
    });
    for (let i = 0; i < 8; i++) await Promise.resolve();

    expect(internals.failedPasses).toEqual(new Map());
  });

  it('does not clear failure state when session end coalesces with an in-flight pass', async () => {
    let settle: ((value: Record<string, unknown>) => void) | undefined;
    const curator = {
      ...makeCurator(),
      curate: jest.fn(
        () =>
          new Promise<Record<string, unknown>>((resolve) => (settle = resolve)),
      ),
    } as unknown as MemoryCuratorService;
    const { service, stop, sessionEndHook } = buildService({
      curator,
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 0,
        'memory.triggers.turnThreshold': 1,
      }),
    });
    service.start();
    stop.fire(stopPayload());
    for (let i = 0; i < 8; i++) await Promise.resolve();
    const internals = service as unknown as {
      failedPasses: Map<string, number>;
    };
    internals.failedPasses.set('s1', 1);
    sessionEndHook.fire({
      sessionId: 's1',
      workspaceRoot: '/ws',
      reason: 'clear',
      timestamp: 20,
    });
    settle?.({
      outcome: 'failed',
      extracted: 0,
      merged: 0,
      created: 0,
      skipped: 0,
    });
    for (let i = 0; i < 8; i++) await Promise.resolve();

    expect(internals.failedPasses.get('s1')).toBe(2);
  });

  it('does not reattach an episode after a failed session-end pass', async () => {
    const curator = {
      ...makeCurator(),
      curate: jest.fn().mockResolvedValue({
        outcome: 'failed',
        extracted: 0,
        merged: 0,
        created: 0,
        skipped: 0,
      }),
    } as unknown as MemoryCuratorService;
    const { service, stop, sessionEndHook } = buildService({
      curator,
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 0,
        'memory.triggers.turnThreshold': 0,
      }),
    });
    service.start();
    stop.fire(stopPayload());
    sessionEndHook.fire({
      sessionId: 's1',
      workspaceRoot: '/ws',
      reason: 'clear',
      timestamp: 20,
    });
    for (let i = 0; i < 8; i++) await Promise.resolve();

    expect(
      (
        service as unknown as {
          episodes: { snapshot(id: string): { isEmpty: boolean } };
        }
      ).episodes.snapshot('s1').isEmpty,
    ).toBe(true);
  });

  it('SessionEnd hook with empty episode does not curate', async () => {
    const { service, sessionEndHook, curator } = buildService();
    service.start();
    sessionEndHook.fire({
      sessionId: 's1',
      workspaceRoot: '/ws',
      reason: 'logout',
      timestamp: 20,
    });
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).not.toHaveBeenCalled();
  });

  it('sessionEnd disabled resets the buffer without curating', async () => {
    const { service, stop, sessionEndHook, curator } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 0,
        'memory.triggers.turnThreshold': 0,
        'memory.triggers.sessionEnd.enabled': false,
      }),
    });
    service.start();
    stop.fire(stopPayload());
    sessionEndHook.fire({
      sessionId: 's1',
      workspaceRoot: '/ws',
      reason: 'clear',
      timestamp: 20,
    });
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).not.toHaveBeenCalled();
  });

  it('session end drops the curator PreCompact watermark even with sessionEnd curation disabled', () => {
    const { service, sessionEndHook, curator } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.sessionEnd.enabled': false,
      }),
    });
    service.start();
    sessionEndHook.fire({
      sessionId: 's1',
      workspaceRoot: '/ws',
      reason: 'clear',
      timestamp: 20,
    });
    expect(curator.forgetSession).toHaveBeenCalledWith('s1');
  });
});

describe('MemoryTriggerService — buffer preservation under rate-limit', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: FAKE_CLOCK_EPOCH });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('rate-limit denial on a commit boundary PRESERVES the buffer so the next boundary curates', async () => {
    const rateLimiter = new CuratorRateLimitService(makeLogger());
    const { service, postToolUse, curator } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 0,
        'memory.triggers.turnThreshold': 0,
        'memory.triggers.maxCuratesPerHour': 1,
      }),
      rateLimiter,
    });
    service.start();

    const t0 = Date.UTC(2026, 4, 21, 10, 0, 0);
    jest.setSystemTime(new Date(t0));

    postToolUse.fire(postToolUsePayload({ timestamp: t0 }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledTimes(1);

    jest.setSystemTime(new Date(t0 + 5001));
    postToolUse.fire(postToolUsePayload({ timestamp: t0 + 5001 }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledTimes(1);
    expect(curator.pushEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'rate-limited',
        stats: expect.objectContaining({ source: 'commit-detect' }),
      }),
    );

    jest.setSystemTime(new Date(t0 + 3_600_001));
    postToolUse.fire(postToolUsePayload({ timestamp: t0 + 3_600_001 }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledTimes(2);
    expect(curator.curate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        transcript: expect.stringContaining('commits=2'),
      }),
    );
  });

  it('reviewer fix: session-end while rate-limited does NOT curate but RESETS the buffer (no stale curate next boundary)', async () => {
    const rateLimiter = new CuratorRateLimitService(makeLogger());
    const { service, stop, sessionEndHook, postToolUse, curator } =
      buildService({
        workspace: makeWorkspace({
          'memory.triggers.idleMs': 0,
          'memory.triggers.turnThreshold': 0,
          'memory.triggers.maxCuratesPerHour': 1,
        }),
        rateLimiter,
      });
    service.start();

    const t0 = Date.UTC(2026, 4, 21, 10, 0, 0);
    jest.setSystemTime(new Date(t0));

    postToolUse.fire(postToolUsePayload({ timestamp: t0 }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledTimes(1);

    jest.setSystemTime(new Date(t0 + 5001));
    stop.fire(stopPayload({ timestamp: t0 + 5001 }));
    sessionEndHook.fire({
      sessionId: 's1',
      workspaceRoot: '/ws',
      reason: 'clear',
      timestamp: t0 + 5100,
    });
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledTimes(1);
    expect(curator.pushEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'rate-limited',
        stats: expect.objectContaining({ source: 'session-end' }),
      }),
    );

    jest.setSystemTime(new Date(t0 + 3_600_001));
    sessionEndHook.fire({
      sessionId: 's1',
      workspaceRoot: '/ws',
      reason: 'clear',
      timestamp: t0 + 3_600_001,
    });
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledTimes(1);
  });

  it('contrast: a non-session-end boundary preserves the buffer where session-end discards it', async () => {
    const rateLimiter = new CuratorRateLimitService(makeLogger());
    const { service, stop, postToolUse, curator } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 0,
        'memory.triggers.turnThreshold': 0,
        'memory.triggers.maxCuratesPerHour': 1,
      }),
      rateLimiter,
    });
    service.start();

    const t0 = Date.UTC(2026, 4, 21, 10, 0, 0);
    jest.setSystemTime(new Date(t0));

    postToolUse.fire(postToolUsePayload({ timestamp: t0 }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledTimes(1);

    jest.setSystemTime(new Date(t0 + 5001));
    stop.fire(stopPayload({ timestamp: t0 + 5001 }));
    postToolUse.fire(postToolUsePayload({ timestamp: t0 + 5100 }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledTimes(1);

    jest.setSystemTime(new Date(t0 + 3_600_001));
    postToolUse.fire(postToolUsePayload({ timestamp: t0 + 3_600_001 }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledTimes(2);
    expect(curator.curate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        transcript: expect.stringContaining('Did some work this turn.'),
      }),
    );
  });
});

describe('MemoryTriggerService — turn recording independent of firing', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: FAKE_CLOCK_EPOCH });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('Stop with hasBackgroundWork=true never fires turn-complete but still records the turn for a later flush', async () => {
    const { service, stop, sessionEndHook, curator } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 0,
        'memory.triggers.turnThreshold': 1,
      }),
    });
    service.start();
    stop.fire(stopPayload({ hasBackgroundWork: true, timestamp: 1 }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).not.toHaveBeenCalled();

    sessionEndHook.fire({
      sessionId: 's1',
      workspaceRoot: '/ws',
      reason: 'clear',
      timestamp: 2,
    });
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledTimes(1);
    expect(curator.curate).toHaveBeenCalledWith(
      expect.objectContaining({
        transcript: expect.stringContaining('Did some work this turn.'),
      }),
    );
  });

  it('error→recovery records recovery bookkeeping even when episode.enabled=false (later boundary sees critical learning)', async () => {
    const { service, toolFailure, postToolUse, sessionEndHook, curator } =
      buildService({
        workspace: makeWorkspace({
          'memory.triggers.idleMs': 0,
          'memory.triggers.turnThreshold': 0,
          'memory.triggers.episode.enabled': false,
        }),
      });
    service.start();
    toolFailure.fire({
      toolName: 'Bash',
      toolInput: { command: 'npm test' },
      error: 'TypeError',
      isInterrupt: false,
      sessionId: 's1',
      workspaceRoot: '/ws',
      timestamp: 10,
    });
    postToolUse.fire(
      postToolUsePayload({
        toolName: 'Bash',
        toolInput: { command: 'npm test' },
        exitCode: 0,
        success: true,
        timestamp: 20,
      }),
    );
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).not.toHaveBeenCalled();
    expect(curator.pushEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'episode-trigger' }),
    );

    sessionEndHook.fire({
      sessionId: 's1',
      workspaceRoot: '/ws',
      reason: 'clear',
      timestamp: 30,
    });
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.pushEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'session-end-trigger',
        stats: expect.objectContaining({ critical: true }),
      }),
    );
    expect(curator.curate).toHaveBeenCalledWith(
      expect.objectContaining({
        transcript: expect.stringContaining('recovered=1'),
        salienceBoost: 0.2,
      }),
    );
  });
});

describe('MemoryTriggerService — salience boost threading', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: FAKE_CLOCK_EPOCH });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('user-cue forwards the prompt as transcript WITHOUT a salienceBoost field', async () => {
    const { service, userPromptSubmit, curator } = buildService();
    service.start();
    userPromptSubmit.fire(userPromptPayload());
    for (let i = 0; i < 8; i++) await Promise.resolve();
    const call = (curator.curate as jest.Mock).mock.calls[0][0];
    expect(call.salienceBoost).toBeUndefined();
    expect(call.transcript).toEqual(
      expect.stringContaining(
        'please remember this important fact about the codebase',
      ),
    );
  });

  it('commit boundary threads a salienceBoost into curate()', async () => {
    const { service, postToolUse, curator } = buildService();
    service.start();
    postToolUse.fire(postToolUsePayload());
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledWith(
      expect.objectContaining({ salienceBoost: 0.1 }),
    );
  });

  it('episode boundary threads the critical-learning salienceBoost into curate()', async () => {
    const { service, stop, toolFailure, postToolUse, curator } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 0,
        'memory.triggers.turnThreshold': 0,
      }),
    });
    service.start();
    stop.fire(stopPayload());
    toolFailure.fire({
      toolName: 'Bash',
      toolInput: { command: 'npm test' },
      error: 'TypeError',
      isInterrupt: false,
      sessionId: 's1',
      workspaceRoot: '/ws',
      timestamp: 10,
    });
    postToolUse.fire(
      postToolUsePayload({
        toolInput: { command: 'npm test' },
        exitCode: 0,
        success: true,
      }),
    );
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(curator.curate).toHaveBeenCalledWith(
      expect.objectContaining({ salienceBoost: 0.2 }),
    );
  });
});

describe('MemoryTriggerService — observation queue side effects', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: FAKE_CLOCK_EPOCH });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('onUserPromptSubmit inserts a user-prompt row BEFORE the cue-match early-return (prompt always captured)', () => {
    const { service, userPromptSubmit, queue } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.userPromptSubmit.cueList': ['will-not-match'],
      }),
    });
    service.start();
    userPromptSubmit.fire(
      userPromptPayload({ prompt: 'a non-matching prompt about the project' }),
    );
    expect(queue.inserts).toContainEqual(
      expect.objectContaining({
        kind: 'user-prompt',
        userPrompt: 'a non-matching prompt about the project',
        sessionId: 's1',
      }),
    );
  });

  it('onUserPromptSubmit inserts a row even when the enabled gate is false', () => {
    const { service, userPromptSubmit, queue } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.userPromptSubmit.enabled': false,
      }),
    });
    service.start();
    userPromptSubmit.fire(userPromptPayload());
    expect(queue.inserts).toContainEqual(
      expect.objectContaining({ kind: 'user-prompt' }),
    );
  });

  it('onPostToolUse inserts a tool-use row BEFORE the commit-detect / episode branches', () => {
    const { service, postToolUse, queue } = buildService();
    service.start();
    postToolUse.fire(
      postToolUsePayload({
        toolName: 'Edit',
        toolInput: { file_path: '/ws/x.ts' },
        toolOutput: 'ok',
      }),
    );
    expect(queue.inserts).toContainEqual(
      expect.objectContaining({
        kind: 'tool-use',
        toolName: 'Edit',
        toolResponseText: 'ok',
      }),
    );
  });

  it.each([
    'turn body content',
    '<!-- spoken: omitted -->\nturn body content',
    '<!-- spoken: opening -->\nturn body content<!-- spoken: closing -->',
  ])(
    'onStop captures only the visible assistant message (%#)',
    (lastAssistantMessage) => {
      const { service, stop, queue } = buildService();
      service.start();
      stop.fire(stopPayload({ lastAssistantMessage }));
      expect(queue.inserts).toContainEqual(
        expect.objectContaining({
          kind: 'assistant-turn',
          assistantMessage: 'turn body content',
        }),
      );
    },
  );

  it('onToolFailure inserts a tool-failure row', () => {
    const { service, toolFailure, queue } = buildService();
    service.start();
    toolFailure.fire({
      toolName: 'Bash',
      toolInput: { command: 'npm test' },
      error: 'TypeError: x is undefined',
      isInterrupt: false,
      sessionId: 's1',
      workspaceRoot: '/ws',
      timestamp: 10,
    });
    expect(queue.inserts).toContainEqual(
      expect.objectContaining({
        kind: 'tool-failure',
        toolName: 'Bash',
        toolResponseText: 'TypeError: x is undefined',
      }),
    );
  });

  it('PostToolUse Read inserts the same file-read observation row', () => {
    const { service, postToolUse, queue } = buildService();
    service.start();
    postToolUse.fire({
      toolUseId: 'toolu-test',
      toolName: 'Read',
      toolInput: { file_path: '/ws/src/index.ts' },
      toolOutput: 'file contents',
      exitCode: null,
      success: true,
      sessionId: 's1',
      workspaceRoot: '/ws',
      timestamp: 1,
    });
    expect(queue.inserts).toContainEqual(
      expect.objectContaining({
        kind: 'file-read',
        filePath: '/ws/src/index.ts',
      }),
    );
    queue.inserts.length = 0;
    postToolUse.fire({
      toolUseId: 'toolu-test',
      toolName: 'Edit',
      toolInput: { file_path: '/ws/src/index.ts' },
      toolOutput: 'updated',
      exitCode: null,
      success: true,
      sessionId: 's1',
      workspaceRoot: '/ws',
      timestamp: 2,
    });
    expect(
      queue.inserts.filter((row) => row.kind === 'file-read'),
    ).toHaveLength(0);
  });

  it('commit-detect path inserts a commit row in addition to the tool-use row', () => {
    const { service, postToolUse, queue } = buildService();
    service.start();
    postToolUse.fire(postToolUsePayload());
    const kinds = queue.inserts.map((i) => i.kind);
    expect(kinds).toContain('tool-use');
    expect(kinds).toContain('commit');
  });
});

describe('MemoryTriggerService — invokeCurate transcript composition + queue lifecycle', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: FAKE_CLOCK_EPOCH });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('invokeCurate composes JSONL excerpt + structured observation log + episode summary', async () => {
    const queue = makeObservationQueue();
    queue.rowsBySession.set('s1', [
      {
        id: 1,
        sessionId: 's1',
        workspaceRoot: '/ws',
        kind: 'user-prompt',
        toolName: null,
        toolInputJson: null,
        toolResponseText: null,
        assistantMessage: null,
        userPrompt: 'queued user prompt content',
        filePath: null,
        promptNumber: null,
        capturedAt: 100,
        processedAt: null,
      },
    ]);
    const { service, stop, curator } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 0,
        'memory.triggers.turnThreshold': 1,
      }),
      transcriptText: '{"role":"user","content":"recorded jsonl line"}',
      observationQueue: queue,
    });
    service.start();
    stop.fire(stopPayload({ lastAssistantMessage: 'assistant body' }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    const lastCall = (curator.curate as jest.Mock).mock.calls.at(-1)[0];
    expect(lastCall.transcript).toEqual(
      expect.stringContaining('# Session JSONL excerpt'),
    );
    expect(lastCall.transcript).toEqual(
      expect.stringContaining('recorded jsonl line'),
    );
    expect(lastCall.transcript).toEqual(
      expect.stringContaining('# Structured observations from hooks'),
    );
    expect(lastCall.transcript).toEqual(
      expect.stringContaining('queued user prompt content'),
    );
    expect(lastCall.transcript).toEqual(
      expect.stringContaining('assistant body'),
    );
    expect(lastCall.transcript).toEqual(
      expect.stringContaining('# Episode summary'),
    );
    expect(lastCall.transcript).toEqual(expect.stringContaining('turns=1'));
  });

  it('markProcessed is called with drained ids ONLY after curator.curate resolves', async () => {
    const { service, stop, queue } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 0,
        'memory.triggers.turnThreshold': 1,
      }),
    });
    service.start();
    stop.fire(stopPayload({ lastAssistantMessage: 'a' }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(queue.markProcessed).toHaveBeenCalledTimes(1);
    const ids = (queue.markProcessed as jest.Mock).mock.calls[0][0];
    expect(Array.isArray(ids)).toBe(true);
    expect(ids.length).toBeGreaterThanOrEqual(1);
  });

  it('on curator failure, observation rows STAY unprocessed for retry on next trigger', async () => {
    const failingCurator = {
      curate: jest.fn().mockRejectedValue(new Error('curate boom')),
      networkDeferralMs: jest.fn(() => 0),
      pushEvent: jest.fn(),
      recentEvents: jest.fn(() => []),
      lastRunInfo: jest.fn(() => ({ at: null, stats: null })),
      forgetSession: jest.fn(),
      setCaptureHoldCheck: jest.fn(),
    } as unknown as MemoryCuratorService;
    const { service, stop, queue } = buildService({
      curator: failingCurator,
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 0,
        'memory.triggers.turnThreshold': 1,
      }),
    });
    service.start();
    stop.fire(stopPayload({ lastAssistantMessage: 'first attempt' }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(queue.markProcessed).not.toHaveBeenCalled();
    const unprocessed = (queue.rowsBySession.get('s1') ?? []).filter(
      (r) => r.processedAt === null,
    );
    expect(unprocessed.length).toBeGreaterThan(0);
  });

  /**
   * TASK_2026_306 Batch 10 — finding F1, the whole point of this batch.
   *
   * The provider quota gate (Batch 2) stops the curator before it dials a
   * rate-limited provider. Under the pre-fix code "stop" was `runQuery → ''` →
   * `extract() → []`, which is byte-identical to a pass that ran and found
   * nothing — and `invokeCurate` marked its drained rows processed on every
   * resolve without inspecting anything. `drainForSession` filters
   * `processed_at IS NULL`, so the discarded observations never came back.
   * Observed live: 15 drain-and-discard passes in a few hundred lines of one
   * cold start (`tmp/logs/coldstart-306.log:1232-1260`).
   *
   * ## Why these two cases and not one
   *
   * An assertion that the extraction is empty is worthless here — it holds
   * before AND after the fix. The discriminating question is whether the ROWS
   * SURVIVE, so the first case asserts `processedAt === null` and a successful
   * re-drain. The second case is its inverse and is equally load-bearing:
   * without it, "never mark anything processed" would satisfy the first, and
   * every session that genuinely had nothing to learn would be re-fed forever.
   * Either case alone can be passed by a wrong implementation. Together they
   * pin the branch.
   */
  describe('a stalled curation pass keeps its input (TASK_2026_306 F1)', () => {
    function makeStalledCurator(
      detail: { reason?: 'host-shutdown'; deferral?: 'host-shutdown' } = {},
    ): MemoryCuratorService {
      return {
        curate: jest.fn().mockResolvedValue({
          outcome: 'stalled',
          ...detail,
          extracted: 0,
          merged: 0,
          created: 0,
          skipped: 0,
        }),
        networkDeferralMs: jest.fn(() => 0),
        pushEvent: jest.fn(),
        recentEvents: jest.fn(() => []),
        lastRunInfo: jest.fn(() => ({ at: null, stats: null })),
        forgetSession: jest.fn(),
        rekeySession: jest.fn(),
        setCaptureHoldCheck: jest.fn(),
      } as unknown as MemoryCuratorService;
    }

    it('leaves the drained observations processed_at IS NULL and re-drains them on the next pass', async () => {
      const queue = makeObservationQueue();
      const { service, stop } = buildService({
        curator: makeStalledCurator(),
        workspace: makeWorkspace({
          'memory.triggers.idleMs': 0,
          'memory.triggers.turnThreshold': 1,
        }),
        observationQueue: queue,
      });
      service.start();
      stop.fire(stopPayload({ lastAssistantMessage: 'work worth keeping' }));
      for (let i = 0; i < 16; i++) await Promise.resolve();

      // The pass DID drain — this is not a "nothing happened" assertion.
      const drained = (queue.store.drainForSession as jest.Mock).mock.results[0]
        .value as ObservationQueueRow[];
      expect(drained.length).toBeGreaterThan(0);

      // …and then left every row exactly where it found it.
      expect(queue.markProcessed).not.toHaveBeenCalled();
      const rows = queue.rowsBySession.get('s1') ?? [];
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => r.processedAt === null)).toBe(true);

      // The survival claim, stated as the next pass would ask it: a fresh
      // drain still returns them, so the episodes outlive the cooldown.
      const redrained = queue.store.drainForSession('s1', 500);
      expect(redrained.map((r) => r.id)).toEqual(rows.map((r) => r.id));
    });

    it('a host-shutdown deferral leaves the drained rows unprocessed', async () => {
      // The curator queue was cancelled while the pass waited or between its
      // windows: the transcript was not curated, so the rows must survive.
      const queue = makeObservationQueue();
      const { service, stop } = buildService({
        curator: makeStalledCurator({
          reason: 'host-shutdown',
          deferral: 'host-shutdown',
        }),
        workspace: makeWorkspace({
          'memory.triggers.idleMs': 0,
          'memory.triggers.turnThreshold': 1,
        }),
        observationQueue: queue,
      });
      service.start();
      stop.fire(stopPayload({ lastAssistantMessage: 'work worth keeping' }));
      for (let i = 0; i < 16; i++) await Promise.resolve();

      expect(queue.store.drainForSession).toHaveBeenCalled();
      expect(queue.markProcessed).not.toHaveBeenCalled();
      const rows = queue.rowsBySession.get('s1') ?? [];
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => r.processedAt === null)).toBe(true);
    });

    it('a pass that RAN and found nothing still marks its rows processed', async () => {
      // The inverse guard. `makeCurator()` returns `outcome: 'ran'` with zero
      // counts — the "found nothing" case that used to be indistinguishable
      // from a stall. It must keep its pre-fix behaviour exactly.
      const queue = makeObservationQueue();
      const { service, stop } = buildService({
        workspace: makeWorkspace({
          'memory.triggers.idleMs': 0,
          'memory.triggers.turnThreshold': 1,
        }),
        observationQueue: queue,
      });
      service.start();
      stop.fire(stopPayload({ lastAssistantMessage: 'nothing memorable' }));
      for (let i = 0; i < 16; i++) await Promise.resolve();

      expect(queue.markProcessed).toHaveBeenCalledTimes(1);
      const rows = queue.rowsBySession.get('s1') ?? [];
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => r.processedAt !== null)).toBe(true);
      expect(queue.store.drainForSession('s1', 500)).toEqual([]);
    });

    it('restores the episode buffer that tryEpisodeCurate cleared before the pass', async () => {
      // The second of the three pieces of state. `episodes.reset` fires before
      // the curate resolves and cannot be deferred without swallowing turns
      // that arrive mid-pass, so the stall path puts the buffer back. Proven
      // through the transcript of the NEXT curate: the restored turn is
      // counted again rather than lost.
      const curator = makeStalledCurator();
      const { service, stop } = buildService({
        curator,
        workspace: makeWorkspace({
          'memory.triggers.idleMs': 0,
          'memory.triggers.turnThreshold': 1,
        }),
      });
      service.start();
      stop.fire(stopPayload({ lastAssistantMessage: 'first turn' }));
      for (let i = 0; i < 16; i++) await Promise.resolve();
      expect(curator.curate).toHaveBeenCalledTimes(1);

      // A second turn lands after the stall. Its episode summary must include
      // the restored turn, not just the new one.
      jest.advanceTimersByTime(10_000);
      stop.fire(stopPayload({ lastAssistantMessage: 'second turn' }));
      for (let i = 0; i < 16; i++) await Promise.resolve();

      // `turns=2` is the discriminating token: the restored turn plus the new
      // one. Drop the reattach and this reads `turns=1`. (The assistant text
      // itself is NOT the discriminator — it rides the surviving
      // `observation_queue` rows and would appear either way.)
      expect(curator.curate).toHaveBeenCalledTimes(2);
      const second = (curator.curate as jest.Mock).mock.calls[1][0];
      expect(second.transcript).toEqual(expect.stringContaining('turns=2'));
    });
  });

  it('drain limit is honoured: large queue is capped by memory.triggers.maxObservationsPerCurate', async () => {
    const queue = makeObservationQueue();
    const drainSpy = queue.store.drainForSession as jest.Mock;
    const { service, stop } = buildService({
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 0,
        'memory.triggers.turnThreshold': 1,
        'memory.triggers.maxObservationsPerCurate': 7,
      }),
      observationQueue: queue,
    });
    service.start();
    stop.fire(stopPayload());
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(drainSpy).toHaveBeenCalledWith('s1', 7);
  });

  it('concurrent triggers for the same session are coalesced by HEAD shouldCoalesce path (second drain skipped within window)', async () => {
    const queue = makeObservationQueue();
    const drainSpy = queue.store.drainForSession as jest.Mock;
    const blockingCurator = {
      curate: jest.fn().mockResolvedValue({
        outcome: 'ran',
        extracted: 0,
        merged: 0,
        created: 0,
        skipped: 0,
      }),
      networkDeferralMs: jest.fn(() => 0),
      pushEvent: jest.fn(),
      recentEvents: jest.fn(() => []),
      lastRunInfo: jest.fn(() => ({ at: null, stats: null })),
      forgetSession: jest.fn(),
      setCaptureHoldCheck: jest.fn(),
    } as unknown as MemoryCuratorService;
    const { service, stop } = buildService({
      curator: blockingCurator,
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 0,
        'memory.triggers.turnThreshold': 1,
      }),
      observationQueue: queue,
    });
    service.start();
    stop.fire(stopPayload({ timestamp: 1 }));
    stop.fire(stopPayload({ timestamp: 2 }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(drainSpy).toHaveBeenCalledTimes(1);
    expect(blockingCurator.curate).toHaveBeenCalledTimes(1);
  });
});

/**
 * TASK_2026_296 item 6, Part B — the rekey signal.
 *
 * Before the SDK's system `init` message lands there is no canonical UUID, so a
 * residual hook path (payload without `session_id`, falling back to the
 * tabId-bearing closure) arms state under the **tabId**. `SessionEnd` always
 * canonicalises to `realSessionId ?? tabId` (`session-control.service.ts:126`)
 * and therefore arrives under the UUID — so the tabId-keyed idle timer is never
 * cleared and fires against a session the drain cannot read.
 *
 * Both ids are real UUID v4 strings throughout. A tabId IS a UUID v4
 * (`TabId.create()`), so using `tab_N` would make these pass for the wrong
 * reason: it would imply a shape a consumer could detect, and no such shape
 * exists.
 */
describe('MemoryTriggerService — rekeySession (TASK_2026_296)', () => {
  const TAB_ID = '4a4a0d5e-6a1c-4d2f-9d3b-3e6f1c5a7b21';
  const REAL_ID = 'b7c2f9a1-0e44-4a6b-8c1d-2f5e9a3b6d70';

  beforeEach(() => {
    jest.useFakeTimers({ now: FAKE_CLOCK_EPOCH });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  function armed(idleMs = 100_000) {
    const h = buildService({
      workspace: makeWorkspace({
        'memory.triggers.idleMs': idleMs,
        'memory.triggers.turnThreshold': 0,
      }),
    });
    h.service.start();
    return h;
  }

  function arm(
    h: ReturnType<typeof armed>,
    sessionId: string,
    workspaceRoot = '/ws',
  ): void {
    h.stop.fire(stopPayload({ sessionId, workspaceRoot }));
    h.activity.registry.notifyAll({
      sessionId,
      workspaceRoot,
      role: 'user',
      timestamp: Date.now(),
    });
  }

  it('subscribes on start() and disposes on stop()', () => {
    const h = buildService();
    h.service.start();
    expect(h.sessionIdResolved.registry.register).toHaveBeenCalledTimes(1);
    expect(h.sessionIdResolved.registry.size).toBe(1);
    h.service.stop();
    expect(h.sessionIdResolved.registry.size).toBe(0);
  });

  it("rekeys a Codex tab without moving another tab's armed state", async () => {
    const h = armed(100_000);
    const codexTab = 'd6596760-14ac-4961-bb50-3f13893e60d1';
    const codexThread = '99728cd0-f06d-47b0-b83c-575c1797f094';
    arm(h, TAB_ID);
    arm(h, codexTab);
    h.sessionIdResolved.fire({
      tabId: codexTab,
      realSessionId: codexThread,
      isNewSession: true,
      timestamp: Date.now(),
    });
    jest.advanceTimersByTime(100_001);
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(h.curator.pushEvent).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'idle-trigger', sessionId: TAB_ID }),
    );
    expect(h.curator.pushEvent).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'idle-trigger', sessionId: codexThread }),
    );
  });

  // The literal context.md acceptance criterion (plan §6e spec 2).
  it('a SessionEnd under the UUID clears state registered under the tabId, timer included', async () => {
    const h = armed();
    arm(h, TAB_ID);

    h.sessionIdResolved.fire({
      tabId: TAB_ID,
      realSessionId: REAL_ID,
      timestamp: Date.now(),
    });

    // Teardown arrives under the canonical id, exactly as
    // `session-control.service.ts:126` would report it.
    h.sessionEnd.endActive.current?.({
      sessionId: REAL_ID,
      workspaceRoot: '/ws',
      cause: 'user-stop',
    });
    for (let i = 0; i < 8; i++) await Promise.resolve();
    (h.curator.curate as jest.Mock).mockClear();
    (h.curator.pushEvent as jest.Mock).mockClear();

    // The migrated timer is gone: advancing well past the idle window fires
    // nothing. Before the rekey this is where the orphan curate happened.
    jest.advanceTimersByTime(500_000);
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(h.curator.pushEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'idle-trigger' }),
    );

    // And nothing survives under EITHER key — a second SessionEnd under the
    // tabId finds nothing left to flush.
    h.sessionEnd.endActive.current?.({
      sessionId: TAB_ID,
      workspaceRoot: '/ws',
      cause: 'user-stop',
    });
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(h.curator.curate).not.toHaveBeenCalled();
  });

  it('re-arms the idle timer under the new id with the REMAINING delay', async () => {
    const h = armed(100_000);
    arm(h, TAB_ID);

    // Two thirds of the window elapse before the id resolves.
    jest.advanceTimersByTime(66_000);
    h.sessionIdResolved.fire({
      tabId: TAB_ID,
      realSessionId: REAL_ID,
      timestamp: Date.now(),
    });

    // A timer re-armed with the FULL window would still be pending here.
    jest.advanceTimersByTime(35_000);
    for (let i = 0; i < 8; i++) await Promise.resolve();

    expect(h.curator.pushEvent).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'idle-trigger', sessionId: REAL_ID }),
    );
    // The episode buffer moved with it, so the curate is the real one.
    expect(h.curator.curate).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: REAL_ID }),
    );
  });

  // R4 — never clobber.
  it('keeps the destination entry and discards the tabId one when toId already exists', async () => {
    const h = armed(100_000);
    // The canonical entry is armed FIRST and is the live one.
    arm(h, REAL_ID, '/ws-real');
    jest.advanceTimersByTime(40_000);
    // The residual path then arms a second entry under the tabId.
    arm(h, TAB_ID, '/ws-tab');

    h.sessionIdResolved.fire({
      tabId: TAB_ID,
      realSessionId: REAL_ID,
      timestamp: Date.now(),
    });

    // The destination's own timer is untouched: it still has 60s of its
    // original 100s window left, and it fires with ITS workspace root, not the
    // tabId entry's.
    jest.advanceTimersByTime(59_000);
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(h.curator.pushEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'idle-trigger' }),
    );

    jest.advanceTimersByTime(2_000);
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(h.curator.curate).toHaveBeenCalledTimes(1);
    expect(h.curator.curate).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: REAL_ID,
        workspaceRoot: '/ws-real',
      }),
    );

    // The discarded entry's timer was cleared, not merely orphaned: nothing
    // further fires however far the clock runs.
    jest.advanceTimersByTime(500_000);
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(h.curator.curate).toHaveBeenCalledTimes(1);
  });

  it('re-points the observation queue rows and delegates the curator in-flight key', () => {
    const h = armed();
    arm(h, TAB_ID);

    h.sessionIdResolved.fire({
      tabId: TAB_ID,
      realSessionId: REAL_ID,
      timestamp: Date.now(),
    });

    expect(h.queue.store.backfillSessionId).toHaveBeenCalledWith(
      TAB_ID,
      REAL_ID,
    );
    expect(h.curator.rekeySession).toHaveBeenCalledWith(TAB_ID, REAL_ID);
    // The durable re-key commits before any in-memory state moves.
    expect(
      (h.queue.store.backfillSessionId as unknown as jest.Mock).mock
        .invocationCallOrder[0],
    ).toBeLessThan(
      (h.curator.rekeySession as jest.Mock).mock.invocationCallOrder[0],
    );
  });

  // Paired-isolation siblings.
  it('does nothing when the payload carries no tabId, or when the ids are blank or equal', () => {
    const h = armed();
    arm(h, TAB_ID);

    h.sessionIdResolved.fire({
      tabId: undefined,
      realSessionId: REAL_ID,
      timestamp: Date.now(),
    });
    h.sessionIdResolved.fire({
      tabId: '   ',
      realSessionId: REAL_ID,
      timestamp: Date.now(),
    });
    h.sessionIdResolved.fire({
      tabId: TAB_ID,
      realSessionId: '  ',
      timestamp: Date.now(),
    });
    h.sessionIdResolved.fire({
      tabId: TAB_ID,
      realSessionId: TAB_ID,
      timestamp: Date.now(),
    });

    expect(h.queue.store.backfillSessionId).not.toHaveBeenCalled();
    expect(h.curator.rekeySession).not.toHaveBeenCalled();
  });

  it('a session whose id never resolves is still torn down under its tabId', async () => {
    // The Wave 1 paired-isolation rule: the legitimate no-resolve path must
    // still arm and clear on the SAME key.
    const h = armed();
    arm(h, TAB_ID);

    h.sessionEnd.endActive.current?.({
      sessionId: TAB_ID,
      workspaceRoot: '/ws',
      cause: 'user-stop',
    });
    for (let i = 0; i < 8; i++) await Promise.resolve();

    // SessionEnd curates the buffered episode under the tabId...
    expect(h.curator.curate).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: TAB_ID }),
    );
    // ...and clears the timer, so the idle trigger never fires afterwards.
    (h.curator.curate as jest.Mock).mockClear();
    jest.advanceTimersByTime(500_000);
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(h.curator.curate).not.toHaveBeenCalled();
  });
});

/**
 * TASK_2026_323 blocker B2 — the capture path is gated, cheap and bounded.
 *
 * The six enqueue sites fire on every tool call, assistant turn and prompt
 * submit of every open session. Nothing gated them: the per-trigger `*.enabled`
 * flags were all consulted AFTER the write, so a user who wanted no memory at
 * all still paid for a `JSON.stringify` and a SQLite round trip per tool call.
 */
describe('MemoryTriggerService — capture gating and caches (TASK_2026_323)', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: FAKE_CLOCK_EPOCH });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  const disabled = (): IWorkspaceProvider =>
    makeWorkspace({ 'memory.enabled': false });

  it('memory.enabled=false captures nothing from any hook', () => {
    const { service, stop, postToolUse, userPromptSubmit, queue } =
      buildService({ workspace: disabled() });
    service.start();

    stop.fire(stopPayload());
    postToolUse.fire(postToolUsePayload());
    userPromptSubmit.fire(userPromptPayload());
    postToolUse.fire({
      toolUseId: 'toolu-test',
      toolName: 'Read',
      toolInput: { file_path: '/a.ts' },
      toolOutput: 'file contents',
      exitCode: null,
      success: true,
      sessionId: 's1',
      workspaceRoot: '/ws',
      timestamp: 3000,
    });

    expect(queue.inserts).toHaveLength(0);
    expect(queue.store.enqueue).not.toHaveBeenCalled();
  });

  it('memory.enabled=false arms no idle timer and runs no curate', async () => {
    const { service, activity, curator } = buildService({
      workspace: disabled(),
    });
    service.start();

    activity.registry.notifyAll({
      sessionId: 's1',
      workspaceRoot: '/ws',
      timestamp: 1000,
    } as SessionActivityPayload);
    jest.advanceTimersByTime(1_000_000);
    for (let i = 0; i < 8; i++) await Promise.resolve();

    expect(curator.curate).not.toHaveBeenCalled();
  });

  it('memory.enabled defaults to true — capture is unchanged when unset', () => {
    const { service, stop, queue } = buildService();
    service.start();
    stop.fire(stopPayload());
    expect(queue.inserts).toContainEqual(
      expect.objectContaining({ kind: 'assistant-turn' }),
    );
  });

  it('stop() flushes the pending batch rather than losing it', () => {
    const { service, queue } = buildService();
    service.start();
    service.stop();
    expect(queue.store.flush).toHaveBeenCalled();
  });

  /**
   * The cue cache keys on the JOINED cue list, not the array's identity.
   *
   * `getConfiguration` hands back a freshly parsed array on every miss — which
   * is what a settings-file read does — so an identity key never hit and every
   * prompt submit recompiled the whole cue list.
   */
  it('does not recompile the cue list when the config hands back a fresh array', () => {
    const cueList = ['remember (this|that)', 'save to memory'];
    const workspace = makeWorkspace();
    (workspace.getConfiguration as jest.Mock).mockImplementation(
      (_section: string, key: string, def: unknown) => {
        if (key === 'memory.triggers.userPromptSubmit.cueList') {
          // A NEW array each read — the real provider's behaviour.
          return [...cueList];
        }
        if (key === 'memory.triggers.userPromptSubmit.minPromptLength')
          return 20;
        if (key === 'memory.triggers.maxCuratesPerHour') return 0;
        return def;
      },
    );

    const { service, userPromptSubmit } = buildService({ workspace });
    service.start();

    const cache = () =>
      (service as unknown as { cueCache: { compiled: RegExp[] } | null })
        .cueCache;

    userPromptSubmit.fire(userPromptPayload());
    const first = cache()?.compiled;
    expect(first).toBeDefined();

    userPromptSubmit.fire(userPromptPayload());
    expect(cache()?.compiled).toBe(first);
  });

  it('recompiles when the cue list contents actually change', () => {
    const workspace = makeWorkspace();
    let cues = ['remember (this|that)'];
    (workspace.getConfiguration as jest.Mock).mockImplementation(
      (_section: string, key: string, def: unknown) => {
        if (key === 'memory.triggers.userPromptSubmit.cueList')
          return [...cues];
        if (key === 'memory.triggers.userPromptSubmit.minPromptLength')
          return 20;
        if (key === 'memory.triggers.maxCuratesPerHour') return 0;
        return def;
      },
    );

    const { service, userPromptSubmit } = buildService({ workspace });
    service.start();
    const cache = () =>
      (service as unknown as { cueCache: { compiled: RegExp[] } | null })
        .cueCache;

    userPromptSubmit.fire(userPromptPayload());
    const first = cache()?.compiled;

    cues = ['save to memory'];
    userPromptSubmit.fire(userPromptPayload());
    expect(cache()?.compiled).not.toBe(first);
  });

  /**
   * TASK_2026_323 blocker B4 — the curator reads only the TAIL of the
   * transcript. `composeTranscript` keeps 32 KB of formatted excerpt, so
   * parsing a 50 MB JSONL to throw away all but the end was pure main-thread
   * cost. The 512 KB window bounds RAW bytes, which carry uuids, timestamps and
   * usage the formatted excerpt never shows.
   */
  it('reads the transcript tail rather than the whole file', async () => {
    const { service, stop, transcriptReader } = buildService({
      workspace: makeWorkspace({ 'memory.triggers.turnThreshold': 1 }),
    });
    service.start();

    stop.fire(stopPayload());
    for (let i = 0; i < 8; i++) await Promise.resolve();

    expect(transcriptReader.read).toHaveBeenCalledWith(
      's1',
      '/ws',
      expect.objectContaining({ tailBytes: expect.any(Number) }),
    );
    const [, , options] = (transcriptReader.read as jest.Mock).mock
      .calls[0] as [string, string, { tailBytes: number }];
    expect(options.tailBytes).toBeGreaterThanOrEqual(32 * 1024);
  });
});

/**
 * TASK_2026_437 C14 (f). A pass the network back-off would defer makes no
 * upstream call, so it must not spend one of `maxCuratesPerHour`: an open
 * window is checked BEFORE `tryAcquire` on every trigger path, and a pass
 * deferred at dispatch (a window that opened while it was queued) gives its
 * slot back.
 */
describe('MemoryTriggerService — the network back-off spends no hourly slot (C14 f)', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: FAKE_CLOCK_EPOCH });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  function heldCurator(remainingMs: { value: number }): MemoryCuratorService {
    return {
      curate: jest.fn().mockResolvedValue({
        outcome: 'ran',
        extracted: 0,
        merged: 0,
        created: 0,
        skipped: 0,
      }),
      networkDeferralMs: jest.fn(() => remainingMs.value),
      pushEvent: jest.fn(),
      recentEvents: jest.fn(() => []),
      lastRunInfo: jest.fn(() => ({ at: null, stats: null })),
      forgetSession: jest.fn(),
      rekeySession: jest.fn(),
      setCaptureHoldCheck: jest.fn(),
    } as unknown as MemoryCuratorService;
  }

  it('cue path: an open window skips the curate and never acquires a slot', async () => {
    const remaining = { value: 30_000 };
    const rateLimiter = new CuratorRateLimitService(makeLogger());
    const acquire = jest.spyOn(rateLimiter, 'tryAcquire');
    const curator = heldCurator(remaining);
    const { service, userPromptSubmit } = buildService({
      curator,
      rateLimiter,
    });
    service.start();

    userPromptSubmit.fire(userPromptPayload());
    for (let i = 0; i < 8; i++) await Promise.resolve();

    expect(acquire).not.toHaveBeenCalled();
    expect(curator.curate).not.toHaveBeenCalled();
    expect(curator.pushEvent).not.toHaveBeenCalled();
  });

  it('episode path: an open window keeps the episode, spends no slot, and the next boundary curates', async () => {
    const remaining = { value: 30_000 };
    const rateLimiter = new CuratorRateLimitService(makeLogger());
    const acquire = jest.spyOn(rateLimiter, 'tryAcquire');
    const curator = heldCurator(remaining);
    const { service, stop } = buildService({
      curator,
      rateLimiter,
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 0,
        'memory.triggers.turnThreshold': 1,
      }),
    });
    service.start();

    stop.fire(stopPayload({ lastAssistantMessage: 'first turn of work' }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(acquire).not.toHaveBeenCalled();
    expect(curator.curate).not.toHaveBeenCalled();

    remaining.value = 0;
    stop.fire(stopPayload({ lastAssistantMessage: 'second turn of work' }));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(curator.curate).toHaveBeenCalledTimes(1);
  });

  it('refunds the slot of a pass the back-off deferred at dispatch', async () => {
    const rateLimiter = new CuratorRateLimitService(makeLogger());
    const curator = heldCurator({ value: 0 });
    (curator.curate as jest.Mock).mockResolvedValue({
      outcome: 'stalled',
      extracted: 0,
      merged: 0,
      created: 0,
      skipped: 0,
      deferral: 'network-backoff',
    });
    const { service, userPromptSubmit } = buildService({
      curator,
      rateLimiter,
    });
    service.start();

    userPromptSubmit.fire(userPromptPayload());
    for (let i = 0; i < 16; i++) await Promise.resolve();

    expect(curator.curate).toHaveBeenCalledTimes(1);
    expect(rateLimiter.snapshot('memory.curate')?.count ?? 0).toBe(0);
  });

  it('leaves the priority key off the pass of every source but task-end', async () => {
    const rateLimiter = new CuratorRateLimitService(makeLogger());
    const curator = heldCurator({ value: 0 });
    (curator.curate as jest.Mock).mockResolvedValue({
      outcome: 'ran',
      extracted: 1,
      merged: 0,
      created: 1,
      skipped: 0,
    });
    const { service, userPromptSubmit } = buildService({
      curator,
      rateLimiter,
    });
    service.start();

    userPromptSubmit.fire(userPromptPayload());
    for (let i = 0; i < 16; i++) await Promise.resolve();

    expect(curator.curate).toHaveBeenCalledTimes(1);
    const [input] = (curator.curate as jest.Mock).mock.calls[0];
    expect(input).not.toHaveProperty('priority');
  });

  it('refunds the slot of a pass the curator provider cannot run', async () => {
    const rateLimiter = new CuratorRateLimitService(makeLogger());
    const curator = heldCurator({ value: 0 });
    (curator.curate as jest.Mock).mockResolvedValue({
      outcome: 'stalled',
      extracted: 0,
      merged: 0,
      created: 0,
      skipped: 0,
      reason: 'provider-unsupported',
    });
    const { service, userPromptSubmit } = buildService({
      curator,
      rateLimiter,
    });
    service.start();

    userPromptSubmit.fire(userPromptPayload());
    for (let i = 0; i < 16; i++) await Promise.resolve();

    expect(curator.curate).toHaveBeenCalledTimes(1);
    expect(rateLimiter.snapshot('memory.curate')?.count ?? 0).toBe(0);
  });

  it('keeps the rate slot when native curation returns successfully', async () => {
    const rateLimiter = new CuratorRateLimitService(makeLogger());
    const curator = heldCurator({ value: 0 });
    (curator.curate as jest.Mock).mockResolvedValue({
      outcome: 'ran',
      extracted: 1,
      merged: 0,
      created: 1,
      skipped: 0,
    });
    const { service, userPromptSubmit } = buildService({
      curator,
      rateLimiter,
    });
    service.start();

    userPromptSubmit.fire(userPromptPayload());
    for (let i = 0; i < 16; i++) await Promise.resolve();

    expect(curator.curate).toHaveBeenCalledTimes(1);
    expect(rateLimiter.snapshot('memory.curate')?.count).toBe(1);
  });

  it('keeps the slot of a pass that dispatched and found the provider unreachable', async () => {
    const rateLimiter = new CuratorRateLimitService(makeLogger());
    const curator = heldCurator({ value: 0 });
    (curator.curate as jest.Mock).mockResolvedValue({
      outcome: 'stalled',
      extracted: 0,
      merged: 0,
      created: 0,
      skipped: 0,
    });
    const { service, userPromptSubmit } = buildService({
      curator,
      rateLimiter,
    });
    service.start();

    userPromptSubmit.fire(userPromptPayload());
    for (let i = 0; i < 16; i++) await Promise.resolve();

    expect(rateLimiter.snapshot('memory.curate')?.count).toBe(1);
  });
});

/**
 * TASK_2026_621 silent drop (a). A pass whose extract or resolve call failed
 * with a non-network error was reported `'ran'`, and `invokeCurate` marked the
 * drained rows processed — the observations were lost without a memory ever
 * being written. A `'failed'` pass now keeps them for a bounded number of
 * consecutive retries per session, then gives up loudly.
 */
describe('MemoryTriggerService — a failed curation pass keeps its input, bounded (TASK_2026_621)', () => {
  const FAILED = {
    outcome: 'failed',
    extracted: 0,
    merged: 0,
    created: 0,
    skipped: 0,
  } as const;
  const RAN = { ...FAILED, outcome: 'ran' } as const;
  const GIVE_UP =
    '[memory-curator] curation pass failed after every retry; observations marked processed uncurated';

  beforeEach(() => {
    jest.useFakeTimers({ now: FAKE_CLOCK_EPOCH });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  function harness() {
    const curator = makeCurator();
    const queue = makeObservationQueue();
    const built = buildService({
      curator,
      observationQueue: queue,
      workspace: makeWorkspace({
        'memory.triggers.idleMs': 0,
        'memory.triggers.turnThreshold': 1,
        'memory.triggers.maxCuratesPerHour': 100,
      }),
    });
    built.service.start();
    let t = FAKE_CLOCK_EPOCH;
    /** One Stop-driven pass, past the per-session coalesce window. */
    const pass = async (): Promise<void> => {
      t += 5001;
      jest.setSystemTime(new Date(t));
      built.stop.fire(stopPayload({ lastAssistantMessage: `turn at ${t}` }));
      for (let i = 0; i < 16; i++) await Promise.resolve();
    };
    return { ...built, curator, queue, pass };
  }

  it('keeps the drained rows unprocessed and re-drains them on the next pass', async () => {
    const h = harness();
    (h.curator.curate as jest.Mock).mockResolvedValue(FAILED);

    await h.pass();
    expect(h.curator.curate).toHaveBeenCalledTimes(1);
    expect(h.queue.markProcessed).not.toHaveBeenCalled();
    const rows = h.queue.rowsBySession.get('s1') ?? [];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.processedAt === null)).toBe(true);
    const firstPassIds = rows.map((r) => r.id);
    expect(h.logger.warn).toHaveBeenCalledWith(
      '[memory-curator] curation pass failed; observations kept for a retry',
      expect.objectContaining({ sessionId: 's1', failures: 1 }),
    );

    // The retry succeeds: every row from both turns is consumed by it.
    (h.curator.curate as jest.Mock).mockResolvedValue(RAN);
    await h.pass();
    expect(h.curator.curate).toHaveBeenCalledTimes(2);
    expect(h.queue.markProcessed).toHaveBeenCalledTimes(1);
    const consumed = h.queue.markProcessed.mock.calls[0][0] as number[];
    expect(consumed).toEqual(expect.arrayContaining(firstPassIds));
    expect(consumed.length).toBeGreaterThan(firstPassIds.length);
  });

  it(`gives up after ${MAX_FAILED_PASS_RETRIES} retries so a failing transcript is not re-fed forever`, async () => {
    const h = harness();
    (h.curator.curate as jest.Mock).mockResolvedValue(FAILED);

    for (let i = 0; i < MAX_FAILED_PASS_RETRIES; i++) await h.pass();
    expect(h.curator.curate).toHaveBeenCalledTimes(MAX_FAILED_PASS_RETRIES);
    expect(h.queue.markProcessed).not.toHaveBeenCalled();

    await h.pass();
    expect(h.queue.markProcessed).toHaveBeenCalledTimes(1);
    const rows = h.queue.rowsBySession.get('s1') ?? [];
    expect(rows.every((r) => r.processedAt !== null)).toBe(true);
    expect(h.logger.warn).toHaveBeenCalledWith(
      GIVE_UP,
      expect.objectContaining({
        sessionId: 's1',
        failures: MAX_FAILED_PASS_RETRIES + 1,
        observations: rows.length,
      }),
    );
  });

  it('a pass that ran resets the failure count', async () => {
    const h = harness();
    const curate = h.curator.curate as jest.Mock;
    curate.mockResolvedValue(FAILED);
    for (let i = 0; i < MAX_FAILED_PASS_RETRIES; i++) await h.pass();
    curate.mockResolvedValueOnce(RAN);
    await h.pass();
    expect(h.queue.markProcessed).toHaveBeenCalledTimes(1);

    // A fresh failure after the reset is retried again, not given up on.
    await h.pass();
    expect(h.queue.markProcessed).toHaveBeenCalledTimes(1);
    expect(h.logger.warn).not.toHaveBeenCalledWith(GIVE_UP, expect.anything());
  });
});

describe('MemoryTriggerService — failure events carry fixed sentences (TASK_2026_878)', () => {
  const SENTINEL = 'upstream 401 key=sk-SENTINEL-7f3a https://internal.example';

  beforeEach(() => {
    jest.useFakeTimers({ now: FAKE_CLOCK_EPOCH });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  function errorEvents(curator: MemoryCuratorService): unknown[] {
    return (curator.pushEvent as jest.Mock).mock.calls
      .map(([event]: [{ kind: string }]) => event)
      .filter((event: { kind: string }) => event.kind === 'error');
  }

  it('a thrown trigger curate pushes the curator-error sentence and logs the raw text', async () => {
    const curator = makeCurator();
    (curator.curate as jest.Mock).mockRejectedValue(new Error(SENTINEL));
    const logger = makeLogger();
    const { service, postToolUse } = buildService({ curator, logger });
    service.start();

    postToolUse.fire(postToolUsePayload());
    for (let i = 0; i < 8; i++) await Promise.resolve();

    const events = errorEvents(curator);
    expect(events).toEqual([
      expect.objectContaining({
        kind: 'error',
        sessionId: 's1',
        error: curatorRunMessage('curator-error'),
      }),
    ]);
    expect(JSON.stringify(events)).not.toContain('sk-SENTINEL');
    expect(logger.warn).toHaveBeenCalledWith(
      '[memory-curator] trigger curate failed',
      expect.objectContaining({ error: SENTINEL }),
    );
  });

  it('a thrown boot scan pushes the curator-error sentence and logs the raw text', async () => {
    const curator = makeCurator();
    const logger = makeLogger();
    const workspace = makeWorkspace();
    (workspace.getWorkspaceRoot as jest.Mock).mockImplementation(() => {
      throw new Error(SENTINEL);
    });
    const { service } = buildService({ curator, logger, workspace });

    await (
      service as unknown as {
        runBootScan(signal: AbortSignal, generation: number): Promise<void>;
      }
    ).runBootScan(new AbortController().signal, 1);

    const events = errorEvents(curator);
    expect(events).toEqual([
      expect.objectContaining({
        kind: 'error',
        error: curatorRunMessage('curator-error'),
      }),
    ]);
    expect(JSON.stringify(events)).not.toContain('sk-SENTINEL');
    expect(logger.warn).toHaveBeenCalledWith(
      '[memory-curator] boot-scan failed',
      { error: SENTINEL },
    );
  });
});

describe('MemoryTriggerService — curateSessionForTaskEnd (task-end hook)', () => {
  const STATS = {
    outcome: 'ran',
    extracted: 4,
    merged: 1,
    created: 2,
    skipped: 0,
  } as const;

  beforeEach(() => {
    jest.useFakeTimers({ now: FAKE_CLOCK_EPOCH });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  function harness(config: Partial<Record<string, unknown>> = {}) {
    const queue = makeObservationQueue();
    const rateLimiter = new CuratorRateLimitService(makeLogger());
    const built = buildService({
      observationQueue: queue,
      rateLimiter,
      workspace: makeWorkspace({
        'memory.enabled': true,
        'memory.triggers.sessionEnd.enabled': true,
        'memory.triggers.maxCuratesPerHour': 100,
        ...config,
      }),
    });
    const curate = built.curator.curate as jest.Mock;
    const inFlight = (): boolean =>
      (
        built.service as unknown as { inFlightCurates: Map<string, unknown> }
      ).inFlightCurates.has('s1');
    const enqueueRow = (): void => {
      queue.store.enqueue({
        sessionId: 's1',
        workspaceRoot: '/ws',
        kind: 'assistant-turn',
        assistantMessage: 'did work',
      });
    };
    return { ...built, queue, rateLimiter, curate, inFlight, enqueueRow };
  }

  it.each([
    [{ 'memory.enabled': false }, 'memory-disabled'],
    [{ 'memory.triggers.sessionEnd.enabled': false }, 'session-end-disabled'],
    [{ 'memory.triggers.maxCuratesPerHour': 1 }, 'hourly-limit'],
  ] as const)('gate %o gives gated/%s without a pass', async (config, gate) => {
    const h = harness(config);
    if (gate === 'hourly-limit') h.rateLimiter.tryAcquire('memory.curate', 1);

    await expect(
      h.service.curateSessionForTaskEnd('s1', '/ws'),
    ).resolves.toEqual({ kind: 'gated', gate });
    expect(h.curate).not.toHaveBeenCalled();
    expect(h.inFlight()).toBe(false);
  });

  it('gives gated/in-flight while a pass for the session is running', async () => {
    const h = harness();
    let release: (value: unknown) => void = () => undefined;
    h.curate.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const first = h.service.curateSessionForTaskEnd('s1', '/ws');
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(h.inFlight()).toBe(true);

    await expect(
      h.service.curateSessionForTaskEnd('s1', '/ws'),
    ).resolves.toEqual({ kind: 'gated', gate: 'in-flight' });

    release(STATS);
    await expect(first).resolves.toMatchObject({ kind: 'ran' });
    expect(h.inFlight()).toBe(false);
  });

  it('raises the live pass to close-out when it finds the in-flight claim', async () => {
    const h = harness();
    let release: (value: unknown) => void = () => undefined;
    h.curate.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const first = h.service.curateSessionForTaskEnd('s1', '/ws');
    for (let i = 0; i < 8; i++) await Promise.resolve();
    const raise = h.curator.raisePriority as jest.Mock;
    expect(raise).not.toHaveBeenCalled();

    // The gate stays `in-flight`: the close-out step already maps it. Only the
    // queue class of the background pass that holds the claim changes.
    await expect(
      h.service.curateSessionForTaskEnd('s1', '/ws'),
    ).resolves.toEqual({ kind: 'gated', gate: 'in-flight' });
    expect(raise).toHaveBeenCalledTimes(1);
    expect(raise).toHaveBeenCalledWith('s1', 'close-out');

    release(STATS);
    await first;
  });

  describe('a pass still reading its transcript when the task-end step arrives', () => {
    /** An episode pass that parks in the transcript read, as `h` sees it. */
    async function startEpisodePassReadingTranscript(
      h: ReturnType<typeof harness>,
    ): Promise<() => void> {
      let release: () => void = () => undefined;
      (h.transcriptReader.read as jest.Mock).mockReturnValueOnce(
        new Promise<string>((resolve) => {
          release = () => resolve('');
        }),
      );
      h.service.start();
      h.stop.fire(stopPayload());
      h.toolFailure.fire({
        toolName: 'Bash',
        toolInput: { command: 'npm test' },
        error: 'TypeError: x is undefined',
        isInterrupt: false,
        sessionId: 's1',
        workspaceRoot: '/ws',
        timestamp: 10,
      });
      h.postToolUse.fire(
        postToolUsePayload({
          toolInput: { command: 'npm test' },
          exitCode: 0,
          success: true,
        }),
      );
      for (let i = 0; i < 8; i++) await Promise.resolve();
      expect(h.transcriptReader.read).toHaveBeenCalledTimes(1);
      expect(h.curate).not.toHaveBeenCalled();
      expect(h.inFlight()).toBe(true);
      return release;
    }

    const EPISODE_CONFIG = {
      'memory.triggers.idleMs': 0,
      'memory.triggers.turnThreshold': 0,
    };

    it('submits the pass in the close-out class once the read ends', async () => {
      const h = harness(EPISODE_CONFIG);
      const release = await startEpisodePassReadingTranscript(h);

      await expect(
        h.service.curateSessionForTaskEnd('s1', '/ws'),
      ).resolves.toEqual({ kind: 'gated', gate: 'in-flight' });
      release();
      for (let i = 0; i < 8; i++) await Promise.resolve();

      expect(h.curate).toHaveBeenCalledTimes(1);
      expect(h.curate).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: 's1', priority: 'close-out' }),
      );
    });

    it('leaves the priority out when no task-end step arrived', async () => {
      const h = harness(EPISODE_CONFIG);
      const release = await startEpisodePassReadingTranscript(h);

      release();
      for (let i = 0; i < 8; i++) await Promise.resolve();

      expect(h.curate).toHaveBeenCalledTimes(1);
      expect(h.curate.mock.calls[0][0]).not.toHaveProperty('priority');
    });
  });

  it('holds on the network back-off before the hourly slot: stalled, transcript not read', async () => {
    const h = harness();
    (h.curator.networkDeferralMs as jest.Mock).mockReturnValue(30_000);
    const acquire = jest.spyOn(h.rateLimiter, 'tryAcquire');

    await expect(
      h.service.curateSessionForTaskEnd('s1', '/ws'),
    ).resolves.toEqual({
      kind: 'stalled',
      reason: 'network-backoff',
      transcript: 'not-read',
    });
    expect(acquire).not.toHaveBeenCalled();
    expect(h.transcriptReader.read).not.toHaveBeenCalled();
    expect(h.curate).not.toHaveBeenCalled();
  });

  it('ran: returns the counts and marks the drained rows processed', async () => {
    const h = harness();
    h.enqueueRow();
    h.curate.mockResolvedValueOnce(STATS);

    await expect(
      h.service.curateSessionForTaskEnd('s1', '/ws'),
    ).resolves.toEqual({
      kind: 'ran',
      counts: { extracted: 4, merged: 1, created: 2 },
      transcript: 'read',
    });
    expect(h.queue.markProcessed).toHaveBeenCalledWith([1]);
    expect(h.inFlight()).toBe(false);
  });

  it.each([
    ['provider-cooling-down', undefined, false],
    ['concurrency-slot-timeout', 'concurrency-slot-timeout', false],
    ['network-backoff', 'network-backoff', true],
    ['provider-unsupported', undefined, true],
    ['provider-unreachable', undefined, false],
    ['host-shutdown', 'host-shutdown', false],
  ] as const)(
    'stalled/%s keeps the rows (refund: %s / %s)',
    async (reason, deferral, refunded) => {
      const h = harness();
      h.enqueueRow();
      const refund = jest.spyOn(h.rateLimiter, 'refund');
      h.curate.mockResolvedValueOnce({
        ...STATS,
        outcome: 'stalled',
        reason,
        ...(deferral ? { deferral } : {}),
      });

      await expect(
        h.service.curateSessionForTaskEnd('s1', '/ws'),
      ).resolves.toEqual({ kind: 'stalled', reason, transcript: 'read' });
      expect(h.queue.markProcessed).not.toHaveBeenCalled();
      expect(refund).toHaveBeenCalledTimes(refunded ? 1 : 0);
      expect(h.inFlight()).toBe(false);
    },
  );

  it('queues the pass as close-out (TASK_2026_2584)', async () => {
    const h = harness();
    h.enqueueRow();
    h.curate.mockResolvedValueOnce(STATS);

    await h.service.curateSessionForTaskEnd('s1', '/ws');

    expect(h.curate).toHaveBeenCalledTimes(1);
    expect(h.curate).toHaveBeenCalledWith(
      expect.objectContaining({ priority: 'close-out' }),
    );
  });

  it('a queue-full deferral returns the hourly slot, so a second attempt is allowed', async () => {
    const h = harness({ 'memory.triggers.maxCuratesPerHour': 1 });
    h.enqueueRow();
    h.curate.mockResolvedValueOnce({
      ...STATS,
      outcome: 'stalled',
      reason: 'curator-queue-wait-timeout',
      deferral: 'curator-queue-wait-timeout',
      refundSlot: true,
    });

    await expect(
      h.service.curateSessionForTaskEnd('s1', '/ws'),
    ).resolves.toMatchObject({ kind: 'stalled' });

    expect(h.rateLimiter.snapshot('memory.curate')?.count ?? 0).toBe(0);
    expect(h.rateLimiter.tryAcquire('memory.curate', 1).allowed).toBe(true);
  });

  it('a queue wait-timeout after a wait still charges the hourly slot', async () => {
    const h = harness({ 'memory.triggers.maxCuratesPerHour': 1 });
    h.enqueueRow();
    h.curate.mockResolvedValueOnce({
      ...STATS,
      outcome: 'stalled',
      reason: 'curator-queue-wait-timeout',
      deferral: 'curator-queue-wait-timeout',
    });

    await h.service.curateSessionForTaskEnd('s1', '/ws');

    expect(h.rateLimiter.snapshot('memory.curate')?.count).toBe(1);
    expect(h.rateLimiter.tryAcquire('memory.curate', 1).allowed).toBe(false);
  });

  it('a stalled pass without a reason gives reason null', async () => {
    const h = harness();
    h.curate.mockResolvedValueOnce({ ...STATS, outcome: 'stalled' });

    await expect(
      h.service.curateSessionForTaskEnd('s1', '/ws'),
    ).resolves.toEqual({ kind: 'stalled', reason: null, transcript: 'read' });
  });

  it.each(['curator-error', 'auth-required'] as const)(
    'failed/%s keeps the observations within the retry cap; the next failure marks them uncurated',
    async (reason) => {
      const h = harness();
      h.enqueueRow();
      h.curate.mockResolvedValue({ ...STATS, outcome: 'failed', reason });

      for (let i = 0; i < MAX_FAILED_PASS_RETRIES; i++) {
        await expect(
          h.service.curateSessionForTaskEnd('s1', '/ws'),
        ).resolves.toEqual({
          kind: 'failed',
          reason,
          observations: 'kept',
          transcript: 'read',
        });
      }
      expect(h.queue.markProcessed).not.toHaveBeenCalled();

      await expect(
        h.service.curateSessionForTaskEnd('s1', '/ws'),
      ).resolves.toEqual({
        kind: 'failed',
        reason,
        observations: 'marked-uncurated',
        transcript: 'read',
      });
      expect(h.queue.markProcessed).toHaveBeenCalledWith([1]);
      expect(h.inFlight()).toBe(false);
    },
  );

  it('a transcript read failure still runs the pass and reports read-failed', async () => {
    const h = harness();
    (h.transcriptReader.read as jest.Mock).mockRejectedValueOnce(
      new Error('ENOENT'),
    );
    h.curate.mockResolvedValueOnce(STATS);

    await expect(
      h.service.curateSessionForTaskEnd('s1', '/ws'),
    ).resolves.toEqual({
      kind: 'ran',
      counts: { extracted: 4, merged: 1, created: 2 },
      transcript: 'read-failed',
    });
    expect(h.curate).toHaveBeenCalledTimes(1);
  });

  it('a curate exception gives threw/pass with no error text in the result', async () => {
    const h = harness();
    h.curate.mockRejectedValueOnce(new Error('sk-test-123'));

    const result = await h.service.curateSessionForTaskEnd('s1', '/ws');

    expect(result).toEqual({ kind: 'threw', stage: 'pass' });
    expect(JSON.stringify(result)).not.toContain('sk-test-123');
    expect(h.inFlight()).toBe(false);
  });

  it('a gate that throws gives threw/unexpected and the promise resolves', async () => {
    const h = harness();
    jest.spyOn(h.rateLimiter, 'tryAcquire').mockImplementation(() => {
      throw new Error('sk-test-456');
    });

    const result = await h.service.curateSessionForTaskEnd('s1', '/ws');

    expect(result).toEqual({ kind: 'threw', stage: 'unexpected' });
    expect(JSON.stringify(result)).not.toContain('sk-test-456');
    expect(h.logger.warn).toHaveBeenCalledWith(
      '[memory-curator] task-end curate failed unexpectedly',
      expect.objectContaining({ sessionId: 's1' }),
    );
    expect(h.inFlight()).toBe(false);
  });

  it('a pass that rejects before its own try releases the in-flight claim', async () => {
    const workspace = makeWorkspace({
      'memory.enabled': true,
      'memory.triggers.sessionEnd.enabled': true,
    });
    const h = harness();
    const real = h.workspace.getConfiguration as jest.Mock;
    real.mockImplementation((section: string, key: string, def: unknown) => {
      if (key === 'memory.triggers.maxObservationsPerCurate') {
        throw new Error('settings store gone');
      }
      return (
        workspace.getConfiguration as unknown as (
          s: string,
          k: string,
          d: unknown,
        ) => unknown
      )(section, key, def);
    });

    await expect(
      h.service.curateSessionForTaskEnd('s1', '/ws'),
    ).resolves.toEqual({ kind: 'threw', stage: 'unexpected' });
    expect(h.inFlight()).toBe(false);
    expect(h.curate).not.toHaveBeenCalled();
  });
});

describe('MemoryTriggerService — bot capture ownership (bots phase 2a, B5c)', () => {
  const STATS = {
    outcome: 'ran',
    extracted: 1,
    merged: 0,
    created: 1,
    skipped: 0,
  } as const;
  const DEFERRED = {
    kind: 'failed',
    reason: null,
    observations: 'kept',
    transcript: 'read-failed',
  } as const;
  const BOT_OWNER: CaptureOwnerResolution = {
    kind: 'bot',
    access: createAdmittedBotAccess({
      principalBotId: 'bot-a',
      partition: { kind: 'owned', ownerBotId: 'bot-a', root: '/ws' },
      runRoot: '/ws',
    }),
  };
  const BOT_SCOPE = captureQueueScope(BOT_OWNER);

  beforeEach(() => {
    jest.useFakeTimers({ now: FAKE_CLOCK_EPOCH });
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  function resolverReturning(
    impl: () => CaptureOwnerResolution,
  ): IMemoryOwnerResolver & { resolveForSession: jest.Mock } {
    return { resolveForSession: jest.fn(impl) };
  }

  function harness(opts: {
    resolver: IMemoryOwnerResolver | null;
    transcriptText?: string;
  }) {
    const queue = makeObservationQueue();
    const rateLimiter = new CuratorRateLimitService(makeLogger());
    const built = buildService({
      observationQueue: queue,
      rateLimiter,
      ownerResolver: opts.resolver,
      transcriptText: opts.transcriptText ?? 'user: hi\nassistant: did work',
      workspace: makeWorkspace({
        'memory.enabled': true,
        'memory.triggers.sessionEnd.enabled': true,
        'memory.triggers.maxCuratesPerHour': 100,
      }),
    });
    const curate = built.curator.curate as jest.Mock;
    curate.mockResolvedValue(STATS);
    const read = built.transcriptReader.read as jest.Mock;
    const drain = queue.store.drainForSession as unknown as jest.Mock;
    const enqueue = queue.store.enqueue as unknown as jest.Mock;
    const inFlightClaims = (): Map<string, unknown> =>
      (
        built.service as unknown as {
          inFlightCurates: Map<string, unknown>;
        }
      ).inFlightCurates;
    const inFlight = (id = 's1'): boolean => inFlightClaims().has(id);
    // Seeds a queue row directly, bypassing the service's owner lookup.
    const seedRow = (): void => {
      queue.store.enqueue({
        sessionId: 's1',
        workspaceRoot: '/ws',
        kind: 'assistant-turn',
        assistantMessage: 'did work',
      });
      enqueue.mockClear();
    };
    return {
      ...built,
      queue,
      curate,
      read,
      drain,
      enqueue,
      inFlight,
      inFlightClaims,
      seedRow,
    };
  }

  function expectNothingConsumed(h: ReturnType<typeof harness>): void {
    expect(h.read).not.toHaveBeenCalled();
    expect(h.drain).not.toHaveBeenCalled();
    expect(h.curate).not.toHaveBeenCalled();
    expect(h.queue.markProcessed).not.toHaveBeenCalled();
    expect(h.inFlight()).toBe(false);
  }

  /** Runs `runBootScan` against a stubbed runner and returns its options. */
  async function captureBootOptions(
    h: ReturnType<typeof harness>,
  ): Promise<BootScanRunnerOptions> {
    let captured: BootScanRunnerOptions | undefined;
    jest
      .spyOn(BootScanRunner.prototype, 'run')
      .mockImplementation(async (options) => {
        captured = options;
        return {} as Awaited<ReturnType<BootScanRunner['run']>>;
      });
    await (
      h.service as unknown as {
        runBootScan(signal: AbortSignal, generation: number): Promise<void>;
      }
    ).runBootScan(new AbortController().signal, 1);
    if (!captured) throw new Error('BootScanRunner.run was not reached');
    return captured;
  }

  describe('live path', () => {
    it('an ordinary session keeps the exact call arguments of today', async () => {
      const resolver = resolverReturning(() => ({ kind: 'none' }));
      const h = harness({ resolver });
      h.service.start();
      h.stop.fire(stopPayload());

      expect(h.enqueue).toHaveBeenCalledTimes(1);
      expect(h.enqueue.mock.calls[0]).toHaveLength(1);
      expect(resolver.resolveForSession).toHaveBeenCalledWith('s1', '/ws');

      await expect(
        h.service.curateSessionForTaskEnd('s1', '/ws'),
      ).resolves.toMatchObject({ kind: 'ran' });
      expect(h.drain.mock.calls[0]).toEqual(['s1', 500]);
      expect(h.queue.markProcessed.mock.calls[0]).toEqual([[1]]);
      expect(h.curate).toHaveBeenCalledTimes(1);
      expect(h.curate.mock.calls[0][0]).not.toHaveProperty('access');
      expect(h.curate.mock.calls[0][0].workspaceRoot).toBe('/ws');
      h.service.stop();
    });

    it('passes the drained row ids as sourceMessageIds (TASK_2026_2561, finding A)', async () => {
      const resolver = resolverReturning(() => ({ kind: 'none' }));
      const h = harness({ resolver });
      h.service.start();
      h.stop.fire(stopPayload());

      await expect(
        h.service.curateSessionForTaskEnd('s1', '/ws'),
      ).resolves.toMatchObject({ kind: 'ran' });
      expect(h.curate.mock.calls[0][0].sourceMessageIds).toEqual(['1']);
      h.service.stop();
    });

    it('an unbound resolver treats every session as ordinary', async () => {
      const h = harness({ resolver: null });
      h.service.start();
      h.stop.fire(stopPayload());

      expect(h.enqueue.mock.calls[0]).toHaveLength(1);
      await expect(
        h.service.curateSessionForTaskEnd('s1', '/ws'),
      ).resolves.toMatchObject({ kind: 'ran' });
      expect(h.drain.mock.calls[0]).toEqual(['s1', 500]);
      expect(h.curate.mock.calls[0][0]).not.toHaveProperty('access');
      h.service.stop();
    });

    it('a bot session passes its queue scope and its access through unchanged', async () => {
      const resolver = resolverReturning(() => BOT_OWNER);
      const h = harness({ resolver });
      h.service.start();
      h.stop.fire(stopPayload());

      expect(h.enqueue.mock.calls[0][1]).toEqual(BOT_SCOPE);

      await expect(
        h.service.curateSessionForTaskEnd('s1', '/ws'),
      ).resolves.toMatchObject({ kind: 'ran' });
      expect(h.drain.mock.calls[0]).toEqual([
        's1',
        500,
        OBSERVATION_DRAIN_BYTE_BUDGET,
        BOT_SCOPE,
      ]);
      expect(h.curate.mock.calls[0][0].access).toBe(
        (BOT_OWNER as Extract<CaptureOwnerResolution, { kind: 'bot' }>).access,
      );
      expect(h.queue.markProcessed.mock.calls[0]).toEqual([[1], BOT_SCOPE]);
      h.service.stop();
    });

    describe('attachment content (TASK_2026_2696 A6)', () => {
      const BODY = `SECRET-${'x'.repeat(2000)}-TAIL`;
      const BLOCK = `<file path="/ws/a.txt" size="${BODY.length}" embedded="true">\n${BODY}\n</file>`;
      const PROMPT = `look at this\n${BLOCK}`;
      // A prompt over the 16 KiB capture cap: cut at capture, the block loses
      // its closing tag and a heading inside the file looks like a section.
      const CUT_BODY = `${'a'.repeat(1000)}\n# Head\nHEADING-SECRET ${'b'.repeat(20_000)}`;
      const LONG_PROMPT = `big file\n<file path="/ws/big.md" size="${CUT_BODY.length}" embedded="true">\n${CUT_BODY}\n</file>\nSUFFIX-SECRET`;
      const CUT_PROMPT = LONG_PROMPT.slice(0, 16 * 1024);
      // An older producer wrote the raw byte count: one invalid byte became
      // U+FFFD, so that count lands on an inner closing line.
      const LEGACY_INNER = `\uFFFD${'y'.repeat(40)}`;
      const LEGACY_BLOCK = `<file path="/ws/l.bin" size="41" embedded="true">\n${LEGACY_INNER}\n</file>\nLEGACY-SECRET\n</file>`;

      function seedRows(
        h: ReturnType<typeof harness>,
        userPrompt: string = PROMPT,
      ): void {
        // Rows as a store holds them when the prompt kept its body (seeded
        // directly, bypassing the enqueue exclusion).
        h.queue.store.enqueue({
          sessionId: 's1',
          workspaceRoot: '/ws',
          kind: 'user-prompt',
          userPrompt,
        });
        h.queue.store.enqueue({
          sessionId: 's1',
          workspaceRoot: '/ws',
          kind: 'tool-use',
          toolName: 'Edit',
          toolInputJson: '{}',
          toolResponseText: 'ok',
        });
        h.queue.store.enqueue({
          sessionId: 's1',
          workspaceRoot: '/ws',
          kind: 'assistant-turn',
          assistantMessage: 'DECISION beta',
        });
        h.enqueue.mockClear();
      }

      function expectNoFileContent(text: string): void {
        for (const leak of [
          'SECRET-',
          '-TAIL',
          '/ws/a.txt',
          '/ws/big.md',
          '/ws/l.bin',
          'HEADING-SECRET',
          '# Head',
          'SUFFIX-SECRET',
          'LEGACY-SECRET',
          'aaaa',
          'yyyy',
          '<file path="',
        ]) {
          expect(text).not.toContain(leak);
        }
      }

      it.each([
        ['a current block', PROMPT],
        ['a prompt over the capture cap', LONG_PROMPT],
        ['a legacy block', `legacy\n${LEGACY_BLOCK}`],
        ['an unclosed opening', 'typed <file path="/x" size="3" embedded'],
      ])('a bot user prompt with %s is not queued at all', (_l, prompt) => {
        const h = harness({ resolver: resolverReturning(() => BOT_OWNER) });
        h.service.start();
        h.userPromptSubmit.fire(userPromptPayload({ prompt }));

        expect(h.enqueue).not.toHaveBeenCalled();
        expect(h.queue.inserts).toHaveLength(0);
        h.service.stop();
      });

      it('a bot user prompt without an attachment is still queued', () => {
        const h = harness({ resolver: resolverReturning(() => BOT_OWNER) });
        h.service.start();
        h.userPromptSubmit.fire(userPromptPayload({ prompt: 'plain prompt' }));

        expect(h.enqueue).toHaveBeenCalledTimes(1);
        expect(h.enqueue.mock.calls[0][0].userPrompt).toBe('plain prompt');
        expect(h.enqueue.mock.calls[0][1]).toEqual(BOT_SCOPE);
        h.service.stop();
      });

      // The tool input, and a tool response that is not a string, are
      // serialized with JSON.stringify, which escapes the quote: `path=\"`.
      const TAGGED_TOOL_CALLS = [
        [
          'a tool input',
          { toolInput: { file_path: '/ws/o.txt', content: PROMPT } },
        ],
        [
          'an object tool response',
          { toolOutput: { content: [{ type: 'text', text: PROMPT }] } },
        ],
        [
          'a doubly serialized tool input',
          { toolInput: { args: JSON.stringify({ content: PROMPT }) } },
        ],
      ] as const;

      it.each(TAGGED_TOOL_CALLS)(
        'a bot tool call whose %s holds the opening is not queued at all',
        (_l, fields) => {
          const h = harness({ resolver: resolverReturning(() => BOT_OWNER) });
          h.service.start();
          h.postToolUse.fire(
            postToolUsePayload({
              toolName: 'Write',
              toolOutput: 'ok',
              ...fields,
            }),
          );

          expect(h.enqueue).not.toHaveBeenCalled();
          expect(h.queue.inserts).toHaveLength(0);
          h.service.stop();
        },
      );

      it.each(TAGGED_TOOL_CALLS)(
        'an ordinary tool call whose %s holds the opening is queued unchanged',
        (_l, fields) => {
          const h = harness({
            resolver: resolverReturning(() => ({ kind: 'none' })),
          });
          h.service.start();
          const payload = postToolUsePayload({
            toolName: 'Write',
            toolOutput: 'ok',
            ...fields,
          });
          h.postToolUse.fire(payload);

          expect(h.enqueue).toHaveBeenCalledTimes(1);
          expect(h.enqueue.mock.calls[0]).toHaveLength(1);
          expect(h.enqueue.mock.calls[0][0].toolInputJson).toBe(
            JSON.stringify(payload.toolInput),
          );
          h.service.stop();
        },
      );

      it.each([
        ['a current block', PROMPT],
        ['a prompt over the capture cap', LONG_PROMPT],
      ])(
        'an ordinary user prompt with %s is queued byte-identical',
        (_l, prompt) => {
          const h = harness({
            resolver: resolverReturning(() => ({ kind: 'none' })),
          });
          h.service.start();
          h.userPromptSubmit.fire(userPromptPayload({ prompt }));

          expect(h.enqueue).toHaveBeenCalledTimes(1);
          expect(h.enqueue.mock.calls[0][0].userPrompt).toBe(prompt);
          expect(h.enqueue.mock.calls[0]).toHaveLength(1);
          h.service.stop();
        },
      );

      it.each([
        ['a current block', PROMPT],
        ['a row cut at 16 KiB with a heading inside', CUT_PROMPT],
        ['a legacy block', `legacy\n${LEGACY_BLOCK}`],
      ])(
        'a bot pass excludes a queued row with %s and keeps the other rows',
        async (_l, userPrompt) => {
          const h = harness({
            resolver: resolverReturning(() => BOT_OWNER),
            transcriptText: 'USER: plain question\n\nASSISTANT: plain answer',
          });
          seedRows(h, userPrompt);

          await expect(
            h.service.curateSessionForTaskEnd('s1', '/ws'),
          ).resolves.toMatchObject({ kind: 'ran' });
          const input = h.curate.mock.calls[0][0];
          const transcript: string = input.transcript;
          expectNoFileContent(transcript);
          expect(transcript).not.toContain('- [user]');
          expect(transcript).toContain('- [tool] Edit');
          expect(transcript).toContain('- [assistant] DECISION beta');
          expect(transcript).toContain(
            'USER: plain question\n\nASSISTANT: plain answer',
          );
          // The excluded row is no provenance, yet it is consumed.
          expect(input.sourceMessageIds).toEqual(['2', '3']);
          expect(h.queue.markProcessed.mock.calls[0]).toEqual([
            [1, 2, 3],
            BOT_SCOPE,
          ]);
        },
      );

      it.each([
        ['a current block', `USER: look\n${BLOCK}`],
        ['a cut block with a heading inside', `USER: look\n${CUT_PROMPT}`],
        ['a legacy block', `USER: legacy\n${LEGACY_BLOCK}`],
      ])(
        'a bot pass excludes the excerpt turn with %s and the turns after it',
        async (_l, turn) => {
          const h = harness({
            resolver: resolverReturning(() => BOT_OWNER),
            transcriptText: `USER: first\n\nASSISTANT: DECISION alpha\n\n${turn}\n\nASSISTANT: excerpt answer`,
          });
          seedRows(h, 'later prompt');

          await expect(
            h.service.curateSessionForTaskEnd('s1', '/ws'),
          ).resolves.toMatchObject({ kind: 'ran' });
          const transcript: string = h.curate.mock.calls[0][0].transcript;
          expectNoFileContent(transcript);
          expect(transcript).toContain(
            '# Session JSONL excerpt\n\nUSER: first\n\nASSISTANT: DECISION alpha\n\n#',
          );
          expect(transcript).not.toContain('excerpt answer');
          // Later turns still reach curation through their own rows.
          expect(transcript).toContain('- [user] later prompt');
          expect(transcript).toContain('- [assistant] DECISION beta');
        },
      );

      it('a bot pass excludes a block that straddles the 32 KB excerpt cut', async () => {
        const big = `SECRET-${'z'.repeat(4000)}-TAIL`;
        const block = `<file path="/ws/b.txt" size="${big.length}" embedded="true">\n${big}\n</file>`;
        // The tail slice keeps the last 32 KB: it would start inside the body.
        const filler = 'w'.repeat(30_000);
        const h = harness({
          resolver: resolverReturning(() => BOT_OWNER),
          transcriptText: `USER: before\n\nUSER: start\n${block}\n\nASSISTANT: ${filler}`,
        });

        await expect(
          h.service.curateSessionForTaskEnd('s1', '/ws'),
        ).resolves.toMatchObject({ kind: 'ran' });
        const transcript: string = h.curate.mock.calls[0][0].transcript;
        expect(transcript).not.toContain('zzz');
        expect(transcript).not.toContain('-TAIL');
        expect(transcript).toBe('# Session JSONL excerpt\n\nUSER: before');
      });

      // Task close-out counts a session done only on `kind: 'ran'`; any
      // `failed` keeps it listed for a retry, which would fail again on the
      // same transcript. The exact result below is what close-out reads.
      const NO_DATA_RUN = {
        kind: 'ran',
        counts: { extracted: 0, merged: 0, created: 0 },
        transcript: 'read',
      } as const;

      it('a bot pass emptied by the exclusion consumes the excluded rows and runs with no data', async () => {
        const h = harness({
          resolver: resolverReturning(() => BOT_OWNER),
          transcriptText: `USER: ${BLOCK}`,
        });
        h.queue.store.enqueue({
          sessionId: 's1',
          workspaceRoot: '/ws',
          kind: 'user-prompt',
          userPrompt: CUT_PROMPT,
        });
        const refund = jest.spyOn(h.rateLimiter, 'refund');

        await expect(
          h.service.curateSessionForTaskEnd('s1', '/ws'),
        ).resolves.toEqual(NO_DATA_RUN);
        expect(h.curate).not.toHaveBeenCalled();
        expect(refund).toHaveBeenCalledTimes(1);
        // Never re-drained: the row can never be curated.
        expect(h.queue.markProcessed.mock.calls).toEqual([[[1], BOT_SCOPE]]);
        expect(h.inFlight()).toBe(false);
      });

      it('a bot pass whose transcript starts with an attachment returns its hourly slot and runs with no data', async () => {
        const h = harness({
          resolver: resolverReturning(() => BOT_OWNER),
          transcriptText: `USER: ${BLOCK}`,
        });
        const refund = jest.spyOn(h.rateLimiter, 'refund');

        await expect(
          h.service.curateSessionForTaskEnd('s1', '/ws'),
        ).resolves.toEqual(NO_DATA_RUN);
        expect(h.curate).not.toHaveBeenCalled();
        expect(refund).toHaveBeenCalledTimes(1);
        expect(h.queue.markProcessed).not.toHaveBeenCalled();
      });

      it('a bot pass with only excluded rows and an empty transcript runs with no data', async () => {
        const h = harness({
          resolver: resolverReturning(() => BOT_OWNER),
          transcriptText: '',
        });
        h.queue.store.enqueue({
          sessionId: 's1',
          workspaceRoot: '/ws',
          kind: 'user-prompt',
          userPrompt: PROMPT,
        });

        await expect(
          h.service.curateSessionForTaskEnd('s1', '/ws'),
        ).resolves.toEqual(NO_DATA_RUN);
        expect(h.curate).not.toHaveBeenCalled();
        expect(h.queue.markProcessed.mock.calls).toEqual([[[1], BOT_SCOPE]]);
      });

      it('a bot pass emptied by the exclusion is not retried by the next pass', async () => {
        const h = harness({
          resolver: resolverReturning(() => BOT_OWNER),
          transcriptText: `USER: ${BLOCK}`,
        });

        await h.service.curateSessionForTaskEnd('s1', '/ws');
        await expect(
          h.service.curateSessionForTaskEnd('s1', '/ws'),
        ).resolves.toEqual(NO_DATA_RUN);
        expect(h.curate).not.toHaveBeenCalled();
      });

      it('a bot pass whose transcript read fails still defers', async () => {
        const h = harness({ resolver: resolverReturning(() => BOT_OWNER) });
        h.read.mockRejectedValueOnce(new Error('EACCES'));
        seedRows(h, 'plain prompt');

        await expect(
          h.service.curateSessionForTaskEnd('s1', '/ws'),
        ).resolves.toEqual({
          kind: 'failed',
          reason: null,
          observations: 'kept',
          transcript: 'read-failed',
        });
        expect(h.curate).not.toHaveBeenCalled();
        expect(h.queue.markProcessed).not.toHaveBeenCalled();
      });

      it('a bot pass with no transcript and no rows still defers', async () => {
        const h = harness({
          resolver: resolverReturning(() => BOT_OWNER),
          transcriptText: '',
        });
        const refund = jest.spyOn(h.rateLimiter, 'refund');

        await expect(
          h.service.curateSessionForTaskEnd('s1', '/ws'),
        ).resolves.toEqual({
          kind: 'failed',
          reason: null,
          observations: 'kept',
          transcript: 'read',
        });
        expect(h.curate).not.toHaveBeenCalled();
        expect(refund).toHaveBeenCalledTimes(1);
        expect(h.queue.markProcessed).not.toHaveBeenCalled();
      });

      it('an ordinary pass with an empty transcript still curates', async () => {
        const h = harness({
          resolver: resolverReturning(() => ({ kind: 'none' })),
          transcriptText: '',
        });
        const refund = jest.spyOn(h.rateLimiter, 'refund');

        await expect(
          h.service.curateSessionForTaskEnd('s1', '/ws'),
        ).resolves.toMatchObject({ kind: 'ran' });
        expect(h.curate).toHaveBeenCalledTimes(1);
        expect(refund).not.toHaveBeenCalled();
      });

      it('an ordinary pass with the same input spends its slot and curates', async () => {
        const h = harness({
          resolver: resolverReturning(() => ({ kind: 'none' })),
          transcriptText: `USER: ${BLOCK}`,
        });
        const refund = jest.spyOn(h.rateLimiter, 'refund');

        await expect(
          h.service.curateSessionForTaskEnd('s1', '/ws'),
        ).resolves.toMatchObject({ kind: 'ran' });
        expect(h.curate).toHaveBeenCalledTimes(1);
        expect(refund).not.toHaveBeenCalled();
      });

      it('a bot pass excludes a tool_use turn whose JSON input holds the escaped opening', async () => {
        const input = JSON.stringify({
          file_path: '/ws/o.txt',
          content: PROMPT,
        });
        const h = harness({
          resolver: resolverReturning(() => BOT_OWNER),
          transcriptText: `USER: first\n\nASSISTANT: DECISION alpha\n\nASSISTANT: [tool_use Write] ${input}\n\nUSER: after`,
        });
        seedRows(h, 'plain prompt');
        h.queue.store.enqueue({
          sessionId: 's1',
          workspaceRoot: '/ws',
          kind: 'tool-use',
          toolName: 'Write',
          toolInputJson: input,
        });
        h.enqueue.mockClear();

        await expect(
          h.service.curateSessionForTaskEnd('s1', '/ws'),
        ).resolves.toMatchObject({ kind: 'ran' });
        const call = h.curate.mock.calls[0][0];
        const transcript: string = call.transcript;
        expectNoFileContent(transcript);
        expect(transcript).not.toContain('<file path=\\"');
        expect(transcript).toContain(
          'USER: first\n\nASSISTANT: DECISION alpha',
        );
        expect(transcript).not.toContain('USER: after');
        expect(call.sourceMessageIds).toEqual(['1', '2', '3']);
        expect(h.queue.markProcessed.mock.calls[0]).toEqual([
          [1, 2, 3, 4],
          BOT_SCOPE,
        ]);
      });

      it('an ordinary pass composes the same rows and excerpt unchanged', async () => {
        const h = harness({
          resolver: resolverReturning(() => ({ kind: 'none' })),
          transcriptText: `USER: look\n${BLOCK}\n\nASSISTANT: excerpt answer`,
        });
        seedRows(h);

        await expect(
          h.service.curateSessionForTaskEnd('s1', '/ws'),
        ).resolves.toMatchObject({ kind: 'ran' });
        const input = h.curate.mock.calls[0][0];
        const transcript: string = input.transcript;
        expect(transcript).toContain(
          `USER: look\n${BLOCK}\n\nASSISTANT: excerpt answer`,
        );
        expect(transcript).toContain(`- [user] look at this\n<file path=`);
        expect(transcript).not.toContain('[attached file]');
        expect(input.sourceMessageIds).toEqual(['1', '2', '3']);
      });

      it('an ordinary pass keeps a cut row as it is', async () => {
        const h = harness({
          resolver: resolverReturning(() => ({ kind: 'none' })),
        });
        seedRows(h, CUT_PROMPT);

        await expect(
          h.service.curateSessionForTaskEnd('s1', '/ws'),
        ).resolves.toMatchObject({ kind: 'ran' });
        const transcript: string = h.curate.mock.calls[0][0].transcript;
        expect(transcript).toContain(
          '- [user] big file\n<file path="/ws/big.md"',
        );
      });

      describe('boot scan', () => {
        type BootRun = (
          sessionId: string,
          workspaceRoot: string,
          signal?: AbortSignal,
          owner?: CaptureOwnerResolution,
        ) => Promise<BootScanItemOutcome>;

        it.each([
          ['a current block', `USER: look\n${BLOCK}`],
          ['a cut block', `USER: look\n${CUT_PROMPT}`],
          ['a legacy block', `USER: legacy\n${LEGACY_BLOCK}`],
        ])(
          'a bot scan excludes the turn with %s before curate',
          async (_l, turn) => {
            const h = harness({
              resolver: resolverReturning(() => BOT_OWNER),
              transcriptText: `USER: first\n\nASSISTANT: DECISION alpha\n\n${turn}\n\nASSISTANT: after`,
            });
            const run = (await captureBootOptions(h)).run as BootRun;

            await expect(run('s1', '/ws', undefined, BOT_OWNER)).resolves.toBe(
              'ran',
            );
            const transcript: string = h.curate.mock.calls[0][0].transcript;
            expectNoFileContent(transcript);
            expect(transcript).toBe('USER: first\n\nASSISTANT: DECISION alpha');
          },
        );

        it('a bot scan left with nothing curates nothing and returns its slot', async () => {
          const h = harness({
            resolver: resolverReturning(() => BOT_OWNER),
            transcriptText: `USER: ${BLOCK}\n\nASSISTANT: after`,
          });
          const run = (await captureBootOptions(h)).run as BootRun;
          const refund = jest.spyOn(h.rateLimiter, 'refund');

          await expect(run('s1', '/ws', undefined, BOT_OWNER)).resolves.toBe(
            'ran',
          );
          expect(h.curate).not.toHaveBeenCalled();
          expect(refund).toHaveBeenCalledTimes(1);
        });

        it('an ordinary scan passes the same transcript unchanged', async () => {
          const text = `USER: look\n${BLOCK}\n\nASSISTANT: after`;
          const h = harness({
            resolver: resolverReturning(() => ({ kind: 'none' })),
            transcriptText: text,
          });
          const run = (await captureBootOptions(h)).run as BootRun;

          await expect(run('s1', '/ws')).resolves.toBe('ran');
          expect(h.curate.mock.calls[0][0].transcript).toBe(text);
        });
      });
    });

    it('a bot pass does not forward the caller root, whatever its spelling', async () => {
      const h = harness({ resolver: resolverReturning(() => BOT_OWNER) });

      await expect(
        h.service.curateSessionForTaskEnd('s1', '/WS/'),
      ).resolves.toMatchObject({ kind: 'ran' });
      expect(h.curate).toHaveBeenCalledTimes(1);
      expect(h.curate.mock.calls[0][0]).not.toHaveProperty('workspaceRoot');
      expect(h.curate.mock.calls[0][0].access).toBe(
        (BOT_OWNER as Extract<CaptureOwnerResolution, { kind: 'bot' }>).access,
      );
    });

    it.each([
      ['OWNER_NOT_LIVE refusal', 'OWNER_NOT_LIVE'],
      ['MEMORY_UNAVAILABLE lookup error', 'MEMORY_UNAVAILABLE'],
    ] as const)('a %s defers before the transcript read', async (_l, code) => {
      const resolver = resolverReturning(() => {
        throw new MemoryOwnershipError(code, 'refused');
      });
      const h = harness({ resolver });
      h.seedRow();

      await expect(
        h.service.curateSessionForTaskEnd('s1', '/ws'),
      ).resolves.toEqual(DEFERRED);
      expectNothingConsumed(h);
      expect(h.logger.warn).toHaveBeenCalledWith(
        '[memory-curator] capture deferred',
        expect.objectContaining({ sessionId: 's1', code }),
      );
      expect(h.logger.error).not.toHaveBeenCalled();
    });

    it('an untyped resolver error defers and is logged as an error', async () => {
      const resolver = resolverReturning(() => {
        throw new Error('db gone');
      });
      const h = harness({ resolver });
      h.seedRow();

      await expect(
        h.service.curateSessionForTaskEnd('s1', '/ws'),
      ).resolves.toEqual(DEFERRED);
      expectNothingConsumed(h);
      expect(h.logger.error).toHaveBeenCalledWith(
        expect.stringContaining('owner resolver threw'),
        expect.any(Error),
      );
    });

    it('a refused enqueue drops the observation and logs at debug only', () => {
      const resolver = resolverReturning(() => {
        throw new MemoryOwnershipError('OWNER_NOT_LIVE', 'refused');
      });
      const h = harness({ resolver });
      h.service.start();
      h.stop.fire(stopPayload());

      expect(h.enqueue).not.toHaveBeenCalled();
      expect(h.logger.debug).toHaveBeenCalledWith(
        '[memory-curator] capture deferred',
        expect.objectContaining({ stage: 'enqueue', code: 'OWNER_NOT_LIVE' }),
      );
      expect(h.logger.warn).not.toHaveBeenCalledWith(
        '[memory-curator] capture deferred',
        expect.anything(),
      );
      h.service.stop();
    });

    it('resolves the owner before reading the transcript', async () => {
      const order: string[] = [];
      const resolver = resolverReturning(() => {
        order.push('resolve');
        return BOT_OWNER;
      });
      const h = harness({ resolver });
      h.read.mockImplementation(async () => {
        order.push('read');
        return 'user: hi';
      });

      await h.service.curateSessionForTaskEnd('s1', '/ws');
      // Resolved again after the read (review fix 5).
      expect(order).toEqual(['resolve', 'read', 'resolve']);
    });

    it('a bot with an empty transcript defers; an ordinary one still curates', async () => {
      const bot = harness({
        resolver: resolverReturning(() => BOT_OWNER),
        transcriptText: '',
      });
      // No queued rows and no episode: the composed transcript is empty.
      await expect(
        bot.service.curateSessionForTaskEnd('s1', '/ws'),
      ).resolves.toMatchObject({ kind: 'failed', observations: 'kept' });
      expect(bot.curate).not.toHaveBeenCalled();
      expect(bot.queue.markProcessed).not.toHaveBeenCalled();
      expect(bot.inFlight()).toBe(false);

      const ordinary = harness({
        resolver: resolverReturning(() => ({ kind: 'none' })),
        transcriptText: '',
      });
      await expect(
        ordinary.service.curateSessionForTaskEnd('s1', '/ws'),
      ).resolves.toMatchObject({ kind: 'ran' });
      expect(ordinary.curate).toHaveBeenCalledTimes(1);
    });

    it('a bot whose transcript read fails defers without draining', async () => {
      const h = harness({ resolver: resolverReturning(() => BOT_OWNER) });
      h.seedRow();
      h.read.mockRejectedValueOnce(new Error('ENOENT'));

      await expect(
        h.service.curateSessionForTaskEnd('s1', '/ws'),
      ).resolves.toEqual(DEFERRED);
      expect(h.drain).not.toHaveBeenCalled();
      expect(h.curate).not.toHaveBeenCalled();
      expect(h.queue.markProcessed).not.toHaveBeenCalled();
      expect(h.inFlight()).toBe(false);
    });

    it('curate rejecting with an ownership error defers: no mark, no error event', async () => {
      const h = harness({ resolver: resolverReturning(() => BOT_OWNER) });
      h.seedRow();
      h.curate.mockRejectedValueOnce(
        new MemoryOwnershipError('OWNER_NOT_LIVE', 'retired mid-pass'),
      );

      await expect(
        h.service.curateSessionForTaskEnd('s1', '/ws'),
      ).resolves.toEqual({
        kind: 'failed',
        reason: null,
        observations: 'kept',
        transcript: 'read',
      });
      expect(h.queue.markProcessed).not.toHaveBeenCalled();
      expect(h.curator.pushEvent).not.toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'error' }),
      );
      expect(h.inFlight()).toBe(false);
    });
  });

  describe('queue re-key', () => {
    /**
     * A bot session armed under `tab-1` (idle timer + episode). The resolver
     * reads `real-1` as the refused row the store records on a refused re-key.
     */
    function armedBot() {
      const queue = makeObservationQueue();
      const resolver = resolverReturning(() => BOT_OWNER);
      resolver.resolveForSession.mockImplementation((sessionId: string) => {
        if (sessionId === 'real-1') {
          throw new MemoryOwnershipError(
            'PROVENANCE_UNRESOLVED',
            'refused (rekey-refused:OWNER_NOT_LIVE)',
          );
        }
        return BOT_OWNER;
      });
      const built = buildService({
        observationQueue: queue,
        ownerResolver: resolver,
        workspace: makeWorkspace({
          'memory.enabled': true,
          'memory.triggers.idleMs': 100_000,
          'memory.triggers.turnThreshold': 0,
          'memory.triggers.maxCuratesPerHour': 100,
        }),
      });
      (built.curator.curate as jest.Mock).mockResolvedValue(STATS);
      built.service.start();
      built.stop.fire(
        stopPayload({ sessionId: 'tab-1', lastAssistantMessage: 'private' }),
      );
      built.activity.registry.notifyAll({
        sessionId: 'tab-1',
        workspaceRoot: '/ws',
        role: 'user',
        timestamp: Date.now(),
      });
      const sessions = (): Map<string, unknown> =>
        (built.service as unknown as { sessions: Map<string, unknown> })
          .sessions;
      return { ...built, queue, resolver, sessions };
    }

    it('a refused bot re-key drops the provisional capture and never captures the final id as ordinary', async () => {
      const h = armedBot();
      const backfill = h.queue.store.backfillSessionId as unknown as jest.Mock;
      backfill.mockImplementationOnce(() => {
        throw new MemoryOwnershipError('OWNER_NOT_LIVE', 'bot deleted');
      });

      expect(() =>
        h.sessionIdResolved.fire({
          tabId: 'tab-1',
          realSessionId: 'real-1',
          timestamp: Date.now(),
        }),
      ).not.toThrow();
      expect(h.logger.warn).toHaveBeenCalledWith(
        '[memory-curator] queue re-key deferred',
        { from: 'tab-1', to: 'real-1', code: 'OWNER_NOT_LIVE' },
      );
      // Nothing moved onto the final id; the provisional state is dropped.
      expect(h.curator.rekeySession).not.toHaveBeenCalled();
      expect(h.sessions().has('tab-1')).toBe(false);
      expect(h.sessions().has('real-1')).toBe(false);

      // A late hook under the final id writes no observation.
      const enqueue = h.queue.store.enqueue as unknown as jest.Mock;
      enqueue.mockClear();
      h.stop.fire(
        stopPayload({ sessionId: 'real-1', lastAssistantMessage: 'late' }),
      );
      h.activity.registry.notifyAll({
        sessionId: 'real-1',
        workspaceRoot: '/ws',
        role: 'user',
        timestamp: Date.now(),
      });
      expect(enqueue).not.toHaveBeenCalled();
      expect(h.queue.rowsBySession.get('real-1')).toBeUndefined();

      // No idle pass curates anything, under either id.
      jest.advanceTimersByTime(500_000);
      for (let i = 0; i < 8; i++) await Promise.resolve();
      expect(h.curator.curate).not.toHaveBeenCalled();
    });

    it('a transient store failure propagates and moves no capture state', () => {
      const h = armedBot();
      (
        h.queue.store.backfillSessionId as unknown as jest.Mock
      ).mockImplementationOnce(() => {
        throw new Error('disk full');
      });

      expect(() => h.service.rekeySession('tab-1', 'real-1')).toThrow(
        'disk full',
      );
      expect(h.curator.rekeySession).not.toHaveBeenCalled();
      expect(h.sessions().has('tab-1')).toBe(true);
      expect(h.sessions().has('real-1')).toBe(false);
    });

    describe('operational failure of a bot re-key (review fix 4)', () => {
      type StoreMocks = Record<
        | 'backfillSessionId'
        | 'hasBotProvenance'
        | 'refuseDestinationOfBot'
        | 'enqueue',
        jest.Mock
      >;

      /** `armedBot`, with `real-1` unknown (ordinary) until a re-key commits. */
      function heldBot(opts: { bot: boolean; failures: number }) {
        const h = armedBot();
        const store = h.queue.store as unknown as StoreMocks;
        let committed = false;
        h.resolver.resolveForSession.mockImplementation((sessionId: string) =>
          sessionId === 'real-1' && !committed ? { kind: 'none' } : BOT_OWNER,
        );
        store.hasBotProvenance.mockReturnValue(opts.bot);
        store.refuseDestinationOfBot.mockReturnValue(opts.bot);
        const moveRows = store.backfillSessionId.getMockImplementation() as (
          from: string,
          to: string,
        ) => number;
        let failuresLeft = opts.failures;
        store.backfillSessionId.mockImplementation(
          (from: string, to: string) => {
            if (failuresLeft > 0) {
              failuresLeft -= 1;
              throw new Error('SQLITE_BUSY: database is locked');
            }
            committed = true;
            return moveRows(from, to);
          },
        );
        const lateCapture = (message: string): void => {
          h.stop.fire(
            stopPayload({ sessionId: 'real-1', lastAssistantMessage: message }),
          );
          h.activity.registry.notifyAll({
            sessionId: 'real-1',
            workspaceRoot: '/ws',
            role: 'user',
            timestamp: Date.now(),
          });
        };
        return { ...h, store, lateCapture };
      }

      it('holds the final id during the failure and moves the state when the 1 s retry commits', async () => {
        const h = heldBot({ bot: true, failures: 1 });

        expect(() => h.service.rekeySession('tab-1', 'real-1')).toThrow(
          'SQLITE_BUSY',
        );
        h.store.enqueue.mockClear();
        h.lateCapture('during hold');
        expect(h.store.enqueue).not.toHaveBeenCalled();
        expect(h.sessions().has('real-1')).toBe(false);
        expect(h.sessions().has('tab-1')).toBe(true);
        expect(h.curator.rekeySession).not.toHaveBeenCalled();

        jest.advanceTimersByTime(1_000);
        expect(h.store.backfillSessionId).toHaveBeenCalledTimes(2);
        expect(h.curator.rekeySession).toHaveBeenCalledWith('tab-1', 'real-1');
        expect(h.sessions().has('tab-1')).toBe(false);
        expect(h.sessions().has('real-1')).toBe(true);

        h.lateCapture('after commit');
        expect(h.store.enqueue).toHaveBeenCalledTimes(1);
        expect(h.store.enqueue.mock.calls[0][0]).toMatchObject({
          sessionId: 'real-1',
          assistantMessage: 'after commit',
        });
        expect(h.store.enqueue.mock.calls[0][1]).toEqual(BOT_SCOPE);
        expect(h.store.refuseDestinationOfBot).not.toHaveBeenCalled();
        expect(jest.getTimerCount()).toBe(1); // the re-armed idle timer only
      });

      it('refuses the final id durably after the last retry and keeps it held', async () => {
        const h = heldBot({ bot: true, failures: 4 });

        expect(() => h.service.rekeySession('tab-1', 'real-1')).toThrow(
          'SQLITE_BUSY',
        );
        jest.advanceTimersByTime(1_000);
        jest.advanceTimersByTime(5_000);
        expect(h.store.refuseDestinationOfBot).not.toHaveBeenCalled();
        jest.advanceTimersByTime(30_000);
        expect(h.store.backfillSessionId).toHaveBeenCalledTimes(4);
        expect(h.store.refuseDestinationOfBot).toHaveBeenCalledWith(
          'tab-1',
          'real-1',
          'rekey-unavailable',
        );
        expect(h.logger.warn).toHaveBeenCalledWith(
          '[memory-curator] held re-key retry failed',
          expect.objectContaining({ from: 'tab-1', to: 'real-1', attempt: 3 }),
        );
        // The provisional capture is dropped; nothing moved to the final id.
        expect(h.sessions().has('tab-1')).toBe(false);
        expect(h.curator.rekeySession).not.toHaveBeenCalled();

        h.store.enqueue.mockClear();
        h.lateCapture('after refusal');
        expect(h.store.enqueue).not.toHaveBeenCalled();
        expect(h.sessions().has('real-1')).toBe(false);
        jest.advanceTimersByTime(500_000);
        for (let i = 0; i < 8; i++) await Promise.resolve();
        expect(h.curator.curate).not.toHaveBeenCalled();
        expect(h.store.backfillSessionId).toHaveBeenCalledTimes(4);
      });

      it('keeps the final id held when the refusal write fails too', () => {
        const h = heldBot({ bot: true, failures: 4 });
        h.store.refuseDestinationOfBot.mockImplementation(() => {
          throw new Error('SQLITE_BUSY: database is locked');
        });

        expect(() => h.service.rekeySession('tab-1', 'real-1')).toThrow();
        jest.advanceTimersByTime(36_000);
        expect(h.logger.error).toHaveBeenCalledWith(
          '[memory-curator] could not store the held re-key destination as refused',
          expect.any(Error),
        );
        h.store.enqueue.mockClear();
        h.lateCapture('after failed refusal');
        expect(h.store.enqueue).not.toHaveBeenCalled();
      });

      it('takes the refusal path when a retry is refused', () => {
        const h = heldBot({ bot: true, failures: 1 });
        expect(() => h.service.rekeySession('tab-1', 'real-1')).toThrow();
        h.store.backfillSessionId.mockImplementationOnce(() => {
          throw new MemoryOwnershipError('OWNER_NOT_LIVE', 'bot deleted');
        });

        jest.advanceTimersByTime(1_000);
        expect(h.logger.warn).toHaveBeenCalledWith(
          '[memory-curator] queue re-key deferred',
          { from: 'tab-1', to: 'real-1', code: 'OWNER_NOT_LIVE' },
        );
        expect(h.sessions().has('tab-1')).toBe(false);
        expect(h.curator.rekeySession).not.toHaveBeenCalled();
        h.store.enqueue.mockClear();
        h.lateCapture('after refusal');
        expect(h.store.enqueue).not.toHaveBeenCalled();
        jest.advanceTimersByTime(60_000);
        expect(h.store.backfillSessionId).toHaveBeenCalledTimes(2);
        expect(h.store.refuseDestinationOfBot).not.toHaveBeenCalled();
      });

      it('leaves an ordinary session unchanged: the error surfaces and nothing is held', () => {
        const h = heldBot({ bot: false, failures: 1 });

        expect(() => h.service.rekeySession('tab-1', 'real-1')).toThrow(
          'SQLITE_BUSY',
        );
        expect(h.sessions().has('tab-1')).toBe(true);
        h.store.enqueue.mockClear();
        h.lateCapture('ordinary');
        expect(h.store.enqueue).toHaveBeenCalledTimes(1);
        expect(h.store.enqueue.mock.calls[0]).toHaveLength(1);
        jest.advanceTimersByTime(60_000);
        expect(h.store.backfillSessionId).toHaveBeenCalledTimes(1);
        expect(h.store.refuseDestinationOfBot).not.toHaveBeenCalled();
      });

      it('stop() cancels the pending retries', () => {
        const h = heldBot({ bot: true, failures: 1 });
        expect(() => h.service.rekeySession('tab-1', 'real-1')).toThrow();

        h.service.stop();
        expect(jest.getTimerCount()).toBe(0);
        jest.advanceTimersByTime(60_000);
        expect(h.store.backfillSessionId).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe('compaction summaries', () => {
    type BootRun = (
      sessionId: string,
      workspaceRoot: string,
      signal?: AbortSignal,
      owner?: CaptureOwnerResolution,
    ) => Promise<BootScanItemOutcome>;

    const WITH_SUMMARY =
      'USER: This session is being continued. SUMMARY-QUOTE alpha\n\nUSER: after\n\nASSISTANT: DECISION beta';
    const WITHOUT_SUMMARY = 'USER: after\n\nASSISTANT: DECISION beta';

    /** A reader that drops the summary only when the caller asks for it. */
    function honorSummaryOption(read: jest.Mock): void {
      read.mockImplementation(
        async (
          _sessionId: string,
          _root: string,
          options?: TranscriptReadOptions,
        ) =>
          options?.excludeCompactSummaries === true
            ? WITHOUT_SUMMARY
            : WITH_SUMMARY,
      );
    }

    it('a live bot pass reads without compaction summaries', async () => {
      const h = harness({ resolver: resolverReturning(() => BOT_OWNER) });
      honorSummaryOption(h.read);
      h.seedRow();

      await expect(
        h.service.curateSessionForTaskEnd('s1', '/ws'),
      ).resolves.toMatchObject({ kind: 'ran' });
      expect(h.read).toHaveBeenCalledWith('s1', '/ws', {
        tailBytes: expect.any(Number),
        excludeCompactSummaries: true,
      });
      const transcript: string = h.curate.mock.calls[0][0].transcript;
      expect(transcript).not.toContain('SUMMARY-QUOTE');
      expect(transcript).toContain(WITHOUT_SUMMARY);
    });

    it('a turn-complete bot pass reads without compaction summaries', async () => {
      const built = buildService({
        ownerResolver: resolverReturning(() => BOT_OWNER),
        workspace: makeWorkspace({ 'memory.triggers.turnThreshold': 1 }),
      });
      built.service.start();

      built.stop.fire(stopPayload());
      for (let i = 0; i < 8; i++) await Promise.resolve();

      expect(built.transcriptReader.read).toHaveBeenCalledWith('s1', '/ws', {
        tailBytes: expect.any(Number),
        excludeCompactSummaries: true,
      });
      built.service.stop();
    });

    it('a live ordinary pass reads as before and keeps the summary', async () => {
      const h = harness({
        resolver: resolverReturning(() => ({ kind: 'none' })),
      });
      honorSummaryOption(h.read);
      h.seedRow();

      await expect(
        h.service.curateSessionForTaskEnd('s1', '/ws'),
      ).resolves.toMatchObject({ kind: 'ran' });
      expect(h.read.mock.calls[0]).toEqual([
        's1',
        '/ws',
        { tailBytes: expect.any(Number) },
      ]);
      expect(h.curate.mock.calls[0][0].transcript).toContain(WITH_SUMMARY);
    });

    it('a bot boot scan reads without compaction summaries', async () => {
      const h = harness({ resolver: resolverReturning(() => BOT_OWNER) });
      honorSummaryOption(h.read);
      const run = (await captureBootOptions(h)).run as BootRun;

      await expect(run('s1', '/ws', undefined, BOT_OWNER)).resolves.toBe('ran');
      expect(h.read).toHaveBeenCalledWith('s1', '/ws', {
        tailBytes: expect.any(Number),
        excludeCompactSummaries: true,
      });
      expect(h.curate.mock.calls[0][0].transcript).toBe(WITHOUT_SUMMARY);
    });

    it('an ordinary boot scan reads as before and keeps the summary', async () => {
      const h = harness({
        resolver: resolverReturning(() => ({ kind: 'none' })),
      });
      honorSummaryOption(h.read);
      const run = (await captureBootOptions(h)).run as BootRun;

      await expect(run('s1', '/ws')).resolves.toBe('ran');
      expect(h.read.mock.calls[0]).toEqual([
        's1',
        '/ws',
        { tailBytes: expect.any(Number) },
      ]);
      expect(h.curate.mock.calls[0][0].transcript).toBe(WITH_SUMMARY);
    });
  });

  describe('boot-scan callback', () => {
    type BootRun = (
      sessionId: string,
      workspaceRoot: string,
      signal?: AbortSignal,
      owner?: CaptureOwnerResolution,
    ) => Promise<BootScanItemOutcome>;

    it('hands the bound resolver to the runner, and nothing when unbound', async () => {
      const resolver = resolverReturning(() => BOT_OWNER);
      const bound = await captureBootOptions(harness({ resolver }));
      expect(bound.ownerResolver).toBe(resolver);

      const unbound = await captureBootOptions(harness({ resolver: null }));
      expect(unbound.ownerResolver).toBeUndefined();
    });

    it('an ordinary 3-argument call curates without access after one re-check', async () => {
      const resolver = resolverReturning(() => ({ kind: 'none' }));
      const h = harness({ resolver });
      const run = (await captureBootOptions(h)).run as BootRun;

      await expect(run('s1', '/ws')).resolves.toBe('ran');
      expect(h.curate).toHaveBeenCalledTimes(1);
      expect(h.curate.mock.calls[0][0]).not.toHaveProperty('access');
      expect(h.curate.mock.calls[0][0].workspaceRoot).toBe('/ws');
      // Only the post-read re-check (review fix 5).
      expect(resolver.resolveForSession).toHaveBeenCalledTimes(1);
    });

    it('a bot 4th argument passes its access to curate after one re-check', async () => {
      const resolver = resolverReturning(() => BOT_OWNER);
      const h = harness({ resolver });
      const run = (await captureBootOptions(h)).run as BootRun;

      await expect(run('s1', '/ws', undefined, BOT_OWNER)).resolves.toBe('ran');
      expect(h.curate.mock.calls[0][0].access).toBe(
        (BOT_OWNER as Extract<CaptureOwnerResolution, { kind: 'bot' }>).access,
      );
      expect(resolver.resolveForSession).toHaveBeenCalledTimes(1);
    });

    it('a bot pass does not forward the scan root, whatever its spelling', async () => {
      const h = harness({ resolver: resolverReturning(() => BOT_OWNER) });
      const run = (await captureBootOptions(h)).run as BootRun;

      await expect(run('s1', '/WS/', undefined, BOT_OWNER)).resolves.toBe(
        'ran',
      );
      expect(h.curate).toHaveBeenCalledTimes(1);
      expect(h.curate.mock.calls[0][0]).not.toHaveProperty('workspaceRoot');
    });

    it('a bot with an empty or unreadable transcript returns its slot and fails', async () => {
      const h = harness({
        resolver: resolverReturning(() => BOT_OWNER),
        transcriptText: '   ',
      });
      const run = (await captureBootOptions(h)).run as BootRun;
      const refund = jest.spyOn(h.rateLimiter, 'refund');

      await expect(run('s1', '/ws', undefined, BOT_OWNER)).resolves.toBe(
        'failed',
      );
      h.read.mockRejectedValueOnce(new Error('ENOENT'));
      await expect(run('s2', '/ws', undefined, BOT_OWNER)).resolves.toBe(
        'failed',
      );
      expect(refund).toHaveBeenCalledTimes(2);
      expect(h.curate).not.toHaveBeenCalled();
    });

    it('curate rejecting with an ownership error fails the item; other errors still throw', async () => {
      const h = harness({ resolver: resolverReturning(() => BOT_OWNER) });
      const run = (await captureBootOptions(h)).run as BootRun;

      h.curate.mockRejectedValueOnce(
        new MemoryOwnershipError('OWNER_NOT_LIVE', 'retired'),
      );
      await expect(run('s1', '/ws', undefined, BOT_OWNER)).resolves.toBe(
        'failed',
      );
      h.curate.mockRejectedValueOnce(new Error('provider down'));
      await expect(run('s2', '/ws', undefined, BOT_OWNER)).rejects.toThrow(
        'provider down',
      );
    });
  });

  describe('owner change and held ids (review fix 5)', () => {
    type StoreMocks = Record<
      'backfillSessionId' | 'hasBotProvenance',
      jest.Mock
    >;
    const SLOTS = (h: ReturnType<typeof harness>): number =>
      h.rateLimiter.snapshot('memory.curate')?.count ?? 0;
    const flush = async (): Promise<void> => {
      for (let i = 0; i < 8; i++) await Promise.resolve();
    };

    /**
     * An ordinary `s1` whose transcript read is suspended until
     * `resolveRead` runs. `committed` flips the resolver to the bot owner.
     */
    function suspended() {
      let committed = false;
      const resolver = resolverReturning(() =>
        committed ? BOT_OWNER : { kind: 'none' },
      );
      const h = harness({ resolver });
      const store = h.queue.store as unknown as StoreMocks;
      store.hasBotProvenance.mockReturnValue(true);
      const moveRows = store.backfillSessionId.getMockImplementation() as (
        from: string,
        to: string,
      ) => number;
      let failuresLeft = 1;
      store.backfillSessionId.mockImplementation((from: string, to: string) => {
        if (failuresLeft > 0) {
          failuresLeft -= 1;
          throw new Error('SQLITE_BUSY: database is locked');
        }
        committed = true;
        return moveRows(from, to);
      });
      let resolveRead: (text: string) => void = () => undefined;
      h.read.mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            resolveRead = resolve;
          }),
      );
      return {
        ...h,
        store,
        resolver,
        resolveRead: (text = 'user: hi\nassistant: did work') =>
          resolveRead(text),
      };
    }

    it('task-end: a re-key failing during the read defers, releases the claim and refunds the slot', async () => {
      const h = suspended();
      const pass = h.service.curateSessionForTaskEnd('s1', '/ws');
      await flush();
      expect(h.read).toHaveBeenCalledTimes(1);
      expect(h.inFlight()).toBe(true);
      expect(SLOTS(h)).toBe(1);

      expect(() => h.service.rekeySession('tab-1', 's1')).toThrow(
        'SQLITE_BUSY',
      );
      h.resolveRead();

      await expect(pass).resolves.toMatchObject({
        kind: 'failed',
        observations: 'kept',
      });
      expect(h.drain).not.toHaveBeenCalled();
      expect(h.curate).not.toHaveBeenCalled();
      expect(h.queue.markProcessed).not.toHaveBeenCalled();
      expect(h.inFlight()).toBe(false);
      expect(SLOTS(h)).toBe(0);
      h.service.stop();
    });

    it('boot callback: a re-key failing during the read returns failed and refunds the slot', async () => {
      const h = suspended();
      const options = await captureBootOptions(h);
      const run = options.run as (
        sessionId: string,
        workspaceRoot: string,
      ) => Promise<BootScanItemOutcome>;
      const item = run('s1', '/ws');
      await flush();
      expect(h.read).toHaveBeenCalledTimes(1);
      expect(SLOTS(h)).toBe(1);

      expect(() => h.service.rekeySession('tab-1', 's1')).toThrow(
        'SQLITE_BUSY',
      );
      h.resolveRead();

      await expect(item).resolves.toBe('owner-deferred');
      expect(h.curate).not.toHaveBeenCalled();
      expect(SLOTS(h)).toBe(0);
      h.service.stop();
    });

    it('a retry that commits the re-key to a bot before the read resolves defers the pass', async () => {
      const h = suspended();
      const pass = h.service.curateSessionForTaskEnd('s1', '/ws');
      await flush();
      expect(() => h.service.rekeySession('tab-1', 's1')).toThrow(
        'SQLITE_BUSY',
      );
      jest.advanceTimersByTime(1_000); // the retry commits; the hold lifts
      expect(h.store.backfillSessionId).toHaveBeenCalledTimes(2);
      h.resolveRead();

      await expect(pass).resolves.toMatchObject({ kind: 'failed' });
      expect(h.logger.warn).toHaveBeenCalledWith(
        '[memory-curator] capture deferred',
        expect.objectContaining({ sessionId: 's1', code: 'OWNER_CHANGED' }),
      );
      expect(h.drain).not.toHaveBeenCalled();
      expect(h.curate).not.toHaveBeenCalled();
      expect(h.inFlight()).toBe(false);
      expect(SLOTS(h)).toBe(0);
      h.service.stop();
    });

    it('a claim moved to the final id by a mid-read re-key is released there', async () => {
      const h = suspended();
      const pass = h.service.curateSessionForTaskEnd('tab-1', '/ws');
      await flush();
      expect(h.inFlight('tab-1')).toBe(true);
      expect(() => h.service.rekeySession('tab-1', 's1')).toThrow(
        'SQLITE_BUSY',
      );
      jest.advanceTimersByTime(1_000); // the retry commits and moves the claim
      expect(h.inFlight('tab-1')).toBe(false);
      expect(h.inFlight('s1')).toBe(true);
      h.resolveRead();

      await expect(pass).resolves.toMatchObject({ kind: 'failed' });
      expect(h.inFlightClaims().size).toBe(0);
      // A later trigger for the final id is not skipped as in flight.
      await expect(
        h.service.curateSessionForTaskEnd('s1', '/ws'),
      ).resolves.toMatchObject({ kind: 'ran' });
      expect(h.curate).toHaveBeenCalledTimes(1);
      h.service.stop();
    });

    it('stop() then start() re-arms a pending re-key retry', () => {
      const h = suspended();
      h.service.start();
      expect(() => h.service.rekeySession('tab-1', 's1')).toThrow(
        'SQLITE_BUSY',
      );
      h.service.stop();
      jest.advanceTimersByTime(60_000);
      expect(h.store.backfillSessionId).toHaveBeenCalledTimes(1);

      h.service.start();
      jest.advanceTimersByTime(1_000);
      expect(h.store.backfillSessionId).toHaveBeenCalledTimes(2);
      h.service.stop();
    });

    it('a moved claim does not release a destination claim owned by another pass', async () => {
      const h = harness({
        resolver: resolverReturning(() => ({ kind: 'none' })),
      });
      const reads: Array<(text: string) => void> = [];
      const pendingRead = (): Promise<string> =>
        new Promise<string>((resolve) => {
          reads.push(resolve);
        });
      h.read
        .mockImplementationOnce(pendingRead)
        .mockImplementationOnce(pendingRead);
      const passA = h.service.curateSessionForTaskEnd('tab-1', '/ws');
      const passB = h.service.curateSessionForTaskEnd('s1', '/ws');
      await flush();
      expect(reads).toHaveLength(2);
      const claimB = h.inFlightClaims().get('s1');
      expect(claimB).toBeDefined();

      h.service.rekeySession('tab-1', 's1');
      expect(h.inFlight('tab-1')).toBe(false);
      expect(h.inFlightClaims().get('s1')).toBe(claimB);

      reads[0]('user: hi\nassistant: did work');
      await passA;
      expect(h.inFlightClaims().get('s1')).toBe(claimB);

      reads[1]('user: hi\nassistant: did work');
      await passB;
      expect(h.inFlightClaims().size).toBe(0);
      h.service.stop();
    });

    /** A typed refusal of `tab-1` → `s1` whose durable marker did not land. */
    function typedRefusal(provenance: (id: string) => boolean) {
      const h = harness({
        resolver: resolverReturning(() => ({ kind: 'none' })),
      });
      const store = h.queue.store as unknown as StoreMocks;
      store.hasBotProvenance.mockImplementation(provenance);
      store.backfillSessionId.mockImplementation(() => {
        throw new MemoryOwnershipError('MEMORY_UNAVAILABLE', 'gate closed');
      });
      h.service.start();
      expect(() => h.service.rekeySession('tab-1', 's1')).not.toThrow();
      h.enqueue.mockClear();
      return h;
    }

    it('a typed refusal with no destination row holds the final id', () => {
      const h = typedRefusal((id) => id === 'tab-1');
      expect(h.logger.warn).toHaveBeenCalledWith(
        '[memory-curator] refused re-key destination unprotected; final id held',
        { from: 'tab-1', to: 's1' },
      );
      h.stop.fire(stopPayload());
      expect(h.enqueue).not.toHaveBeenCalled();
      expect(jest.getTimerCount()).toBe(0); // a refused hold has no retry
      h.service.stop();
    });

    it('a typed refusal whose provenance lookup fails holds the final id', () => {
      const h = typedRefusal(() => {
        throw new Error('SQLITE_BUSY: database is locked');
      });
      h.stop.fire(stopPayload());
      expect(h.enqueue).not.toHaveBeenCalled();
      h.service.stop();
    });

    it('a durably protected destination (provenance row exists) is not held', () => {
      const h = typedRefusal(() => true);
      expect(h.logger.warn).not.toHaveBeenCalledWith(
        '[memory-curator] refused re-key destination unprotected; final id held',
        expect.anything(),
      );
      h.stop.fire(stopPayload());
      expect(h.enqueue).toHaveBeenCalledTimes(1);
      h.service.stop();
    });

    it('task-end for a held id takes no hourly slot', async () => {
      const h = typedRefusal((id) => id === 'tab-1');
      const acquire = jest.spyOn(h.rateLimiter, 'tryAcquire');

      await expect(
        h.service.curateSessionForTaskEnd('s1', '/ws'),
      ).resolves.toEqual(DEFERRED);
      expect(acquire).not.toHaveBeenCalled();
      expect(SLOTS(h)).toBe(0);
      expect(h.read).not.toHaveBeenCalled();
      expect(h.curate).not.toHaveBeenCalled();
      expect(h.inFlight()).toBe(false);
      h.service.stop();
    });

    it('the ordinary path is unchanged: one curate, one slot spent', async () => {
      const resolver = resolverReturning(() => ({ kind: 'none' }));
      const h = harness({ resolver });
      h.seedRow();

      await expect(
        h.service.curateSessionForTaskEnd('s1', '/ws'),
      ).resolves.toMatchObject({ kind: 'ran' });
      expect(h.curate).toHaveBeenCalledTimes(1);
      expect(h.queue.markProcessed).toHaveBeenCalledTimes(1);
      expect(SLOTS(h)).toBe(1);
      // Resolved before and re-checked after the read.
      expect(resolver.resolveForSession).toHaveBeenCalledTimes(2);
      expect(h.inFlight()).toBe(false);
    });
  });
});

describe('MemoryTriggerService — backlog recovery (TASK_2026_2561, finding B)', () => {
  // A frozen clock, not just for the tests that advance it: without one, a
  // row's `capturedAt` (set at `enqueue()`) and the cutoff `resolveBacklogCutoff`
  // reads moments later in the same boot can land on different real-time
  // milliseconds, flaking the `>=` comparison both are built on
  // (TASK_2026_2561 review, second round).
  beforeEach(() => {
    jest.useFakeTimers({ now: FAKE_CLOCK_EPOCH });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  const EMPTY_BOOT_RESULT = {
    scanned: 0,
    succeeded: 0,
    skipped: 0,
    stalled: 0,
    failed: 0,
    retried: 0,
    recovered: 0,
    givenUp: 0,
    retriesDeferred: 0,
  };

  function harness() {
    const queue = makeObservationQueue();
    const rateLimiter = new CuratorRateLimitService(makeLogger());
    const built = buildService({
      observationQueue: queue,
      rateLimiter,
      workspace: makeWorkspace({
        'memory.triggers.maxCuratesPerHour': 100,
      }),
    });
    const curate = built.curator.curate as jest.Mock;
    jest
      .spyOn(BootScanRunner.prototype, 'run')
      .mockResolvedValue(EMPTY_BOOT_RESULT);
    return { ...built, queue, curate };
  }

  async function runBoot(h: ReturnType<typeof harness>): Promise<void> {
    await (
      h.service as unknown as {
        runBootScan(signal: AbortSignal, generation: number): Promise<void>;
      }
    ).runBootScan(new AbortController().signal, 1);
  }

  it('curates an ended session the normal boot scan never drains', async () => {
    const h = harness();
    h.queue.store.enqueue({
      sessionId: 'ended-1',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });

    await runBoot(h);

    expect(h.curate).toHaveBeenCalledTimes(1);
    expect(h.curate.mock.calls[0][0]).toMatchObject({
      sessionId: 'ended-1',
      workspaceRoot: '/ws',
    });
    expect(h.queue.markProcessed).toHaveBeenCalledWith([1]);
  });

  it('never touches a session that is still live', async () => {
    const h = harness();
    h.service.start();
    h.activity.registry.notifyAll({
      sessionId: 'live-1',
      workspaceRoot: '/ws',
      role: 'user',
      timestamp: Date.now(),
    });
    h.queue.store.enqueue({
      sessionId: 'live-1',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });

    await runBoot(h);

    expect(h.curate).not.toHaveBeenCalled();
    h.service.stop();
  });

  it('is bounded to BACKLOG_RECOVERY_BATCH sessions per boot', async () => {
    const h = harness();
    for (let i = 0; i < BACKLOG_RECOVERY_BATCH + 3; i++) {
      h.queue.store.enqueue({
        sessionId: `ended-${i}`,
        workspaceRoot: '/ws',
        kind: 'tool-use',
        toolName: 'Read',
      });
    }

    await runBoot(h);

    expect(h.curate).toHaveBeenCalledTimes(BACKLOG_RECOVERY_BATCH);
  });

  it('survives a restart: the same candidates are found again from the queue alone', async () => {
    const h = harness();
    h.queue.store.enqueue({
      sessionId: 'ended-1',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });

    // Nothing but `listDeferredSessions` — a pure read of durable state — and
    // `this.sessions` (empty on a fresh process) decides eligibility, so a
    // fresh service instance over the same queue finds the same backlog.
    const fresh = buildService({
      observationQueue: h.queue,
      rateLimiter: h.rateLimiter,
      workspace: h.workspace,
    });
    jest
      .spyOn(BootScanRunner.prototype, 'run')
      .mockResolvedValue(EMPTY_BOOT_RESULT);
    const freshCurate = fresh.curator.curate as jest.Mock;

    await (
      fresh.service as unknown as {
        runBootScan(signal: AbortSignal, generation: number): Promise<void>;
      }
    ).runBootScan(new AbortController().signal, 1);

    expect(freshCurate).toHaveBeenCalledTimes(1);
    expect(freshCurate.mock.calls[0][0]).toMatchObject({
      sessionId: 'ended-1',
    });
  });

  /**
   * Boots a fresh service over the SAME durable queue — simulates a restart.
   * `curateStats`, when given, is the fresh (new, per-process) curator's own
   * mocked outcome: a restart gets a brand-new `MemoryCuratorService` mock
   * (`makeCurator()` defaults to `'ran'`), so a test proving a failure class
   * survives a restart must re-arm the SAME outcome on it, not rely on the
   * original harness's mock, which a new process never shares.
   */
  async function rebootOver(
    h: {
      queue: FakeQueueStore;
      rateLimiter: CuratorRateLimitService;
      workspace: IWorkspaceProvider;
      sqlite?: SqliteConnectionService;
    },
    generation: number,
    ownerResolver?: IMemoryOwnerResolver | null,
    curateStats?: Record<string, unknown>,
  ): Promise<jest.Mock> {
    const fresh = buildService({
      observationQueue: h.queue,
      rateLimiter: h.rateLimiter,
      workspace: h.workspace,
      ...(h.sqlite ? { sqlite: h.sqlite } : {}),
      ...(ownerResolver !== undefined ? { ownerResolver } : {}),
    });
    jest
      .spyOn(BootScanRunner.prototype, 'run')
      .mockResolvedValue(EMPTY_BOOT_RESULT);
    const freshCurate = fresh.curator.curate as jest.Mock;
    if (curateStats) freshCurate.mockResolvedValue(curateStats);
    await (
      fresh.service as unknown as {
        runBootScan(signal: AbortSignal, generation: number): Promise<void>;
      }
    ).runBootScan(new AbortController().signal, generation);
    return freshCurate;
  }

  it('keeps retrying while the capture owner cannot be resolved, instead of treating it as permanent (TASK_2026_2561 review)', async () => {
    // A thrown resolver is not provably permanent: an owner that cannot be
    // resolved today (a resolver hiccup, a session too new to register) can
    // resolve on the very next boot, so this must not end at the first try.
    const queue = makeObservationQueue();
    const rateLimiter = new CuratorRateLimitService(makeLogger());
    const workspace = makeWorkspace({
      'memory.triggers.maxCuratesPerHour': 100,
    });
    queue.store.enqueue({
      sessionId: 'ended-1',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });
    const throwingResolver: IMemoryOwnerResolver = {
      resolveForSession: jest.fn(() => {
        throw new Error('owner lookup unavailable');
      }),
    };
    const built = buildService({
      observationQueue: queue,
      rateLimiter,
      workspace,
      ownerResolver: throwingResolver,
    });
    jest
      .spyOn(BootScanRunner.prototype, 'run')
      .mockResolvedValue(EMPTY_BOOT_RESULT);
    const curate = built.curator.curate as jest.Mock;

    await (
      built.service as unknown as {
        runBootScan(signal: AbortSignal, generation: number): Promise<void>;
      }
    ).runBootScan(new AbortController().signal, 1);

    // No model call either way (the owner check precedes it), but the row
    // stays unprocessed: kept for the next boot, not given up on.
    expect(curate).not.toHaveBeenCalled();
    expect(queue.markProcessed).not.toHaveBeenCalled();

    // A restart retries it again, exactly like any other transient cause.
    const freshCurate = await rebootOver(
      { queue, rateLimiter, workspace },
      2,
      throwingResolver,
    );
    expect(freshCurate).not.toHaveBeenCalled();
    expect(queue.markProcessed).not.toHaveBeenCalled();
  });

  it('leaves a 30-day-old row with a failing owner resolver completely untouched across 3 boots, instead of giving up on it (TASK_2026_2561 review, cutoff)', async () => {
    // Required test #2 of the cutoff review: before the cutoff, a pass that
    // could never succeed anyway (the owner resolver always throws) still
    // got marked processed on attempt 1 via giveUpBacklogSession once its
    // row passed the age limit. The cutoff must stop this at the query
    // itself — curate is never even reached.
    const queue = makeObservationQueue();
    const rateLimiter = new CuratorRateLimitService(makeLogger());
    const workspace = makeWorkspace({
      'memory.triggers.maxCuratesPerHour': 100,
    });
    queue.store.enqueue({
      sessionId: 'ended-1',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });
    const rows = queue.rowsBySession.get('ended-1');
    if (!rows) throw new Error('row missing');
    (rows[0] as unknown as { capturedAt: number }).capturedAt =
      Date.now() - 30 * 24 * 60 * 60 * 1000;
    const throwingResolver: IMemoryOwnerResolver = {
      resolveForSession: jest.fn(() => {
        throw new Error('owner lookup unavailable');
      }),
    };
    const built = buildService({
      observationQueue: queue,
      rateLimiter,
      workspace,
      ownerResolver: throwingResolver,
    });
    jest
      .spyOn(BootScanRunner.prototype, 'run')
      .mockResolvedValue(EMPTY_BOOT_RESULT);
    const curate = built.curator.curate as jest.Mock;

    await (
      built.service as unknown as {
        runBootScan(signal: AbortSignal, generation: number): Promise<void>;
      }
    ).runBootScan(new AbortController().signal, 1);

    expect(curate).not.toHaveBeenCalled();
    expect(queue.markProcessed).not.toHaveBeenCalled();

    // Untouched across 3 boots, not just the first.
    const secondBootCurate = await rebootOver(
      { queue, rateLimiter, workspace, sqlite: built.sqlite },
      2,
      throwingResolver,
    );
    expect(secondBootCurate).not.toHaveBeenCalled();
    const thirdBootCurate = await rebootOver(
      { queue, rateLimiter, workspace, sqlite: built.sqlite },
      3,
      throwingResolver,
    );
    expect(thirdBootCurate).not.toHaveBeenCalled();
    expect(queue.markProcessed).not.toHaveBeenCalled();
  });

  it('leaves a 30-day-old row with a working curator completely untouched across 3 boots (TASK_2026_2561 review, cutoff)', async () => {
    // Required test #1 of the cutoff review: a row already older than the
    // cutoff at install time must never be dispatched, not even once, even
    // though the mocked curator would succeed if it were ever called.
    const h = harness();
    h.queue.store.enqueue({
      sessionId: 'ended-1',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });
    const rows = h.queue.rowsBySession.get('ended-1');
    if (!rows) throw new Error('row missing');
    (rows[0] as unknown as { capturedAt: number }).capturedAt =
      Date.now() - 30 * 24 * 60 * 60 * 1000;
    (h.curate as jest.Mock).mockResolvedValue({
      outcome: 'ran',
      extracted: 1,
      merged: 0,
      created: 1,
      skipped: 0,
    });

    await runBoot(h);
    expect(h.curate).not.toHaveBeenCalled();
    expect(h.queue.markProcessed).not.toHaveBeenCalled();

    const secondBootCurate = await rebootOver(h, 2, undefined, {
      outcome: 'ran',
      extracted: 1,
      merged: 0,
      created: 1,
      skipped: 0,
    });
    expect(secondBootCurate).not.toHaveBeenCalled();
    const thirdBootCurate = await rebootOver(h, 3, undefined, {
      outcome: 'ran',
      extracted: 1,
      merged: 0,
      created: 1,
      skipped: 0,
    });
    expect(thirdBootCurate).not.toHaveBeenCalled();
    expect(h.queue.markProcessed).not.toHaveBeenCalled();
  });

  it('recovers a new session at the first start despite 6 older, pre-cutoff sessions sorted ahead of it (TASK_2026_2561 review, cutoff, no starvation)', async () => {
    // Required test #3: an old candidate must not spend a batch slot, or a
    // new session would never be recovered while any backlog remains.
    const h = harness();
    for (let i = 0; i < 6; i++) {
      h.queue.store.enqueue({
        sessionId: `old-${i}`,
        workspaceRoot: '/ws',
        kind: 'tool-use',
        toolName: 'Read',
      });
      const rows = h.queue.rowsBySession.get(`old-${i}`);
      if (!rows) throw new Error('row missing');
      (rows[0] as unknown as { capturedAt: number }).capturedAt =
        Date.now() - 30 * 24 * 60 * 60 * 1000;
    }
    h.queue.store.enqueue({
      sessionId: 'new-1',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });
    (h.curate as jest.Mock).mockResolvedValue({
      outcome: 'ran',
      extracted: 1,
      merged: 0,
      created: 1,
      skipped: 0,
    });

    await runBoot(h);

    expect(h.curate).toHaveBeenCalledTimes(1);
    expect(h.curate.mock.calls[0][0]).toMatchObject({ sessionId: 'new-1' });
  });

  it('does nothing this start when the cutoff cannot be written, instead of treating the whole backlog as new (TASK_2026_2561 review, cutoff, fail closed)', async () => {
    // Required test #4: a cutoff that cannot be read or written must leave
    // this start unable to dispatch anything, never fall back to "process
    // everything".
    const queue = makeObservationQueue();
    const rateLimiter = new CuratorRateLimitService(makeLogger());
    const workspace = makeWorkspace({
      'memory.triggers.maxCuratesPerHour': 100,
    });
    queue.store.enqueue({
      sessionId: 'ended-1',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });
    const throwingSqlite = {
      db: {
        prepare: jest.fn((sql: string) => {
          if (sql.trim().toUpperCase().startsWith('SELECT')) {
            return { get: jest.fn(() => undefined) };
          }
          return {
            run: jest.fn(() => {
              throw new Error('disk full');
            }),
          };
        }),
      },
    } as unknown as SqliteConnectionService;
    const built = buildService({
      observationQueue: queue,
      rateLimiter,
      workspace,
      sqlite: throwingSqlite,
    });
    jest
      .spyOn(BootScanRunner.prototype, 'run')
      .mockResolvedValue(EMPTY_BOOT_RESULT);
    const curate = built.curator.curate as jest.Mock;

    await (
      built.service as unknown as {
        runBootScan(signal: AbortSignal, generation: number): Promise<void>;
      }
    ).runBootScan(new AbortController().signal, 1);

    expect(curate).not.toHaveBeenCalled();
    expect(queue.markProcessed).not.toHaveBeenCalled();
  });

  it('reuses the same cutoff a second start wrote, without moving it (TASK_2026_2561 review, cutoff stability)', async () => {
    // Required test #5. The INSERT is `ON CONFLICT DO NOTHING`, and the
    // first boot's SELECT finds no row, so it is the only boot that ever
    // issues the INSERT; the second boot's SELECT finds the row the first
    // boot wrote and returns immediately.
    const h = harness();
    h.queue.store.enqueue({
      sessionId: 'ended-1',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });

    await runBoot(h);
    const insertCallsAfterFirstBoot = (
      h.sqlite.db.prepare as jest.Mock
    ).mock.calls.filter(([sql]) =>
      String(sql).includes('INSERT INTO boot_scan_state'),
    ).length;
    expect(insertCallsAfterFirstBoot).toBe(1);

    await rebootOver(h, 2);
    const insertCallsAfterSecondBoot = (
      h.sqlite.db.prepare as jest.Mock
    ).mock.calls.filter(([sql]) =>
      String(sql).includes('INSERT INTO boot_scan_state'),
    ).length;
    expect(insertCallsAfterSecondBoot).toBe(1);
  });

  it('skips a session whose unprocessed rows span two workspace roots, with no curator call, no mark and no batch place spent (TASK_2026_2561 review, mixed roots)', async () => {
    const h = harness();
    h.queue.store.enqueue({
      sessionId: 'split',
      workspaceRoot: '/ws-a',
      kind: 'tool-use',
      toolName: 'Read',
    });
    h.queue.store.enqueue({
      sessionId: 'split',
      workspaceRoot: '/ws-b',
      kind: 'tool-use',
      toolName: 'Read',
    });
    h.queue.store.enqueue({
      sessionId: 'new-1',
      workspaceRoot: '/ws-a',
      kind: 'tool-use',
      toolName: 'Read',
    });
    (h.curate as jest.Mock).mockResolvedValue({
      outcome: 'ran',
      extracted: 1,
      merged: 0,
      created: 1,
      skipped: 0,
    });

    await runBoot(h);

    expect(h.curate).toHaveBeenCalledTimes(1);
    expect(h.curate.mock.calls[0][0]).toMatchObject({ sessionId: 'new-1' });
    // `new-1`'s own row (id 3) is marked on its successful pass; `split`'s
    // rows (ids 1 and 2) never appear here — never dispatched, never marked.
    expect(h.queue.markProcessed).toHaveBeenCalledWith([3]);
  });

  it('skips a session whole when its oldest row is pre-cutoff, even though a newer row of the same session is post-cutoff (TASK_2026_2561 review, mixed age)', async () => {
    const h = harness();
    h.queue.store.enqueue({
      sessionId: 'mixed-age',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });
    h.queue.store.enqueue({
      sessionId: 'mixed-age',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });
    const rows = h.queue.rowsBySession.get('mixed-age');
    if (!rows || rows.length < 2) throw new Error('rows missing');
    (rows[0] as unknown as { capturedAt: number }).capturedAt =
      Date.now() - 30 * 24 * 60 * 60 * 1000;
    // rows[1] keeps its default, current capturedAt (post-cutoff).
    (h.curate as jest.Mock).mockResolvedValue({
      outcome: 'ran',
      extracted: 1,
      merged: 0,
      created: 1,
      skipped: 0,
    });

    await runBoot(h);

    expect(h.curate).not.toHaveBeenCalled();
    expect(h.queue.markProcessed).not.toHaveBeenCalled();
  });

  it('stops retrying a post-cutoff session once it turns 8 days old, without marking it, while a newer session in the same start is recovered (TASK_2026_2561 review, floor, no starvation)', async () => {
    // CC review, second round, test (a): the floor is `max(cutoff, now - 7
    // days)`, re-evaluated every start — a session captured AFTER the
    // cutoff can still age out of it later, but never gets marked for it.
    const DAY_MS = 24 * 60 * 60 * 1000;
    const h = harness();
    h.queue.store.enqueue({
      sessionId: 'aging-out',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });
    (h.curate as jest.Mock).mockResolvedValue({
      outcome: 'failed',
      extracted: 0,
      merged: 0,
      created: 0,
      skipped: 0,
      reason: 'auth-required',
    });

    // Boot 1 establishes the cutoff "now"; this session is captured at that
    // same instant, so it is post-cutoff and gets a normal (failing) try.
    await runBoot(h);
    expect(h.curate).toHaveBeenCalledTimes(1);
    expect(h.queue.markProcessed).not.toHaveBeenCalled();

    // 8 days pass; a genuinely new session arrives after that.
    jest.advanceTimersByTime(8 * DAY_MS);
    h.queue.store.enqueue({
      sessionId: 'new-1',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });

    const freshCurate = await rebootOver(h, 2, undefined, {
      outcome: 'ran',
      extracted: 1,
      merged: 0,
      created: 1,
      skipped: 0,
    });

    // The 8-day-old session is now past the floor: no call, no mark, and it
    // does not cost the newer session its place. `new-1` gets a normal
    // successful pass and its own row is marked; `aging-out`'s row (id 1)
    // never appears here.
    expect(freshCurate).toHaveBeenCalledTimes(1);
    expect(freshCurate.mock.calls[0][0]).toMatchObject({
      sessionId: 'new-1',
    });
    expect(h.queue.markProcessed).toHaveBeenCalledWith([2]);
  });

  it('keeps retrying a transient failure across a restart, within the age limit (TASK_2026_2561 review)', async () => {
    const h = harness();
    h.queue.store.enqueue({
      sessionId: 'ended-1',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });
    (h.curate as jest.Mock).mockResolvedValue({
      outcome: 'stalled',
      extracted: 0,
      merged: 0,
      created: 0,
      skipped: 0,
      reason: 'provider-unreachable',
    });

    await runBoot(h);

    expect(h.curate).toHaveBeenCalledTimes(1);
    expect(h.queue.markProcessed).not.toHaveBeenCalled();

    // A short network problem must not lose the session: a fresh process
    // (a restart) retries it again instead of giving up. The outage is
    // still ongoing, so the fresh curator stalls the same way.
    const freshCurate = await rebootOver(h, 2, undefined, {
      outcome: 'stalled',
      extracted: 0,
      merged: 0,
      created: 0,
      skipped: 0,
      reason: 'provider-unreachable',
    });
    expect(freshCurate).toHaveBeenCalledTimes(1);
    expect(h.queue.markProcessed).not.toHaveBeenCalled();
  });

  it('keeps a transient auth-required failure unprocessed inside the age floor, and recovers it again on a later restart (TASK_2026_2561 review, no age-based mark)', async () => {
    // CC review, second round, point 1: a transient failure never calls
    // giveUpBacklogSession because of row age; the rows stay unprocessed, as
    // on main today.
    const h = harness();
    h.queue.store.enqueue({
      sessionId: 'ended-1',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });
    (h.curate as jest.Mock).mockResolvedValue({
      outcome: 'failed',
      extracted: 0,
      merged: 0,
      created: 0,
      skipped: 0,
      reason: 'auth-required',
    });

    await runBoot(h);

    expect(h.curate).toHaveBeenCalledTimes(1);
    expect(h.queue.markProcessed).not.toHaveBeenCalled();

    // The next start recovers it again — not given up on, not lost.
    const freshCurate = await rebootOver(h, 2, undefined, {
      outcome: 'failed',
      extracted: 0,
      merged: 0,
      created: 0,
      skipped: 0,
      reason: 'auth-required',
    });
    expect(freshCurate).toHaveBeenCalledTimes(1);
    expect(h.queue.markProcessed).not.toHaveBeenCalled();
  });

  it('treats an unknown curator error as transient while fresh, not as a permanent failure (TASK_2026_2561 review)', async () => {
    const h = harness();
    h.queue.store.enqueue({
      sessionId: 'ended-1',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });
    (h.curate as jest.Mock).mockResolvedValue({
      outcome: 'failed',
      extracted: 0,
      merged: 0,
      created: 0,
      skipped: 0,
      // No `reason`: the curator could not name the cause, as `recordError`
      // reports it today for anything but a sign-in failure.
    });

    await runBoot(h);

    expect(h.curate).toHaveBeenCalledTimes(1);
    expect(h.queue.markProcessed).not.toHaveBeenCalled();
  });

  it('never marks a row processed because of its age, even once it is past the recovery floor (TASK_2026_2561 review, age never marks rows)', async () => {
    // CC review, second round, point (c): rewrites the old assertion, which
    // expected an unknown curator error to end (and mark) a row once it
    // passed the age limit. Age alone no longer ends or marks anything —
    // past the floor, the row is simply never read again.
    const h = harness();
    h.queue.store.enqueue({
      sessionId: 'ended-1',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });
    const rows = h.queue.rowsBySession.get('ended-1');
    if (!rows) throw new Error('row missing');
    (rows[0] as unknown as { capturedAt: number }).capturedAt =
      Date.now() - BACKLOG_RECOVERY_TRANSIENT_MAX_AGE_MS - 1_000;
    (h.curate as jest.Mock).mockResolvedValue({
      outcome: 'failed',
      extracted: 0,
      merged: 0,
      created: 0,
      skipped: 0,
    });

    await runBoot(h);

    expect(h.curate).not.toHaveBeenCalled();
    expect(h.queue.markProcessed).not.toHaveBeenCalled();

    const freshCurate = await rebootOver(h, 2);
    expect(freshCurate).not.toHaveBeenCalled();
    expect(h.queue.markProcessed).not.toHaveBeenCalled();
  });

  it('does not retry the same candidate again within the minimum delay, in one process (TASK_2026_2561 review)', async () => {
    const h = harness();
    h.queue.store.enqueue({
      sessionId: 'ended-1',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });
    (h.curate as jest.Mock).mockResolvedValue({
      outcome: 'stalled',
      extracted: 0,
      merged: 0,
      created: 0,
      skipped: 0,
      reason: 'provider-unreachable',
    });

    await runBoot(h);
    expect(h.curate).toHaveBeenCalledTimes(1);

    // The boot-scan scheduler can re-arm within the same process well inside
    // BACKLOG_RECOVERY_MIN_RETRY_DELAY_MS; the candidate must not be retried
    // again until that delay passes, so one outage cannot be hammered.
    await runBoot(h);
    expect(h.curate).toHaveBeenCalledTimes(1);
    expect(BACKLOG_RECOVERY_MIN_RETRY_DELAY_MS).toBeGreaterThan(0);
  });

  it('treats a missing sign-in as transient, not permanent, and does not call the model again in a tight loop while signed out (TASK_2026_2561 review)', async () => {
    const h = harness();
    h.queue.store.enqueue({
      sessionId: 'ended-1',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });
    (h.curate as jest.Mock).mockResolvedValue({
      outcome: 'failed',
      extracted: 0,
      merged: 0,
      created: 0,
      skipped: 0,
      reason: 'auth-required',
    });

    await runBoot(h);

    // A missing sign-in is not permanent: the user can sign in again within
    // the age limit, so the row is kept, not given up on the first attempt.
    expect(h.curate).toHaveBeenCalledTimes(1);
    expect(h.queue.markProcessed).not.toHaveBeenCalled();

    // The boot-scan scheduler re-arming while the user stays signed out must
    // not hammer the provider with repeated calls in the same process.
    await runBoot(h);
    expect(h.curate).toHaveBeenCalledTimes(1);
    expect(h.queue.markProcessed).not.toHaveBeenCalled();
  });

  it('never marks a row processed from accumulated retry attempts, however many paced recovery passes run in one process, and still marks on success (TASK_2026_2561 review, retry-counter exemption)', async () => {
    // The gate's finding: `lastBacklogAttemptAt` only paces attempts an hour
    // apart WITHIN one running process; it does not reset the per-session
    // `failedPasses` counter `runCuratePass` keeps for the live path. Without
    // this fix, MAX_FAILED_PASS_RETRIES + 1 such paced attempts would fall
    // through to `markProcessed` by attempt count alone, even though every
    // row here is fresh (2 days old) and no age rule can fire.
    const queue = makeObservationQueue();
    const rateLimiter = new CuratorRateLimitService(makeLogger());
    const workspace = makeWorkspace({
      'memory.triggers.maxCuratesPerHour': 100,
      'memory.triggers.idleMs': 0,
      'memory.triggers.turnThreshold': 1,
    });
    const built = buildService({
      observationQueue: queue,
      rateLimiter,
      workspace,
    });
    jest
      .spyOn(BootScanRunner.prototype, 'run')
      .mockResolvedValue(EMPTY_BOOT_RESULT);
    const curate = built.curator.curate as jest.Mock;
    queue.store.enqueue({
      sessionId: 'ended-1',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });
    curate.mockResolvedValue({
      outcome: 'failed',
      extracted: 0,
      merged: 0,
      created: 0,
      skipped: 0,
      reason: 'auth-required',
    });
    const runBoot = async (): Promise<void> => {
      await (
        built.service as unknown as {
          runBootScan(signal: AbortSignal, generation: number): Promise<void>;
        }
      ).runBootScan(new AbortController().signal, 1);
    };

    // One more than MAX_FAILED_PASS_RETRIES (3) paced recovery failures in
    // this one process: with the old, unfixed code this would already have
    // marked the row processed on the last call. The first boot establishes
    // the cutoff at the row's own capture time, so it must run unpaced; only
    // the later, paced re-attempts advance the clock.
    await runBoot();
    for (let i = 1; i < MAX_FAILED_PASS_RETRIES + 1; i++) {
      jest.advanceTimersByTime(BACKLOG_RECOVERY_MIN_RETRY_DELAY_MS);
      await runBoot();
    }
    expect(curate).toHaveBeenCalledTimes(MAX_FAILED_PASS_RETRIES + 1);
    expect(queue.markProcessed).not.toHaveBeenCalled();

    // A pass that finally succeeds marks the row normally — recovery is not
    // disabled for this session, only exempt from the retry-count mark.
    curate.mockResolvedValueOnce({
      outcome: 'ran',
      extracted: 1,
      merged: 0,
      created: 1,
      skipped: 0,
    });
    jest.advanceTimersByTime(BACKLOG_RECOVERY_MIN_RETRY_DELAY_MS);
    await runBoot();
    expect(queue.markProcessed).toHaveBeenCalledWith([1]);

    // A live pass for a DIFFERENT, ordinary session still gets its full
    // number of retries: the exemption above never touched `failedPasses`
    // for anything, so the live path's own ceiling is exactly as before.
    built.service.start();
    queue.markProcessed.mockClear();
    curate.mockResolvedValue({
      outcome: 'failed',
      extracted: 0,
      merged: 0,
      created: 0,
      skipped: 0,
    });
    let t = Date.now();
    const livePass = async (): Promise<void> => {
      t += 5001;
      jest.setSystemTime(new Date(t));
      built.stop.fire(
        stopPayload({
          sessionId: 'live-retry-1',
          workspaceRoot: '/ws',
          lastAssistantMessage: `turn at ${t}`,
        }),
      );
      for (let i = 0; i < 16; i++) await Promise.resolve();
    };
    for (let i = 0; i < MAX_FAILED_PASS_RETRIES; i++) await livePass();
    expect(queue.markProcessed).not.toHaveBeenCalled();
    await livePass();
    expect(queue.markProcessed).toHaveBeenCalledTimes(1);
    built.service.stop();
  });

  it('writes an already-succeeded draft only once across three separate boots, even though a later draft in the same pass keeps failing (no duplicate memories, TASK_2026_2561 review)', async () => {
    // The real user effect of the memory-curator.service.spec.ts fix: a
    // pass that writes draft 1 and loses draft 2 to a per-draft refusal
    // still reports `outcome: 'ran'`, so this boot's one attempt marks the
    // row processed and no later boot ever re-dispatches this session —
    // draft 1 cannot be written a second time, because there is no second
    // pass. Three separate service instances over one durable queue stand
    // in for three boots spread across the 7-day retry window.
    const h = harness();
    h.queue.store.enqueue({
      sessionId: 'ended-1',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });
    const draft1SucceedsDraft2FailsEveryTime = {
      outcome: 'ran',
      extracted: 2,
      merged: 0,
      created: 1,
      skipped: 1,
    };
    (h.curate as jest.Mock).mockResolvedValue(
      draft1SucceedsDraft2FailsEveryTime,
    );

    await runBoot(h);
    expect(h.curate).toHaveBeenCalledTimes(1);
    expect(h.queue.markProcessed).toHaveBeenCalledWith([1]);

    const secondBoot = await rebootOver(h, 2, undefined, {
      ...draft1SucceedsDraft2FailsEveryTime,
    });
    const thirdBoot = await rebootOver(h, 3, undefined, {
      ...draft1SucceedsDraft2FailsEveryTime,
    });

    // One copy of draft 1, not three: the row is already processed, so
    // neither later boot ever calls the curator for this session again.
    expect(secondBoot).not.toHaveBeenCalled();
    expect(thirdBoot).not.toHaveBeenCalled();
    expect(h.curate).toHaveBeenCalledTimes(1);
  });

  it('skips a candidate with a live pass already in flight, instead of joining it and marking a row the live pass never read (CodeRabbit review, in-flight guard)', async () => {
    const h = harness();
    h.service.start();
    h.queue.store.enqueue({
      sessionId: 'ended-1',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });
    let releaseLive: (stats: Record<string, unknown>) => void = () => undefined;
    const liveGate = new Promise((resolve) => {
      releaseLive = resolve as typeof releaseLive;
    });
    (h.curate as jest.Mock).mockReturnValueOnce(liveGate);

    // A live trigger (task-end, standing in for the session-end pass
    // CodeRabbit's finding describes) starts and claims the slot; its own
    // drain happens before this await resolves.
    const livePromise = h.service.curateSessionForTaskEnd('ended-1', '/ws');
    for (let i = 0; i < 8; i++) await Promise.resolve();

    // A row that arrives AFTER the live pass's own drain — recovery must
    // not touch it either, because the whole session is skipped.
    h.queue.store.enqueue({
      sessionId: 'ended-1',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });
    const lateRowId = h.queue.rowsBySession.get('ended-1')?.at(-1)?.id;

    await runBoot(h);

    // Recovery made no second call and marked nothing: the candidate was
    // skipped whole because its session already had a pass in flight.
    expect(h.curate).toHaveBeenCalledTimes(1);
    expect(h.queue.markProcessed).not.toHaveBeenCalled();

    releaseLive({
      outcome: 'ran',
      extracted: 1,
      merged: 0,
      created: 1,
      skipped: 0,
    });
    await livePromise;

    // The live pass marks only what it actually drained — not the row that
    // arrived afterward.
    const rows = h.queue.rowsBySession.get('ended-1') ?? [];
    const lateRow = rows.find((r) => r.id === lateRowId);
    expect(lateRow?.processedAt).toBeNull();
    h.service.stop();
  });

  it('a live pass defers instead of joining a recovery pass already in flight for the same session, so it never marks a row recovery never read (CodeRabbit review, in-flight guard)', async () => {
    const h = harness();
    h.service.start();
    h.queue.store.enqueue({
      sessionId: 'rec-1',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });
    let releaseRecovery: (stats: Record<string, unknown>) => void = () =>
      undefined;
    const recoveryGate = new Promise((resolve) => {
      releaseRecovery = resolve as typeof releaseRecovery;
    });
    (h.curate as jest.Mock).mockReturnValueOnce(recoveryGate);

    const bootPromise = runBoot(h);
    for (let i = 0; i < 8; i++) await Promise.resolve();

    // A row that arrives AFTER recovery's own drain.
    h.queue.store.enqueue({
      sessionId: 'rec-1',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });
    const lateRowId = h.queue.rowsBySession.get('rec-1')?.at(-1)?.id;

    // A live trigger for the SAME session while recovery holds the slot:
    // it must defer, not join recovery's pending promise.
    const taskEndResult = await h.service.curateSessionForTaskEnd(
      'rec-1',
      '/ws',
    );
    expect(taskEndResult).toEqual(
      expect.objectContaining({ kind: 'gated', gate: 'in-flight' }),
    );
    expect(h.curate).toHaveBeenCalledTimes(1);

    releaseRecovery({
      outcome: 'ran',
      extracted: 1,
      merged: 0,
      created: 1,
      skipped: 0,
    });
    await bootPromise;

    const rows = h.queue.rowsBySession.get('rec-1') ?? [];
    const lateRow = rows.find((r) => r.id === lateRowId);
    expect(lateRow?.processedAt).toBeNull();
    h.service.stop();
  });

  it('stops dispatching the rest of a batch once the master switch turns off, with no second model call (CodeRabbit review, master switch)', async () => {
    const h = harness();
    h.queue.store.enqueue({
      sessionId: 'ended-1',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });
    h.queue.store.enqueue({
      sessionId: 'ended-2',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });
    const originalGetConfig = (
      h.workspace.getConfiguration as jest.Mock
    ).getMockImplementation();
    let memoryEnabled = true;
    (h.workspace.getConfiguration as jest.Mock).mockImplementation(
      (section: string, key: string, def: unknown) =>
        key === 'memory.enabled'
          ? memoryEnabled
          : (originalGetConfig?.(section, key, def) ?? def),
    );
    (h.curate as jest.Mock).mockImplementationOnce(() => {
      // The user turns the master switch off right after the first
      // session's pass starts — before recovery gets to dispatch the next
      // candidate in this same batch.
      memoryEnabled = false;
      return Promise.resolve({
        outcome: 'ran',
        extracted: 1,
        merged: 0,
        created: 1,
        skipped: 0,
      });
    });

    await runBoot(h);

    expect(h.curate).toHaveBeenCalledTimes(1);
    const rows = h.queue.rowsBySession.get('ended-2') ?? [];
    expect(rows.every((r) => r.processedAt === null)).toBe(true);
  });

  it('dispatches nothing once the boot scan signal is aborted, leaving every row unprocessed (CodeRabbit review, cancellation)', async () => {
    const h = harness();
    h.queue.store.enqueue({
      sessionId: 'ended-1',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });
    const controller = new AbortController();
    controller.abort();

    await (
      h.service as unknown as {
        runBootScan(signal: AbortSignal, generation: number): Promise<void>;
      }
    ).runBootScan(controller.signal, 1);

    expect(h.curate).not.toHaveBeenCalled();
    const rows = h.queue.rowsBySession.get('ended-1') ?? [];
    expect(rows.every((r) => r.processedAt === null)).toBe(true);
  });

  it('skips every candidate without reading a transcript while the network back-off holds (TASK_2026_2561 review)', async () => {
    const h = harness();
    h.queue.store.enqueue({
      sessionId: 'ended-1',
      workspaceRoot: '/ws',
      kind: 'tool-use',
      toolName: 'Read',
    });
    (h.curator.networkDeferralMs as jest.Mock).mockReturnValue(30_000);

    await runBoot(h);

    expect(h.curate).not.toHaveBeenCalled();
    expect(h.queue.markProcessed).not.toHaveBeenCalled();
  });
});

describe('MemoryTriggerService — sessions closed to background use', () => {
  const PRIVATE = 'private-1';
  const OPEN = 'open-1';
  type Run = Parameters<BootScanRunner['run']>[0]['run'];

  function harness(known = true) {
    return buildService({
      transcriptText: 'User: hello',
      workspace: makeWorkspace({ 'memory.triggers.maxCuratesPerHour': 100 }),
      backgroundUse: {
        isBackgroundUseOff: async (id) => id === PRIVATE,
        isKnownBackgroundUseOff: (id) => known && id === PRIVATE,
      },
    });
  }
  const curated = (h: ReturnType<typeof harness>) =>
    (h.curator.curate as jest.Mock).mock.calls.map(
      ([input]) => input.sessionId,
    );
  const settle = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };

  afterEach(() => jest.restoreAllMocks());

  it.each([true, false])(
    'session end curates only the unmarked session (mark already read: %s)',
    async (known) => {
      const h = harness(known);
      h.service.start();
      for (const sessionId of [PRIVATE, OPEN]) {
        h.stop.fire(stopPayload({ sessionId }));
        h.sessionEnd.endActive.current?.({
          sessionId,
          workspaceRoot: '/ws',
          cause: 'tab-close',
        });
      }
      await settle();
      expect(curated(h)).toEqual([OPEN]);
      expect(h.transcriptReader.read).toHaveBeenCalledTimes(1);
      if (known)
        expect(h.queue.inserts.map((row) => row.sessionId)).toEqual([OPEN]);
      h.service.stop();
    },
  );

  it('the task-end pass skips a marked session and runs for another', async () => {
    const h = harness(false);
    await expect(
      h.service.curateSessionForTaskEnd(PRIVATE, '/ws'),
    ).resolves.toEqual({ kind: 'gated', gate: 'session-end-disabled' });
    expect(h.transcriptReader.read).not.toHaveBeenCalled();
    await expect(
      h.service.curateSessionForTaskEnd(OPEN, '/ws'),
    ).resolves.toMatchObject({ kind: 'ran' });
  });

  it('a pass that finds the mark late is gated, not failed', async () => {
    const h = harness(false);
    // The gate before the claim reads `false`; the check in the pass `true`.
    jest
      .spyOn(
        h.service as unknown as {
          storedMarked(id: string): Promise<boolean>;
        },
        'storedMarked',
      )
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    await expect(
      h.service.curateSessionForTaskEnd(PRIVATE, '/ws'),
    ).resolves.toEqual({ kind: 'gated', gate: 'session-end-disabled' });
    expect(h.transcriptReader.read).not.toHaveBeenCalled();
  });

  it('the boot scan and backlog recovery skip a marked session', async () => {
    const h = harness(false);
    const outcomes: unknown[] = [];
    jest
      .spyOn(BootScanRunner.prototype, 'run')
      .mockImplementation(async (options: { run: Run }) => {
        for (const id of [PRIVATE, OPEN])
          outcomes.push(await options.run(id, '/ws'));
        return {
          scanned: 2,
          succeeded: 2,
          skipped: 0,
          stalled: 0,
          failed: 0,
          retried: 0,
          recovered: 0,
          givenUp: 0,
          retriesDeferred: 0,
        };
      });
    for (const sessionId of [PRIVATE, 'open-2'])
      h.queue.store.enqueue({
        sessionId,
        workspaceRoot: '/ws',
        kind: 'tool-use',
        toolName: 'Read',
      });
    jest.useFakeTimers({ now: FAKE_CLOCK_EPOCH });
    try {
      for (const row of h.queue.rowsBySession.values())
        for (const entry of row)
          (entry as { capturedAt: number }).capturedAt = Date.now();
      await (
        h.service as unknown as {
          runBootScan(signal: AbortSignal, generation: number): Promise<void>;
        }
      ).runBootScan(new AbortController().signal, 1);
    } finally {
      jest.useRealTimers();
    }
    expect(outcomes).toEqual(['ran', 'ran']);
    expect(curated(h)).toEqual([OPEN, 'open-2']);
  });
});
